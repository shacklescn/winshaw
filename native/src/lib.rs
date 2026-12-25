use anyhow::{anyhow, bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use russh_sftp::client::SftpSession;
use serde_json::{json, Value as V};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::sync::{mpsc, oneshot, Mutex};
use tokio_util::sync::CancellationToken;
use winshaw_core::{list, text};
mod files;
mod store;
mod terminal;
mod zmodem;
pub use store::Store;
pub use zmodem::helper;
fn uid() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn core(op: &str, a: V) -> Result<V> {
    winshaw_core::dispatch(op, a).map_err(anyhow::Error::msg)
}
fn dims(a: &V) -> (u16, u16) {
    (
        a["rows"].as_u64().unwrap_or(32).clamp(2, 600) as u16,
        a["cols"].as_u64().unwrap_or(110).clamp(2, 800) as u16,
    )
}
pub type Shared = Arc<Mutex<Store>>;
pub fn open(web: bool) -> Result<Shared> {
    let dir = std::env::var_os("WINSHAW_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            dirs::data_dir().unwrap_or_default().join(if web {
                "winshaw-web"
            } else {
                "Winshaw Rust"
            })
        });
    let home = if web {
        std::env::var_os("WINSHAW_LOCAL_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| dir.join("workspace"))
    } else {
        dirs::home_dir().context("找不到用户目录")?
    };
    let mut store = Store::open(dir, home, web)?;
    if !web
        && std::env::var_os("WINSHAW_DATA_DIR").is_none()
        && !store.dir.join("state.json").try_exists()?
    {
        let old = dirs::data_dir().unwrap().join("winshaw");
        if old.join("state.json").try_exists()? {
            let raw: V = serde_json::from_slice(&std::fs::read(old.join("state.json"))?)?;
            store.state = core("load", json!({"data":raw,"home":store.home}))?;
            if old.join("hosts.json").try_exists()? {
                store.hosts = core(
                    "loadHosts",
                    serde_json::from_slice(&std::fs::read(old.join("hosts.json"))?)?,
                )?;
                store.persist("hosts.json", &store.hosts)?;
            }
            store.persist("state.json", &store.state)?;
            store.migrated = true;
        }
    }
    Ok(Arc::new(Mutex::new(store)))
}
struct Tab {
    tx: mpsc::Sender<V>,
    stop: CancellationToken,
    ssh: Option<Arc<terminal::Connection>>,
    sftp: Arc<tokio::sync::OnceCell<Arc<SftpSession>>>,
}
struct Inner {
    db: Shared,
    tx: mpsc::Sender<V>,
    tabs: Mutex<HashMap<String, Tab>>,
    pending: Mutex<HashMap<String, oneshot::Sender<V>>>,
    jobs: Mutex<HashMap<String, tokio::sync::watch::Sender<String>>>,
    stop: CancellationToken,
    transfers: tokio::sync::Semaphore,
    ai: Mutex<Option<CancellationToken>>,
}
// A declined prompt is a normal user action, separate from network and
// authentication errors. Keep its identity across anyhow context layers.
#[derive(Debug)]
struct PromptCancelled;
impl std::fmt::Display for PromptCancelled {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("操作已取消")
    }
}
impl std::error::Error for PromptCancelled {}

