//! One object close up, and making, changing and removing objects of every kind.
use crate::{
    act::{Ref, hide, tidy},
    cluster::Cluster,
    k8s::{arr, get, safe, send, str_at},
    map::event_json,
};
use anyhow::{Result, anyhow, bail};
use kube::Client;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap},
    sync::Arc,
};

/// The object itself, for pages that show more than its text. Values of a Secret stay here.
pub async fn object(c: &Arc<Cluster>, r: &Ref) -> Result<Value> {
    let mut o = get(&c.client()?, &r.path()?).await?;
    tidy(&mut o);
    if r.secret() { hide(&mut o) }
    Ok(o)
}

/// What Kubernetes said about some objects of one namespace, newest first.
pub async fn events(c: &Arc<Cluster>, ns: &str, names: &str) -> Result<Value> {
    let names: BTreeSet<&str> = names.split(',').filter(|n| !n.is_empty()).collect();
    let mut p = if ns.is_empty() { "/api/v1/events?limit=1000".to_string() } else { format!("/api/v1/namespaces/{}/events?limit=1000", safe(ns)?) };
    if names.len() == 1 { p += &format!("&fieldSelector=involvedObject.name%3D{}", safe(names.first().unwrap())?) }
    let l = get(&c.client()?, &p).await?;
    let mut out: Vec<Value> = arr(&l, "/items").filter(|e| names.contains(str_at(e, "/involvedObject/name"))).map(event_json).collect();
    out.sort_by(|a, b| str_at(b, "/at").cmp(str_at(a, "/at")));
    out.truncate(100);
    Ok(out.into())
}

pub async fn delete(c: &Arc<Cluster>, r: &Ref) -> Result<Value> {
    let cl = c.writer()?;
    // Without a name this would be the whole list.
    if r.name.is_empty() { bail!("Which one?") }
    send(&cl, "DELETE", &format!("{}?propagationPolicy=Background", r.path()?), "", None).await?;
    c.forget();
    Ok(json!({ "ok": true }))
}

/// Sets one key of a ConfigMap or Secret, or removes it.
pub async fn set_key(c: &Arc<Cluster>, kind: &str, ns: &str, name: &str, key: &str, value: Option<&str>) -> Result<Value> {
    let cl = c.writer()?;
    if key.is_empty() || key.len() > 253 || !key.chars().all(|c| c.is_ascii_alphanumeric() || "-._".contains(c)) { bail!("A key has only letters, digits, dots, dashes and underscores.") }
    let (plural, part) = match (kind, value) { ("ConfigMap", _) => ("configmaps", "data"), ("Secret", Some(_)) => ("secrets", "stringData"), ("Secret", None) => ("secrets", "data"), _ => bail!("{kind} has no keys.") };
    let path = format!("/api/v1/namespaces/{}/{plural}/{}", safe(ns)?, safe(name)?);
    send(&cl, "PATCH", &path, "application/merge-patch+json", Some(&json!({ part: { key: value } }))).await?;
    Ok(json!({ "ok": true }))
}

/// Puts a machine out of use or back. "drain" also moves its apps away, with the same exceptions kubectl makes.
pub async fn node(c: &Arc<Cluster>, name: &str, verb: &str) -> Result<Value> {
    let cl = c.writer()?;
    let path = format!("/api/v1/nodes/{}", safe(name)?);
    let close = match verb { "cordon" | "drain" => json!(true), "uncordon" => Value::Null, v => bail!("\"{v}\" is not something a machine can do.") };
    let mut go = vec![];
    if verb == "drain" {
        let l = get(&cl, &format!("/api/v1/pods?fieldSelector=spec.nodeName%3D{name}")).await?;
        let owner = |p: &Value| arr(p, "/metadata/ownerReferences").find(|o| o["controller"] == true).map(|o| str_at(o, "/kind").to_string());
        for p in arr(&l, "/items") {
            let done = ["Succeeded", "Failed"].contains(&str_at(p, "/status/phase"));
            let fixed = !p["metadata"]["annotations"]["kubernetes.io/config.mirror"].is_null();
            match owner(p).as_deref() {
                Some("DaemonSet") => {}
                _ if fixed => {}
                None if !done => bail!("The pod {} in {} stands alone, so nothing would start it again elsewhere. Remove it first if it may go.", str_at(p, "/metadata/name"), str_at(p, "/metadata/namespace")),
                _ => go.push((str_at(p, "/metadata/namespace").to_string(), str_at(p, "/metadata/name").to_string())),
            }
        }
    }
    send(&cl, "PATCH", &path, "application/merge-patch+json", Some(&json!({ "spec": { "unschedulable": close } }))).await?;
    let (mut moved, mut held) = (0, vec![]);
    for (ns, pod) in go {
        let e = json!({ "apiVersion": "policy/v1", "kind": "Eviction", "metadata": { "name": pod, "namespace": ns } });
        match send(&cl, "POST", &format!("/api/v1/namespaces/{ns}/pods/{pod}/eviction"), "application/json", Some(&e)).await { Ok(_) => moved += 1, Err(e) => held.push(format!("{ns}/{pod}: {e}")) }
    }
    c.forget();
    Ok(json!({ "ok": true, "moved": moved, "held": held }))
}

