// Exercise the shipped WebAssembly via real pointer and keyboard events.
// This test starts both Chrome and the service with fresh, private profiles.
use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value as V};
use std::{env, fs, process::Stdio};
use tokio::{
    net::TcpStream,
    process::Command,
    time::{sleep, Duration},
};
use tokio_tungstenite::{connect_async, tungstenite::Message, MaybeTlsStream, WebSocketStream};
struct Browser {
    ws: WebSocketStream<MaybeTlsStream<TcpStream>>,
    seq: u32,
}
impl Browser {
    async fn call(&mut self, method: &str, params: V) -> Result<V> {
        self.seq += 1;
        self.ws
            .send(Message::Text(
                json!({"id":self.seq,"method":method,"params":params})
                    .to_string()
                    .into(),
            ))
            .await?;
        while let Some(m) = self.ws.next().await {
            let v: V = serde_json::from_str(m?.to_text()?)?;
            if v["method"] == "Runtime.exceptionThrown" {
                bail!("Chrome exception {v}")
            }
            if v["id"] == self.seq {
                if v.get("error").is_some() {
                    bail!("{v}")
                }
                return Ok(v["result"].clone());
            }
        }
        bail!("Chrome stopped")
    }
    async fn click(&mut self, x: u32, y: u32) -> Result<()> {
        for kind in ["mouseMoved", "mousePressed", "mouseReleased"] {
            self.call(
                "Input.dispatchMouseEvent",
                json!({"type":kind,"x":x,"y":y,"button":"left","clickCount":1}),
            )
            .await?;
            sleep(Duration::from_millis(50)).await;
        }
        sleep(Duration::from_millis(200)).await;
        Ok(())
    }
    async fn capture(&mut self, name: &str) -> Result<()> {
        if let Ok(dir) = env::var("WINSHAW_TEST_IMAGES") {
            let image = self
                .call("Page.captureScreenshot", json!({"format":"png"}))
                .await?;
            fs::write(
                format!("{dir}/{name}.png"),
                B64.decode(image["data"].as_str().unwrap())?,
            )?;
        }
        Ok(())
    }
}
// Run the same interaction against a locally built image on either platform.
// Only the test's own anonymous container and volume are removed on exit.
struct Container(String);
impl Drop for Container {
    fn drop(&mut self) {
        let _ = docker(&["rm", "--force", "--volumes", &self.0], None);
    }
}
fn docker(args: &[&str], password: Option<&str>) -> Result<String> {
    let mut cmd = std::process::Command::new("docker");
    if let Some(password) = password {
        cmd.env("WINSHAW_PASSWORD", password);
    }
    let out = cmd.args(args).output()?;
    anyhow::ensure!(
        out.status.success(),
        "docker {}: {}",
        args[0],
        String::from_utf8_lossy(&out.stderr)
    );
    Ok(String::from_utf8(out.stdout)?.trim().to_owned())
}
#[tokio::test]
#[ignore = "requires Chrome and a built web/dist"]
async fn session_form() -> Result<()> {
    tokio::time::timeout(Duration::from_secs(60), smoke()).await?
}
async fn smoke() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let data = tmp.path().join("data");
    fs::create_dir_all(&data)?;
    fs::write(
        data.join("state.json"),
        json!({"version":1,"groups":["开发测试"],"sessions":[]}).to_string(),
    )?;
    let chrome = tmp.path().join("chrome");
    let port = std::net::TcpListener::bind("127.0.0.1:0")?
        .local_addr()?
        .port();
    let password = uuid::Uuid::new_v4().to_string();
    let mut container = None;
    let _service = if let Ok(platform) = env::var("WINSHAW_TEST_PLATFORM") {
        anyhow::ensure!(matches!(platform.as_str(), "linux/amd64" | "linux/arm64"));
        let image = format!("winshaw-web:{}", env!("CARGO_PKG_VERSION"));
        let id = docker(
            &[
                "create",
                "--pull=never",
                "--platform",
                &platform,
                "-e",
                "WINSHAW_PASSWORD",
                "--publish",
                &format!("127.0.0.1:{port}:3000"),
                &image,
            ],
            Some(&password),
        )?;
        anyhow::ensure!(id.len() == 64 && id.chars().all(|c| c.is_ascii_hexdigit()));
        let c = Container(id);
        docker(
            &[
                "cp",
                data.join("state.json").to_str().context("test path")?,
                &format!("{}:/data/state.json", c.0),
            ],
            None,
        )?;
        docker(&["start", &c.0], None)?;
        assert_eq!(docker(&["exec", &c.0, "id", "-u"], None)?, "10001");
        container = Some(c);
        None
    } else {
        Some(
            Command::new(env!("CARGO_BIN_EXE_winshaw-web"))
                .env("WINSHAW_DATA_DIR", &data)
                .env("WINSHAW_LOCAL_DIR", tmp.path().join("work"))
                .env("WINSHAW_PORT", port.to_string())
                .env("WINSHAW_HOST", "127.0.0.1")
                .env("WINSHAW_PASSWORD", &password)
                .env_remove("WINSHAW_SECRET_KEY")
                .env("WINSHAW_DIST", "../web/dist")
                .kill_on_drop(true)
                .spawn()?,
        )
    };
    let client = reqwest::Client::builder().no_proxy().build()?;
    loop {
        if client
            .get(format!("http://127.0.0.1:{port}/healthz"))
            .send()
            .await
            .is_ok_and(|r| r.status().is_success())
        {
            break;
        }
        sleep(Duration::from_millis(100)).await;
    }
    let _browser =
        Command::new(env::var("CHROME").unwrap_or_else(|_| {
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome".into()
        }))
        .args([
            "--headless",
            "--no-first-run",
            "--disable-background-networking",
            "--remote-debugging-address=127.0.0.1",
            "--remote-debugging-port=0",
            "--no-default-browser-check",
            "--window-size=1300,828",
        ])
        .arg(format!("--user-data-dir={}", chrome.display()))
        .arg("about:blank")
        .kill_on_drop(true)
        .stderr(Stdio::null())
        .spawn()?;
    let debug = chrome.join("DevToolsActivePort");
    while !debug.is_file() {
        sleep(Duration::from_millis(60)).await
    }
    sleep(Duration::from_millis(250)).await;
    let debug_port = fs::read_to_string(debug)?
        .lines()
        .next()
        .unwrap()
        .to_owned();
    let targets: V = reqwest::Client::builder()
        .no_proxy()
        .build()?
        .get(format!("http://127.0.0.1:{debug_port}/json/list"))
        .send()
        .await?
        .json()
        .await?;
    let ws = targets
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["type"] == "page")
        .context("page")?["webSocketDebuggerUrl"]
        .as_str()
        .context("ws")?;
    let mut b = Browser {
        ws: connect_async(ws).await?.0,
        seq: 0,
    };
    b.call("Runtime.enable", json!({})).await?;
    b.call(
        "Emulation.setDeviceMetricsOverride",
        json!({"width":1300,"height":828,"deviceScaleFactor":1,"mobile":false}),
    )
    .await?;
    b.call(
        "Page.navigate",
        json!({"url":format!("http://127.0.0.1:{port}/")}),
    )
    .await?;
    sleep(Duration::from_millis(1800)).await;
    b.capture("login").await?;
    b.click(648, 430).await?;
    b.call("Input.insertText", json!({"text":password})).await?;
    b.click(767, 482).await?;
    sleep(Duration::from_millis(350)).await;
    b.capture("home").await?;
    b.click(316, 230).await?;
    b.capture("form").await?;
    b.click(855, 293).await?;
    b.capture("groups").await?;
    b.click(752, 346).await?;
    b.click(502, 377).await?;
    b.call("Input.insertText", json!({"text":"127.0.0.1"}))
        .await?;
    b.capture("entry").await?;
    b.click(503, 512).await?;
    b.call("Input.insertText", json!({"text":"one-time-only"}))
        .await?;
    b.click(811, 682).await?;
    b.capture("result").await?;
    if let Some(c) = &container {
        docker(
            &[
                "cp",
                &format!("{}:/data/state.json", c.0),
                data.to_str().context("test path")?,
            ],
            None,
        )?;
        docker(
            &["exec", &c.0, "test", "!", "-e", "/data/secrets.json"],
            None,
        )?;
    }
    let v: V = serde_json::from_slice(&fs::read(data.join("state.json"))?)?;
    assert_eq!(v["sessions"][0]["host"], "127.0.0.1");
    assert_eq!(v["sessions"][0]["group"], "开发测试");
    assert!(!v.to_string().contains("one-time-only"));
    assert!(!data.join("secrets.json").exists());
    b.click(410, 120).await?;
    sleep(Duration::from_millis(420)).await;
    b.capture("shell").await?;
    b.click(473, 212).await?;
    for ch in "echo ready > terminal-proof".chars() {
        let text = ch.to_string();
        let code = ch.to_ascii_uppercase() as u32;
        b.call(
            "Input.dispatchKeyEvent",
            json!({"type":"keyDown","key":text,"text":text,"windowsVirtualKeyCode":code}),
        )
        .await?;
        b.call(
            "Input.dispatchKeyEvent",
            json!({"type":"keyUp","key":text,"windowsVirtualKeyCode":code}),
        )
        .await?;
    }
    b.call(
        "Input.dispatchKeyEvent",
        json!({"type":"keyDown","key":"Enter","code":"Enter","windowsVirtualKeyCode":13}),
    )
    .await?;
    b.call(
        "Input.dispatchKeyEvent",
        json!({"type":"keyUp","key":"Enter","code":"Enter","windowsVirtualKeyCode":13}),
    )
    .await?;
    sleep(Duration::from_millis(400)).await;
    b.capture("typed").await?;
    b.click(688, 72).await?;
    b.capture("files").await?;
    b.click(93, 779).await?;
    b.capture("export").await?;
    if let Some(c) = container {
        assert_eq!(
            docker(
                &["exec", &c.0, "cat", "/data/workspace/terminal-proof"],
                None
            )?,
            "ready"
        );
    } else {
        assert_eq!(
            fs::read_to_string(tmp.path().join("work/terminal-proof"))?,
            "ready\n"
        );
    }
    Ok(())
}
