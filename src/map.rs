//! The map of one cluster: every app as a line from its address to its disk, plus what is wrong and what is open to the internet.
use crate::{
    act::Ref,
    cluster::Cluster,
    k8s::{arr, get, quantity, ready, str_at},
    store::{self, Raw},
};
use anyhow::{Result, bail};
use k8s_openapi::jiff::Timestamp;
use kube::Client;
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    sync::Arc,
    time::{Duration, Instant},
};

const SYSTEM: [&str; 6] = ["kube-system", "kube-public", "kube-node-lease", "cert-manager", "local-path-storage", "gke-managed-system"];

/// Ports that should not face the internet, and what usually listens there.
const PRIVATE: [(u64, &str); 12] = [
    (5432, "PostgreSQL"), (6379, "Redis"), (3306, "MySQL"), (27017, "MongoDB"), (1433, "SQL Server"), (9200, "Elasticsearch"),
    (5672, "RabbitMQ"), (15672, "RabbitMQ admin"), (9092, "Kafka"), (11211, "Memcached"), (2379, "etcd"), (6443, "Kubernetes API"),
];

type Pods<'a> = BTreeMap<(String, String, String), Vec<&'a Value>>;
fn all<'a>(raw: &'a Raw, k: &str) -> impl Iterator<Item = &'a Value> + use<'a> { raw.get(k).into_iter().flatten().map(|v| &**v) }

pub async fn cached<F: Future<Output = Result<Value>>>(c: &Arc<Cluster>, key: &str, secs: u64, f: F) -> Result<Value> {
    if let Some((t, v)) = c.cache.lock().unwrap().get(key) && t.elapsed() < Duration::from_secs(secs) { return Ok(v.clone()) }
    let v = f.await?;
    c.cache.lock().unwrap().insert(key.into(), (Instant::now(), v.clone()));
    Ok(v)
}

pub async fn map(c: &Arc<Cluster>) -> Result<Value> {
    c.client()?;
    cached(c, "map", 1, build(c)).await
}

async fn build(c: &Arc<Cluster>) -> Result<Value> {
    let (mut raw, unread, scoped) = c.store()?.look().await;
    if !raw.contains_key("pods") && !raw.contains_key("deployments") {
        let why = unread.first().map(|u| str_at(u, "/error")).unwrap_or("Nothing could be read.");
        if scoped { return Ok(json!({ "nothing": true, "scoped": c.spaces(), "why": why })) }
        bail!("{why}")
    }
    let load = cached(c, "metrics", 20, metrics(c)).await.unwrap_or_default();
    for k in ["podmetrics", "nodemetrics"] { if let Some(l) = load[k].as_array() { raw.insert(k, l.iter().cloned().map(Arc::new).collect()); } }
    let nodes = all(&raw, "nodes").filter(|n| ready(n)).map(|n| name(n).to_string()).collect();
    let mut m = shape(&raw, &disk_use(c, nodes));
    m["unread"] = unread.into();
    m["scoped"] = if scoped { c.spaces().into() } else { Value::Null };
    m["version"] = c.version().into();
    probe(c, &mut m).await;
    Ok(m)
}

/// What pods and machines use now. A slow metrics-server may not hold up the map.
async fn metrics(c: &Arc<Cluster>) -> Result<Value> {
    let ask = |plural: &str| { let r = Ref { group: "metrics.k8s.io".into(), version: "v1beta1".into(), plural: plural.into(), ns: String::new(), name: String::new() }; async move { store::read(c, &r, "", "application/json", 50_000).await.ok().map(|l| l.0) } };
    let both = async { tokio::join!(ask("pods"), ask("nodes")) };
    let (pods, nodes) = tokio::time::timeout(Duration::from_secs(6), both).await.unwrap_or_default();
    Ok(json!({ "podmetrics": pods, "nodemetrics": nodes }))
}

/// The last known disk use. Asking every machine takes a while and one of them may never answer, so that happens on the side.
fn disk_use(c: &Arc<Cluster>, nodes: Vec<String>) -> Value {
    let known = c.cache.lock().unwrap().get("stats").cloned();
    if known.as_ref().is_none_or(|k| k.0.elapsed() > Duration::from_secs(60)) && let Ok(cl) = c.client() {
        let old = known.as_ref().map(|k| k.1.clone()).unwrap_or_default();
        c.cache.lock().unwrap().insert("stats".into(), (Instant::now(), old));
        let c = Arc::downgrade(c);
        tokio::spawn(async move { let now = stats(cl, nodes).await; if let Some(c) = c.upgrade() { c.cache.lock().unwrap().insert("stats".into(), (Instant::now(), now)); } });
    }
    known.map(|k| k.1).unwrap_or_default()
}

/// Disk use, from the kubelet of every machine. Not every cluster allows it; then the map simply has no figures.
async fn stats(cl: Client, nodes: Vec<String>) -> Value {
    use futures::StreamExt;
    let got: Vec<(String, Value)> = futures::stream::iter(nodes).map(|n| {
        let cl = cl.clone();
        async move { let v = tokio::time::timeout(Duration::from_secs(6), get(&cl, &format!("/api/v1/nodes/{n}/proxy/stats/summary"))).await; (n, v.ok().and_then(Result::ok).unwrap_or_default()) }
    }).buffer_unordered(10).collect().await;
    let (mut volumes, mut disks) = (Map::new(), Map::new());
    for (n, s) in got {
        let at = |p: &str| s.pointer(p).cloned().unwrap_or_default();
        let total = at("/node/fs/capacityBytes");
        for v in arr(&s, "/pods").flat_map(|p| arr(p, "/volume")) {
            let r = &v["pvcRef"];
            // A folder on the node reports the whole disk of the node; that says nothing about the claim.
            if r.is_object() && v["capacityBytes"] != total {
                volumes.insert(format!("{}/{}", str_at(r, "/namespace"), str_at(r, "/name")), json!({ "used": v["usedBytes"], "size": v["capacityBytes"] }));
            }
        }
        disks.insert(n, json!({ "used": at("/node/fs/usedBytes"), "size": total }));
    }
    json!({ "volumes": volumes, "nodes": disks })
}