/// Puts a container with a shell and the usual tools next to a container that has none, like "kubectl debug". It sees the same processes.
pub async fn debug(c: &Arc<Cluster>, ns: &str, pod: &str, beside: &str) -> Result<Value> {
    let cl = c.writer()?;
    let path = format!("/api/v1/namespaces/{}/pods/{}", safe(ns)?, safe(pod)?);
    let have = |p: &Value| arr(p, "/status/ephemeralContainerStatuses").filter(|s| s.pointer("/state/running").is_some()).map(|s| str_at(s, "/name").to_string()).find(|n| n.starts_with("yard-debug"));
    let p = get(&cl, &path).await?;
    if let Some(n) = have(&p) { return Ok(json!({ "container": n })) }
    let name = format!("yard-debug-{}", arr(&p, "/spec/ephemeralContainers").count() + 1);
    let b = json!({ "spec": { "ephemeralContainers": [{ "name": name, "image": "busybox:1.37", "command": ["sleep", "14400"], "targetContainerName": safe(beside)? }] } });
    send(&cl, "PATCH", &format!("{path}/ephemeralcontainers"), "application/strategic-merge-patch+json", Some(&b)).await?;
    for _ in 0..40 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        let p = get(&cl, &path).await?;
        if have(&p).is_some() { return Ok(json!({ "container": name })) }
        if let Some(w) = arr(&p, "/status/ephemeralContainerStatuses").find(|s| s["name"] == name).map(|s| str_at(s, "/state/waiting/reason")).filter(|w| w.contains("Err") || w.contains("BackOff")) { bail!("The helper did not start: {w}") }
    }
    bail!("The helper did not start within 20 seconds.")
}

#[derive(Deserialize)]
pub struct Text {
    yaml: String,
    /// Where objects go that name no namespace.
    #[serde(default)] ns: String,
    /// Only asks the cluster what would happen.
    #[serde(default)] dry: bool,
}

/// Every object of a YAML text: several documents, and lists, as "kubectl apply -f" takes them.
fn documents(text: &str) -> Result<Vec<Value>> {
    let mut out = vec![];
    for d in serde_yaml_ng::Deserializer::from_str(text) {
        let v = Value::deserialize(d).map_err(|e| anyhow!("This is not valid YAML: {e}"))?;
        if v.is_null() { continue }
        match (v["items"].as_array(), str_at(&v, "/kind").ends_with("List")) { (Some(l), true) => out.extend(l.iter().cloned()), _ => out.push(v) }
    }
    for v in &mut out {
        for p in ["/apiVersion", "/kind", "/metadata/name"] { if str_at(v, p).is_empty() { bail!("An object has no {}.", p[1..].replace('/', ".")) } }
        if v["kind"] == "Secret" && ["data", "stringData"].iter().any(|k| v[k].as_object().is_some_and(|d| d.values().any(|x| x == "(hidden)"))) { bail!("The values of the Secret {} are hidden in this text. Write real values, or change single keys on its page.", str_at(v, "/metadata/name")) }
        tidy(v);
        for k in ["resourceVersion", "uid", "creationTimestamp", "generation", "selfLink"] { v["metadata"].as_object_mut().map(|m| m.remove(k)); }
        v.as_object_mut().map(|o| o.remove("status"));
    }
    if out.is_empty() { bail!("There is no object in this text.") }
    Ok(out)
}

/// Finds the address of a kind: its plural name, and whether it lives in a namespace.
async fn place(cl: &Client, seen: &mut HashMap<String, Value>, api: &str, kind: &str) -> Result<(String, bool)> {
    for part in api.split('/') { safe(part)?; }
    let root = if api.contains('/') { format!("/apis/{api}") } else { format!("/api/{api}") };
    if !seen.contains_key(api) { seen.insert(api.into(), get(cl, &root).await.unwrap_or_default()); }
    let r = arr(&seen[api], "/resources").find(|r| r["kind"] == kind && !str_at(r, "/name").contains('/')).ok_or_else(|| anyhow!("The cluster does not know the kind {kind} in {api}."))?;
    Ok((format!("{root}|{}", str_at(r, "/name")), r["namespaced"] == true))
}

