//! Looking at single objects, and changing them.
use crate::{
    cluster::Cluster,
    k8s::{arr, get, items, safe, send, str_at},
    map::cached,
    store,
};
use anyhow::{Result, anyhow, bail};
use base64::{Engine, prelude::BASE64_STANDARD};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{cmp::Reverse, collections::BTreeMap, io::Read, sync::Arc};

/// An object or a list of them: the API it lives in and its plural name.
#[derive(Deserialize, Clone)]
pub struct Ref {
    #[serde(default)] pub group: String,
    pub version: String,
    pub plural: String,
    #[serde(default)] pub ns: String,
    #[serde(default)] pub name: String,
}
impl Ref {
    pub fn path(&self) -> Result<String> {
        let mut p = if self.group.is_empty() { format!("/api/{}", safe(&self.version)?) } else { format!("/apis/{}/{}", safe(&self.group)?, safe(&self.version)?) };
        if !self.ns.is_empty() { p += &format!("/namespaces/{}", safe(&self.ns)?) }
        p += &format!("/{}", safe(&self.plural)?);
        if !self.name.is_empty() { p += &format!("/{}", safe(&self.name)?) }
        Ok(p)
    }
    pub fn secret(&self) -> bool { self.group.is_empty() && self.plural == "secrets" }
}

/// Every kind the cluster knows, its own ones (CRDs) included.
pub async fn kinds(c: &Arc<Cluster>) -> Result<Value> {
    let cl = c.client()?;
    cached(c, "kinds", 300, async move {
        let groups = get(&cl, "/apis").await?;
        let mut apis = vec![(String::new(), "v1".to_string())];
        apis.extend(arr(&groups, "/groups").map(|g| (str_at(g, "/name").to_string(), str_at(g, "/preferredVersion/version").to_string())));
        let lists = futures::future::join_all(apis.into_iter().map(|(g, v)| {
            let cl = cl.clone();
            async move {
                let p = if g.is_empty() { format!("/api/{v}") } else { format!("/apis/{g}/{v}") };
                let l = get(&cl, &p).await.unwrap_or_default();
                (g, v, l)
            }
        })).await;
        let mut out = vec![];
        for (g, v, l) in &lists {
            for r in arr(l, "/resources").filter(|r| !str_at(r, "/name").contains('/') && arr(r, "/verbs").any(|v| v == "list")) {
                out.push(json!({ "group": g, "version": v, "plural": r["name"], "kind": r["kind"], "namespaced": r["namespaced"] }))
            }
        }
        Ok(out.into())
    }).await
}

/// How many objects of every kind there are. Asks for one of each and lets the cluster say how many more it has; only names travel, never values.
pub async fn counts(c: &Arc<Cluster>) -> Result<Value> {
    use futures::StreamExt;
    let (cl, all, spaces) = (c.client()?, kinds(c).await?, c.spaces());
    cached(c, "counts", 20, async move {
        let asks: Vec<(String, String)> = all.as_array().into_iter().flatten().map(|k| {
            let (g, v, p) = (str_at(k, "/group"), str_at(k, "/version"), str_at(k, "/plural"));
            if g.is_empty() { (p.into(), format!("/api/{v}/{p}")) } else { (format!("{p}.{g}"), format!("/apis/{g}/{v}/{p}")) }
        }).collect();
        let got: Vec<(String, Option<u64>)> = futures::stream::iter(asks).map(|(id, path)| {
            let (cl, spaces) = (cl.clone(), &spaces);
            async move {
                let one = async |path: String| {
                    let req = http::Request::get(path + "?limit=1").header("accept", "application/json;as=PartialObjectMetadataList;v=v1;g=meta.k8s.io").body(vec![]).ok()?;
                    cl.request::<Value>(req).await.ok().map(|l| arr(&l, "/items").count() as u64 + l["metadata"]["remainingItemCount"].as_u64().unwrap_or(0))
                };
                let mut n = one(path.clone()).await;
                if n.is_none() && let Some((api, plural)) = path.rsplit_once('/') {
                    for s in spaces { if let Some(m) = one(format!("{api}/namespaces/{s}/{plural}")).await { n = Some(n.unwrap_or(0) + m) } }
                }
                (id, n)
            }
        }).buffer_unordered(12).collect().await;
        Ok(Value::Object(got.into_iter().filter_map(|(k, n)| Some((k, n?.into()))).collect()))
    }).await
}

