//! Yard: your Kubernetes clusters as a transit map. A local page on 127.0.0.1, SSH tunnels behind it.
mod act;
mod cluster;
mod forward;
mod k8s;
mod map;
mod object;
mod servers;
mod shell;
mod store;

use act::{Act, Ref};
use anyhow::{Result, anyhow};
use axum::{
    Json, Router,
    body::Body,
    extract::{Path, Query, Request, State, WebSocketUpgrade},
    http::{HeaderMap, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response, sse::{Event, KeepAlive, Sse}},
    routing::{delete, get, patch, post},
};
use cluster::{Def, Registry};
use futures::{AsyncBufReadExt, Stream, StreamExt, stream};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, convert::Infallible, sync::Arc};

#[derive(rust_embed::RustEmbed)]
#[folder = "web/"]
struct Web;

/// Changes whenever a file of the page changes, so a page that stayed open through an update knows that it is old.
fn page_id() -> &'static str {
    static ID: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    ID.get_or_init(|| {
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut files: Vec<_> = Web::iter().collect();
        files.sort();
        let mut h = DefaultHasher::new();
        for f in files { if let Some(d) = Web::get(&f) { (f, d.metadata.sha256_hash()).hash(&mut h) } }
        format!("{:x}", h.finish())
    })
}

const HELP: &str = include_str!("help.txt");

type App = State<Arc<Registry>>;
type Id = Path<String>;
type Out = Result<Json<Value>, Oops>;

