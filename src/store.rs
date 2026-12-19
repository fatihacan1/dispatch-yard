//! What the cluster holds, kept up to date by the cluster itself: every list is read once and then followed with a watch.
//! A sign-in that may not read the whole cluster is followed namespace by namespace.
use crate::{act::Ref, cluster::Cluster, k8s::{arr, safe, str_at}};
use anyhow::Result;
use futures::TryStreamExt;
use kube::{Client, Error, core::WatchEvent};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{sync::watch, task::JoinSet};

pub type Raw = HashMap<&'static str, Vec<Arc<Value>>>;

/// Name, API, plural, filter, and whether its objects live in namespaces.
const KINDS: [(&str, &str, &str, &str, bool); 18] = [
    ("pods", "/api/v1", "pods", "", true),
    ("services", "/api/v1", "services", "", true),
    ("nodes", "/api/v1", "nodes", "", false),
    ("pvcs", "/api/v1", "persistentvolumeclaims", "", true),
    ("events", "/api/v1", "events", "fieldSelector=type%3DWarning&", true),
    ("namespaces", "/api/v1", "namespaces", "", false),
    ("deployments", "/apis/apps/v1", "deployments", "", true),
    ("statefulsets", "/apis/apps/v1", "statefulsets", "", true),
    ("daemonsets", "/apis/apps/v1", "daemonsets", "", true),
    ("replicasets", "/apis/apps/v1", "replicasets", "", true),
    ("jobs", "/apis/batch/v1", "jobs", "", true),
    ("cronjobs", "/apis/batch/v1", "cronjobs", "", true),
    ("ingresses", "/apis/networking.k8s.io/v1", "ingresses", "", true),
    ("classes", "/apis/networking.k8s.io/v1", "ingressclasses", "", false),
    ("hpas", "/apis/autoscaling/v2", "horizontalpodautoscalers", "", true),
    ("traefik", "/apis/traefik.io/v1alpha1", "ingressroutes", "", true),
    ("httproutes", "/apis/gateway.networking.k8s.io/v1", "httproutes", "", true),
    ("gateways", "/apis/gateway.networking.k8s.io/v1", "gateways", "", true),
];
/// Parts a cluster may simply not have, or that a sign-in for one team never sees. Their absence is not worth a word.
const OPTIONAL: [&str; 7] = ["classes", "traefik", "httproutes", "gateways", "hpas", "nodes", "namespaces"];