/// Tries the public doors that lead to a database: does this computer get an answer?
async fn probe(c: &Arc<Cluster>, m: &mut Value) {
    use std::net::IpAddr;
    let Some(alerts) = m["alerts"].as_array_mut() else { return };
    for a in alerts.iter_mut().filter(|a| a["code"] == "public-database") {
        let (ip, port) = (str_at(a, "/ip").to_string(), a["port"].as_u64().unwrap_or(0) as u16);
        let inside = match ip.parse() {
            Ok(IpAddr::V4(v)) => v.is_private() || v.is_loopback() || v.is_link_local(),
            Ok(IpAddr::V6(v)) => v.is_loopback(),
            Err(_) => ip == "localhost" || ip.is_empty(),
        };
        if inside { a["reach"] = "inside".into(); continue }
        let answer = cached(c, &format!("probe:{ip}:{port}"), 300, async {
            let t = tokio::time::timeout(Duration::from_secs(3), tokio::net::TcpStream::connect((ip.as_str(), port))).await;
            Ok(json!(matches!(t, Ok(Ok(_)))))
        }).await;
        a["reach"] = if matches!(answer, Ok(Value::Bool(true))) { "open" } else { "closed" }.into();
    }
    alerts.retain(|a| a["reach"] != "inside");
}

fn fits(selector: &Value, labels: &Value) -> bool {
    selector.as_object().is_some_and(|s| !s.is_empty() && s.iter().all(|(k, v)| labels.get(k) == Some(v)))
}
fn age(t: &str) -> i64 { t.parse::<Timestamp>().map(|t| Timestamp::now().as_second() - t.as_second()).unwrap_or(i64::MAX) }
fn ns(v: &Value) -> &str { str_at(v, "/metadata/namespace") }
fn name(v: &Value) -> &str { str_at(v, "/metadata/name") }
fn owner(v: &Value) -> (&str, &str) {
    arr(v, "/metadata/ownerReferences").find(|o| o["controller"] == true).map(|o| (str_at(o, "/kind"), str_at(o, "/name"))).unwrap_or(("", ""))
}

/// What a pod would complain about, as a Kubernetes reason and its message.
fn trouble(p: &Value) -> Option<(String, String)> {
    let phase = str_at(p, "/status/phase");
    if phase == "Succeeded" { return None }
    let always = str_at(p, "/spec/restartPolicy") == "Always";
    // What prepares a pod is meant to end; only the containers after it are meant to run on.
    for (s, main) in arr(p, "/status/initContainerStatuses").map(|s| (s, false)).chain(arr(p, "/status/containerStatuses").map(|s| (s, true))) {
        let last = str_at(s, "/lastState/terminated/reason");
        if let Some(w) = s.pointer("/state/waiting") {
            let r = str_at(w, "/reason");
            if !["", "ContainerCreating", "PodInitializing"].contains(&r) {
                if r == "CrashLoopBackOff" && last == "Completed" { return Some((last.into(), str_at(w, "/message").into())) }
                return Some(if last == "OOMKilled" { (last.into(), String::new()) } else { (r.into(), str_at(w, "/message").into()) });
            }
        }
        if let Some(t) = s.pointer("/state/terminated") && t["exitCode"].as_i64().unwrap_or(0) != 0 {
            let again = always && str_at(t, "/reason") == "Error" && s["restartCount"].as_u64().unwrap_or(0) > 1;
            return Some((if again { "CrashLoopBackOff" } else { str_at(t, "/reason") }.into(), format!("exit code {}", t["exitCode"])));
        }
        // Ended without an error, but this pod is meant to run on.
        if main && always && s.pointer("/state/terminated").is_some() { return Some(("Completed".into(), "exit code 0".into())) }
        if last == "OOMKilled" && age(str_at(s, "/lastState/terminated/finishedAt")) < 3600 { return Some((last.into(), String::new())) }
    }
    if phase == "Pending" && let Some(c) = arr(p, "/status/conditions").find(|c| c["type"] == "PodScheduled" && c["status"] == "False") {
        return Some((str_at(c, "/reason").into(), str_at(c, "/message").into()));
    }
    if phase == "Failed" {
        let r = str_at(p, "/status/reason");
        return Some((if r.is_empty() { "Failed" } else { r }.into(), str_at(p, "/status/message").into()));
    }
    if phase == "Running" && !ready(p) && age(str_at(p, "/metadata/creationTimestamp")) > 60 {
        let who: Vec<&str> = arr(p, "/status/containerStatuses").filter(|s| s["ready"] != true).map(|s| str_at(s, "/name")).collect();
        return Some(("NotReady".into(), who.join(", ")))
    }
    None
}