/// Any error, as {"ok": false, "error": "…"}.
struct Oops(anyhow::Error);
impl<E: Into<anyhow::Error>> From<E> for Oops { fn from(e: E) -> Self { Oops(e.into()) } }
impl IntoResponse for Oops {
    fn into_response(self) -> Response { (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": format!("{:#}", self.0) }))).into_response() }
}
fn ok() -> Out { Ok(Json(json!({ "ok": true }))) }

fn port() -> u16 { std::env::var("YARD_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(3270) }

/// Only this computer's own page may talk to us: no other website (CSRF), no borrowed domain (DNS rebinding).
async fn guard(h: HeaderMap, r: Request, next: Next) -> Response {
    let text = |k: header::HeaderName| h.get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let ours = [format!("127.0.0.1:{}", port()), format!("localhost:{}", port())];
    let (host, origin) = (text(header::HOST), text(header::ORIGIN));
    let same = origin.strip_prefix("http://").is_some_and(|o| ours.iter().any(|x| x == o));
    let harmless = r.method().is_safe() && !r.uri().path().ends_with("/shell");
    let marked = h.contains_key("x-yard");
    if !ours.contains(&host) || !(origin.is_empty() || same) || !(harmless || same || marked) {
        return (StatusCode::FORBIDDEN, "Yard only answers its own page. Scripts send the header X-Yard: 1 with a change.").into_response();
    }
    let mut res = next.run(r).await;
    let out = res.headers_mut();
    out.insert(header::CONTENT_SECURITY_POLICY, "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'".parse().unwrap());
    out.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    out.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
    res
}

async fn page(r: Request) -> Response {
    let p = match r.uri().path().trim_start_matches('/') { "" => "index.html", p => p };
    let Some(f) = Web::get(p) else { return (StatusCode::NOT_FOUND, "Not found").into_response() };
    let keep = if ["fonts/", "vendor/"].iter().any(|d| p.starts_with(d)) { "max-age=86400" } else { "no-cache" };
    ([(header::CONTENT_TYPE, mime_guess::from_path(p).first_or_octet_stream().to_string()), (header::CACHE_CONTROL, keep.into())], Body::from(f.data.into_owned())).into_response()
}

async fn clusters(State(r): App) -> Out {
    r.sync()?;
    Ok(Json(json!({ "page": page_id(), "clusters": r.all().iter().map(|c| c.json()).collect::<Vec<_>>() })))
}
/// One small answer for a phone or a widget: every cluster with its counts and its problems, nothing else.
async fn summary(State(r): App) -> Out {
    let all = futures::future::join_all(r.all().into_iter().map(|c| async move {
        let mut j = c.json();
        if let Ok(m) = map::map(&c).await {
            let apps: Vec<&Value> = k8s::arr(&m, "/lines").filter(|l| l["system"] == false && l["state"] != "dead").collect();
            j["apps"] = apps.len().into();
            j["healthy"] = apps.iter().filter(|l| l["state"] == "ok").count().into();
            j["alerts"] = m["alerts"].clone();
        }
        j
    })).await;
    Ok(Json(json!({ "clusters": all })))
}
async fn add(State(r): App, Json(d): Json<Def>) -> Out { let id = r.add(d)?; Ok(Json(json!({ "ok": true, "id": id }))) }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Change { unlocked: Option<bool>, name: Option<String>, group: Option<String>, ssh_key: Option<String>, password: Option<String>, namespaces: Option<Vec<String>> }
async fn change(State(r): App, Path(id): Id, Json(b): Json<Change>) -> Out {
    let key = b.ssh_key.as_deref().map(cluster::key_path).transpose()?;
    if let Some(p) = b.password { r.get(&id)?.use_password(p); return ok() }
    if b.unlocked == Some(true) { r.get(&id)?.touch() }
    let spaces = b.namespaces.map(|l| l.iter().map(|n| n.trim()).filter(|n| !n.is_empty()).map(|n| k8s::safe(n).map(String::from)).collect::<anyhow::Result<Vec<_>>>()).transpose()?;
    r.change(&id, |d| {
        if let Some(l) = spaces { d.namespaces = l }
        if let Some(k) = key { d.ssh_key = k }
        if let Some(u) = b.unlocked { d.unlocked = u }
        if let Some(n) = b.name.filter(|n| !n.trim().is_empty()) { d.name = n.trim().into() }
        if let Some(g) = b.group { d.group = g.trim().into() }
    })?;
    ok()
}
async fn server_list() -> Out { Ok(Json(json!({ "servers": servers::list() }))) }
async fn server_icon(Path(id): Id) -> Result<Response, Oops> { let (kind, b) = servers::icon(&id)?; Ok(([(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "max-age=300".into())], b).into_response()) }
async fn remove(State(r): App, Path(id): Id) -> Out { r.remove(&id)?; ok() }
async fn retry(State(r): App, Path(id): Id) -> Out { r.get(&id)?.retry(); ok() }

async fn get_map(State(r): App, Path(id): Id) -> Out { Ok(Json(map::map(&r.get(&id)?).await?)) }
async fn kinds(State(r): App, Path(id): Id) -> Out { Ok(Json(act::kinds(&r.get(&id)?).await?)) }
async fn counts(State(r): App, Path(id): Id) -> Out { Ok(Json(act::counts(&r.get(&id)?).await?)) }
async fn table(State(r): App, Path(id): Id, Query(q): Query<Ref>) -> Out { Ok(Json(act::table(&r.get(&id)?, &q).await?)) }
async fn yaml(State(r): App, Path(id): Id, Query(q): Query<Ref>) -> Out { Ok(Json(act::yaml(&r.get(&id)?, &q).await?)) }
#[derive(Deserialize)]
struct Dry { #[serde(default)] dry: bool }
async fn apply(State(r): App, Path(id): Id, Query(q): Query<Ref>, Query(d): Query<Dry>, body: String) -> Out { Ok(Json(act::apply(&r.get(&id)?, &q, &body, d.dry).await?)) }
async fn debug(State(r): App, Path(id): Id, Json(q): Json<Named>) -> Out { Ok(Json(object::debug(&r.get(&id)?, &q.ns, &q.name, &q.key).await?)) }
async fn see(State(r): App, Path(id): Id, Query(q): Query<Ref>) -> Out { Ok(Json(object::object(&r.get(&id)?, &q).await?)) }
async fn erase(State(r): App, Path(id): Id, Query(q): Query<Ref>) -> Out { Ok(Json(object::delete(&r.get(&id)?, &q).await?)) }
async fn apply_all(State(r): App, Path(id): Id, Json(t): Json<object::Text>) -> Out { Ok(Json(object::apply(&r.get(&id)?, &t).await?)) }
#[derive(Deserialize)]
struct These { #[serde(default)] ns: String, names: String }
async fn events(State(r): App, Path(id): Id, Query(q): Query<These>) -> Out { Ok(Json(object::events(&r.get(&id)?, &q.ns, &q.names).await?)) }
async fn load(State(r): App, Path(id): Id, Query(q): Query<These>) -> Out { Ok(Json(r.get(&id)?.load(&q.ns, &q.names))) }
#[derive(Deserialize)]
struct Key { kind: String, ns: String, name: String, key: String, value: Option<String> }
async fn set_key(State(r): App, Path(id): Id, Json(k): Json<Key>) -> Out { Ok(Json(object::set_key(&r.get(&id)?, &k.kind, &k.ns, &k.name, &k.key, k.value.as_deref()).await?)) }
#[derive(Deserialize)]
struct Machine { name: String, verb: String }
async fn machine(State(r): App, Path(id): Id, Json(m): Json<Machine>) -> Out { Ok(Json(object::node(&r.get(&id)?, &m.name, &m.verb).await?)) }
async fn helm(State(r): App, Path(id): Id) -> Out { Ok(Json(act::helm(&r.get(&id)?).await?)) }
async fn do_act(State(r): App, Path(id): Id, Json(a): Json<Act>) -> Out { Ok(Json(act::act(&r.get(&id)?, &a).await?)) }

#[derive(Deserialize)]
struct Named { #[serde(default)] kind: String, ns: String, name: String, #[serde(default)] key: String }
async fn history(State(r): App, Path(id): Id, Query(q): Query<Named>) -> Out { Ok(Json(act::history(&r.get(&id)?, &q.ns, &q.name).await?)) }
async fn config(State(r): App, Path(id): Id, Query(q): Query<Named>) -> Out { Ok(Json(act::config(&r.get(&id)?, &q.kind, &q.ns, &q.name).await?)) }
async fn reveal(State(r): App, Path(id): Id, Json(q): Json<Named>) -> Out { Ok(Json(act::reveal(&r.get(&id)?, &q.ns, &q.name, &q.key).await?)) }

#[derive(Deserialize)]
struct Open { ns: String, service: String, port: u16, local: Option<u16> }
async fn open(State(r): App, Path(id): Id, Json(f): Json<Open>) -> Out {
    let local = forward::start(&r.get(&id)?, k8s::safe(&f.ns)?, k8s::safe(&f.service)?, f.port, f.local).await?;
    Ok(Json(json!({ "ok": true, "local": local })))
}
async fn close(State(r): App, Path((id, p)): Path<(String, u16)>) -> Out {
    r.get(&id)?.forwards.lock().unwrap().remove(&p).ok_or_else(|| anyhow!("This port is not open."))?;
    ok()
}

#[derive(Deserialize)]
struct Logs { ns: String, pods: String, #[serde(default)] container: String, #[serde(default)] previous: bool, tail: Option<u32>, since: Option<u32> }
/// The logs of one or more pods as one stream; each line says which pod it came from.
async fn logs(State(r): App, Path(id): Id, Query(q): Query<Logs>) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, Oops> {
    let client = r.get(&id)?.client()?;
    let event = |v: Value| Ok::<_, Infallible>(Event::default().data(v.to_string()));
    let mut all = vec![];
    for pod in q.pods.split(',').filter(|p| !p.is_empty()).take(20) {
        let mut path = format!("/api/v1/namespaces/{}/pods/{}/log?timestamps=true&tailLines={}&follow={}&previous={}", k8s::safe(&q.ns)?, k8s::safe(pod)?, q.tail.unwrap_or(300).min(5000), !q.previous, q.previous);
        if let Some(s) = q.since { path += &format!("&sinceSeconds={s}") }
        if !q.container.is_empty() { path += &format!("&container={}", k8s::safe(&q.container)?) }
        let pod = pod.to_string();
        all.push(match client.request_stream(http::Request::get(path).body(vec![])?).await {
            Ok(s) => s.lines().map(move |l| event(match l { Ok(l) => json!({ "pod": pod, "line": l }), Err(e) => json!({ "pod": pod, "error": e.to_string() }) })).boxed(),
            Err(e) => stream::iter([event(json!({ "pod": pod, "error": k8s::plain(e).to_string() }))]).boxed(),
        });
    }
    let end = stream::iter([Ok(Event::default().event("end").data("{}"))]);
    Ok(Sse::new(stream::select_all(all).chain(end)).keep_alive(KeepAlive::default()))
}

async fn terminal(State(r): App, Path(id): Id, Query(q): Query<HashMap<String, String>>, ws: WebSocketUpgrade) -> Result<Response, Oops> {
    let client = r.get(&id)?.writer()?; // a shell can change things, so it needs an unlocked cluster
    let part = |k: &str| q.get(k).cloned().unwrap_or_default();
    let (ns, pod, container) = (k8s::safe(&part("ns"))?.to_string(), k8s::safe(&part("pod"))?.to_string(), part("container"));
    Ok(ws.on_upgrade(move |s| shell::run(s, client, ns, pod, container)))
}

fn cluster_routes() -> Router<Arc<Registry>> {
    Router::new()
        .route("/map", get(get_map))
        .route("/kinds", get(kinds))
        .route("/counts", get(counts))
        .route("/table", get(table))
        .route("/yaml", get(yaml).put(apply))
        .route("/object", get(see).delete(erase))
        .route("/apply", post(apply_all))
        .route("/events", get(events))
        .route("/load", get(load))
        .route("/machine", post(machine))
        .route("/debug", post(debug))
        .route("/helm", get(helm))
        .route("/history", get(history))
        .route("/config", get(config).put(set_key))
        .route("/reveal", post(reveal))
        .route("/act", post(do_act))
        .route("/open", post(open))
        .route("/open/{port}", delete(close))
        .route("/logs", get(logs))
        .route("/shell", get(terminal))
}

#[tokio::main]
async fn main() -> Result<()> {
    // Started by ssh, which wants the password: answer, and nothing else.
    if let Ok(p) = std::env::var("YARD_ANSWER") { println!("{p}"); return Ok(()) }
    #[allow(deprecated)] // the other provider needs a C toolchain with NASM on Windows
    let _ = rustls::crypto::ring::default_provider().install_default();
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port())).await.map_err(|e| anyhow!("Port {} is not free: {e}", port()))?;
    let registry = Registry::load(std::env::var("YARD_DATA").unwrap_or_else(|_| "data".into()).into())?;
    let app = Router::new()
        .route("/api/clusters", get(clusters).post(add))
        .route("/api/servers", get(server_list))
        .route("/api/servers/{id}/icon", get(server_icon))
        .route("/api/clusters/{id}", patch(change).delete(remove))
        .route("/api/clusters/{id}/retry", post(retry))
        .route("/api/summary", get(summary))
        .nest("/api/c/{id}", cluster_routes())
        .route("/help", get(|| async { HELP }))
        .route("/dispatch.json", get(|| async { Json(json!({ "name": "Yard", "page": "/", "icon": "/favicon.svg" })) }))
        .fallback(page)
        .layer(middleware::from_fn(guard))
        .with_state(registry);
    println!("Yard is on http://127.0.0.1:{}", port());
    axum::serve(listener, app).await?;
    Ok(())
}