#[derive(Default)]
struct Part { items: HashMap<String, Arc<Value>>, read: bool, error: Option<String> }
/// The parts by kind and namespace; "" stands for the whole cluster.
type Parts = BTreeMap<(&'static str, String), Part>;

pub struct Store { parts: Arc<Mutex<Parts>>, used: Mutex<Instant>, news: watch::Receiver<()>, _tasks: JoinSet<()> }

impl Store {
    pub fn start(client: Client, spaces: Vec<String>) -> Arc<Self> {
        let mut first = Parts::new();
        for k in KINDS { first.insert((k.0, String::new()), Part::default()); }
        let (parts, (tell, news)) = (Arc::new(Mutex::new(first)), watch::channel(()));
        let (tell, mut tasks) = (Arc::new(tell), JoinSet::new());
        for (kind, api, plural, filter, spaced) in KINDS {
            let (client, parts, tell, spaces) = (client.clone(), parts.clone(), tell.clone(), spaces.clone());
            tasks.spawn(async move {
                let f = Follow { client, parts, tell, kind, api, plural, filter };
                let code = f.run("").await;
                if code != 403 || !spaced || spaces.is_empty() { return }
                {
                    let mut p = f.parts.lock().unwrap();
                    p.remove(&(kind, String::new()));
                    for s in &spaces { p.insert((kind, s.clone()), Part::default()); }
                }
                futures::future::join_all(spaces.iter().map(|s| f.run(s))).await;
            });
        }
        Arc::new(Store { parts, used: Mutex::new(Instant::now()), news, _tasks: tasks })
    }
    pub fn idle(&self) -> bool { self.used.lock().unwrap().elapsed() > Duration::from_secs(300) }

    /// Everything known now. The first time it waits until every list has answered, but not for ever.
    /// Also: what could not be read, and whether only some namespaces are visible.
    pub async fn look(&self) -> (Raw, Vec<Value>, bool) {
        *self.used.lock().unwrap() = Instant::now();
        let mut news = self.news.clone();
        let all = async { while self.parts.lock().unwrap().values().any(|p| !p.read && p.error.is_none()) { if news.changed().await.is_err() { return } } };
        let _ = tokio::time::timeout(Duration::from_secs(15), all).await;
        let parts = self.parts.lock().unwrap();
        let (mut raw, mut unread) = (Raw::new(), vec![]);
        for k in KINDS {
            let mine: Vec<&Part> = parts.iter().filter(|(id, _)| id.0 == k.0).map(|(_, p)| p).collect();
            if mine.iter().any(|p| p.read) { raw.insert(k.0, mine.iter().flat_map(|p| p.items.values().cloned()).collect()); }
            else if !OPTIONAL.contains(&k.0) { unread.push(json!({ "kind": k.0, "error": mine.iter().find_map(|p| p.error.clone()).unwrap_or_else(|| "The cluster has not answered yet.".into()) })) }
        }
        for l in raw.values_mut() { l.sort_by(|a, b| id(a).cmp(&id(b))) }
        (raw, unread, parts.keys().any(|k| k.0 == "pods" && !k.1.is_empty()))
    }
}

fn id(v: &Value) -> (&str, &str) { (str_at(v, "/metadata/namespace"), str_at(v, "/metadata/name")) }
fn key(v: &Value) -> String { let (s, n) = id(v); format!("{s}/{n}") }
/// Leaves out what nobody reads here; in a big cluster that is most of it.
fn slim(kind: &str, mut v: Value) -> Arc<Value> {
    if let Some(m) = v["metadata"].as_object_mut() {
        m.remove("managedFields");
        if let Some(a) = m.get_mut("annotations").and_then(Value::as_object_mut) { a.remove("kubectl.kubernetes.io/last-applied-configuration"); }
    }
    if kind == "replicasets" && let Some(o) = v.as_object_mut() { o.remove("spec"); o.remove("status"); }
    Arc::new(v)
}

struct Follow { client: Client, parts: Arc<Mutex<Parts>>, tell: Arc<watch::Sender<()>>, kind: &'static str, api: &'static str, plural: &'static str, filter: &'static str }
impl Follow {
    fn path(&self, space: &str) -> String { let s = if space.is_empty() { String::new() } else { format!("/namespaces/{space}") }; format!("{}{s}/{}?{}", self.api, self.plural, self.filter) }
    fn set(&self, space: &str, f: impl FnOnce(&mut Part)) { if let Some(p) = self.parts.lock().unwrap().get_mut(&(self.kind, space.to_string())) { f(p) } let _ = self.tell.send(()); }

    /// Follows one list for as long as the cluster allows it. Ends with the code of the refusal.
    async fn run(&self, space: &str) -> u16 {
        let mut wait = 1;
        loop {
            match pages(&self.client, &self.path(space), "application/json", usize::MAX).await {
                Ok((items, mut at, _)) => {
                    wait = 1;
                    let items = items.into_iter().map(|v| (key(&v), slim(self.kind, v))).collect();
                    self.set(space, |p| *p = Part { items, read: true, error: None });
                    if self.watch(space, &mut at).await.is_err() { tokio::time::sleep(Duration::from_secs(10)).await }
                }
                Err(Error::Api(s)) if s.code == 403 || s.code == 404 => {
                    // A part that is only forbidden for the whole cluster gets another chance in its namespaces.
                    if s.code == 404 || !space.is_empty() { self.set(space, |p| *p = Part { error: Some(s.message.clone()), ..Default::default() }) }
                    else if !KINDS.iter().any(|k| k.0 == self.kind && k.4) { self.set(space, |p| p.error = Some(s.message.clone())) }
                    else { self.set(space, |p| p.error = None) }
                    return s.code;
                }
                Err(e) => {
                    self.set(space, |p| if !p.read { p.error = Some(crate::k8s::plain(e).to_string()) });
                    tokio::time::sleep(Duration::from_secs(wait)).await;
                    wait = (wait * 2).min(30);
                }
            }
        }
    }
    /// Err: this list cannot be watched, so it has to be read again and again. Ok: it is time to read it afresh.
    async fn watch(&self, space: &str, at: &mut String) -> Result<(), ()> {
        loop {
            let begun = Instant::now();
            let path = format!("{}watch=true&allowWatchBookmarks=true&timeoutSeconds=290&resourceVersion={at}", self.path(space));
            let Ok(req) = http::Request::get(path).body(vec![]) else { return Err(()) };
            let events = match self.client.request_events::<Value>(req).await { Ok(e) => e, Err(Error::Api(s)) if s.code == 410 => return Ok(()), Err(_) => return Err(()) };
            let mut events = std::pin::pin!(events);
            loop {
                let (v, gone) = match events.try_next().await {
                    Ok(Some(WatchEvent::Added(v) | WatchEvent::Modified(v))) => (v, false),
                    Ok(Some(WatchEvent::Deleted(v))) => (v, true),
                    Ok(Some(WatchEvent::Bookmark(b))) => { *at = b.metadata.resource_version; continue }
                    Ok(Some(WatchEvent::Error(_))) => return Ok(()),
                    Ok(None) | Err(_) => break,
                };
                *at = str_at(&v, "/metadata/resourceVersion").to_string();
                let k = key(&v);
                self.set(space, |p| if gone { p.items.remove(&k); } else { p.items.insert(k, slim(self.kind, v)); });
            }
            if begun.elapsed() < Duration::from_secs(5) { tokio::time::sleep(Duration::from_secs(2)).await }
        }
    }
}

/// A whole list, page by page: its rows or items, its version, and the first page (for its columns). Stops after `most`.
async fn pages(client: &Client, path: &str, accept: &str, most: usize) -> Result<(Vec<Value>, String, Value), Error> {
    let (mut out, mut next, mut first) = (vec![], String::new(), Value::Null);
    loop {
        let req = http::Request::get(format!("{path}limit=500{next}")).header("accept", accept).body(vec![]).map_err(Error::HttpError)?;
        let mut l: Value = tokio::time::timeout(Duration::from_secs(40), client.request(req)).await.map_err(|_| Error::Service("The cluster did not answer in time.".into()))??;
        for part in ["items", "rows"] { if let Some(a) = l.get_mut(part).and_then(Value::as_array_mut) { out.append(a) } }
        let more = str_at(&l, "/metadata/continue").replace('+', "%2B").replace('/', "%2F").replace('=', "%3D");
        let at = str_at(&l, "/metadata/resourceVersion").to_string();
        if first.is_null() || more.is_empty() || out.len() >= most { let left = l["metadata"]["remainingItemCount"].clone(); if first.is_null() { first = l } first["left"] = left; }
        if more.is_empty() || out.len() >= most { return Ok((out, at, first)) }
        next = format!("&continue={more}");
    }
}

/// Reads a list where the sign-in may: in the whole cluster, else in the namespaces it knows.
pub async fn read(c: &Cluster, r: &Ref, filter: &str, accept: &str, most: usize) -> Result<(Vec<Value>, Value)> {
    let cl = c.client()?;
    let no = match pages(&cl, &format!("{}?{filter}", r.path()?), accept, most).await {
        Ok((rows, _, first)) => return Ok((rows, first)),
        Err(Error::Api(s)) if s.code == 403 && r.ns.is_empty() => Error::Api(s),
        Err(e) => return Err(crate::k8s::plain(e)),
    };
    let (mut rows, mut first) = (vec![], Value::Null);
    for ns in c.spaces() {
        let p = Ref { ns: safe(&ns)?.into(), ..r.clone() }.path()?;
        if let Ok((more, _, f)) = pages(&cl, &format!("{p}?{filter}"), accept, most).await { rows.extend(more); if first.is_null() || arr(&first, "/columnDefinitions").next().is_none() { first = f } }
    }
    if first.is_null() { return Err(crate::k8s::plain(no)) }
    Ok((rows, first))
}