fn pod_json(p: &Value, load: &HashMap<(String, String), (f64, f64)>) -> Value {
    let t = trouble(p);
    let u = load.get(&(ns(p).into(), name(p).into()));
    let limit = |r: &str| {
        let l: Vec<f64> = arr(p, "/spec/containers").map(|c| quantity(str_at(c, &format!("/resources/limits/{r}")))).collect();
        if l.contains(&0.0) { None } else { Some(l.iter().sum::<f64>()) }
    };
    json!({
        "name": name(p),
        "phase": if p["metadata"]["deletionTimestamp"].is_null() { str_at(p, "/status/phase") } else { "Terminating" },
        "ready": ready(p),
        "restarts": arr(p, "/status/containerStatuses").filter_map(|s| s["restartCount"].as_u64()).sum::<u64>(),
        "lastRestart": arr(p, "/status/containerStatuses").map(|s| str_at(s, "/lastState/terminated/finishedAt")).max().unwrap_or(""),
        "reason": t.as_ref().map(|t| &t.0),
        "message": t.as_ref().map(|t| &t.1),
        "node": p["spec"]["nodeName"],
        "created": p["metadata"]["creationTimestamp"],
        "containers": arr(p, "/spec/containers").map(|c| c["name"].clone()).collect::<Vec<_>>(),
        "init": arr(p, "/spec/initContainers").map(|c| c["name"].clone()).collect::<Vec<_>>(),
        "cpu": u.map(|u| u.0),
        "mem": u.map(|u| u.1),
        "memLimit": limit("memory"),
    })
}

