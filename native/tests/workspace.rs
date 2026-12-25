use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use russh::{
    keys::{Algorithm, PrivateKey, PublicKey},
    server::{self, Auth, Msg, Session},
    Channel, ChannelId, Pty,
};
use serde_json::{json, Value as V};
use std::{collections::HashMap, path::Path, sync::Arc, time::Duration};
use tokio::{
    net::TcpListener,
    sync::{mpsc, Mutex},
};
use winshaw::{start, Store};
fn init(dir: &Path) -> Result<Store> {
    Store::open(dir.into(), dir.join("work"), true)
}
fn profile(port: u16) -> V {
    json!({"id":"test","host":"127.0.0.1","port":port,"username":"dev","name":"测试","auth":"password","group":"开发"})
}
fn key() -> PrivateKey {
    PrivateKey::random(&mut rand10::rng(), Algorithm::Ed25519).unwrap()
}
#[test]
fn state_and_vault_roundtrip() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut db = init(tmp.path())?;
    let material = key().to_openssh(Default::default())?;
    let snapshot = db.apply(
        "addKey",
        json!({"name":"测试","privateKey":material.as_str()}),
    )?;
    let id = &snapshot["keys"][0]["id"];
    let mut p = profile(22);
    p["auth"] = "key".into();
    p["savedKeyId"] = id.clone();
    db.apply("saveSession", json!({"input":p,"secret":"ephemeral-pass"}))?;
    let mut db = init(tmp.path())?;
    assert_eq!(db.credentials("test")?["passphrase"], "ephemeral-pass");
    assert!(db.apply("deleteKey", json!({"id":id})).is_err());
    assert_eq!(
        db.key(id.as_str().unwrap())?["privateKey"],
        material.as_str()
    );
    let exported = db.apply("exportSessions", json!({}))?;
    for file in ["ssh-keys.json", "state.json", "secrets.json"] {
        let s = std::fs::read_to_string(tmp.path().join(file))?;
        assert!(!s.contains("ephemeral-pass") && !s.contains("BEGIN OPENSSH"));
    }
    let payload = String::from_utf8(B64.decode(exported["data"].as_str().unwrap())?)?;
    assert!(!payload.contains("ephemeral-pass") && !payload.contains("BEGIN OPENSSH"));
    Ok(())
}
async fn event(rx: &mut mpsc::Receiver<V>, name: &str) -> Result<V> {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let msg = rx.recv().await.context("disconnected")?;
            if msg["event"] == name {
                return Ok(msg);
            }
            if msg["event"] == "error" || msg["event"] == "closed" {
                bail!("{msg}")
            }
        }
    })
    .await
    .with_context(|| format!("waiting for {name}"))?
}
#[tokio::test]
async fn local_pty_resize_and_file_edit() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let home = dir.path().join("work");
    let (tx, mut rx) = start(Arc::new(Mutex::new(init(dir.path())?)));
    event(&mut rx, "state").await?;
    tx.send(json!({"op":"connect","tab":"local"})).await?;
    event(&mut rx, "ready").await?;
    tx.send(json!({"op":"resize","tab":"local","rows":42,"cols":155}))
        .await?;
    tx.send(json!({"op":"input","tab":"local","data":"stty size\r"}))
        .await?;
    let mut bytes = vec![];
    for _ in 0..30 {
        bytes.extend(B64.decode(event(&mut rx, "terminal").await?["data"].as_str().unwrap())?);
        if String::from_utf8_lossy(&bytes).contains("42 155") {
            break;
        }
    }
    assert!(String::from_utf8_lossy(&bytes).contains("42 155"));
    tx.send(json!({"op":"disconnect","tab":"local"})).await?;
    event(&mut rx, "closed").await?;
    let file = home.join("中文 file");
    std::fs::write(&file, "before")?;
    tx.send(json!({"op":"read","path":file,"side":"local"}))
        .await?;
    let d = event(&mut rx, "editor").await?["doc"].take();
    assert_eq!(d["content"], "before");
    let save = json!({"op":"write","path":file,"side":"local","size":d["size"],"mtime":d["mtime"],"content":"after"});
    tx.send(save.clone()).await?;
    event(&mut rx, "refresh").await?;
    assert_eq!(std::fs::read_to_string(&file)?, "after");
    tx.send(save).await?;
    event(&mut rx, "error").await?;
    Ok(())
}

