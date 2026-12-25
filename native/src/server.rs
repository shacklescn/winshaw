use anyhow::{ensure, Result};
use axum::{
    extract::{
        ws::{Message, WebSocket},
        State, WebSocketUpgrade,
    },
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::IntoResponse,
    routing::get,
    Router,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    env,
    sync::Arc,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::sync::Mutex;
use tower_http::{services::ServeDir, set_header::SetResponseHeaderLayer};

#[derive(Clone)]
struct Service {
    db: winshaw::Shared,
    password: Option<[u8; 32]>,
    attempts: Arc<Mutex<(Instant, u32)>>,
}
fn origin_ok(h: &HeaderMap, local: bool) -> bool {
    let Some(host) = h.get("host").and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let Some(url) = h.get("origin").and_then(|v| v.to_str().ok()) else {
        return false;
    };
    if ![format!("http://{host}"), format!("https://{host}")].contains(&url.to_owned()) {
        return false;
    }
    !local
        || matches!(
            host.parse::<axum::http::uri::Authority>()
                .ok()
                .map(|a| a.host().to_owned())
                .as_deref(),
            Some("localhost" | "127.0.0.1" | "[::1]")
        )
}
async fn upgrade(
    State(s): State<Service>,
    h: HeaderMap,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    if !origin_ok(&h, s.password.is_none()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.max_message_size(92 * 1024 * 1024)
        .max_frame_size(92 * 1024 * 1024)
        .on_upgrade(move |socket| serve(socket, s))
}
async fn serve(mut ws: WebSocket, state: Service) {
    if let Some(expected) = state.password {
        if ws
            .send(Message::Text(json!({"event":"login"}).to_string().into()))
            .await
            .is_err()
        {
            return;
        }
        loop {
            let Ok(Some(Ok(Message::Text(raw)))) =
                tokio::time::timeout(Duration::from_secs(120), ws.recv()).await
            else {
                return;
            };
            if raw.len() > 4096 {
                return;
            }
            let Ok(v) = serde_json::from_str::<V>(&raw) else {
                return;
            };
            if v["op"] != "login" {
                return;
            }
            let mut attempts = state.attempts.lock().await;
            if attempts.0.elapsed() > Duration::from_secs(60) {
                *attempts = (Instant::now(), 0)
            }
            if attempts.1 >= 12 {
                drop(attempts);
                let _ = ws
                    .send(Message::Text(
                        json!({"event":"error","message":"请求频繁，请稍后刷新"})
                            .to_string()
                            .into(),
                    ))
                    .await;
                return;
            }
            let hash: [u8; 32] = Sha256::digest(v["password"].as_str().unwrap_or("")).into();
            if bool::from(expected.ct_eq(&hash)) {
                break;
            }
            attempts.1 += 1;
            drop(attempts);
            tokio::time::sleep(Duration::from_millis(700)).await;
            if ws
                .send(Message::Text(
                    json!({"event":"error","message":"访问密码错误"})
                        .to_string()
                        .into(),
                ))
                .await
                .is_err()
            {
                return;
            }
        }
    }
    let (tx, mut rx) = winshaw::start(state.db);
    let (mut writer, mut reader) = ws.split();
    tokio::select! {
        _=async{while let Some(m)=reader.next().await{
            match m{
                Ok(Message::Text(s))=>if let Ok(v)=serde_json::from_str::<V>(&s){if v.is_object()&&tx.send(v).await.is_err(){break}},
                Ok(Message::Close(_))|Err(_)=>break,_=>{}
            }
        }}=>{},
        _=async{while let Some(v)=rx.recv().await{if writer.send(Message::Text(v.to_string().into())).await.is_err(){break}}}=>{}
    }
}
#[tokio::main]
async fn main() -> Result<()> {
    if winshaw::helper()? {
        return Ok(());
    }
    let host = env::var("WINSHAW_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port = env::var("WINSHAW_PORT")
        .unwrap_or_else(|_| "3000".into())
        .parse::<u16>()?;
    let password = env::var("WINSHAW_PASSWORD")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(|s| Sha256::digest(s).into());
    ensure!(
        password.is_some() || host.parse::<std::net::IpAddr>()?.is_loopback(),
        "对外监听需要设置 WINSHAW_PASSWORD"
    );
    let dist = env::var("WINSHAW_DIST").unwrap_or_else(|_| "web/dist".into());
    ensure!(
        std::path::Path::new(&dist).join("index.html").is_file(),
        "请先构建 Web 界面"
    );
    let app = Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .route("/ws", get(upgrade))
        .fallback_service(ServeDir::new(dist))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("DENY"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .with_state(Service {
            db: winshaw::open(true)?,
            password,
            attempts: Arc::new(Mutex::new((Instant::now(), 0))),
        });
    let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await?;
    eprintln!("Winshaw http://{}", listener.local_addr()?);
    axum::serve(listener, app).await?;
    Ok(())
}
#[test]
fn cross_site_and_rebinding_rejected() {
    let mut h = HeaderMap::new();
    h.insert("host", "localhost:3000".parse().unwrap());
    h.insert("origin", "http://other.test".parse().unwrap());
    assert!(!origin_ok(&h, true));
    h.insert("origin", "http://localhost:3000".parse().unwrap());
    assert!(origin_ok(&h, true));
    h.insert("host", "other.test".parse().unwrap());
    h.insert("origin", "https://other.test".parse().unwrap());
    assert!(!origin_ok(&h, true));
    assert!(origin_ok(&h, false));
}
