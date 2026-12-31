//! Local-only update controller. Neither file paths nor download URLs come from
//! workspace commands. The web service has no update operation.
mod install;
#[cfg(test)]
mod tests;
use anyhow::{bail, ensure, Context, Result};
pub(crate) use install::notify_parent;
use reqwest::{Client, StatusCode};
use semver::Version;
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::time::Duration;
use tokio::sync::mpsc;

const RELEASES: &str = "https://github.com/shacklescn/winshaw/releases";
const API: &str = "https://api.github.com/repos/shacklescn/winshaw/releases";
const PUBLIC: &str = include_str!("../../../assets/update-ed25519.pub");
const MAX_SIZE: usize = 128 * 1024 * 1024;

fn arch() -> &'static str {
    match std::env::consts::ARCH {
        "aarch64" => "arm64",
        s => s,
    }
}

#[derive(Clone)]
struct Release {
    version: String,
    size: usize,
    sha256: String,
    notes: String,
}

fn candidate(data: &V, current: &str, arch: &str) -> Result<Option<Release>> {
    if data["draft"] == true || data["prerelease"] == true {
        return Ok(None);
    }
    ensure!(
        data["draft"] == false && data["prerelease"] == false,
        "无法识别发布状态"
    );
    let version = data["tag_name"]
        .as_str()
        .and_then(|s| s.strip_prefix('v'))
        .context("无法识别版本标签")?;
    let latest = Version::parse(version).context("无法解析版本号")?;
    if !latest.pre.is_empty() || !latest.build.is_empty() || latest <= Version::parse(current)? {
        return Ok(None);
    }
    let lookup = |name: &str| {
        data["assets"]
            .as_array()
            .and_then(|list| list.iter().find(|a| a["name"] == name))
    };
    let name = format!("winshaw-{version}-{arch}.dmg");
    let package = lookup(&name).context("新版暂未提供适配这台 Mac 的安装包")?;
    let sign = lookup(&format!("{name}.sig")).context("新版缺少更新签名，暂时无法自动安装")?;
    let size = package["size"].as_u64().context("无法获取安装包大小")? as usize;
    ensure!(
        (1..=MAX_SIZE).contains(&size) && sign["size"] == 64,
        "安装包或签名大小异常"
    );
    let sha256 = package["digest"]
        .as_str()
        .and_then(|s| s.strip_prefix("sha256:"))
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .context("缺少安装包校验值")?;
    let notes = data["body"]
        .as_str()
        .unwrap_or("")
        .lines()
        .take_while(|s| !s.starts_with("## 安装"))
        .map(|s| s.trim().trim_start_matches(['#', '-', ' ']))
        .filter(|s| !s.is_empty())
        .take(6)
        .collect::<Vec<_>>()
        .join("\n")
        .chars()
        .take(500)
        .collect();
    Ok(Some(Release {
        version: version.into(),
        size,
        sha256: sha256.into(),
        notes,
    }))
}

fn verify(bytes: &[u8], signature: &[u8], public: &[u8]) -> Result<()> {
    ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, public)
        .verify(bytes, signature)
        .map_err(|_| anyhow::anyhow!("更新签名验证失败，已停止安装"))
}

// Finder launches applications without the shell's proxy environment.
fn system_proxy() -> Option<reqwest::Proxy> {
    if ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .any(|k| std::env::var_os(k).is_some())
    {
        return None;
    }
    let raw = std::process::Command::new("/usr/sbin/scutil")
        .arg("--proxy")
        .output()
        .ok()?;
    let settings = String::from_utf8(raw.stdout).ok()?;
    let field = |name: &str| {
        settings
            .lines()
            .filter_map(|s| s.trim().split_once(" : "))
            .find(|(k, _)| *k == name)
            .map(|(_, v)| v)
    };
    if field("HTTPSEnable")? != "1" {
        return None;
    }
    let port = field("HTTPSPort")?.parse::<u16>().ok()?;
    let host = field("HTTPSProxy")?;
    reqwest::Proxy::https(format!("http://{host}:{port}")).ok()
}