#[derive(Clone)]
struct Client(Arc<Inner>);
pub fn start(db: Shared) -> (mpsc::Sender<V>, mpsc::Receiver<V>) {
    let (tx, rx) = mpsc::channel(256);
    let (input, mut inbox) = mpsc::channel::<V>(256);
    let c = Client(Arc::new(Inner {
        db,
        tx,
        tabs: Mutex::default(),
        pending: Mutex::default(),
        jobs: Mutex::default(),
        stop: CancellationToken::new(),
        transfers: tokio::sync::Semaphore::new(2),
        ai: Mutex::default(),
    }));
    tokio::spawn(async move {
        c.send(c.0.db.lock().await.snapshot()).await;
        loop {
            tokio::select! {
                _=c.0.tx.closed()=>break,
                m=inbox.recv()=>if let Some(a)=m{
                    let id=a["request"].clone();
                    if let Err(e)=c.dispatch(a).await{c.send(json!({"event":"error","request":id,"message":format!("{e:#}")})).await}
                }else{break}
            }
        }
        c.0.stop.cancel();
        c.0.pending.lock().await.clear();
        c.0.tabs.lock().await.clear();
    });
    (input, rx)
}
impl Client {
    async fn send(&self, v: V) {
        let _ = self.0.tx.send(v).await;
    }
    async fn ask(&self, tab: &str, dialog: V) -> Result<V> {
        let id = uid();
        let (tx, rx) = oneshot::channel();
        self.0.pending.lock().await.insert(id.clone(), tx);
        self.send(json!({"event":"prompt","id":id,"tab":tab,"dialog":dialog}))
            .await;
        let reply = tokio::time::timeout(Duration::from_secs(180), rx).await;
        self.0.pending.lock().await.remove(&id);
        let v = reply.context("确认超时")??;
        ensure!(v["ok"] == true, PromptCancelled);
        Ok(v)
    }
    async fn dispatch(&self, a: V) -> Result<()> {
        let op = text(&a["op"]);
        let tab = text(&a["tab"]).to_string();
        match op {
            "answer" => {
                if let Some(tx) = self.0.pending.lock().await.remove(text(&a["id"])) {
                    let _ = tx.send(a);
                }
            }
            "connect" => {
                ensure!(!tab.is_empty(), "无效标签");
                let stop = self.0.stop.child_token();
                let (tx, rx) = mpsc::channel(128);
                let mut tabs = self.0.tabs.lock().await;
                ensure!(tabs.len() < 64 || tabs.contains_key(&tab), "最多 64 个终端");
                let shared = tabs.get(text(&a["duplicate"])).and_then(|t| t.ssh.clone());
                if let Some(old) = tabs.insert(
                    tab.clone(),
                    Tab {
                        tx,
                        stop: stop.clone(),
                        ssh: None,
                        sftp: Arc::default(),
                    },
                ) {
                    old.stop.cancel();
                }
                let c = self.clone();
                tokio::spawn(async move {
                    let result = tokio::select! { biased; _=stop.cancelled()=>return, r=c.terminal(&tab,&a,rx,shared)=>r };
                    let mut tabs = c.0.tabs.lock().await;
                    if stop.is_cancelled() {
                        return;
                    }
                    stop.cancel();
                    tabs.remove(&tab);
                    drop(tabs);
                    let (cancelled, message) = match result {
                        Err(e) if e.is::<PromptCancelled>() => (true, String::new()),
                        Err(e) => (false, format!("{e:#}")),
                        Ok(()) => (false, String::new()),
                    };
                    c.send(
                        json!({"event":"closed","tab":tab,"cancelled":cancelled,"message":message}),
                    )
                    .await;
                });
            }
            "disconnect" => {
                if let Some(t) = self.0.tabs.lock().await.remove(&tab) {
                    t.stop.cancel()
                }
                self.send(json!({"event":"closed","tab":tab})).await
            }
            "input" | "resize" | "cancelZ" => {
                let tx = self.0.tabs.lock().await.get(&tab).map(|t| t.tx.clone());
                if let Some(tx) = tx {
                    tx.try_send(a)
                        .map_err(|_| anyhow!("终端繁忙，请稍后重试"))?;
                }
            }
            "control" => {
                if let Some(job) = self.0.jobs.lock().await.get(text(&a["id"])) {
                    let _ = job.send(text(&a["action"]).to_owned());
                }
            }
            "askAi" | "cancelAi" => {
                let mut current = self.0.ai.lock().await;
                if let Some(previous) = current.take() {
                    previous.cancel();
                }
                if op == "cancelAi" {
                    return Ok(());
                }
                let cancel = self.0.stop.child_token();
                *current = Some(cancel.clone());
                let c = self.clone();
                tokio::spawn(async move {
                    let result = tokio::select! {
                        biased;
                        _ = cancel.cancelled() => return,
                        v = c.ai(&a) => v
                    };
                    let mut event = result.unwrap_or_else(
                        |e| json!({"event":"error","op":"askAi","message":format!("{e:#}")}),
                    );
                    event["seq"] = a["seq"].clone();
                    c.send(event).await;
                });
            }
            "remove" => self.start_remove(&a).await?,
            "list" | "mkdir" | "rename" | "chmod" | "read" | "write" | "copy" | "upload"
            | "download" => {
                let c = self.clone();
                tokio::spawn(async move {
                    let result = tokio::select! {_=c.0.stop.cancelled()=>return,r=c.files(&a)=>r};
                    match result {
                        Ok(v) => c.send(v).await,
                        Err(e) => {
                            c.send(json!({"event":"error","op":a["op"],"message":format!("{e:#}")}))
                                .await
                        }
                    }
                });
            }
            "markConnected" | "rememberRemoteSystem" => bail!("非法请求"),
            _ => {
                let mut v = self.0.db.lock().await.apply(op, a.clone())?;
                v["request"] = a["request"].clone();
                self.send(v).await
            }
        }
        Ok(())
    }
    async fn ai(&self, a: &V) -> Result<V> {
        let (url, key, body) = self.0.db.lock().await.ai_request(a.clone())?;
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        let mut req = http.post(url).json(&body);
        if !key.is_empty() {
            req = req.bearer_auth(&key)
        }
        let mut r = req.send().await?.error_for_status()?;
        let mut data = vec![];
        while let Some(chunk) = r.chunk().await? {
            ensure!(data.len() + chunk.len() <= 524288, "AI 响应过大");
            data.extend_from_slice(&chunk)
        }
        let reply = core("aiReply", serde_json::from_slice(&data)?)?;
        Ok(
            json!({"event":"ai","text":if key.is_empty(){text(&reply).to_owned()}else{text(&reply).replace(&key,"***")}}),
        )
    }
}
