//! The servers the user already keeps in Dispatch, so nobody types an address twice. Only read, and never their saved passwords.
use crate::{cluster::Def, k8s::str_at};
use anyhow::{Result, anyhow};
use base64::{Engine, prelude::BASE64_STANDARD};
use serde_json::{Value, json};

fn read() -> Vec<Value> {
    let file = std::env::var_os("YARD_SERVERS").map(Into::into).unwrap_or_else(|| std::env::home_dir().unwrap_or_default().join(".dispatch").join("servers.json"));
    std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(t.trim_start_matches('\u{feff}')).ok()).unwrap_or_default()
}
fn target(s: &Value) -> String { let (u, h) = (str_at(s, "/user"), str_at(s, "/host")); if u.is_empty() { h.into() } else { format!("{u}@{h}") } }
/// The address the page asks for the picture of a server.
pub fn picture(id: &str) -> Option<String> { (!id.is_empty()).then(|| format!("/api/servers/{id}/icon")) }

pub fn list() -> Value {
    read().iter().map(|s| json!({ "id": s["id"], "name": s["name"], "host": s["host"], "icon": str_at(s, "/icon").starts_with("data:image/").then(|| picture(str_at(s, "/id"))) })).collect()
}
pub fn icon(id: &str) -> Result<(String, Vec<u8>)> {
    let all = read();
    let s = all.iter().find(|s| s["id"] == id).ok_or_else(|| anyhow!("There is no such server."))?;
    parse(str_at(s, "/icon")).ok_or_else(|| anyhow!("This server has no picture."))
}
fn parse(url: &str) -> Option<(String, Vec<u8>)> {
    let (kind, data) = url.strip_prefix("data:")?.split_once(";base64,")?;
    if !kind.starts_with("image/") { return None }
    Some((kind.into(), BASE64_STANDARD.decode(data).ok()?))
}
/// Fills in how to reach a server that was picked from the list.
pub fn fill(d: &mut Def) -> Result<()> {
    if d.server.is_empty() { return Ok(()) }
    let all = read();
    let s = all.iter().find(|s| s["id"] == d.server.as_str()).ok_or_else(|| anyhow!("There is no such server in Dispatch."))?;
    if d.name.trim().is_empty() { d.name = str_at(s, "/name").into() }
    d.ssh = target(s);
    d.ssh_port = s["port"].as_u64().or_else(|| str_at(s, "/port").parse().ok()).map(|p| p as u16).filter(|p| *p != 22 && *p != 0);
    d.ssh_key = str_at(s, "/key").into();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_pictures_are_pictures() {
        assert_eq!(parse("data:image/png;base64,aGk="), Some(("image/png".into(), b"hi".to_vec())));
        assert!(parse("data:text/html;base64,aGk=").is_none() && parse("https://example.com/a.png").is_none());
    }
    #[test]
    fn addresses() { assert_eq!((target(&json!({ "host": "h" })), target(&json!({ "user": "u", "host": "h" }))), ("h".into(), "u@h".into())) }
}