/// Creates or changes everything in the text. The answer says for each object what happened, with its text before and after.
pub async fn apply(c: &Arc<Cluster>, t: &Text) -> Result<Value> {
    let cl = if t.dry { c.client()? } else { c.writer()? };
    let all = documents(&t.yaml)?;
    let fresh: Vec<&str> = all.iter().filter(|o| ["Namespace", "CustomResourceDefinition"].contains(&str_at(o, "/kind"))).map(|o| str_at(o, "/metadata/name")).collect();
    let (mut seen, mut out) = (HashMap::new(), vec![]);
    for o in &all {
        let (kind, name) = (str_at(o, "/kind"), str_at(o, "/metadata/name"));
        let mut ns = str_at(o, "/metadata/namespace").to_string();
        let done = async {
            let (p, inside) = place(&cl, &mut seen, str_at(o, "/apiVersion"), kind).await?;
            if !inside { ns.clear() } else if ns.is_empty() { ns = if t.ns.is_empty() { "default".into() } else { t.ns.clone() } }
            let (root, plural) = p.split_once('|').unwrap();
            let path = if inside { format!("{root}/namespaces/{}/{plural}/{}", safe(&ns)?, safe(name)?) } else { format!("{root}/{plural}/{}", safe(name)?) };
            let before = get(&cl, &path).await.ok();
            let after = send(&cl, "PATCH", &format!("{path}?fieldManager=yard&force=true{}", if t.dry { "&dryRun=All" } else { "" }), "application/apply-patch+yaml", Some(o)).await?;
            let text = |v: &Value| {
                let mut v = v.clone();
                tidy(&mut v);
                if kind == "Secret" { hide(&mut v) }
                for k in ["resourceVersion", "generation", "uid", "creationTimestamp"] { v["metadata"].as_object_mut().map(|m| m.remove(k)); }
                v.as_object_mut().map(|o| o.remove("status"));
                serde_yaml_ng::to_string(&v).unwrap_or_default()
            };
            let same = before.as_ref().is_some_and(|b| b["data"] == after["data"] && text(b) == text(&after));
            anyhow::Ok(json!({ "what": if before.is_none() { "new" } else if same { "same" } else { "change" }, "from": before.as_ref().map(text).unwrap_or_default(), "to": text(&after) }))
        }.await;
        let mut row = match done {
            Ok(v) => v,
            // Its namespace or its kind comes with the same text, so the cluster cannot judge it yet.
            Err(_) if t.dry && (fresh.contains(&ns.as_str()) || fresh.iter().any(|f| f.split_once('.').is_some_and(|(_, g)| str_at(o, "/apiVersion").starts_with(g)))) => json!({ "what": "later" }),
            Err(e) => json!({ "what": "error", "error": e.to_string() }),
        };
        row["kind"] = kind.into();
        row["ns"] = ns.into();
        row["name"] = name.into();
        let stop = !t.dry && row["what"] == "error";
        out.push(row);
        if stop { break }
    }
    if !t.dry { c.forget() }
    Ok(json!({ "objects": out, "total": all.len() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_may_hold_many_objects() {
        let all = documents("---\napiVersion: v1\nkind: Namespace\nmetadata: {name: a, uid: x}\nstatus: {}\n---\n# nothing\n---\napiVersion: v1\nkind: List\nitems:\n- {apiVersion: v1, kind: ConfigMap, metadata: {name: b}}\n- {apiVersion: v1, kind: ConfigMap, metadata: {name: c}}\n").unwrap();
        assert_eq!(all.iter().map(|o| str_at(o, "/metadata/name")).collect::<Vec<_>>(), ["a", "b", "c"]);
        assert!(all[0]["status"].is_null() && all[0]["metadata"]["uid"].is_null());
    }

    #[test]
    fn bad_texts_are_refused() {
        for bad in ["", "a: [", "kind: Pod\nmetadata: {name: x}", "apiVersion: v1\nkind: Pod", "apiVersion: v1\nkind: Secret\nmetadata: {name: x}\ndata: {p: (hidden)}"] { assert!(documents(bad).is_err(), "{bad}") }
    }
}
