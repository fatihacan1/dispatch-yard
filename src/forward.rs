//! "Open here": a port of this computer that leads to a service in the cluster, like kubectl port-forward,
//! but it finds a new pod by itself when the old one is gone.
use crate::{cluster::Cluster, k8s::{get, str_at}};
use anyhow::{Result, anyhow, bail};
use k8s_openapi::api::core::v1::Pod;
use kube::{Api, Client};
use serde_json::{Value, json};
use std::sync::{Arc, Weak, atomic::{AtomicU32, Ordering}};
use tokio::{net::{TcpListener, TcpStream}, task::JoinHandle};

pub struct Forward { pub ns: String, pub service: String, pub port: u16, pub local: u16, open: Arc<AtomicU32>, error: Arc<std::sync::Mutex<String>>, task: JoinHandle<()> }
impl Drop for Forward { fn drop(&mut self) { self.task.abort() } }
impl Forward { pub fn json(&self) -> Value { json!({ "ns": self.ns, "service": self.service, "port": self.port, "local": self.local, "open": self.open.load(Ordering::Relaxed), "error": *self.error.lock().unwrap() }) } }

pub async fn start(c: &Arc<Cluster>, ns: &str, service: &str, port: u16, wanted: Option<u16>) -> Result<u16> {
    if let Some(f) = c.forwards.lock().unwrap().values().find(|f| f.ns == ns && f.service == service && f.port == port) { return Ok(f.local) }
    target(&c.client()?, ns, service, port).await?; // say now what would fail later
    let listener = match wanted {
        Some(p) => TcpListener::bind(("127.0.0.1", p)).await.map_err(|_| anyhow!("Port {p} of this computer is already in use."))?,
        None => match TcpListener::bind(("127.0.0.1", if port < 1024 { port + 8000 } else { port })).await { Ok(l) => l, Err(_) => TcpListener::bind("127.0.0.1:0").await? },
    };
    let local = listener.local_addr()?.port();
    let (open, error) = (Arc::new(AtomicU32::new(0)), Arc::new(std::sync::Mutex::new(String::new())));
    let (weak, n, s, o, e) = (Arc::downgrade(c), ns.to_string(), service.to_string(), open.clone(), error.clone());
    let task = tokio::spawn(async move {
        let mut all = tokio::task::JoinSet::new(); // dropped with the forward, so open connections close too
        loop {
            tokio::select! {
                a = listener.accept() => { let Ok((sock, _)) = a else { continue }; let (w, n, s, o, e) = (weak.clone(), n.clone(), s.clone(), o.clone(), e.clone());
                    all.spawn(async move { o.fetch_add(1, Ordering::Relaxed); let r = carry(w, &n, &s, port, sock).await; o.fetch_sub(1, Ordering::Relaxed); *e.lock().unwrap() = r.err().map(|x| format!("{x:#}")).unwrap_or_default(); }); }
                Some(_) = all.join_next() => {}
            }
        }
    });
    c.forwards.lock().unwrap().insert(local, Forward { ns: ns.into(), service: service.into(), port, local, open, error, task });
    Ok(local)
}

async fn carry(c: Weak<Cluster>, ns: &str, service: &str, port: u16, mut sock: TcpStream) -> Result<()> {
    let client = c.upgrade().ok_or_else(|| anyhow!("The cluster is gone."))?.client()?;
    let (pod, to) = target(&client, ns, service, port).await?;
    let mut pf = Api::<Pod>::namespaced(client, ns).portforward(&pod, &[to]).await?;
    let mut up = pf.take_stream(to).ok_or_else(|| anyhow!("The pod gave no connection."))?;
    let _ = tokio::io::copy_bidirectional(&mut sock, &mut up).await; // a browser hanging up is not an error
    Ok(())
}

/// A ready pod behind the service, and the port it listens on.
async fn target(client: &Client, ns: &str, service: &str, port: u16) -> Result<(String, u16)> {
    let svc = get(client, &format!("/api/v1/namespaces/{ns}/services/{service}")).await?;
    let spec = svc["spec"]["ports"].as_array().and_then(|p| p.iter().find(|p| p["port"] == port)).cloned().ok_or_else(|| anyhow!("{service} has no port {port}."))?;
    let sel = svc["spec"]["selector"].as_object().filter(|s| !s.is_empty()).ok_or_else(|| anyhow!("{service} does not point at pods, so there is nothing to connect to."))?;
    let q = sel.iter().map(|(k, v)| format!("{k}={}", v.as_str().unwrap_or(""))).collect::<Vec<_>>().join(",").replace('/', "%2F").replace('=', "%3D").replace(',', "%2C");
    let pods = get(client, &format!("/api/v1/namespaces/{ns}/pods?labelSelector={q}")).await?;
    for p in pods["items"].as_array().into_iter().flatten().filter(|p| p["metadata"]["deletionTimestamp"].is_null() && crate::k8s::ready(p)) {
        let to = match &spec["targetPort"] {
            Value::Number(n) => n.as_u64().map(|n| n as u16),
            Value::String(name) => p["spec"]["containers"].as_array().into_iter().flatten().flat_map(|c| c["ports"].as_array().into_iter().flatten()).find(|x| x["name"] == name.as_str()).and_then(|x| x["containerPort"].as_u64()).map(|n| n as u16),
            _ => Some(port),
        };
        if let Some(to) = to { return Ok((str_at(p, "/metadata/name").into(), to)) }
    }
    bail!("No pod behind {service} is ready.")
}
