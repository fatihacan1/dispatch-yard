//! Small helpers over the raw Kubernetes API.
use anyhow::{Result, anyhow};
use kube::Client;
use serde_json::Value;

pub async fn send(client: &Client, method: &str, path: &str, kind: &str, body: Option<&Value>) -> Result<Value> {
    let mut r = http::Request::builder().method(method).uri(path).header("accept", "application/json");
    if body.is_some() { r = r.header("content-type", kind) }
    let req = r.body(body.map(|b| serde_json::to_vec(b).unwrap()).unwrap_or_default())?;
    tokio::time::timeout(std::time::Duration::from_secs(25), client.request::<Value>(req)).await.map_err(|_| anyhow!("The cluster did not answer in time."))?.map_err(plain)
}
pub async fn get(client: &Client, path: &str) -> Result<Value> { send(client, "GET", path, "", None).await }
/// kubectl would print the message of the Status object; so do we.
pub fn plain(e: kube::Error) -> anyhow::Error { match e { kube::Error::Api(s) => anyhow!("{}", s.message), kube::Error::Service(e) => anyhow!("{e}"), e => anyhow!("{e}") } }
pub fn str_at<'a>(v: &'a Value, p: &str) -> &'a str { v.pointer(p).and_then(Value::as_str).unwrap_or("") }
pub fn items(v: &Value) -> impl Iterator<Item = &Value> { v["items"].as_array().into_iter().flatten() }
pub fn arr<'a>(v: &'a Value, p: &str) -> impl Iterator<Item = &'a Value> + use<'a> { v.pointer(p).and_then(Value::as_array).into_iter().flatten() }
pub fn ready(pod: &Value) -> bool { arr(pod, "/status/conditions").any(|c| c["type"] == "Ready" && c["status"] == "True") }
/// A name that may stand in an API path.
pub fn safe(s: &str) -> Result<&str> { if !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "-._:".contains(c)) && s != "." && s != ".." { Ok(s) } else { Err(anyhow!("\"{s}\" is not a Kubernetes name.")) } }

/// "250m", "1500Mi", "2e3" as a plain number (cores or bytes).
pub fn quantity(s: &str) -> f64 {
    let at = s.find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-')).unwrap_or(s.len());
    let n: f64 = s[..at].parse().unwrap_or(0.0);
    n * match &s[at..] { "n" => 1e-9, "u" => 1e-6, "m" => 1e-3, "k" => 1e3, "M" => 1e6, "G" => 1e9, "T" => 1e12, "Ki" => 1024.0, "Mi" => 1048576.0, "Gi" => 1073741824.0, "Ti" => 1099511627776.0, _ => 1.0 }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn quantities() { assert_eq!(quantity("250m"), 0.25); assert_eq!(quantity("2Gi"), 2147483648.0); assert_eq!(quantity("3"), 3.0); assert!((quantity("258123456n") - 0.258).abs() < 0.001); }
    #[test] fn names() { assert!(safe("my-app.v1").is_ok()); for b in ["", "..", "a/b", "a?b", "a%2fb"] { assert!(safe(b).is_err()) } }
}