struct Door { ns: String, via: &'static str, name: String, host: String, path: String, tls: bool, cert: bool, idle: bool, service: String, port: Value }

/// Every address that leads into the cluster: Ingress, Traefik's IngressRoute and the Gateway API.
fn doors(raw: &Raw) -> Vec<Door> {
    let mut out = vec![];
    let nobody = raw.contains_key("classes") && all(raw, "classes").next().is_none();
    for i in all(raw, "ingresses") {
        // An Ingress is only a wish: without a controller nobody opens its address.
        let idle = nobody && arr(i, "/status/loadBalancer/ingress").next().is_none();
        let own = arr(i, "/spec/tls").any(|t| !str_at(t, "/secretName").is_empty());
        let note = |k: &str| i["metadata"]["annotations"][k].as_str().unwrap_or("");
        let always = note("traefik.ingress.kubernetes.io/router.tls") == "true"
            || note("traefik.ingress.kubernetes.io/router.entrypoints") == "websecure"
            || !note("alb.ingress.kubernetes.io/certificate-arn").is_empty()
            || arr(i, "/spec/tls").any(|t| t["hosts"].is_null());
        let named: Vec<&str> = arr(i, "/spec/tls").flat_map(|t| arr(t, "/hosts")).filter_map(Value::as_str).collect();
        let covers = |host: &str| named.iter().any(|t| *t == host || t.strip_prefix("*.").is_some_and(|s| host.split_once('.').is_some_and(|h| h.1 == s)));
        let mut push = |host: &str, path: &str, b: &Value| out.push(Door {
            ns: ns(i).into(), via: "Ingress", name: name(i).into(), host: host.into(), path: path.into(), tls: always || covers(host), cert: own || named.is_empty(), idle,
            service: str_at(b, "/service/name").into(),
            port: b.pointer("/service/port/number").or(b.pointer("/service/port/name")).cloned().unwrap_or_default(),
        });
        for r in arr(i, "/spec/rules") { for p in arr(r, "/http/paths") { push(str_at(r, "/host"), str_at(p, "/path"), &p["backend"]) } }
        if i["spec"]["defaultBackend"].is_object() { push("", "/", &i["spec"]["defaultBackend"]) }
    }
    for i in all(raw, "traefik") {
        for r in arr(i, "/spec/routes") {
            let rule = str_at(r, "/match");
            let inside = |f: &str| rule.split_once(&format!("{f}(`")).and_then(|(_, t)| t.split_once('`')).map(|t| t.0.to_string()).unwrap_or_default();
            for s in arr(r, "/services").filter(|s| s["kind"].as_str().unwrap_or("Service") == "Service") {
                out.push(Door {
                    ns: s["namespace"].as_str().unwrap_or(ns(i)).into(), via: "IngressRoute", name: name(i).into(), host: inside("Host"), path: inside("PathPrefix"),
                    tls: i["spec"]["tls"].is_object(), cert: true, idle: false, service: str_at(s, "/name").into(), port: s["port"].clone(),
                })
            }
        }
    }
    for i in all(raw, "httproutes") {
        let parent = str_at(i, "/spec/parentRefs/0/name");
        let tls = all(raw, "gateways").filter(|g| name(g) == parent).flat_map(|g| arr(g, "/spec/listeners")).any(|l| l["protocol"] == "HTTPS");
        for r in arr(i, "/spec/rules") {
            for b in arr(r, "/backendRefs") {
                for h in arr(i, "/spec/hostnames").filter_map(Value::as_str) {
                    out.push(Door {
                        ns: b["namespace"].as_str().unwrap_or(ns(i)).into(), via: "HTTPRoute", name: name(i).into(), host: h.into(),
                        path: str_at(r, "/matches/0/path/value").into(), tls, cert: true, idle: false, service: str_at(b, "/name").into(), port: b["port"].clone(),
                    })
                }
            }
        }
    }
    out
}

fn door_json(d: &Door, broken: &str) -> Value {
    json!({ "via": d.via, "name": d.name, "host": d.host, "path": d.path, "tls": d.tls, "cert": d.cert, "idle": d.idle, "service": d.service, "port": d.port, "broken": broken })
}
fn service_json(s: &Value) -> Value {
    let public: Vec<Value> = arr(s, "/status/loadBalancer/ingress").map(|i| if i["ip"].is_string() { i["ip"].clone() } else { i["hostname"].clone() }).chain(arr(s, "/spec/externalIPs").cloned()).collect();
    let ports: Vec<Value> = arr(s, "/spec/ports").map(|p| json!({ "name": p["name"], "port": p["port"], "target": p["targetPort"], "node": p["nodePort"], "protocol": p["protocol"] })).collect();
    json!({ "name": name(s), "type": s["spec"]["type"], "ip": s["spec"]["clusterIP"], "public": public, "ports": ports })
}
fn disk_json(p: &Value, usage: &Value) -> Value {
    let u = &usage["volumes"][format!("{}/{}", ns(p), name(p))];
    let asked = p.pointer("/status/capacity/storage").or(p.pointer("/spec/resources/requests/storage")).and_then(Value::as_str).unwrap_or("0");
    json!({ "name": name(p), "status": p["status"]["phase"], "size": u["size"].as_f64().unwrap_or(quantity(asked)), "used": u["used"], "class": p["spec"]["storageClassName"], "mode": p["spec"]["accessModes"][0] })
}
fn run_json(j: &Value, pods: &Pods) -> Value {
    let on = |t: &str| arr(j, "/status/conditions").any(|c| c["type"] == t && c["status"] == "True");
    let mine = pods.get(&(ns(j).into(), "Job".into(), name(j).into()));
    json!({
        "name": name(j), "state": if on("Complete") { "done" } else if on("Failed") { "failed" } else { "running" },
        "started": j["status"]["startTime"], "ended": j["status"]["completionTime"], "pods": mine.into_iter().flatten().map(|p| name(p)).collect::<Vec<_>>(),
    })
}

/// The ConfigMaps and Secrets a pod template reads.
fn config_of(spec: &Value) -> Vec<Value> {
    let mut found: BTreeSet<(&str, String)> = BTreeSet::new();
    let mut note = |v: &Value, kinds: [(&'static str, &str); 2]| for (k, p) in kinds { let n = str_at(v, p); if !n.is_empty() { found.insert((k, n.into())); } };
    for c in arr(spec, "/containers").chain(arr(spec, "/initContainers")) {
        for e in arr(c, "/envFrom") { note(e, [("ConfigMap", "/configMapRef/name"), ("Secret", "/secretRef/name")]) }
        for e in arr(c, "/env") { note(e, [("ConfigMap", "/valueFrom/configMapKeyRef/name"), ("Secret", "/valueFrom/secretKeyRef/name")]) }
    }
    for v in arr(spec, "/volumes") { note(v, [("ConfigMap", "/configMap/name"), ("Secret", "/secret/secretName")]) }
    found.into_iter().map(|(k, n)| json!({ "kind": k, "name": n })).collect()
}

/// Pure: turns the raw lists into the map.
pub fn shape(raw: &Raw, usage: &Value) -> Value {
    let mut load = HashMap::new();
    for m in all(raw, "podmetrics") {
        let sum = |r: &str| arr(m, "/containers").map(|c| quantity(str_at(c, &format!("/usage/{r}")))).sum::<f64>();
        load.insert((ns(m).to_string(), name(m).to_string()), (sum("cpu"), sum("memory")));
    }
    let sets: HashMap<(&str, &str), &str> = all(raw, "replicasets").filter(|r| owner(r).0 == "Deployment").map(|r| ((ns(r), name(r)), owner(r).1)).collect();
    let mut pods: Pods = BTreeMap::new();
    for p in all(raw, "pods") {
        let (k, n) = match owner(p) {
            ("ReplicaSet", n) => sets.get(&(ns(p), n)).map(|d| ("Deployment", *d)).unwrap_or(("ReplicaSet", n)),
            ("" | "Node", _) => ("Pod", name(p)),
            other => other,
        };
        pods.entry((ns(p).into(), k.into(), n.into())).or_default().push(p);
    }
    let doors = doors(raw);
    let (mut lines, mut alerts) = (vec![], vec![]);
    let mut served: Vec<(String, String)> = vec![];

    let mut work: Vec<(&str, &Value)> = vec![];
    for (k, l) in [("Deployment", "deployments"), ("StatefulSet", "statefulsets"), ("DaemonSet", "daemonsets")] { work.extend(all(raw, l).map(|w| (k, w))) }
    work.extend(all(raw, "pods").filter(|p| owner(p).0.is_empty()).map(|p| ("Pod", p)));
    for (kind, w) in work {
        let (ns, name_) = (ns(w), name(w));
        let (labels, spec) = if kind == "Pod" { (&w["metadata"]["labels"], &w["spec"]) } else { (&w["spec"]["template"]["metadata"]["labels"], &w["spec"]["template"]["spec"]) };
        let mine = pods.get(&(ns.into(), kind.into(), name_.into())).cloned().unwrap_or_default();
        let n = |v: &Value, or: u64| v.as_u64().unwrap_or(or);
        let (want, have) = match kind {
            "DaemonSet" => (n(&w["status"]["desiredNumberScheduled"], 0), n(&w["status"]["numberReady"], 0)),
            "Pod" => (1, ready(w) as u64),
            _ => (n(&w["spec"]["replicas"], 1), n(&w["status"]["readyReplicas"], 0)),
        };
        let mut pj: Vec<Value> = mine.iter().map(|p| pod_json(p, &load)).collect();
        // The cluster says why a check fails; that is worth more than "not ready".
        for p in pj.iter_mut().filter(|p| p["reason"] == "NotReady") {
            if let Some(e) = all(raw, "events").filter(|e| e["reason"] == "Unhealthy" && self::ns(e) == ns && e["involvedObject"]["name"] == p["name"]).last() { p["message"] = format!("{}: {}", str_at(p, "/message"), str_at(e, "/message")).into() }
        }
        // Kubernetes may refuse to make a copy at all, for example over a quota.
        let refused = arr(w, "/status/conditions").find(|c| c["type"] == "ReplicaFailure" && c["status"] == "True").map(|c| str_at(c, "/message").to_string());
        let bad = pj.iter().find(|p| !p["reason"].is_null());
        let fresh = refused.is_none() && (pj.len() as u64) < want || age(str_at(w, "/metadata/creationTimestamp")) < 60 || pj.iter().any(|p| age(str_at(p, "/created")) < 60);
        let state = if want == 0 || kind == "Pod" && str_at(w, "/status/phase") == "Succeeded" { "off" }
            else if have < want && bad.is_none() && fresh { "starting" }
            else if have == 0 { "down" }
            else if have < want || bad.is_some() { "warn" }
            else { "ok" };
        let svcs: Vec<&Value> = all(raw, "services").filter(|s| self::ns(s) == ns && fits(&s["spec"]["selector"], labels)).collect();
        served.extend(svcs.iter().map(|s| (ns.to_string(), name(s).to_string())));
        let sj: Vec<Value> = svcs.iter().map(|s| service_json(s)).collect();
        let dj: Vec<Value> = doors.iter().filter(|d| d.ns == ns).filter_map(|d| {
            let svc = svcs.iter().find(|s| name(s) == d.service)?;
            let right = d.port.is_null() || arr(svc, "/spec/ports").any(|p| p["port"] == d.port || p["name"] == d.port);
            Some(door_json(d, if right { "" } else { "port" }))
        }).collect();
        for s in &sj {
            for p in arr(s, "/ports") {
                let Some((_, what)) = PRIVATE.iter().find(|(n, _)| p["port"] == *n || p["target"] == *n) else { continue };
                for ip in arr(s, "/public") { alerts.push(json!({ "code": "public-database", "level": "down", "ns": ns, "app": name_, "kind": kind, "service": s["name"], "what": what, "ip": ip, "port": p["port"] })) }
            }
        }
        let claims: BTreeSet<&str> = mine.iter().flat_map(|p| arr(p, "/spec/volumes")).chain(arr(spec, "/volumes")).map(|v| str_at(v, "/persistentVolumeClaim/claimName")).filter(|c| !c.is_empty()).collect();
        let disks: Vec<Value> = claims.iter().map(|c| {
            all(raw, "pvcs").find(|p| self::ns(p) == ns && name(p) == *c).map(|p| disk_json(p, usage)).unwrap_or_else(|| json!({ "name": c, "status": "Missing" }))
        }).collect();
        if state == "down" || state == "warn" {
            alerts.push(json!({ "code": "app", "level": state, "ns": ns, "app": name_, "kind": kind, "reason": bad.map(|b| b["reason"].clone()).or(refused.as_ref().map(|_| "ReplicaFailure".into())), "message": bad.map(|b| b["message"].clone()).or(refused.map(Into::into)), "ready": have, "want": want }))
        }
        for d in &disks {
            if let Some(p) = percent(&d["used"], &d["size"], 85.0) { alerts.push(json!({ "code": "disk", "level": if p > 95.0 { "down" } else { "warn" }, "ns": ns, "app": name_, "kind": kind, "disk": d["name"], "percent": p })) }
        }
        let scaler = all(raw, "hpas").find(|h| self::ns(h) == ns && str_at(h, "/spec/scaleTargetRef/kind") == kind && str_at(h, "/spec/scaleTargetRef/name") == name_).map(|h| json!({ "min": h["spec"]["minReplicas"], "max": h["spec"]["maxReplicas"] }));
        let sum = |k: &str| { let v: Vec<f64> = pj.iter().filter_map(|p| p[k].as_f64()).collect(); if v.is_empty() { Value::Null } else { json!(v.iter().sum::<f64>()) } };
        lines.push(json!({
            "id": format!("{ns}/{kind}/{name_}"), "ns": ns, "kind": kind, "name": name_, "system": SYSTEM.contains(&ns), "state": state, "ready": have, "want": want,
            "created": w["metadata"]["creationTimestamp"], "images": arr(spec, "/containers").map(|c| c["image"].clone()).collect::<Vec<_>>(),
            "cpu": sum("cpu"), "mem": sum("mem"), "pods": pj, "services": sj, "doors": dj, "disks": disks, "config": config_of(spec), "scaler": scaler,
        }));
    }

    // Addresses that lead nowhere: the service is missing, or has no app behind it.
    for d in doors.iter().filter(|d| !served.contains(&(d.ns.clone(), d.service.clone()))) {
        let svc = all(raw, "services").find(|s| ns(s) == d.ns && name(s) == d.service);
        if svc.is_some_and(|s| s["spec"]["selector"].is_null()) { continue } // points outside the cluster on purpose
        let broken = if svc.is_some() { "pods" } else { "service" };
        alerts.push(json!({ "code": "dead-address", "level": "down", "ns": d.ns, "host": d.host, "name": d.name, "via": d.via, "service": d.service, "broken": broken }));
        lines.push(json!({
            "id": format!("{}/{}/{}{}", d.ns, d.via, d.name, d.path), "ns": d.ns, "kind": d.via, "name": d.name, "system": false, "state": "dead", "ready": 0, "want": 0, "images": [], "pods": [],
            "services": svc.map(|s| vec![service_json(s)]).unwrap_or_default(), "doors": [door_json(d, broken)], "disks": [], "config": [], "missing": d.service,
        }));
    }

    let idle: BTreeSet<&str> = doors.iter().filter(|d| d.idle).map(|d| d.host.as_str()).collect();
    if !idle.is_empty() { alerts.push(json!({ "code": "no-controller", "level": "warn", "count": idle.len() })) }

    let asked = asked(raw);
    let nodes: Vec<Value> = all(raw, "nodes").map(|n| node_json(n, raw, &asked, usage, &mut alerts)).collect();
    let provider = all(raw, "nodes").find_map(|n| str_at(n, "/spec/providerID").split_once("://")).map(|p| match p.0 { "gce" => "gcp", "hcloud" => "hetzner", "kind" => "docker", p => p }.to_string());

    let mut jobs: Vec<Value> = all(raw, "cronjobs").map(|c| {
        let mut runs: Vec<Value> = all(raw, "jobs").filter(|j| ns(j) == ns(c) && owner(j) == ("CronJob", name(c))).map(|j| run_json(j, &pods)).collect();
        runs.sort_by(|a, b| str_at(b, "/started").cmp(str_at(a, "/started")));
        json!({ "ns": ns(c), "name": name(c), "kind": "CronJob", "system": SYSTEM.contains(&ns(c)), "schedule": c["spec"]["schedule"], "zone": c["spec"]["timeZone"], "paused": c["spec"]["suspend"] == true, "last": c["status"]["lastScheduleTime"], "runs": runs })
    }).collect();
    jobs.extend(all(raw, "jobs").filter(|j| owner(j).0 != "CronJob").map(|j| json!({ "ns": ns(j), "name": name(j), "kind": "Job", "system": SYSTEM.contains(&ns(j)), "runs": [run_json(j, &pods)] })));
    for j in jobs.iter().filter(|j| str_at(j, "/runs/0/state") == "failed") { alerts.push(json!({ "code": "job", "level": "warn", "ns": j["ns"], "name": j["name"], "kind": j["kind"] })) }

    let mut events: Vec<Value> = all(raw, "events").map(event_json).collect();
    events.sort_by(|a, b| str_at(b, "/at").cmp(str_at(a, "/at")));
    events.truncate(80);

    let rank = |l: &Value| match str_at(l, "/state") { "dead" | "down" => 0, "warn" => 1, "starting" => 2, "off" => 4, _ => 3 };
    lines.sort_by_cached_key(|l| (l["system"] == true, rank(l), arr(l, "/doors").count() == 0, str_at(l, "/ns").to_string(), str_at(l, "/name").to_string()));
    alerts.sort_by_key(|a| a["level"] != "down");
    let used: BTreeSet<String> = lines.iter().flat_map(|l| arr(l, "/disks").map(|d| format!("{}/{}", str_at(l, "/ns"), str_at(d, "/name")))).collect();
    let disks: Vec<Value> = all(raw, "pvcs").map(|p| {
        let mut d = disk_json(p, usage);
        d["ns"] = ns(p).into();
        d["inUse"] = used.contains(&format!("{}/{}", ns(p), name(p))).into();
        d
    }).collect();
    json!({ "provider": provider, "nodes": nodes, "lines": lines, "jobs": jobs, "events": events, "alerts": alerts, "disks": disks, "namespaces": all(raw, "namespaces").map(name).collect::<Vec<_>>(), "metrics": raw.contains_key("podmetrics") })
}

/// How full something is, when it is fuller than `from` percent.
fn percent(used: &Value, size: &Value, from: f64) -> Option<f64> {
    let (u, s) = (used.as_f64()?, size.as_f64()?);
    (s > 0.0 && u / s * 100.0 > from).then(|| (u / s * 100.0).round())
}

pub fn event_json(e: &Value) -> Value {
    let at = [&e["lastTimestamp"], &e["eventTime"], &e["metadata"]["creationTimestamp"]].into_iter().find(|t| t.is_string());
    json!({ "ns": ns(e), "type": e["type"], "kind": e["involvedObject"]["kind"], "name": e["involvedObject"]["name"], "reason": e["reason"], "message": e["message"], "count": e["count"], "at": at })
}

/// What every pod and machine uses right now, as ("shop/web-1" or "/machine", cores, bytes).
pub async fn usage(c: &Arc<Cluster>) -> Vec<(String, f64, f64)> {
    let m = cached(c, "metrics", 20, metrics(c)).await.unwrap_or_default();
    let sum = |m: &Value, k: &str| arr(m, "/containers").map(|c| quantity(str_at(c, &format!("/usage/{k}")))).sum::<f64>();
    arr(&m, "/podmetrics").map(|m| (format!("{}/{}", ns(m), name(m)), sum(m, "cpu"), sum(m, "memory")))
        .chain(arr(&m, "/nodemetrics").map(|m| (format!("/{}", name(m)), quantity(str_at(m, "/usage/cpu")), quantity(str_at(m, "/usage/memory"))))).collect()
}

/// What the pods of every machine have asked for, as (pods, cores, bytes). The scheduler looks at this and not at the use.
fn asked(raw: &Raw) -> HashMap<&str, (u64, f64, f64)> {
    let mut out: HashMap<&str, (u64, f64, f64)> = HashMap::new();
    for p in all(raw, "pods").filter(|p| !["Succeeded", "Failed"].contains(&str_at(p, "/status/phase"))) {
        let sum = |k: &str| arr(p, "/spec/containers").map(|c| quantity(str_at(c, &format!("/resources/requests/{k}")))).sum::<f64>();
        let e = out.entry(str_at(p, "/spec/nodeName")).or_default();
        *e = (e.0 + 1, e.1 + sum("cpu"), e.2 + sum("memory"));
    }
    out
}

fn node_json(n: &Value, raw: &Raw, asked: &HashMap<&str, (u64, f64, f64)>, usage: &Value, alerts: &mut Vec<Value>) -> Value {
    let id = name(n);
    let load = all(raw, "nodemetrics").find(|m| name(m) == id);
    let on = |t: &str| arr(n, "/status/conditions").any(|c| c["type"] == t && c["status"] == "True");
    let label = |k: &str| n["metadata"]["labels"][k].clone();
    let (mem, total) = (load.map(|m| quantity(str_at(m, "/usage/memory"))), quantity(str_at(n, "/status/capacity/memory")));
    let disk = &usage["nodes"][id];
    let pool = ["eks.amazonaws.com/nodegroup", "karpenter.sh/nodepool", "cloud.google.com/gke-nodepool", "kubernetes.azure.com/agentpool", "pool"].into_iter().map(label).find(|l| !l.is_null());
    let have = asked.get(id).copied().unwrap_or_default();
    if !on("Ready") { alerts.push(json!({ "code": "node-down", "level": "down", "node": id })) }
    for p in ["MemoryPressure", "DiskPressure", "PIDPressure"] { if on(p) { alerts.push(json!({ "code": "node-pressure", "level": "warn", "node": id, "what": p })) } }
    if let Some(p) = percent(&disk["used"], &disk["size"], 85.0) { alerts.push(json!({ "code": "node-disk", "level": "warn", "node": id, "percent": p })) }
    if let Some(p) = percent(&json!(mem), &json!(total), 90.0) { alerts.push(json!({ "code": "node-memory", "level": "warn", "node": id, "percent": p })) }
    let address = arr(n, "/status/addresses").find(|a| a["type"] == "ExternalIP").or(arr(n, "/status/addresses").next()).map(|a| a["address"].clone());
    json!({
        "name": id, "ready": on("Ready"), "cordoned": n["spec"]["unschedulable"] == true, "control": !label("node-role.kubernetes.io/control-plane").is_null(),
        "os": n["status"]["nodeInfo"]["osImage"], "kubelet": n["status"]["nodeInfo"]["kubeletVersion"], "machine": label("node.kubernetes.io/instance-type"), "zone": label("topology.kubernetes.io/zone"), "ip": address,
        "cpu": load.map(|m| quantity(str_at(m, "/usage/cpu"))), "cpuTotal": quantity(str_at(n, "/status/capacity/cpu")), "mem": mem, "memTotal": total, "disk": disk,
        "cpuAsked": have.1, "memAsked": have.2, "cpuFree": quantity(str_at(n, "/status/allocatable/cpu")), "memFree": quantity(str_at(n, "/status/allocatable/memory")),
        "pool": pool,
        "pods": have.0, "podsMax": quantity(str_at(n, "/status/capacity/pods")),
        "created": n["metadata"]["creationTimestamp"],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw<const N: usize>(l: [(&'static str, Value); N]) -> Raw { l.into_iter().map(|(k, v)| (k, crate::k8s::items(&v).cloned().map(Arc::new).collect())).collect() }

    fn cluster() -> Raw {
        let web = json!({ "name": "web", "namespace": "shop", "creationTimestamp": "2026-01-01T00:00:00Z" });
        let owned = |name: &str, kind: &str, by: &str| json!({ "name": name, "namespace": "shop", "creationTimestamp": "2026-01-01T00:00:00Z", "ownerReferences": [{ "controller": true, "kind": kind, "name": by }] });
        let rule = |host: &str, service: &str, port: u16| json!({ "host": host, "http": { "paths": [{ "path": "/", "backend": { "service": { "name": service, "port": { "number": port } } } }] } });
        let template = json!({ "metadata": { "labels": { "app": "web" } }, "spec": { "containers": [{ "image": "postgres:17", "envFrom": [{ "secretRef": { "name": "db" } }] }], "volumes": [{ "persistentVolumeClaim": { "claimName": "data" } }] } });
        let crash = json!({ "restartCount": 7, "state": { "waiting": { "reason": "CrashLoopBackOff" } }, "lastState": { "terminated": { "reason": "OOMKilled" } } });
        raw([
            ("deployments", json!({ "items": [{ "metadata": web, "spec": { "replicas": 2, "template": template }, "status": { "readyReplicas": 1 } }] })),
            ("replicasets", json!({ "items": [{ "metadata": owned("web-1", "Deployment", "web") }] })),
            ("pods", json!({ "items": [{ "metadata": owned("web-1-a", "ReplicaSet", "web-1"), "spec": { "containers": [{ "name": "c" }] }, "status": { "phase": "Running", "containerStatuses": [crash] } }] })),
            ("services", json!({ "items": [{ "metadata": web, "spec": { "type": "LoadBalancer", "selector": { "app": "web" }, "ports": [{ "port": 5432 }] }, "status": { "loadBalancer": { "ingress": [{ "ip": "203.0.113.9" }] } } }] })),
            ("ingresses", json!({ "items": [{ "metadata": web, "spec": { "tls": [{ "hosts": ["*.shop.test"] }], "rules": [rule("a.shop.test", "web", 5432), rule("b.shop.test", "web", 99), rule("old.test", "gone", 80)] } }] })),
            ("pvcs", json!({ "items": [{ "metadata": { "name": "data", "namespace": "shop" }, "spec": {}, "status": { "phase": "Bound", "capacity": { "storage": "1Gi" } } }] })),
        ])
    }
    fn mapped() -> Value { shape(&cluster(), &json!({ "volumes": { "shop/data": { "used": 900, "size": 1000 } } })) }

    #[test]
    fn a_line_runs_from_address_to_disk() {
        let m = mapped();
        let l = arr(&m, "/lines").find(|l| l["kind"] == "Deployment").unwrap();
        assert_eq!((str_at(l, "/state"), str_at(l, "/pods/0/reason")), ("warn", "OOMKilled"));
        assert_eq!((str_at(l, "/doors/0/host"), &l["doors"][0]["tls"], str_at(l, "/doors/0/broken")), ("a.shop.test", &json!(true), ""));
        assert_eq!(str_at(l, "/doors/1/broken"), "port");
        assert_eq!((str_at(l, "/services/0/name"), &l["disks"][0]["used"], str_at(l, "/config/0/name")), ("web", &json!(900), "db"));
    }

    #[test]
    fn one_more_copy_is_no_problem() {
        let pod = json!({ "metadata": owned_pod("web-1-a"), "spec": { "containers": [{ "name": "c" }] }, "status": { "phase": "Running", "conditions": [{ "type": "Ready", "status": "True" }] } });
        let one = |status: Value| raw([
            ("deployments", json!({ "items": [{ "metadata": { "name": "web", "namespace": "shop", "creationTimestamp": "2026-01-01T00:00:00Z" }, "spec": { "replicas": 2, "template": {} }, "status": status }] })),
            ("pods", json!({ "items": [pod.clone()] })), ("classes", json!({ "items": [] })),
            ("ingresses", json!({ "items": [{ "metadata": { "name": "i", "namespace": "shop" }, "spec": { "rules": [{ "host": "a.test" }], "defaultBackend": { "service": { "name": "x" } } } }] })),
        ]);
        let m = shape(&one(json!({ "readyReplicas": 1 })), &Value::Null);
        assert_eq!(m["lines"].as_array().unwrap().iter().find(|l| l["name"] == "web").unwrap()["state"], "starting");
        assert!(arr(&m, "/alerts").any(|a| a["code"] == "no-controller"));
        let m = shape(&one(json!({ "readyReplicas": 1, "conditions": [{ "type": "ReplicaFailure", "status": "True", "message": "over quota" }] })), &Value::Null);
        assert!(arr(&m, "/alerts").any(|a| a["reason"] == "ReplicaFailure" && a["message"] == "over quota"));
    }
    fn owned_pod(name: &str) -> Value { json!({ "name": name, "namespace": "shop", "creationTimestamp": "2026-01-01T00:00:00Z", "ownerReferences": [{ "controller": true, "kind": "Deployment", "name": "web" }] }) }

    #[test]
    fn a_pod_that_ends_without_an_error_is_not_running() {
        let pod = |policy: &str, state: Value| json!({ "spec": { "restartPolicy": policy }, "status": { "phase": "Running", "containerStatuses": [{ "state": state, "lastState": { "terminated": { "reason": "Completed", "exitCode": 0 } } }] } });
        let why = |p: &Value| trouble(p).map(|t| t.0).unwrap_or_default();
        assert_eq!(why(&pod("Always", json!({ "terminated": { "reason": "Completed", "exitCode": 0 } }))), "Completed");
        let mut init = pod("Always", json!({ "running": {} }));
        init["status"]["initContainerStatuses"] = json!([{ "state": { "terminated": { "reason": "Completed", "exitCode": 0 } } }]);
        init["status"]["containerStatuses"][0]["name"] = "web".into();
        init["metadata"]["creationTimestamp"] = "2026-01-01T00:00:00Z".into();
        assert_eq!(trouble(&init), Some(("NotReady".into(), "web".into())), "what prepares the pod may end");
        assert_eq!(why(&pod("Always", json!({ "waiting": { "reason": "CrashLoopBackOff" } }))), "Completed");
        assert_ne!(why(&pod("Never", json!({ "terminated": { "reason": "Completed", "exitCode": 0 } }))), "Completed");
    }

    #[test]
    fn it_reports_what_is_wrong() {
        let m = mapped();
        let codes: Vec<&str> = arr(&m, "/alerts").map(|a| str_at(a, "/code")).collect();
        for c in ["public-database", "dead-address", "app", "disk"] { assert!(codes.contains(&c), "{c} is missing from {codes:?}") }
        assert_eq!(arr(&m, "/lines").find(|l| l["state"] == "dead").unwrap()["missing"], "gone");
    }
}
