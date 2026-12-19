//! A terminal inside a pod: the page's WebSocket on one side, kubectl exec's stream on the other.
use axum::extract::ws::{Message, WebSocket};
use futures::{SinkExt, StreamExt};
use k8s_openapi::api::core::v1::Pod;
use kube::{Api, Client, api::{AttachParams, TerminalSize}};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const SHELL: &str = "TERM=xterm-256color; export TERM; command -v bash >/dev/null 2>&1 && exec bash || exec sh";

/// Binary messages are keystrokes and output; a text message from the page is the window size, like "120x32".
pub async fn run(socket: WebSocket, client: Client, ns: String, pod: String, container: String) {
    let (mut tx, mut rx) = socket.split();
    let mut how = AttachParams::interactive_tty().stderr(false);
    if !container.is_empty() { how = how.container(container) }
    let mut p = match Api::<Pod>::namespaced(client, &ns).exec(&pod, ["/bin/sh", "-c", SHELL], &how).await {
        Ok(p) => p,
        Err(e) => { let _ = tx.send(Message::Text(format!("\r\n{}\r\n", crate::k8s::plain(e)).into())).await; return }
    };
    let (Some(mut stdin), Some(mut stdout), mut size) = (p.stdin(), p.stdout(), p.terminal_size()) else { return };
    let output = async {
        let mut buf = vec![0; 8192];
        while let Ok(n @ 1..) = stdout.read(&mut buf).await { if tx.send(Message::Binary(buf[..n].to_vec().into())).await.is_err() { return } }
        let _ = tx.send(Message::Text("\r\nThe shell has ended.\r\n".into())).await;
    };
    let input = async {
        while let Some(Ok(m)) = rx.next().await {
            match m {
                Message::Binary(b) => if stdin.write_all(&b).await.is_err() || stdin.flush().await.is_err() { return },
                Message::Text(t) => if let Some(s) = &mut size && let Some((w, h)) = t.split_once('x') && let (Ok(width), Ok(height)) = (w.parse(), h.parse()) { let _ = s.send(TerminalSize { width, height }).await; },
                Message::Close(_) => return,
                _ => {}
            }
        }
    };
    tokio::select! { _ = output => {}, _ = input => {} }
    p.abort();
}