#[derive(Default)]
struct Fixture {
    channels: HashMap<ChannelId, Channel<Msg>>,
}
impl server::Handler for Fixture {
    type Error = anyhow::Error;
    async fn auth_password(&mut self, u: &str, p: &str) -> Result<Auth> {
        Ok(if u == "dev" && p == "test-only" {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }
    async fn auth_publickey(&mut self, u: &str, _: &PublicKey) -> Result<Auth> {
        Ok(if u == "dev" {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }
    async fn channel_open_session(&mut self, ch: Channel<Msg>, _: &mut Session) -> Result<bool> {
        self.channels.insert(ch.id(), ch);
        Ok(true)
    }
    async fn pty_request(
        &mut self,
        id: ChannelId,
        _: &str,
        _: u32,
        _: u32,
        _: u32,
        _: u32,
        _: &[(Pty, u32)],
        s: &mut Session,
    ) -> Result<()> {
        s.channel_success(id)?;
        Ok(())
    }
    async fn shell_request(&mut self, id: ChannelId, s: &mut Session) -> Result<()> {
        s.channel_success(id)?;
        s.data(id, "SSH ok")?;
        Ok(())
    }
    async fn exec_request(&mut self, id: ChannelId, _: &[u8], s: &mut Session) -> Result<()> {
        s.channel_success(id)?;
        s.data(id, "Linux\nID=ubuntu\n")?;
        s.eof(id)?;
        s.close(id)?;
        Ok(())
    }
    async fn subsystem_request(
        &mut self,
        id: ChannelId,
        name: &str,
        s: &mut Session,
    ) -> Result<()> {
        assert_eq!(name, "sftp");
        let ch = self.channels.remove(&id).unwrap();
        s.channel_success(id)?;
        tokio::spawn(async move {
            use std::process::Stdio;
            let exe = if cfg!(target_os = "macos") {
                "/usr/libexec/sftp-server"
            } else {
                "/usr/lib/openssh/sftp-server"
            };
            let mut p = tokio::process::Command::new(exe)
                .kill_on_drop(true)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let (mut r, mut w) = tokio::io::split(ch.into_stream());
            let mut input = p.stdin.take().unwrap();
            let mut out = p.stdout.take().unwrap();
            tokio::select! {_=tokio::io::copy(&mut r,&mut input)=>{},_=tokio::io::copy(&mut out,&mut w)=>{}}
        });
        Ok(())
    }
}
#[tokio::test]
async fn ssh_auth_host_change_and_sftp() -> Result<()> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let k1 = key();
    let k2 = key();
    tokio::spawn(async move {
        for host in [k1.clone(), k1, k2.clone(), k2] {
            let (stream, _) = listener.accept().await.unwrap();
            let config = server::Config {
                keys: vec![host],
                ..Default::default()
            };
            tokio::spawn(async move {
                if let Ok(session) =
                    server::run_stream(Arc::new(config), stream, Fixture::default()).await
                {
                    let _ = session.await;
                }
            });
        }
    });
    let dir = tempfile::tempdir()?;
    let mut db = init(dir.path())?;
    let p = profile(port);
    db.apply("saveSession", json!({"input":p,"secret":"test-only"}))?;
    let shared = Arc::new(Mutex::new(db));
    let (tx, mut rx) = start(shared.clone());
    let connect = json!({"op":"connect","tab":"t","id":"test"});
    for round in 0..4 {
        if round == 1 {
            let mut db = shared.lock().await;
            let material = key().to_openssh(Default::default())?;
            let keys = db.apply(
                "addKey",
                json!({"name":"temp","privateKey":material.as_str()}),
            )?;
            let mut session = p.clone();
            session["auth"] = "key".into();
            session["savedKeyId"] = keys["keys"][0]["id"].clone();
            db.apply("saveSession", json!({"input":session}))?;
        }
        tx.send(connect.clone()).await?;
        if round != 1 {
            let d = event(&mut rx, "prompt").await?;
            assert_eq!(
                d["dialog"]["title"],
                if round == 0 {
                    "确认服务器身份"
                } else {
                    "主机指纹已改变"
                }
            );
            tx.send(json!({"op":"answer","id":d["id"],"ok":round!=2}))
                .await?;
            if round == 2 {
                event(&mut rx, "closed").await?;
                continue;
            }
        }
        event(&mut rx, "ready").await?;
        let v = event(&mut rx, "terminal").await?;
        assert_eq!(B64.decode(v["data"].as_str().unwrap())?, b"SSH ok");
        if round == 0
            && Path::new(if cfg!(target_os = "macos") {
                "/usr/libexec/sftp-server"
            } else {
                "/usr/lib/openssh/sftp-server"
            })
            .exists()
        {
            let local = dir.path().join("work");
            let remote = dir.path().join("remote");
            std::fs::create_dir(&remote)?;
            let src = local.join("示例.bin");
            let bytes: Vec<u8> = (0..=255).cycle().take(300_000).collect();
            std::fs::write(&src, &bytes)?;
            tx.send(json!({"op":"list","tab":"t","side":"remote","path":remote}))
                .await?;
            let result = event(&mut rx, "list").await?;
            assert_eq!(result["items"], json!([]));
            for (side, path, dest) in [
                ("local", src.clone(), remote.clone()),
                ("remote", remote.join("示例.bin"), local.clone()),
            ] {
                tx.send(json!({"op":"copy","tab":"t","side":side,"path":path,"dest":dest}))
                    .await?;
                loop {
                    let job = event(&mut rx, "progress").await?;
                    if job["done"] == true {
                        assert!(job["message"].as_str().unwrap().contains("完成"), "{job}");
                        break;
                    }
                }
                assert_eq!(std::fs::read(dest.join("示例.bin"))?, bytes);
                if side == "local" {
                    std::fs::remove_file(&src)?;
                }
            }
        }
        tx.send(json!({"op":"disconnect","tab":"t"})).await?;
        event(&mut rx, "closed").await?;
    }
    Ok(())
}

#[test]
fn key_corruption_does_not_block_password_profiles() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("ssh-keys.json");
    std::fs::write(&path, b"invalid")?;
    let mut db = init(dir.path())?;
    assert!(db.snapshot()["keyError"].is_string());
    assert!(db.apply("addKey", json!({"name":"fail-closed"})).is_err());
    db.apply("saveSession", json!({"input":profile(22)}))?;
    assert_eq!(std::fs::read(path)?, b"invalid");
    assert!(db.session("test").is_ok());
    Ok(())
}

#[tokio::test]
async fn assistant_explicit_context_and_cancel() -> Result<()> {
    use axum::{http::HeaderMap, routing::post, Json, Router};
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let api = Router::new().route(
        "/v1/chat/completions",
        post(|h: HeaderMap, Json(body): Json<V>| async move {
            assert_eq!(h["authorization"], "Bearer test-only");
            assert_eq!(body["model"], "local-model");
            let prompt = body["messages"][1]["content"].as_str().unwrap();
            if prompt == "delay" {
                tokio::time::sleep(Duration::from_millis(250)).await;
            } else {
                assert!(prompt.contains("chosen text"));
            }
            Json(json!({"choices":[{"message":{"content":"ok test-only"}}]}))
        }),
    );
    let task = tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });
    let dir = tempfile::tempdir()?;
    let mut db = init(dir.path())?;
    let config = json!({"provider":"compatible","baseUrl":format!("http://127.0.0.1:{port}/v1"),"model":"local-model","apiKey":"test-only"});
    db.apply("saveAi", config)?;
    assert!(!db.snapshot().to_string().contains("test-only"));
    assert!(!std::fs::read_to_string(dir.path().join("ai.json"))?.contains("test-only"));
    let (tx, mut rx) = start(Arc::new(Mutex::new(db)));
    event(&mut rx, "state").await?;
    tx.send(
        json!({"op":"askAi","mode":"command","prompt":"question","context":"chosen text","seq":1}),
    )
    .await?;
    let reply = event(&mut rx, "ai").await?;
    assert_eq!(reply["text"], "ok ***");
    assert_eq!(reply["seq"], 1);
    tx.send(json!({"op":"askAi","mode":"command","prompt":"delay","seq":2}))
        .await?;
    tokio::time::sleep(Duration::from_millis(50)).await;
    tx.send(json!({"op":"cancelAi"})).await?;
    assert!(tokio::time::timeout(Duration::from_millis(400), rx.recv())
        .await
        .is_err());
    task.abort();
    Ok(())
}

#[tokio::test]
async fn selective_export_keeps_groups_and_excludes_private_material() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut db = init(dir.path())?;
    db.apply("createGroup", json!({"name":"空组"}))?;
    db.apply(
        "saveSession",
        json!({"input":profile(22),"secret":"test-secret"}),
    )?;
    let mut p = profile(2222);
    p["id"] = "other".into();
    db.apply("saveSession", json!({"input":p}))?;
    let msg = db.apply(
        "exportSessions",
        json!({"selection":{"groups":["空组"],"sessionIds":["test"]}}),
    )?;
    let bytes = B64.decode(msg["data"].as_str().unwrap())?;
    let exported: V = serde_json::from_slice(&bytes)?;
    assert_eq!(exported["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(exported["groups"], json!(["空组", "开发"]));
    assert!(!exported.to_string().contains("test-secret"));
    let imported = db.apply(
        "importSessions",
        json!({"format":"json","text":exported.to_string()}),
    )?;
    assert_eq!(imported["state"]["sessions"].as_array().unwrap().len(), 3);
    Ok(())
}