fn client() -> Result<Client> {
    let mut c = Client::builder()
        .https_only(true)
        .user_agent(concat!("winshaw/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(12))
        .read_timeout(Duration::from_secs(30));
    if let Some(proxy) = system_proxy() {
        c = c.proxy(proxy);
    }
    c.build().context("无法初始化更新服务")
}

async fn fetch(
    c: &Client,
    url: &str,
    exact: bool,
    limit: usize,
    mut progress: impl FnMut(usize),
) -> Result<Vec<u8>> {
    let timeout = if exact { 600 } else { 20 };
    let mut response = c
        .get(url)
        .timeout(Duration::from_secs(timeout))
        .send()
        .await
        .context("无法连接 GitHub，请检查网络或代理设置")?;
    match response.status() {
        StatusCode::OK => {}
        StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS => {
            bail!("GitHub 暂时限制访问，请稍后重试")
        }
        StatusCode::NOT_FOUND => bail!("找不到公开的正式版或更新附件，请稍后重试"),
        status => bail!("获取更新失败，GitHub 返回 HTTP {}", status.as_u16()),
    }
    ensure!(
        response.content_length().is_none_or(|s| s <= limit as u64),
        "更新数据超过预期大小"
    );
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .context("下载中断，请检查网络后重试")?
    {
        ensure!(bytes.len() + chunk.len() <= limit, "更新数据超过预期大小");
        bytes.extend_from_slice(&chunk);
        progress(bytes.len());
    }
    if exact {
        ensure!(bytes.len() == limit, "下载不完整，请重试");
    }
    Ok(bytes)
}

// Read the public Latest attachment without spending any REST API quota.
// Only a validated version and our own architecture enter the download URL.
fn from_checksums(sums: &str, current: &str, arch: &str) -> Result<Option<(String, String)>> {
    let suffix = format!("-{arch}.dmg");
    let entries: Vec<_> = sums
        .lines()
        .filter_map(|line| line.split_once("  "))
        .collect();
    let mut matches = entries
        .iter()
        .filter(|(_, name)| name.starts_with("winshaw-") && name.ends_with(&suffix));
    let &(hash, name) = matches.next().context("未找到适配这台 Mac 的正式版")?;
    ensure!(matches.next().is_none(), "更新清单中存在多个安装包");
    let v = name
        .strip_prefix("winshaw-")
        .and_then(|s| s.strip_suffix(&suffix))
        .context("更新清单格式错误")?;
    let next = Version::parse(v).context("更新清单版本号无效")?;
    if !next.pre.is_empty() || !next.build.is_empty() || next <= Version::parse(current)? {
        return Ok(None);
    }
    let valid = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
    let sig = format!("{name}.sig");
    ensure!(
        valid(hash) && entries.iter().any(|(digest, n)| *n == sig && valid(digest)),
        "新版签名或校验清单不完整"
    );
    Ok(Some((v.to_string(), hash.to_string())))
}

fn package_url(version: &str) -> String {
    format!(
        "{RELEASES}/download/v{version}/winshaw-{version}-{}.dmg",
        arch()
    )
}

async fn latest(current: &str) -> Result<Option<Release>> {
    let c = client()?;
    let sums = fetch(
        &c,
        &format!("{RELEASES}/latest/download/SHA256SUMS"),
        false,
        64 * 1024,
        |_| {},
    )
    .await?;
    let Some((version, sha256)) = from_checksums(
        std::str::from_utf8(&sums).context("更新清单格式错误")?,
        current,
        arch(),
    )?
    else {
        return Ok(None);
    };

    // Changelog and size are optional metadata. A shared network may exhaust
    // GitHub's anonymous REST quota even when all release files are reachable.
    if let Ok(Ok(bytes)) = tokio::time::timeout(
        Duration::from_secs(4),
        fetch(&c, &format!("{API}/latest"), false, 1024 * 1024, |_| {}),
    )
    .await
    {
        if let Ok(data) = serde_json::from_slice(&bytes) {
            if let Ok(Some(r)) = candidate(&data, current, arch()) {
                if r.version == version && r.sha256 == sha256 {
                    return Ok(Some(r));
                }
            }
        }
    }
    let response = c
        .head(package_url(&version))
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .context("无法连接正式版下载服务")?;
    ensure!(
        response.status().is_success(),
        "正式版安装包暂不可用，请稍后重试"
    );
    let size = response
        .headers()
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.parse::<usize>().ok())
        .filter(|n| (1..=MAX_SIZE).contains(n))
        .context("无法确认安装包大小")?;
    Ok(Some(Release {
        version,
        sha256,
        size,
        notes: "新版本已发布，可直接下载并安装。".into(),
    }))
}

async fn download(release: &Release, mut progress: impl FnMut(usize)) -> Result<Vec<u8>> {
    let client = client()?;
    let url = package_url(&release.version);
    let signature = fetch(&client, &format!("{url}.sig"), true, 64, |_| {}).await?;
    let mut last = 0;
    let bytes = fetch(&client, &url, true, release.size, |size| {
        let percent = size * 100 / release.size;
        if percent > last {
            last = percent;
            progress(percent);
        }
    })
    .await?;
    ensure!(
        hex::encode(Sha256::digest(&bytes)) == release.sha256,
        "安装包校验失败，请重新下载"
    );
    verify(&bytes, &signature, &hex::decode(PUBLIC.trim())?)?;
    Ok(bytes)
}

enum Event {
    Checked(Option<Release>),
    Progress(usize),
    Ready(install::Staged),
    Restarted,
    Failed(String),
}

#[derive(Default)]
pub(crate) struct Updater {
    task: Option<tokio::task::JoinHandle<()>>,
    events: Option<mpsc::UnboundedReceiver<Event>>,
    release: Option<Release>,
    staged: Option<install::Staged>,
    installing: bool,
}

impl Updater {
    pub(crate) fn command(&mut self, action: &str) {
        if self.installing {
            return;
        }
        if action == "cancel" {
            if let Some(task) = self.task.take() {
                task.abort();
            }
            self.events = None;
            self.staged = None;
            return;
        }
        if self.task.is_some() {
            return;
        }
        let (tx, rx) = mpsc::unbounded_channel();
        let future = match action {
            "check" => {
                self.release = None;
                Action::Check
            }
            "download" => {
                let Some(r) = &self.release else { return };
                Action::Download(r.clone())
            }
            "install" => {
                let Some(staged) = self.staged.take() else {
                    return;
                };
                self.installing = true;
                Action::Install(staged)
            }
            _ => return,
        };
        self.events = Some(rx);
        self.task = Some(tokio::spawn(async move {
            let result = future
                .run(&tx)
                .await
                .unwrap_or_else(|e| Event::Failed(e.to_string()));
            let _ = tx.send(result);
        }));
    }
    pub(crate) fn poll(&mut self) -> Option<V> {
        let event = match self.events.as_mut()?.try_recv() {
            Ok(event) => event,
            Err(mpsc::error::TryRecvError::Empty) => return None,
            Err(_) => Event::Failed("更新任务意外停止，请重试".into()),
        };
        if !matches!(event, Event::Progress(_)) {
            self.task = None;
            self.events = None;
            self.installing = false;
        }
        let mut msg = match event {
            Event::Checked(Some(r)) => {
                let msg =
                    json!({"state":"available","version":r.version,"size":r.size,"notes":r.notes});
                self.release = Some(r);
                msg
            }
            Event::Checked(None) => json!({"state":"current"}),
            Event::Progress(p) => json!({"state":"downloading","percent":p}),
            Event::Ready(staged) => {
                self.staged = Some(staged);
                json!({"state":"prepared"})
            }
            Event::Restarted => json!({"state":"restarted"}),
            Event::Failed(message) => json!({"state":"failed","message":message}),
        };
        msg["event"] = "macUpdate".into();
        Some(msg)
    }
}

enum Action {
    Check,
    Download(Release),
    Install(install::Staged),
}
impl Action {
    async fn run(self, events: &mpsc::UnboundedSender<Event>) -> Result<Event> {
        match self {
            Self::Check => Ok(Event::Checked(latest(env!("CARGO_PKG_VERSION")).await?)),
            Self::Download(release) => {
                let bytes = download(&release, |n| {
                    let _ = events.send(Event::Progress(n));
                })
                .await?;
                let staged =
                    tokio::task::spawn_blocking(move || install::prepare(bytes, release.version))
                        .await
                        .context("准备更新失败")??;
                Ok(Event::Ready(staged))
            }
            Self::Install(staged) => {
                tokio::task::spawn_blocking(move || staged.apply())
                    .await
                    .context("安装失败")??;
                Ok(Event::Restarted)
            }
        }
    }
}