/// "3m20s", "2d4h" in seconds. What is no such time goes last.
fn span(s: &str) -> u64 {
    let (mut all, mut n) = (0, None);
    for c in s.chars() {
        let unit = match c { '0'..='9' => { n = Some(n.unwrap_or(0) * 10 + c as u64 - 48); continue } 's' => 1, 'm' => 60, 'h' => 3600, 'd' => 86400, 'y' => 31536000, _ => return u64::MAX };
        let Some(v) = n.take() else { return u64::MAX };
        all += v * unit;
    }
    if s.is_empty() || n.is_some() { u64::MAX } else { all }
}

/// The same table kubectl prints: the cluster itself says which columns a kind has.
pub async fn table(c: &Arc<Cluster>, r: &Ref) -> Result<Value> {
    // A very long list is asked for less often.
    let key = format!("table:{}", r.path()?);
    if let Some((t, v)) = c.cache.lock().unwrap().get(&key) && t.elapsed().as_secs() < arr(v, "/rows").count() as u64 / 100 { return Ok(v.clone()) }
    let (got, t) = store::read(c, r, "", "application/json;as=Table;v=v1;g=meta.k8s.io,application/json", 10_000).await?;
    let keep: Vec<usize> = arr(&t, "/columnDefinitions").enumerate().filter(|(_, c)| c["priority"].as_i64().unwrap_or(0) == 0).map(|(i, _)| i).collect();
    let mut rows: Vec<Value> = got.iter().map(|r| {
        let labels: Vec<String> = r["object"]["metadata"]["labels"].as_object().into_iter().flatten().map(|(k, v)| format!("{k}={}", v.as_str().unwrap_or(""))).collect();
        let cells: Vec<Value> = keep.iter().map(|i| r["cells"][i].clone()).collect();
        json!({ "ns": r["object"]["metadata"]["namespace"], "name": r["object"]["metadata"]["name"], "cells": cells, "labels": labels.join(" ") })
    }).collect();
    // Events come sorted by name, which helps nobody: the newest goes first.
    if r.plural == "events" { rows.sort_by_key(|r| span(r["cells"][0].as_str().unwrap_or(""))) }
    let columns: Vec<Value> = keep.iter().map(|i| t["columnDefinitions"][i]["name"].clone()).collect();
    let out = json!({ "columns": columns, "rows": rows, "more": t["left"] });
    c.cache.lock().unwrap().insert(key, (std::time::Instant::now(), out.clone()));
    Ok(out)
}

/// The object as YAML, without the bookkeeping of the server. The values of a Secret never leave this program here.
pub async fn yaml(c: &Arc<Cluster>, r: &Ref) -> Result<Value> {
    let mut o = get(&c.client()?, &r.path()?).await?;
    tidy(&mut o);
    if r.secret() { hide(&mut o) }
    Ok(json!({ "yaml": serde_yaml_ng::to_string(&o)?, "editable": !r.secret() }))
}
/// Takes out the bookkeeping nobody reads.
pub fn tidy(o: &mut Value) {
    let Some(m) = o["metadata"].as_object_mut() else { return };
    m.remove("managedFields");
    if let Some(a) = m.get_mut("annotations").and_then(Value::as_object_mut) {
        a.remove("kubectl.kubernetes.io/last-applied-configuration");
        if a.is_empty() { m.remove("annotations"); }
    }
}
pub fn hide(o: &mut Value) {
    for part in ["data", "stringData"] {
        if let Some(d) = o.get_mut(part).and_then(Value::as_object_mut) { for v in d.values_mut() { *v = "(hidden)".into() } }
    }
}

pub async fn apply(c: &Arc<Cluster>, r: &Ref, text: &str, dry: bool) -> Result<Value> {
    let cl = c.writer()?;
    if r.secret() { bail!("Secrets cannot be edited as text, because their values are hidden here.") }
    let o: Value = serde_yaml_ng::from_str(text).map_err(|e| anyhow!("This is not valid YAML: {e}"))?;
    if str_at(&o, "/metadata/name") != r.name || str_at(&o, "/metadata/namespace") != r.ns { bail!("The name and namespace of an object cannot be changed here.") }
    send(&cl, "PUT", &format!("{}{}", r.path()?, if dry { "?dryRun=All" } else { "" }), "application/json", Some(&o)).await?;
    c.forget();
    Ok(json!({ "ok": true }))
}

