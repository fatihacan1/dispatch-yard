//! The clusters: where they are, the SSH tunnel to each one, and the Kubernetes client that talks through it.
use crate::store::Store;
use anyhow::{Context, Result, anyhow, bail};
use kube::{Client, Config, config::{KubeConfigOptions, Kubeconfig}};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::{BTreeMap, HashMap, VecDeque}, path::PathBuf, process::Stdio, sync::{Arc, Mutex, RwLock}, time::{Duration, Instant}};
use tokio::{io::AsyncReadExt, net::{TcpListener, TcpStream}, process::{Child, ChildStdin, Command}, sync::Notify};

/// One entry of data/clusters.json.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Def {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub group: String,
    /// The server in Dispatch it came from; its picture stands for the cluster.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub server: String,
    /// SSH target (user@host). Empty for a cluster of this computer's own kubeconfig.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub ssh: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ssh_port: Option<u16>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub ssh_key: String,
    /// Extra ssh arguments. Only read from the file, never accepted over the API.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub ssh_opts: Vec<String>,
    /// Remote command that prints a kubeconfig. Only read from the file, never accepted over the API.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub kubeconfig_command: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub context: String,
    /// The namespaces to read when the sign-in may not read the whole cluster. Empty: the ones its kubeconfig names.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub namespaces: Vec<String>,
    /// Changes are refused until the user unlocks the cluster.
    pub unlocked: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
}

