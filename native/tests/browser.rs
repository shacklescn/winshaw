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
#[path = "support/ssh.rs"]
mod ssh;
async fn seed_ssh(tmp: &std::path::Path) -> Result<V> {
    use russh::{
        keys::{Algorithm, HashAlg, PrivateKey},
        server,
    };
    use std::sync::Arc;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let host = PrivateKey::random(&mut rand10::rng(), Algorithm::Ed25519)?;
    let fingerprint = host.public_key().fingerprint(HashAlg::Sha256).to_string();
    fs::write(
        tmp.join("data/hosts.json"),
        json!({(format!("127.0.0.1:{port}")):fingerprint}).to_string(),
    )?;
    let remote = tmp.join("sftp");
    fs::create_dir(&remote)?;
    fs::create_dir(remote.join("历史记录"))?;
    fs::write(remote.join("发布说明.txt"), "test")?;
    fs::create_dir(remote.join("今日归档"))?;
    fs::create_dir(remote.join("今日归档/子目录"))?;
    fs::write(remote.join("今日归档/子目录/记录.txt"), "delete-test")?;
    let work = tmp.join("work");
    fs::create_dir(&work)?;
    for (name, secs) in [("项目文档", 8000), ("历史归档", 300000)] {
        fs::create_dir(work.join(name))?;
        fs::File::open(work.join(name))?
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(secs))?;
    }
    fs::write(work.join("配置说明.txt"), "demo")?;
    fs::File::open(work.join("配置说明.txt"))?
        .set_modified(std::time::SystemTime::now() - Duration::from_secs(95000))?;
    fs::write(remote.join("应用日志.log"), "test")?;
    for (name, age) in [
        ("历史记录", 200000),
        ("发布说明.txt", 90000),
        ("今日归档", 1200),
        ("应用日志.log", 60),
    ] {
        fs::File::open(remote.join(name))?
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(age))?;
    }
    tokio::spawn(async move {
        let config = Arc::new(ssh::config(host));
        for _ in 0..4 {
            let (stream, _) = listener.accept().await.unwrap();
            let config = config.clone();
            tokio::spawn(async move {
                if let Ok(connection) =
                    server::run_stream(config, stream, ssh::Fixture::default()).await
                {
                    let _ = connection.await;
                }
            });
        }
    });
    Ok(
        json!({"id":"ssh-test","name":"K8s-开发服务器-01","username":"dev","host":"127.0.0.1","port":port,"auth":"password","remotePath":remote,"group":"开发测试","remoteSystem":{"family":"linux","distribution":"ubuntu"},"lastConnected":1}),
    )
}
struct Browser {
    ws: WebSocketStream<MaybeTlsStream<TcpStream>>,
    seq: u32,
}
// The assistant exercise never sends test data outside this loopback fixture.
async fn seed_assistant(data: &std::path::Path) -> Result<tokio::sync::mpsc::Receiver<V>> {
    use axum::{routing::post, Json, Router};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let address = listener.local_addr()?;
    let config = json!({
        "version": 1, "provider": "compatible", "model": "本地测试模型",
        "baseUrl": format!("http://{address}")
    });
    fs::write(data.join("ai.json"), config.to_string())?;
    let (tx, rx) = tokio::sync::mpsc::channel(4);
    let answer = move |headers: axum::http::HeaderMap, Json(body): Json<V>| {
        let tx = tx.clone();
        async move {
            assert_eq!(headers["authorization"], "Bearer browser-fixture");
            let followup = body["messages"].as_array().unwrap().len() > 2;
            tx.send(body).await.unwrap();
            let content = if followup {
                "只统计当前目录，不跨越文件系统。"
            } else {
                "先用 **df** 查看各分区的可用空间。\n```sh\ndf -h\n```\n再列出当前路径下最大的 10 个目录。\n```bash\ndu -sh ./*/ | sort -hr | head -10\n```\n这两条命令只读取信息。"
            };
            Json(json!({"choices":[{"message":{"content":content}}]}))
        }
    };
    let router = Router::new()
        .route("/v1/chat/completions", post(answer))
        .route(
            "/chat/completions",
            post(|| async { "<html>gateway</html>" }),
        );
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    Ok(rx)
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
    async fn key(&mut self, key: &str, code: u32) -> Result<()> {
        for action in ["keyDown", "keyUp"] {
            self.call(
                "Input.dispatchKeyEvent",
                json!({"type":action,"key":key,"code":key,"windowsVirtualKeyCode":code}),
            )
            .await?;
        }
        sleep(Duration::from_millis(260)).await;
        Ok(())
    }
    async fn click(&mut self, x: u32, y: u32) -> Result<()> {
        self.mouse_click(x, y, "left").await
    }
    async fn mouse_click(&mut self, x: u32, y: u32, button: &str) -> Result<()> {
        for kind in ["mouseMoved", "mousePressed", "mouseReleased"] {
            self.call(
                "Input.dispatchMouseEvent",
                json!({"type":kind,"x":x,"y":y,"button":button,"clickCount":1}),
            )
            .await?;
            sleep(Duration::from_millis(50)).await;
        }
        sleep(Duration::from_millis(200)).await;
        Ok(())
    }
    async fn context_menu(&mut self, x: u32, y: u32, name: &str) -> Result<()> {
        self.mouse_click(x, y, "right").await?;
        self.hover(x + 57, y + 43).await?;
        self.capture(name).await
    }
    async fn hover(&mut self, x: u32, y: u32) -> Result<()> {
        self.call(
            "Input.dispatchMouseEvent",
            json!({"type":"mouseMoved","x":x,"y":y}),
        )
        .await?;
        sleep(Duration::from_millis(200)).await;
        Ok(())
    }
    async fn menus(&mut self, theme: &str) -> Result<()> {
        self.click(32, 74).await?;
        self.hover(123, 114).await?;
        self.capture(&format!("file-menu-{theme}")).await?;
        for (x, name) in [
            (75, "edit"),
            (118, "view"),
            (161, "tools"),
            (204, "tabs"),
            (247, "window"),
            (290, "help"),
        ] {
            self.hover(x, 74).await?;
            self.capture(&format!("{name}-menu-{theme}")).await?;
        }
        self.key("Escape", 27).await?;
        self.mouse_click(86, 324, "right").await?;
        self.hover(329, 327).await?;
        self.capture(&format!("folder-menu-{theme}")).await?;
        self.key("Escape", 27).await?;
        Ok(())
    }
    async fn drag(
        &mut self,
        x: u32,
        y: u32,
        to_x: u32,
        to_y: u32,
        scroll: bool,
        name: &str,
    ) -> Result<()> {
        for (kind, x, y) in [
            ("mouseMoved", x, y),
            ("mousePressed", x, y),
            ("mouseMoved", to_x, to_y),
            ("mouseReleased", to_x, to_y),
        ] {
            if kind == "mouseReleased" {
                if scroll {
                    self.call("Input.dispatchMouseEvent", json!({"type":"mouseWheel","x":x,"y":y,"deltaX":0,"deltaY":-450,"buttons":1})).await?;
                    sleep(Duration::from_millis(200)).await;
                }
                self.capture(name).await?;
            }
            self.call(
                "Input.dispatchMouseEvent",
                json!({"type":kind,"x":x,"y":y,"button":"left","clickCount":1}),
            )
            .await?;
            sleep(Duration::from_millis(130)).await;
        }
        Ok(())
    }
    async fn viewport(&mut self, width: u32, height: u32) -> Result<()> {
        self.call(
            "Emulation.setDeviceMetricsOverride",
            json!({"width":width,"height":height,"deviceScaleFactor":0,"mobile":false}),
        )
        .await?;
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
    tokio::time::timeout(Duration::from_secs(125), smoke()).await?
}
async fn smoke() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let data = tmp.path().join("data");
    fs::create_dir_all(&data)?;
    let sessions = if env::var_os("WINSHAW_TEST_PLATFORM").is_none() {
        vec![
            seed_ssh(tmp.path()).await?,
            json!({"id":"api","name":"API-Gateway-02","username":"ops","host":"192.0.2.16","port":22,"auth":"password","group":"开发测试","remoteSystem":{"family":"linux","distribution":"debian"}}),
            json!({"id":"staging","name":"master-预发布环境-ARM64-03","username":"admin","host":"192.0.2.25","port":22,"auth":"password","group":"开发测试","remoteSystem":{"family":"linux","distribution":"rocky"}}),
        ]
    } else {
        vec![]
    };
    let assistant = if env::var_os("WINSHAW_TEST_PLATFORM").is_none() {
        Some(seed_assistant(&data).await?)
    } else {
        None
    };
    fs::write(
        data.join("state.json"),
        json!({"version":1,"groups":["开发测试"],"sessions":sessions}).to_string(),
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
        assert_eq!(docker(&["exec", &c.0, "id", "-g"], None)?, "10001");
        // Existing volumes must stay private and writable by the same user.
        assert_eq!(
            docker(&["exec", &c.0, "stat", "-c", "%u:%g %a", "/data"], None)?,
            "10001:10001 700"
        );
        docker(&["exec", &c.0, "test", "-x", "/bin/bash"], None)?;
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
    // egui uses ResizeObserver's device pixel box. Scale the browser itself so
    // the backing canvas and devicePixelRatio agree, also after a resize.
    let scale = if env::var_os("WINSHAW_TEST_RETINA").is_some() {
        2
    } else {
        1
    };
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
        .arg(format!("--force-device-scale-factor={scale}"))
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
    b.viewport(1300, 828).await?;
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
    b.call(
        "Input.dispatchMouseEvent",
        json!({"type":"mouseMoved","x":1020,"y":38}),
    )
    .await?;
    sleep(Duration::from_millis(350)).await;
    b.capture("home").await?;
    b.click(79, 287).await?;
    b.capture("folded-groups").await?;
    b.click(86, 324).await?;
    if env::var_os("WINSHAW_TEST_IMAGES").is_some() {
        b.menus("light").await?;
    }
    if let Some(mut requests) = assistant {
        b.click(1110, 200).await?;
        b.capture("ai-home").await?;
        b.click(1240, 124).await?;
        b.click(660, 469).await?;
        b.call("Input.insertText", json!({"text":"browser-fixture"}))
            .await?;
        b.click(966, 638).await?;
        b.click(1240, 124).await?;
        b.capture("ai-config").await?;
        let config_file = data.join("ai.json");
        let original = fs::read(&config_file)?;
        let initial: V = serde_json::from_slice(&original)?;
        assert!(initial["encryptedApiKey"].is_string());
        b.click(850, 638).await?;
        b.capture("ai-test-error").await?;
        b.click(967, 294).await?;
        b.click(850, 638).await?;
        let probe = tokio::time::timeout(Duration::from_secs(2), requests.recv())
            .await?
            .context("AI connection test")?;
        assert_eq!(
            probe["messages"],
            json!([{"role":"user","content":"请只回复 OK"}])
        );
        b.capture("ai-test-success").await?;
        assert_eq!(fs::read(&config_file)?, original);
        b.click(966, 638).await?;
        let saved: V = serde_json::from_slice(&fs::read(&config_file)?)?;
        assert!(saved["baseUrl"].as_str().unwrap().ends_with("/v1"));
        assert_eq!(saved["encryptedApiKey"], initial["encryptedApiKey"]);
        // Save two additional presets. No test or chat traffic goes to either service.
        for (x, name) in [(335, "DeepSeek"), (451, "OpenAI")] {
            b.click(1240, 124).await?;
            b.click(x, 516).await?;
            b.click(966, 638).await?;
            let added: V = serde_json::from_slice(&fs::read(&config_file)?)?;
            assert_eq!(added["profileName"], name);
            assert!(added["encryptedApiKey"].is_null());
        }
        b.click(1240, 124).await?;
        b.capture("ai-profiles").await?;
        b.key("Escape", 27).await?;
        b.click(1030, 740).await?;
        b.capture("ai-picker").await?;
        b.click(1045, 630).await?;
        let switched: V = serde_json::from_slice(&fs::read(&config_file)?)?;
        assert_eq!(switched["profileId"], saved["profileId"]);
        assert_eq!(switched["encryptedApiKey"], saved["encryptedApiKey"]);
        assert!(requests.try_recv().is_err());
        b.click(1176, 26).await?;
        b.capture("ai-dark").await?;
        b.click(1240, 124).await?;
        b.click(350, 332).await?;
        b.capture("ai-profiles-dark").await?;
        b.click(497, 240).await?;
        b.capture("ai-delete-confirm").await?;
        assert_eq!(
            serde_json::from_slice::<V>(&fs::read(&config_file)?)?,
            switched
        );
        b.click(461, 540).await?;
        let after: V = serde_json::from_slice(&fs::read(&config_file)?)?;
        assert_eq!(after["profileId"], saved["profileId"]);
        assert_eq!(after["otherProfiles"].as_array().unwrap().len(), 1);
        assert_eq!(after["otherProfiles"][0]["profileName"], "DeepSeek");
        b.click(1176, 26).await?;
        b.viewport(1060, 700).await?;
        sleep(Duration::from_millis(440)).await;
        b.capture("ai-compact").await?;
        b.viewport(1300, 828).await?;
        sleep(Duration::from_millis(400)).await;
        b.click(1240, 26).await?;
        b.click(523, 232).await?;
        sleep(Duration::from_millis(450)).await;
        b.click(1240, 26).await?;
        b.capture("ai-shell").await?;
        b.click(1020, 685).await?;
        b.call(
            "Input.insertText",
            json!({"text":"怎么查看磁盘占用最大的目录？"}),
        )
        .await?;
        b.click(1259, 741).await?;
        sleep(Duration::from_millis(300)).await;
        b.capture("ai-answer").await?;
        b.click(1246, 410).await?;
        b.capture("ai-preview").await?;
        b.click(898, 160).await?;
        let request = tokio::time::timeout(Duration::from_secs(2), requests.recv())
            .await?
            .context("first prompt")?;
        assert_eq!(
            request["messages"][1]["content"],
            "怎么查看磁盘占用最大的目录？"
        );
        b.click(1020, 685).await?;
        b.call("Input.insertText", json!({"text":"只看当前分区呢？"}))
            .await?;
        b.click(1259, 741).await?;
        b.capture("ai-followup").await?;
        let second = tokio::time::timeout(Duration::from_secs(2), requests.recv())
            .await?
            .context("follow up")?;
        assert_eq!(second["messages"][2]["role"], "assistant");
        assert_eq!(second["messages"][3]["content"], "只看当前分区呢？");
        b.drag(252, 155, 311, 155, false, "ai-selection").await?;
        b.click(1226, 651).await?;
        b.capture("ai-quote").await?;
        assert!(
            requests.try_recv().is_err(),
            "attaching a selection sent a request"
        );
        b.click(1020, 685).await?;
        b.call("Input.insertText", json!({"text":"解释选区"}))
            .await?;
        b.click(1259, 741).await?;
        let third = tokio::time::timeout(Duration::from_secs(2), requests.recv())
            .await?
            .context("quote")?;
        let msg = third["messages"][5]["content"]
            .as_str()
            .context("missing quote")?;
        assert!(
            msg.contains("解释选区") && msg.contains("bash"),
            "selection missing: {msg}"
        );
        b.click(1240, 26).await?;
        b.click(375, 119).await?;
    } else {
        b.click(1240, 26).await?;
        b.capture("ai-unconfigured").await?;
        b.click(1010, 742).await?;
        b.capture("ai-setup").await?;
        b.key("Escape", 27).await?;
        b.click(1240, 26).await?;
    }
    if container.is_none() {
        if env::var_os("WINSHAW_TEST_IMAGES").is_some() {
            // Exercise mixed-script names at the minimum Mac window size.
            b.viewport(1060, 700).await?;
            sleep(Duration::from_millis(550)).await;
            b.capture("home-compact").await?;
            b.viewport(1300, 828).await?;
            sleep(Duration::from_millis(450)).await;
        }
        b.click(1176, 26).await?;
        b.capture("home-dark").await?;
        if env::var_os("WINSHAW_TEST_IMAGES").is_some() {
            b.menus("dark").await?;
        }
        let dark: V = serde_json::from_slice(&fs::read(data.join("state.json"))?)?;
        assert_eq!(dark["settings"]["theme"], "dark");
        b.click(1176, 26).await?;
        b.click(366, 337).await?;
        sleep(Duration::from_millis(400)).await;
        b.capture("ssh-prompt").await?;
        // A cancellation must not leave a modal in front of either reconnect button.
        b.call("Input.insertText", json!({"text":"discard-me"}))
            .await?;
        b.click(718, 502).await?;
        b.capture("ssh-cancel").await?;
        b.click(770, 476).await?;
        sleep(Duration::from_millis(280)).await;
        b.capture("ssh-retry").await?;
        b.key("Escape", 27).await?;
        b.capture("ssh-escape").await?;
        b.click(433, 74).await?;
        sleep(Duration::from_millis(260)).await;
        b.call("Input.insertText", json!({"text":"fixture-invalid"}))
            .await?;
        b.key("Enter", 13).await?;
        sleep(Duration::from_millis(350)).await;
        b.capture("ssh-error").await?;
        b.key("Escape", 27).await?;
        b.click(431, 74).await?;
        sleep(Duration::from_millis(300)).await;
        b.capture("ssh-after-error").await?;
        b.call("Input.insertText", json!({"text":"test-only"}))
            .await?;
        b.capture("ssh-masked").await?;
        b.key("Enter", 13).await?;
        sleep(Duration::from_millis(500)).await;
        b.capture("ssh-connected").await?;
        b.click(1176, 26).await?;
        b.capture("ssh-dark").await?;
        b.context_menu(316, 120, "tab-menu-dark").await?;
        b.key("Escape", 27).await?;
        b.click(1176, 26).await?;
        b.context_menu(139, 363, "session-menu").await?;
        b.key("Escape", 27).await?;
        let after: V = serde_json::from_slice(&fs::read(data.join("state.json"))?)?;
        assert!(
            after["sessions"][0]["lastConnected"].as_u64().unwrap_or(0) > 1,
            "password did not open the SSH session"
        );
        assert!(!data.join("secrets.json").exists());
        b.click(681, 72).await?;
        sleep(Duration::from_millis(420)).await;
        b.capture("ssh-files").await?;
        b.click(843, 360).await?;
        b.click(1084, 157).await?;
        b.capture("ssh-transfer-dialog").await?;
        b.click(841, 509).await?;
        sleep(Duration::from_millis(350)).await;
        b.capture("ssh-download").await?;
        assert_eq!(fs::read(tmp.path().join("work/应用日志.log"))?, b"test");
        b.click(842, 394).await?;
        b.click(843, 294).await?;
        b.capture("ssh-delete-dialog").await?;
        b.click(841, 510).await?;
        sleep(Duration::from_millis(350)).await;
        b.capture("ssh-delete-done").await?;
        assert!(!tmp.path().join("sftp/今日归档").exists());
        assert!(tmp.path().join("sftp/历史记录").exists());
        if env::var_os("WINSHAW_TEST_IMAGES").is_some() {
            b.click(630, 74).await?;
            b.click(445, 119).await?;
            b.drag(478, 119, 298, 119, false, "drag-local").await?;
            b.capture("local-first").await?;
            b.drag(430, 119, 320, 119, false, "drag-ssh").await?;
            b.capture("ssh-first").await?;
            b.click(553, 119).await?; // Close the local tab.
        }
        b.click(410, 120).await?; // Close the mixed-script SSH tab.
        b.capture("after-close").await?;
    }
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
    let saved = &v["sessions"][sessions.len()];
    assert_eq!(saved["host"], "127.0.0.1");
    assert_eq!(saved["group"], "开发测试");
    assert!(!v.to_string().contains("one-time-only"));
    assert!(!data.join("secrets.json").exists());
    b.click(410, 120).await?;
    sleep(Duration::from_millis(420)).await;
    b.capture("shell").await?;
    b.context_menu(316, 119, "tab-menu").await?;
    // Duplicate the local terminal via the trailing padding of the first row.
    b.click(419, 163).await?;
    b.capture("tab-copy").await?;
    b.context_menu(458, 119, "tab-menu-multiple").await?;
    b.key("Escape", 27).await?;
    // Track each PTY through repeated drops. A focus error, duplicate session
    // or reconnect changes the sequence observed by the shells.
    for (n, x) in [314, 455, 556, 699, 842, 985].into_iter().enumerate() {
        b.click(x, 119).await?;
        b.click(479, 212).await?;
        b.call(
            "Input.insertText",
            json!({"text":format!("pane={}; PS1='$ '; printf '\\033[2J\\033[H'",n+1)}),
        )
        .await?;
        b.key("Enter", 13).await?;
    }
    b.capture("six-tabs").await?;
    // Split #2 under #1 even though it came from the group containing #6.
    // Returning each title must also restore the previous input destination.
    b.drag(310, 119, 1250, 425, false, "return-setup-two")
        .await?;
    b.drag(453, 119, 1030, 695, false, "return-setup-three")
        .await?;
    b.capture("return-three").await?;
    for (x, y, name) in [(970, 451, "two"), (931, 151, "single")] {
        b.drag(x, y, 580, 116, false, &format!("return-preview-{name}"))
            .await?;
        b.call("Input.insertText", json!({"text":"echo $pane >> restored"}))
            .await?;
        b.key("Enter", 13).await?;
        b.capture(&format!("return-{name}")).await?;
    }
    let restored = if let Some(c) = &container {
        docker(&["exec", &c.0, "cat", "/data/workspace/restored"], None)?
    } else {
        fs::read_to_string(tmp.path().join("work/restored"))?
    };
    assert_eq!(restored.trim(), "1\n6");
    for (from, x, y, name) in [
        (310, 1250, 425, "right"),
        (453, 500, 695, "below-left"),
        (596, 1035, 695, "below-right"),
        (739, 264, 280, "top-left"),
        (882, 264, 590, "bottom-left"),
    ] {
        b.drag(from, 119, x, y, false, &format!("preview-{name}"))
            .await?;
        b.capture(&format!("split-{name}")).await?;
    }
    for (x, y) in [
        (368, 240),
        (627, 240),
        (990, 240),
        (368, 580),
        (627, 580),
        (990, 580),
    ] {
        b.click(x, y).await?;
        b.call(
            "Input.insertText",
            json!({"text":"echo $pane>>panes;stty size"}),
        )
        .await?;
        b.key("Enter", 13).await?;
    }
    b.capture("six-panes").await?;
    let read_proof = || -> Result<String> {
        if let Some(c) = &container {
            docker(&["exec", &c.0, "cat", "/data/workspace/panes"], None)
        } else {
            Ok(fs::read_to_string(tmp.path().join("work/panes"))?)
        }
    };
    assert_eq!(read_proof()?.trim(), "4\n6\n1\n5\n2\n3");
    b.click(203, 74).await?;
    b.capture("arrange-menu").await?;
    b.click(255, 219).await?;
    // Recheck identities in the 3x2 grid, then confirm that the last focused
    // shell occupies the entire workspace once we merge all groups.
    for y in [250, 560] {
        for x in [380, 750, 1100] {
            b.click(x, y).await?;
            b.call(
                "Input.insertText",
                json!({"text":"echo $pane >> panes; tty"}),
            )
            .await?;
            b.key("Enter", 13).await?;
        }
    }
    b.capture("tile-six").await?;
    b.click(203, 74).await?;
    b.click(255, 310).await?;
    b.click(350, 240).await?;
    b.call("Input.insertText", json!({"text":"echo $pane >> panes"}))
        .await?;
    b.key("Enter", 13).await?;
    b.capture("merged").await?;
    assert_eq!(
        read_proof()?.trim(),
        "4\n6\n1\n5\n2\n3\n1\n2\n3\n4\n5\n6\n6"
    );
    for x in [1090, 947, 804, 661] {
        b.click(x, 119).await?;
    }
    b.click(518, 119).await?;
    b.click(473, 212).await?;
    // Only the shell completing the filename and retaining focus for Enter can pass.
    if let Some(c) = &container {
        docker(
            &["exec", &c.0, "touch", "/data/workspace/terminal-proof"],
            None,
        )?;
    } else {
        fs::write(tmp.path().join("work/terminal-proof"), "")?;
    }
    for ch in "echo ready > terminal-pro".chars() {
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
    b.key("Tab", 9).await?;
    b.key("Enter", 13).await?;
    sleep(Duration::from_millis(400)).await;
    b.capture("typed").await?;
    if env::var_os("WINSHAW_TEST_IMAGES").is_some() {
        // Reproduce a tab-separated ls row at 14px, after 48 columns.
        b.click(1240, 74).await?;
        b.call("Input.insertText", json!({"text":r#"printf '\033[2J\033[H项目\t\t\tDesktop\t\t\tGolandProjects\t\tModelWhale\n'"#})).await?;
        b.key("Enter", 13).await?;
        for count in 1..=2 {
            for kind in ["mouseMoved", "mousePressed", "mouseReleased"] {
                b.call(
                    "Input.dispatchMouseEvent",
                    json!({"type":kind,"x":if scale == 1 {638} else {662},"y":156,"button":"left","clickCount":count}),
                )
                .await?;
                sleep(Duration::from_millis(28)).await;
            }
        }
        b.capture("ls-word").await?;
        b.click(1150, 74).await?;
        b.call("Input.insertText", json!({"text":r#"for i in {1..80}; do printf '\033[1;32mOK\033[m   \033[1;34mnode-%02d\033[m    运行正常    \033[1;36m/var/log\033[m   \033[34;42mtmp\033[m\n' "$i"; done"#})).await?;
        b.key("Enter", 13).await?;
        b.capture("terminal-ansi").await?;
        for count in 1..=3 {
            for kind in ["mouseMoved", "mousePressed", "mouseReleased"] {
                b.call(
                    "Input.dispatchMouseEvent",
                    json!({"type":kind,"x":310,"y":155,"button":"left","clickCount":count}),
                )
                .await?;
                sleep(Duration::from_millis(28)).await;
            }
            if count == 2 {
                b.capture("selected-word").await?;
            }
        }
        b.capture("selected-line").await?;
        b.click(1008, 74).await?;
        b.call("Input.insertText", json!({"text":"NODE-58"}))
            .await?;
        b.key("Enter", 13).await?;
        b.capture("terminal-find").await?;
        b.key("Escape", 27).await?;
        b.drag(860, 674, 249, 198, true, "terminal-selection")
            .await?;
        b.click(410, 120).await?;
        b.drag(468, 119, 288, 119, false, "tab-drag").await?;
        b.capture("tab-drop").await?;
        b.click(375, 119).await?;
    }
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