/// The keys of a ConfigMap or Secret. A ConfigMap comes with its values, a Secret only with their sizes.
pub async fn config(c: &Arc<Cluster>, kind: &str, ns: &str, name: &str) -> Result<Value> {
    let secret = kind == "Secret";
    let plural = if secret { "secrets" } else { "configmaps" };
    let o = get(&c.client()?, &format!("/api/v1/namespaces/{}/{plural}/{}", safe(ns)?, safe(name)?)).await?;
    let size = |v: &Value| BASE64_STANDARD.decode(v.as_str().unwrap_or("")).map(|b| b.len()).unwrap_or(0);
    let keys: Vec<Value> = o["data"].as_object().into_iter().flatten().map(|(k, v)| if secret { json!({ "key": k, "size": size(v) }) } else { json!({ "key": k, "value": v }) }).collect();
    Ok(json!({ "keys": keys }))
}

pub async fn reveal(c: &Arc<Cluster>, ns: &str, name: &str, key: &str) -> Result<Value> {
    let o = get(&c.client()?, &format!("/api/v1/namespaces/{}/secrets/{}", safe(ns)?, safe(name)?)).await?;
    let v = o["data"][key].as_str().ok_or_else(|| anyhow!("There is no key {key}."))?;
    Ok(json!({ "value": String::from_utf8(BASE64_STANDARD.decode(v)?).unwrap_or_else(|_| "(binary data)".into()) }))
}

/// Helm keeps every release as a Secret; the newest revision of each tells what is installed.
pub async fn helm(c: &Arc<Cluster>) -> Result<Value> {
    let all = Ref { group: String::new(), version: "v1".into(), plural: "secrets".into(), ns: String::new(), name: String::new() };
    let (l, _) = store::read(c, &all, "labelSelector=owner%3Dhelm&", "application/json", 5000).await?;
    let rev = |s: &Value| str_at(s, "/metadata/labels/version").parse::<u64>().unwrap_or(0);
    let mut newest: BTreeMap<(&str, &str), &Value> = BTreeMap::new();
    for s in &l {
        let k = (str_at(s, "/metadata/namespace"), str_at(s, "/metadata/labels/name"));
        if newest.get(&k).is_none_or(|b| rev(b) < rev(s)) { newest.insert(k, s); }
    }
    Ok(newest.iter().map(|((ns, name), s)| {
        let r = release(str_at(s, "/data/release")).unwrap_or_default();
        let m = &r["chart"]["metadata"];
        json!({ "ns": ns, "name": name, "revision": rev(s), "status": s["metadata"]["labels"]["status"], "chart": m["name"], "version": m["version"], "app": m["appVersion"], "updated": r["info"]["last_deployed"] })
    }).collect())
}
fn release(data: &str) -> Option<Value> {
    let zipped = BASE64_STANDARD.decode(BASE64_STANDARD.decode(data).ok()?).ok()?;
    let mut s = String::new();
    flate2::read::GzDecoder::new(&zipped[..]).take(64 << 20).read_to_string(&mut s).ok()?;
    serde_json::from_str(&s).ok()
}

/// The earlier versions of a deployment, newest first.
pub async fn history(c: &Arc<Cluster>, ns: &str, name: &str) -> Result<Value> {
    let l = get(&c.client()?, &format!("/apis/apps/v1/namespaces/{}/replicasets", safe(ns)?)).await?;
    Ok(revisions(&l, name).into_iter().map(|(n, r)| {
        let images: Vec<Value> = arr(r, "/spec/template/spec/containers").map(|c| c["image"].clone()).collect();
        let mut t = r["spec"]["template"].clone();
        if let Some(l) = t["metadata"]["labels"].as_object_mut() { l.remove("pod-template-hash"); }
        json!({ "revision": n, "created": r["metadata"]["creationTimestamp"], "running": r["status"]["replicas"], "ready": r["status"]["readyReplicas"], "images": images, "template": serde_yaml_ng::to_string(&t).unwrap_or_default() })
    }).collect())
}
fn revisions<'a>(l: &'a Value, deployment: &str) -> Vec<(u64, &'a Value)> {
    let number = |r: &Value| r["metadata"]["annotations"]["deployment.kubernetes.io/revision"].as_str().and_then(|s| s.parse().ok()).unwrap_or(0);
    let mine = |r: &&Value| arr(r, "/metadata/ownerReferences").any(|o| o["kind"] == "Deployment" && o["name"] == deployment);
    let mut v: Vec<(u64, &Value)> = items(l).filter(mine).map(|r| (number(r), r)).collect();
    v.sort_by_key(|(n, _)| Reverse(*n));
    v
}