#[derive(Default)]
struct Link { phase: &'static str, error: String, version: String, client: Option<Client>, home: Vec<String> }

type Sample = (u64, HashMap<String, (f64, f64)>);
pub struct Cluster {
    def: RwLock<Def>,
    link: RwLock<Link>,
    wake: Notify,
    store: Mutex<Option<Arc<Store>>>,
    pub cache: Mutex<HashMap<String, (Instant, Value)>>,
    pub forwards: Mutex<BTreeMap<u16, crate::forward::Forward>>,
    /// Load of the last three hours, one figure a minute. Only in memory.
    load: Mutex<VecDeque<Sample>>,
    /// The SSH password, if the server wants one. Only in memory.
    password: Mutex<String>,
    /// The last change. An unlocked cluster that nobody changes for an hour counts as locked again.
    used: Mutex<Instant>,
    task: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

impl Drop for Cluster { fn drop(&mut self) { if let Some(t) = self.task.lock().unwrap().take() { t.abort() } } }

impl Cluster {
    fn start(def: Def) -> Arc<Self> {
        let c = Arc::new(Cluster { def: RwLock::new(def), link: RwLock::new(Link { phase: "connecting", ..Default::default() }), wake: Notify::new(), store: Default::default(), cache: Default::default(), forwards: Default::default(), load: Default::default(), password: Default::default(), used: Mutex::new(Instant::now()), task: Default::default() });
        let weak = Arc::downgrade(&c);
        *c.task.lock().unwrap() = Some(tokio::spawn(async move {
            let mut wait = 2;
            loop {
                let Some(c) = weak.upgrade() else { return };
                let def = c.def();
                let password = c.password.lock().unwrap().clone();
                let outcome = connect(&def, &password).await;
                let mut tunnel = match outcome {
                    Ok((client, version, home, tunnel)) => { wait = 2; *c.link.write().unwrap() = Link { phase: "ready", error: String::new(), version, client: Some(client), home }; tunnel }
                    Err(e) => {
                        *c.link.write().unwrap() = Link { phase: "error", error: format!("{e:#}"), ..Default::default() };
                        tokio::select! { _ = tokio::time::sleep(Duration::from_secs(wait)) => {}, _ = c.wake.notified() => { c.link.write().unwrap().phase = "connecting"; } }
                        wait = (wait * 2).min(60);
                        continue;
                    }
                };
                // Stay until the tunnel ends, the cluster stops answering, or the user asks for a reconnect.
                let (mut misses, mut turn) = (0, 0u32);
                c.measure().await;
                loop {
                    let gone = async { match &mut tunnel { Some(t) => { let _ = t.ssh.wait().await; } None => std::future::pending().await } };
                    tokio::select! {
                        _ = gone => break,
                        _ = c.wake.notified() => break,
                        _ = tokio::time::sleep(Duration::from_secs(15)) => {
                            let Some(client) = c.link.read().unwrap().client.clone() else { break };
                            match tokio::time::timeout(Duration::from_secs(8), client.apiserver_version()).await { Ok(Ok(_)) => misses = 0, _ => misses += 1 }
                            if misses >= 2 { break }
                            turn += 1;
                            // Nobody has looked for a while: the cluster need not report its changes any more.
                            if c.store.lock().unwrap().as_ref().is_some_and(|s| s.idle()) { c.unfollow() }
                            if turn.is_multiple_of(4) { c.measure().await }
                        }
                    }
                }
                c.unfollow();
                c.cache.lock().unwrap().clear();
                *c.link.write().unwrap() = Link { phase: "connecting", ..Default::default() };
            }
        }));
        c
    }
    pub fn def(&self) -> Def { self.def.read().unwrap().clone() }
    pub fn retry(&self) { self.wake.notify_one() }
    pub fn use_password(&self, p: String) { *self.password.lock().unwrap() = p; self.retry() }
    pub fn client(&self) -> Result<Client> {
        let l = self.link.read().unwrap();
        l.client.clone().ok_or_else(|| if l.error.is_empty() { anyhow!("Still connecting to this cluster.") } else { anyhow!("{}", l.error) })
    }
    /// The live picture of the cluster; starts when somebody looks.
    pub fn store(&self) -> Result<Arc<Store>> {
        let (client, spaces) = (self.client()?, self.spaces());
        Ok(self.store.lock().unwrap().get_or_insert_with(|| Store::start(client, spaces)).clone())
    }
    fn unfollow(&self) { *self.store.lock().unwrap() = None }
    /// The namespaces to fall back to when the whole cluster is out of reach.
    pub fn spaces(&self) -> Vec<String> { let d = self.def.read().unwrap(); if d.namespaces.is_empty() { self.link.read().unwrap().home.clone() } else { d.namespaces.clone() } }
    /// A client for a change: refused while the cluster is locked.
    pub fn writer(&self) -> Result<Client> {
        if !self.unlocked() { bail!("This cluster is locked. Unlock it first to change something.") }
        self.touch();
        self.client()
    }
    pub fn touch(&self) { *self.used.lock().unwrap() = Instant::now() }
    fn unlocked(&self) -> bool { self.def.read().unwrap().unlocked && self.used.lock().unwrap().elapsed() < Duration::from_secs(3600) }
    /// After a change: the next look at the map asks the cluster again.
    pub fn forget(&self) { let mut c = self.cache.lock().unwrap(); c.retain(|k, _| k != "map" && k != "counts" && !k.starts_with("table:")) }
    async fn measure(self: &Arc<Self>) {
        let now = crate::map::usage(self).await;
        if now.is_empty() { return }
        let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let mut l = self.load.lock().unwrap();
        l.push_back((at, now.into_iter().map(|(k, c, m)| (k, (c, m))).collect()));
        while l.len() > 180 { l.pop_front(); }
    }
    /// [time, cores, bytes] for some pods of a namespace together, or for a machine when the namespace is empty.
    pub fn load(&self, ns: &str, names: &str) -> Value {
        let keys: Vec<String> = names.split(',').map(|n| format!("{ns}/{n}")).collect();
        let l = self.load.lock().unwrap();
        l.iter().filter_map(|(at, all)| {
            let hit: Vec<_> = keys.iter().filter_map(|k| all.get(k)).collect();
            (!hit.is_empty()).then(|| json!([at, hit.iter().map(|h| h.0).sum::<f64>(), hit.iter().map(|h| h.1).sum::<f64>()]))
        }).collect()
    }
    pub fn version(&self) -> String { self.link.read().unwrap().version.clone() }
    pub fn json(&self) -> Value {
        let (d, l) = (self.def(), self.link.read().unwrap());
        let forwards: Vec<Value> = self.forwards.lock().unwrap().values().map(|f| f.json()).collect();
        json!({ "id": d.id, "name": d.name, "group": d.group, "icon": crate::servers::picture(&d.server), "via": if d.ssh.is_empty() { "kubeconfig" } else { "ssh" }, "host": d.ssh.rsplit('@').next().unwrap_or(""), "context": d.context,
            "unlocked": self.unlocked(), "namespaces": d.namespaces, "phase": l.phase, "error": l.error, "version": l.version, "provider": provider(&l.version, &d), "forwards": forwards })
    }
}

/// Who runs the cluster, as far as its version and name tell. Node details refine this in the map.
fn provider(version: &str, d: &Def) -> &'static str {
    let has = |s: &str| version.contains(s) || d.context.contains(s);
    if has("eks") { "aws" } else if has("gke") { "gcp" } else if has("aks") || has("azmk8s") { "azure" } else if has("docker-desktop") { "docker" } else if has("k3s") { "k3s" } else if has("rke2") { "rancher" } else { "kubernetes" }
}

/// The ssh process and its input. Child::wait closes an input it still owns, and the tunnel ends with its input,
/// so the input is kept apart.
struct Tunnel { ssh: Child, _input: Option<ChildStdin> }

pub struct Registry { file: PathBuf, map: RwLock<BTreeMap<String, Arc<Cluster>>> }

impl Registry {
    pub fn load(dir: PathBuf) -> Result<Arc<Self>> {
        std::fs::create_dir_all(&dir)?;
        let r = Arc::new(Registry { file: dir.join("clusters.json"), map: Default::default() });
        r.sync()?;
        Ok(r)
    }
    fn read(&self) -> Result<Vec<Def>> {
        match std::fs::read_to_string(&self.file) {
            Ok(t) => serde_json::from_str(t.trim_start_matches('\u{feff}')).with_context(|| format!("{} is not valid JSON", self.file.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
            Err(e) => Err(e).with_context(|| format!("{} could not be read", self.file.display())),
        }
    }
    fn write(&self, defs: &[Def]) -> Result<()> {
        let tmp = self.file.with_extension("tmp");
        std::fs::write(&tmp, serde_json::to_string_pretty(defs)?)?;
        Ok(std::fs::rename(tmp, &self.file)?)
    }
    /// Brings the running clusters in line with the file and with the contexts of this computer's kubeconfig.
    pub fn sync(&self) -> Result<()> {
        let mut defs = self.read()?;
        if let Ok(k) = Kubeconfig::read() {
            for c in k.contexts {
                if !defs.iter().any(|d| d.ssh.is_empty() && d.context == c.name) { defs.push(Def { id: slug(&format!("local-{}", c.name)), name: short_context(&c.name), context: c.name, ..Default::default() }) }
            }
        }
        let mut map = self.map.write().unwrap();
        map.retain(|id, _| defs.iter().any(|d| &d.id == id && !d.hidden));
        for d in defs.into_iter().filter(|d| !d.hidden && !d.id.is_empty()) {
            match map.get(&d.id) {
                Some(c) => {
                    let old = c.def();
                    let moved = (&old.ssh, &old.ssh_port, &old.ssh_key, &old.ssh_opts, &old.kubeconfig_command, &old.context) != (&d.ssh, &d.ssh_port, &d.ssh_key, &d.ssh_opts, &d.kubeconfig_command, &d.context);
                    if moved { map.insert(d.id.clone(), Cluster::start(d)); } else {
                        let other = old.namespaces != d.namespaces;
                        *c.def.write().unwrap() = d;
                        if other { c.unfollow(); c.cache.lock().unwrap().clear() }
                    }
                }
                None => { map.insert(d.id.clone(), Cluster::start(d)); }
            }
        }
        Ok(())
    }
    pub fn all(&self) -> Vec<Arc<Cluster>> { self.map.read().unwrap().values().cloned().collect() }
    pub fn get(&self, id: &str) -> Result<Arc<Cluster>> { self.map.read().unwrap().get(id).cloned().ok_or_else(|| anyhow!("There is no cluster with the id {id}.")) }
    pub fn add(&self, mut d: Def) -> Result<String> {
        d.ssh_opts.clear(); d.kubeconfig_command.clear(); d.unlocked = false; d.hidden = false;
        crate::servers::fill(&mut d)?;
        d.name = d.name.trim().to_string();
        if d.name.is_empty() { bail!("Give the cluster a name.") }
        if d.ssh.is_empty() { bail!("Give the SSH address of the server, like root@203.0.113.10.") }
        let ok = |s: &str| !s.starts_with('-') && s.chars().all(|c| c.is_ascii_alphanumeric() || "._-@:[]".contains(c));
        if !ok(&d.ssh) { bail!("This SSH address has characters that do not belong there.") }
        d.ssh_key = key_path(&d.ssh_key)?;
        let mut defs = self.read()?;
        let base = slug(&d.name);
        let taken = |id: &str| defs.iter().any(|x| x.id == id) || self.map.read().unwrap().contains_key(id);
        d.id = std::iter::once(base.clone()).chain((2..).map(|n| format!("{base}-{n}"))).find(|i| !taken(i)).unwrap();
        let id = d.id.clone();
        defs.push(d);
        self.write(&defs)?; self.sync()?;
        Ok(id)
    }
    pub fn change(&self, id: &str, f: impl FnOnce(&mut Def)) -> Result<()> {
        let mut defs = self.read()?;
        if !defs.iter().any(|d| d.id == id) { defs.push(self.get(id)?.def()) }
        f(defs.iter_mut().find(|d| d.id == id).unwrap());
        self.write(&defs)?; self.sync()
    }
    /// Forgets a server. A context of the kubeconfig is only hidden: that file is not ours.
    pub fn remove(&self, id: &str) -> Result<()> {
        if self.get(id)?.def().ssh.is_empty() { return self.change(id, |d| d.hidden = true) }
        let defs: Vec<Def> = self.read()?.into_iter().filter(|d| d.id != id).collect();
        self.write(&defs)?; self.sync()
    }
}

/// The path of an SSH key, with ~ filled in. Empty means: the keys ssh finds by itself.
pub fn key_path(s: &str) -> Result<String> {
    let s = s.trim().trim_matches('"');
    if s.is_empty() { return Ok(String::new()) }
    let full = match s.strip_prefix("~/").or(s.strip_prefix("~\\")) { Some(rest) => std::env::home_dir().unwrap_or_default().join(rest), None => PathBuf::from(s) };
    if s.starts_with('-') || !full.is_file() { bail!("There is no key file at {s}.") }
    Ok(full.to_string_lossy().into_owned())
}

fn slug(s: &str) -> String {
    let t: String = s.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let t = t.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    if t.is_empty() { "cluster".into() } else { t }
}
/// arn:aws:eks:eu-west-1:123:cluster/shop and gke_project_zone_shop both become "shop".
fn short_context(c: &str) -> String {
    if c == "docker-desktop" { "Docker Desktop".into() } else if c.starts_with("arn:") { c.rsplit('/').next().unwrap_or(c).into() } else if c.starts_with("gke_") { c.rsplit('_').next().unwrap_or(c).into() } else { c.into() }
}

async fn connect(d: &Def, password: &str) -> Result<(Client, String, Vec<String>, Option<Tunnel>)> {
    let (mut kc, tunnel) = if d.ssh.is_empty() { (Kubeconfig::read().context("The kubeconfig of this computer could not be read")?, None) } else { let (k, t) = open_tunnel(d, password).await?; (k, Some(t)) };
    let context = if d.context.is_empty() { kc.current_context.take() } else { Some(d.context.clone()) };
    let home = homes(&kc, context.as_deref().unwrap_or(""));
    let mut config = Config::from_custom_kubeconfig(kc, &KubeConfigOptions { context, ..Default::default() }).await.context("The kubeconfig could not be used")?;
    config.connect_timeout = Some(Duration::from_secs(8));
    config.read_timeout = None;
    let client = Client::try_from(config)?;
    let v = tokio::time::timeout(Duration::from_secs(15), client.apiserver_version()).await.map_err(|_| anyhow!("The cluster did not answer within 15 seconds."))?.context("The cluster refused the connection")?;
    Ok((client, v.git_version, home, tunnel))
}
/// The namespaces a kubeconfig names for this sign-in, in this context or in another one for the same cluster.
fn homes(kc: &Kubeconfig, context: &str) -> Vec<String> {
    let of = |name: &str| kc.contexts.iter().find(|c| c.name == name).and_then(|c| c.context.as_ref());
    let Some(me) = of(context) else { return vec![] };
    let mut all: Vec<String> = kc.contexts.iter().filter_map(|c| c.context.as_ref()).filter(|c| c.cluster == me.cluster && c.user == me.user).filter_map(|c| c.namespace.clone()).filter(|n| crate::k8s::safe(n).is_ok()).collect();
    all.sort(); all.dedup();
    if all.is_empty() { vec!["default".into()] } else { all }
}

const FIND_KUBECONFIG: &str = "cat /etc/rancher/k3s/k3s.yaml 2>/dev/null || sudo -n cat /etc/rancher/k3s/k3s.yaml 2>/dev/null || cat /etc/rancher/rke2/rke2.yaml 2>/dev/null || cat /etc/kubernetes/admin.conf 2>/dev/null || sudo -n cat /etc/kubernetes/admin.conf 2>/dev/null || cat ~/.kube/config";

/// With a password, ssh asks this very program for it (see main), because it reads none from its input.
fn ssh(d: &Def, password: &str) -> Command {
    let mut c = Command::new("ssh");
    c.args(["-T", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=12", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", "-o", "ExitOnForwardFailure=yes"]);
    match std::env::current_exe() {
        Ok(me) if !password.is_empty() => { c.args(["-o", "NumberOfPasswordPrompts=1"]).env("SSH_ASKPASS", me).env("SSH_ASKPASS_REQUIRE", "force").env("DISPLAY", "yard").env("YARD_ANSWER", password); }
        _ => { c.args(["-o", "BatchMode=yes"]); }
    }
    if let Some(p) = d.ssh_port { c.args(["-p", &p.to_string()]); }
    if !d.ssh_key.is_empty() { c.args(["-i", &d.ssh_key, "-o", "IdentitiesOnly=yes"]); }
    c.args(&d.ssh_opts).kill_on_drop(true).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)] c.creation_flags(0x0800_0000); // no console window
    c
}

async fn open_tunnel(d: &Def, password: &str) -> Result<(Kubeconfig, Tunnel)> {
    let find = if d.kubeconfig_command.is_empty() { FIND_KUBECONFIG } else { &d.kubeconfig_command };
    let out = tokio::time::timeout(Duration::from_secs(30), ssh(d, password).stdin(Stdio::null()).args(["--", &d.ssh, find]).output()).await.map_err(|_| anyhow!("SSH did not answer within 30 seconds."))?.context("The ssh program could not be started")?;
    let text = String::from_utf8_lossy(&out.stdout);
    if !out.status.success() || text.trim().is_empty() {
        let e = String::from_utf8_lossy(&out.stderr); let e = e.trim();
        if out.status.code() == Some(255) { bail!("SSH: {}", e.lines().last().unwrap_or("no connection")) }
        bail!("No kubeconfig was found on the server.")
    }
    let mut kc = Kubeconfig::from_yaml(&text).map_err(|_| anyhow!("What the server sent is not a kubeconfig."))?;
    // A kubeconfig may name a program to run for the sign-in. One that came from a server must not start programs here.
    for a in &kc.auth_infos { if let Some(i) = &a.auth_info && (i.exec.is_some() || i.auth_provider.is_some()) { bail!("The kubeconfig of this server starts a program to sign in. Add the cluster to this computer's own kubeconfig instead.") } }
    let wanted = if d.context.is_empty() { kc.current_context.clone().unwrap_or_default() } else { d.context.clone() };
    let name = kc.contexts.iter().find(|c| c.name == wanted).and_then(|c| c.context.as_ref()).map(|c| c.cluster.clone()).ok_or_else(|| anyhow!("The kubeconfig has no context named \"{wanted}\"."))?;
    let cluster = kc.clusters.iter_mut().find(|c| c.name == name).and_then(|c| c.cluster.as_mut()).ok_or_else(|| anyhow!("The kubeconfig does not describe its cluster."))?;
    let url: http::Uri = cluster.server.clone().unwrap_or_default().parse().context("The kubeconfig has no usable server address")?;
    let (host, port) = (url.host().unwrap_or("127.0.0.1").to_string(), url.port_u16().unwrap_or(443));
    let local = TcpListener::bind("127.0.0.1:0").await?.local_addr()?.port();
    // `cat` waits on our pipe, so the tunnel also ends by itself when Yard is killed.
    let mut child = ssh(d, password).stdin(Stdio::piped()).args(["-L", &format!("127.0.0.1:{local}:{host}:{port}"), "--", &d.ssh, "cat"]).spawn()?;
    let until = Instant::now() + Duration::from_secs(20);
    loop {
        if child.try_wait()?.is_some() { let mut e = String::new(); if let Some(s) = &mut child.stderr { let _ = s.read_to_string(&mut e).await; } bail!("SSH tunnel: {}", e.trim().lines().last().unwrap_or("closed")) }
        if TcpStream::connect(("127.0.0.1", local)).await.is_ok() { break }
        if Instant::now() > until { bail!("The SSH tunnel did not open.") }
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
    cluster.server = Some(format!("https://127.0.0.1:{local}"));
    if cluster.tls_server_name.is_none() { cluster.tls_server_name = Some(host.trim_matches(['[', ']']).to_string()) }
    let input = child.stdin.take();
    Ok((kc, Tunnel { ssh: child, _input: input }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn names() {
        assert_eq!(slug("Prod Küme #1"), "prod-k-me-1");
        assert_eq!(short_context("arn:aws:eks:eu-west-1:1:cluster/shop"), "shop");
        assert_eq!(short_context("gke_proj_europe-west1_shop"), "shop");
    }
    #[test] fn the_kubeconfig_names_the_namespaces_of_a_team() {
        let kc = Kubeconfig::from_yaml("{contexts: [{name: a, context: {cluster: c, user: u, namespace: shop-prod}}, {name: b, context: {cluster: c, user: u, namespace: shop-dev}}, {name: other, context: {cluster: c, user: x, namespace: hr}}, {name: bare, context: {cluster: d, user: u}}]}").unwrap();
        assert_eq!(homes(&kc, "a"), ["shop-dev", "shop-prod"]);
        assert_eq!(homes(&kc, "bare"), ["default"]);
    }
    #[tokio::test] async fn add_refuses_ssh_options() {
        let dir = std::env::temp_dir().join(format!("yard-test-{}", std::process::id()));
        let r = Registry { file: dir.join("clusters.json"), map: Default::default() };
        for bad in ["-oProxyCommand=calc", "root@host;reboot", "a b", ""] { assert!(r.add(Def { name: "x".into(), ssh: bad.into(), ..Default::default() }).is_err(), "{bad}") }
    }
}