#[derive(Deserialize)]
pub struct Act {
    verb: String,
    kind: String,
    ns: String,
    name: String,
    #[serde(default)] replicas: u32,
    #[serde(default)] revision: u64,
}

pub async fn act(c: &Arc<Cluster>, a: &Act) -> Result<Value> {
    const MERGE: &str = "application/merge-patch+json";
    let cl = c.writer()?;
    let (ns, name) = (safe(&a.ns)?, safe(&a.name)?);
    let base = match a.kind.as_str() { "Deployment" | "StatefulSet" | "DaemonSet" => "/apis/apps/v1", "CronJob" | "Job" => "/apis/batch/v1", "Pod" => "/api/v1", k => bail!("{k} cannot be changed with a button.") };
    let path = format!("{base}/namespaces/{ns}/{}s/{name}", a.kind.to_lowercase());
    let now = k8s_openapi::jiff::Timestamp::now();
    match (a.verb.as_str(), a.kind.as_str()) {
        ("restart", "Deployment" | "StatefulSet" | "DaemonSet") => {
            let b = json!({ "spec": { "template": { "metadata": { "annotations": { "kubectl.kubernetes.io/restartedAt": now.to_string() } } } } });
            send(&cl, "PATCH", &path, MERGE, Some(&b)).await?
        }
        ("scale", "Deployment" | "StatefulSet") => {
            if a.replicas > 100 { bail!("More than 100 copies is refused here. Use kubectl for that.") }
            send(&cl, "PATCH", &format!("{path}/scale"), MERGE, Some(&json!({ "spec": { "replicas": a.replicas } }))).await?
        }
        ("undo", "Deployment") => {
            let l = get(&cl, &format!("/apis/apps/v1/namespaces/{ns}/replicasets")).await?;
            let all = revisions(&l, name);
            let r = if a.revision > 0 { all.iter().find(|r| r.0 == a.revision) } else { all.get(1) }.ok_or_else(|| anyhow!("There is no earlier version to go back to."))?.1;
            let mut t = r["spec"]["template"].clone();
            if let Some(l) = t["metadata"]["labels"].as_object_mut() { l.remove("pod-template-hash"); }
            send(&cl, "PATCH", &path, "application/json-patch+json", Some(&json!([{ "op": "replace", "path": "/spec/template", "value": t }]))).await?
        }
        ("delete", "Pod" | "Job") => send(&cl, "DELETE", &format!("{path}?propagationPolicy=Background"), "", None).await?,
        ("pause" | "resume", "CronJob") => send(&cl, "PATCH", &path, MERGE, Some(&json!({ "spec": { "suspend": a.verb == "pause" } }))).await?,
        ("run", "CronJob") => {
            let j = get(&cl, &path).await?;
            let t = &j["spec"]["jobTemplate"];
            let mut short = name.to_string();
            short.truncate(40);
            let job = json!({
                "apiVersion": "batch/v1", "kind": "Job",
                "metadata": {
                    "name": format!("{short}-manual-{}", now.as_second()), "namespace": ns, "labels": t["metadata"]["labels"], "annotations": { "cronjob.kubernetes.io/instantiate": "manual" },
                    "ownerReferences": [{ "apiVersion": "batch/v1", "kind": "CronJob", "name": name, "uid": j["metadata"]["uid"], "controller": true }],
                },
                "spec": t["spec"],
            });
            send(&cl, "POST", &format!("/apis/batch/v1/namespaces/{ns}/jobs"), "application/json", Some(&job)).await?
        }
        (v, k) => bail!("\"{v}\" is not something a {k} can do."),
    };
    c.forget();
    Ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn spans() { assert_eq!((span("3m20s"), span("2d4h"), span("<unknown>"), span("")), (200, 187200, u64::MAX, u64::MAX)); }

    fn r(group: &str, ns: &str, name: &str) -> Ref { Ref { group: group.into(), version: "v1".into(), plural: "things".into(), ns: ns.into(), name: name.into() } }

    #[test]
    fn paths() {
        assert_eq!(r("", "", "").path().unwrap(), "/api/v1/things");
        assert_eq!(r("x.io", "a", "b").path().unwrap(), "/apis/x.io/v1/namespaces/a/things/b");
        assert!(r("", "a/../../secrets", "b").path().is_err());
        assert!(r("", "a", "b?x=1").path().is_err());
    }

    #[test]
    fn secret_values_are_hidden() {
        let mut o = json!({ "data": { "password": "aHVudGVyMg==" } });
        hide(&mut o);
        assert_eq!(o, json!({ "data": { "password": "(hidden)" } }));
    }
}
