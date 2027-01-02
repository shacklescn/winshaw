use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use russh::{
    keys::{Algorithm, PrivateKey},
    server,
};
#[path = "support/ssh.rs"]
mod ssh;
use serde_json::{json, Value as V};
use ssh::Fixture;
use std::{path::Path, sync::Arc, time::Duration};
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
    std::fs::create_dir(home.join("中文目录"))?;
    tx.send(json!({"op":"input","tab":"local","data":"/bin/ls -1; echo __DONE\"_LS__\"\r"}))
        .await?;
    while !String::from_utf8_lossy(&bytes).contains("__DONE_LS__") {
        bytes.extend(B64.decode(event(&mut rx, "terminal").await?["data"].as_str().unwrap())?);
    }
    assert!(
        String::from_utf8_lossy(&bytes).contains("中文目录"),
        "{}",
        String::from_utf8_lossy(&bytes)
    );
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

#[tokio::test]
async fn ssh_auth_host_change_and_sftp() -> Result<()> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let k1 = key();
    let k2 = key();
    tokio::spawn(async move {
        for host in [k1.clone(), k1, k2.clone(), k2] {
            let (stream, _) = listener.accept().await.unwrap();
            let config = ssh::config(host);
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
                let closed = event(&mut rx, "closed").await?;
                assert_eq!(closed["cancelled"], true, "{closed}");
                assert_eq!(closed["message"], "");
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
                        assert_eq!(job["arrival"]["dir"], json!(dest));
                        assert_eq!(job["arrival"]["path"], json!(dest.join("示例.bin")));
                        assert_ne!(job["arrival"]["side"], side);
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

#[tokio::test]
async fn ssh_remote_forward_accepts_channel_and_delivers_data() -> Result<()> {
    use tokio::io::AsyncReadExt;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let target = TcpListener::bind("127.0.0.1:0").await?;
    let mut p = profile(listener.local_addr()?.port());
    p["tunnels"] = json!([{
        "kind":"remote", "bindPort":18080,
        "targetHost":"127.0.0.1", "targetPort":target.local_addr()?.port()
    }]);
    let dir = tempfile::tempdir()?;
    let mut db = init(dir.path())?;
    db.apply("saveSession", json!({"input":p,"secret":"test-only"}))?;
    tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let config = Arc::new(ssh::config(key()));
        let session = server::run_stream(config, stream, Fixture::default())
            .await
            .unwrap();
        let _ = session.await;
    });
    let (tx, mut rx) = start(Arc::new(Mutex::new(db)));
    tx.send(json!({"op":"connect","tab":"t","id":"test"}))
        .await?;
    let prompt = event(&mut rx, "prompt").await?;
    tx.send(json!({"op":"answer","id":prompt["id"],"ok":true}))
        .await?;
    event(&mut rx, "ready").await?;
    let mut message = [0; 6];
    tokio::time::timeout(Duration::from_secs(5), async {
        target.accept().await?.0.read_exact(&mut message).await
    })
    .await??;
    assert_eq!(&message, b"tunnel");
    tx.send(json!({"op":"disconnect","tab":"t"})).await?;
    event(&mut rx, "closed").await?;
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
async fn assistant_streams_followups_and_masks_key_across_events() -> Result<()> {
    use axum::{routing::post, Json, Router};
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let api = Router::new().route(
        "/v1/chat/completions",
        post(|Json(body): Json<V>| async move {
            assert_eq!(body["stream"], true);
            assert_eq!(body["messages"][2]["content"], "previous answer");
            let chunks = ["结果 test-", "only 完成"].map(|s| {
                format!(
                    "data: {}\r\n\r\n",
                    json!({"choices":[{"delta":{"content":s}}]})
                )
            });
            (
                [("content-type", "text/event-stream; charset=utf-8")],
                format!("{}data: [DONE]\n\n", chunks.concat()),
            )
        }),
    );
    let task = tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });
    let dir = tempfile::tempdir()?;
    let mut db = init(dir.path())?;
    db.apply("saveAi", json!({"provider":"compatible","baseUrl":format!("http://127.0.0.1:{port}/v1"),"model":"local-model","apiKey":"test-only","stream":true}))?;
    let (tx, mut rx) = start(Arc::new(Mutex::new(db)));
    assert_eq!(event(&mut rx, "state").await?["ai"]["stream"], true);
    tx.send(json!({"op":"askAi","mode":"ask","prompt":"follow up","history":[{"prompt":"q","reply":"previous answer"}],"seq":4})).await?;
    let progress = event(&mut rx, "aiPartial").await?;
    assert_eq!(progress["seq"], 4);
    assert!(!progress.to_string().contains("test-"));
    assert_eq!(event(&mut rx, "ai").await?["text"], "结果 *** 完成");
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

async fn delete_event(rx: &mut mpsc::Receiver<V>, done: bool) -> Result<V> {
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let m = rx.recv().await.context("client stopped")?;
            if m["event"] == "progress" && m["kind"] == "remove" && (m["done"] == true) == done {
                return Ok(m);
            }
            if matches!(m["event"].as_str(), Some("error" | "closed" | "refresh")) {
                bail!("untracked deletion: {m}")
            }
        }
    })
    .await?
}

#[tokio::test]
async fn remote_directory_removal_reports_completion_and_handles_links() -> Result<()> {
    use std::{
        fs,
        os::unix::{fs::symlink, net::UnixListener},
    };
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("待删除");
    let nested = root.join("子 目录");
    fs::create_dir_all(&nested)?;
    let keep = tmp.path().join("保留");
    fs::create_dir(&keep)?;
    fs::write(keep.join("important"), b"safe")?;
    for i in 0..80 {
        fs::write(nested.join(i.to_string()), b"data")?;
    }
    symlink(&keep, nested.join("link"))?;
    symlink(&root, root.join("loop"))?;
    let _sock = UnixListener::bind(root.join("socket"))?;
    let (tx, mut rx) = deletion_client(tmp.path(), false).await?;
    let request = json!({"op":"remove","path":root,"side":"remote","tab":"del","request":"form"});
    tx.send(request.clone()).await?;
    let started = delete_event(&mut rx, false).await?;
    let finished = delete_event(&mut rx, true).await?;
    assert_eq!(started["id"], finished["id"]);
    assert_eq!(finished["removed"], 85, "{finished}");
    assert_eq!(finished["success"], true);
    assert!(!root.exists());
    assert_eq!(fs::read(keep.join("important"))?, b"safe");
    tx.send(request.clone()).await?;
    assert_eq!(delete_event(&mut rx, true).await?["success"], false);
    tx.send(json!({"op":"list","path":keep,"side":"remote","tab":"del","seq":8}))
        .await?;
    assert_eq!(
        event(&mut rx, "list").await?["items"][0]["name"],
        "important"
    );
    Ok(())
}

async fn deletion_client(path: &Path, stall: bool) -> Result<(mpsc::Sender<V>, mpsc::Receiver<V>)> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let mut db = init(path)?;
    db.apply(
        "saveSession",
        json!({"input":profile(listener.local_addr()?.port())}),
    )?;
    tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let config = ssh::config(key());
        let mut fixture = Fixture::default();
        fixture.stall_sftp = stall;
        let session = server::run_stream(Arc::new(config), stream, fixture)
            .await
            .unwrap();
        let _ = session.await;
    });
    let (tx, mut rx) = start(Arc::new(Mutex::new(db)));
    tx.send(json!({"op":"connect","tab":"del","id":"test"}))
        .await?;
    let trust = event(&mut rx, "prompt").await?;
    tx.send(json!({"op":"answer","id":trust["id"],"ok":true}))
        .await?;
    let prompt = event(&mut rx, "prompt").await?;
    assert_eq!(prompt["dialog"]["password"], true);
    tx.send(json!({"op":"answer","id":prompt["id"],"ok":true,"value":"test-only"}))
        .await?;
    event(&mut rx, "ready").await?;

    Ok((tx, rx))
}

#[tokio::test]
async fn stalled_sftp_delete_can_be_stopped_without_blocking_other_operations() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (tx, mut rx) = deletion_client(tmp.path(), true).await?;
    let request =
        json!({"op":"remove","path":tmp.path().join("test-only"),"side":"remote","tab":"del"});
    tx.send(request.clone()).await?;
    let started = delete_event(&mut rx, false).await?;
    tx.send(json!({"op":"list","side":"local","path":tmp.path(),"seq":12}))
        .await?;
    assert_eq!(event(&mut rx, "list").await?["seq"], 12);
    tx.send(json!({"op":"control","action":"cancel","id":started["id"]}))
        .await?;
    let cancelled = delete_event(&mut rx, true).await?;
    assert_eq!(cancelled["id"], started["id"]);
    assert_eq!(cancelled["success"], false);
    assert!(cancelled["message"]
        .as_str()
        .unwrap()
        .contains("已停止删除"));
    tx.send(request).await?;
    let started = delete_event(&mut rx, false).await?;
    tx.send(json!({"op":"disconnect","tab":"del"})).await?;
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let m = rx.recv().await.unwrap();
            if m["event"] == "progress" && m["id"] == started["id"] && m["done"] == true {
                assert_eq!(m["success"], false);
                assert!(m["message"].as_str().unwrap().contains("连接已断开"));
                break;
            }
        }
    })
    .await?;
    Ok(())
}

#[tokio::test]
#[ignore = "waits for a nonresponding SFTP subsystem to time out"]
async fn unresponsive_sftp_remove_times_out_and_releases_the_queue() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (tx, mut rx) = deletion_client(tmp.path(), true).await?;
    tx.send(
        json!({"op":"remove","path":tmp.path().join("test-timeout"),"side":"remote","tab":"del"}),
    )
    .await?;
    let first = delete_event(&mut rx, false).await?;
    let finished = tokio::time::timeout(Duration::from_secs(25), async {
        loop {
            let m = rx.recv().await.context("client stopped")?;
            if m["event"] == "progress" && m["id"] == first["id"] && m["done"] == true {
                return anyhow::Ok(m);
            }
        }
    })
    .await??;
    assert_eq!(finished["success"], false);
    assert_eq!(finished["removed"], 0);
    tx.send(json!({"op":"list","side":"local","path":tmp.path(),"seq":23}))
        .await?;
    assert_eq!(event(&mut rx, "list").await?["seq"], 23);
    Ok(())
}

#[tokio::test]
async fn cancelled_password_is_distinct_from_a_failed_login() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let mut db = init(tmp.path())?;
    db.apply(
        "saveSession",
        json!({"input":profile(listener.local_addr()?.port())}),
    )?;
    tokio::spawn(async move {
        let host = key();
        for _ in 0..2 {
            let (stream, _) = listener.accept().await.unwrap();
            let config = ssh::config(host.clone());
            tokio::spawn(async move {
                if let Ok(connection) =
                    server::run_stream(Arc::new(config), stream, Fixture::default()).await
                {
                    let _ = connection.await;
                }
            });
        }
    });
    let (tx, mut rx) = start(Arc::new(Mutex::new(db)));
    for cancel in [true, false] {
        tx.send(json!({"op":"connect","tab":"a","id":"test"}))
            .await?;
        if cancel {
            let host = event(&mut rx, "prompt").await?;
            tx.send(json!({"op":"answer","id":host["id"],"ok":true}))
                .await?;
        }
        let prompt = event(&mut rx, "prompt").await?;
        assert_eq!(prompt["dialog"]["password"], true);
        tx.send(json!({"op":"answer","id":prompt["id"],"ok":!cancel,"value":"fixture-invalid"}))
            .await?;
        let closed = event(&mut rx, "closed").await?;
        assert_eq!(closed["cancelled"], cancel, "{closed}");
        assert_eq!(closed["message"] == "", cancel);
    }
    Ok(())
}

#[test]
fn assistant_key_follows_paths_but_requires_consent_for_new_origins() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut db = init(dir.path())?;
    let config = |url: &str| json!({"provider":"compatible","baseUrl":url,"model":"local"});
    let mut initial = config("https://TEST.example:443");
    initial["apiKey"] = "fake-test-key".into();
    db.apply("saveAi", initial)?;
    let key = || -> Result<V> {
        let saved: V = serde_json::from_slice(&std::fs::read(dir.path().join("ai.json"))?)?;
        Ok(saved["encryptedApiKey"].clone())
    };
    let sealed = key()?;
    assert!(sealed.is_string());
    db.apply("saveAi", config("https://test.example/v1/"))?;
    assert_eq!(key()?, sealed);
    for address in [
        "https://test.example:8443/v1",
        "https://test.example.other/v1",
        "http://127.0.0.1:8080/v1",
    ] {
        let mut changed = config(address);
        assert!(db.apply("saveAi", changed.clone()).is_err());
        changed["confirmOrigin"] = "https://unrelated.example".into();
        assert!(db.apply("saveAi", changed).is_err());
    }
    let mut changed = config("https://other.example/v1");
    changed["confirmOrigin"] = "https://other.example".into();
    db.apply("saveAi", changed)?;
    assert_eq!(key()?, sealed);
    let mut clear = config("https://test.example/v1");
    clear["clear"] = true.into();
    db.apply("saveAi", clear)?;
    assert!(key()?.is_null());
    Ok(())
}

#[tokio::test]
async fn assistant_test_uses_unsaved_settings_without_touching_disk_or_chat() -> Result<()> {
    use axum::{http::HeaderMap, routing::post, Json, Router};
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let base = format!("http://{}", listener.local_addr()?);
    let (seen, mut calls) = mpsc::channel(8);
    let api = Router::new()
        .route(
            "/v1/chat/completions",
            post(move |headers: HeaderMap, Json(body): Json<V>| {
                let seen = seen.clone();
                async move {
                    let auth = headers
                        .get("authorization")
                        .map(|h| h.to_str().unwrap().to_owned());
                    seen.send((auth, body)).await.unwrap();
                    Json(json!({"choices":[{"message":{"content":"test answer"}}]}))
                }
            }),
        )
        .route(
            "/chat/completions",
            post(|| async { "<html>private upstream text</html>" }),
        );
    let task = tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });
    let dir = tempfile::tempdir()?;
    let mut db = init(dir.path())?;
    db.apply(
        "saveAi",
        json!({"provider":"compatible","baseUrl":base,"model":"old","apiKey":"old-fixture"}),
    )?;
    let path = dir.path().join("ai.json");
    let before = std::fs::read(&path)?;
    let (tx, mut rx) = start(Arc::new(Mutex::new(db)));
    event(&mut rx, "state").await?;
    tx.send(json!({"op":"askAi","mode":"ask","prompt":"hello","seq":9}))
        .await?;
    let failure = event(&mut rx, "error").await?;
    assert!(
        failure["message"].as_str().unwrap().contains("网页"),
        "{failure}"
    );
    assert!(!failure.to_string().contains("private upstream"));
    for (seq, key, clear, expected) in [
        (1, "", false, Some("Bearer old-fixture")),
        (2, "new-fixture", false, Some("Bearer new-fixture")),
        (3, "", true, None),
    ] {
        tx.send(json!({"op":"testAi","provider":"compatible","baseUrl":format!("{base}/v1"),"model":"new","apiKey":key,"clear":clear,"seq":seq,"prompt":"private-user-message","context":"private-log","history":[{"prompt":"private","reply":"private"}]})).await?;
        let result = event(&mut rx, "aiTest").await?;
        assert_eq!(result["seq"], seq);
        assert_eq!(result["ok"], true, "{result}");
        assert!(!result.to_string().contains("fixture"));
        assert!(!result.to_string().contains("test answer"));
        let (auth, body) = calls.recv().await.unwrap();
        assert_eq!(auth.as_deref(), expected);
        assert_eq!(body["model"], "new");
        assert!(!body.to_string().contains("private"));
    }
    tx.send(json!({"op":"testAi","baseUrl":base,"provider":"compatible","model":"old","seq":4}))
        .await?;
    let failure = event(&mut rx, "aiTest").await?;
    assert_eq!(failure["ok"], false);
    assert!(failure["message"].as_str().unwrap().contains("/v1"));
    tx.send(json!({"op":"testAi","baseUrl":"https://other.example/v1","provider":"compatible","model":"old","seq":5})).await?;
    let denied = event(&mut rx, "aiTest").await?;
    assert_eq!(denied["ok"], false);
    assert!(denied["message"].as_str().unwrap().contains("确认"));
    assert_eq!(std::fs::read(&path)?, before);
    task.abort();
    Ok(())
}

#[tokio::test]
async fn assistant_probe_stream_and_cancellation_do_not_interfere_with_chat() -> Result<()> {
    use axum::{routing::post, Json, Router};
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let base = format!("http://{}/v1", listener.local_addr()?);
    let (notify, mut pending) = mpsc::channel(2);
    let api=Router::new().route("/v1/chat/completions", post(move |Json(body):Json<V>|{
        let notify=notify.clone();
        async move {
            if body["model"] == "delay" {
                notify.send(()).await.unwrap();
                tokio::time::sleep(Duration::from_millis(400)).await;
            }
            if body["model"] == "chat" {
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            assert_eq!(body["stream"],true);
            ([("content-type","text/event-stream")],"data: {\"choices\":[{\"delta\":{\"content\":\"测试成功\"}}]}\n\ndata: [DONE]\n\n")
        }
    }));
    let task = tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });
    let dir = tempfile::tempdir()?;
    let mut db = init(dir.path())?;
    let config = |model: &str| json!({"provider":"compatible","baseUrl":base,"model":model,"stream":true,"op":"testAi","seq":19});
    db.apply("saveAi", config("chat"))?;
    let (tx, mut rx) = start(Arc::new(Mutex::new(db)));
    event(&mut rx, "state").await?;
    tx.send(config("instant")).await?;
    // Test traffic must not generate chat deltas.
    let result = tokio::time::timeout(Duration::from_secs(3), rx.recv())
        .await?
        .unwrap();
    assert_eq!(result["event"], "aiTest");
    assert_eq!(result["stream"], true);
    assert_eq!(result["ok"], true);
    tx.send(json!({"op":"askAi","mode":"ask","prompt":"hello","seq":19}))
        .await?;
    tx.send(config("delay")).await?;
    tokio::time::timeout(Duration::from_secs(2), pending.recv())
        .await?
        .unwrap();
    tx.send(json!({"op":"cancelAiTest"})).await?;
    assert_eq!(event(&mut rx, "aiPartial").await?["seq"], 19);
    assert_eq!(event(&mut rx, "ai").await?["text"], "测试成功");
    assert!(tokio::time::timeout(Duration::from_millis(500), rx.recv())
        .await
        .is_err());
    task.abort();
    Ok(())
}

#[test]
fn assistant_profiles_keep_keys_separate_across_restarts_and_deletion() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("ai.json");
    let mut db = init(dir.path())?;
    let profile = |name: &str| json!({"profileName":name,"model":"same-model","baseUrl":"https://gateway.example/v1","provider":"compatible"});
    let mut first = profile("DeepSeek");
    first["apiKey"] = "fixture-one".into();
    db.apply("saveAi", first)?;
    // A pre-profile 0.5.6 configuration must work before the next save.
    let mut legacy: V = serde_json::from_slice(&std::fs::read(&path)?)?;
    for key in ["profileId", "profileName", "otherProfiles"] {
        legacy.as_object_mut().unwrap().remove(key);
    }
    std::fs::write(&path, legacy.to_string())?;
    let mut db = init(dir.path())?;
    let old = db.snapshot()["ai"].clone();
    assert_eq!(old["profiles"].as_array().unwrap().len(), 1);
    let id = old["profileId"].clone();
    assert!(id.is_string());
    let mut next = profile("OpenAI");
    next["newProfile"] = true.into();
    let blank = db.apply("saveAi", next)?;
    assert_eq!(blank["ai"]["hasApiKey"], false);
    let second = blank["ai"]["profileId"].clone();
    assert_ne!(second, id);
    let mut edit = profile("OpenAI");
    edit["profileId"] = second.clone();
    edit["apiKey"] = "fixture-two".into();
    edit["stream"] = true.into();
    db.apply("saveAi", edit)?;
    let mut db = init(dir.path())?;
    let current = db.snapshot();
    assert_eq!(current["ai"]["profileId"], second);
    assert_eq!(current["ai"]["profiles"].as_array().unwrap().len(), 2);
    assert!(!current.to_string().contains("encryptedApiKey"));
    assert!(!std::fs::read_to_string(&path)?.contains("fixture-"));
    for (which, secret, stream) in [
        (&id, "fixture-one", false),
        (&second, "fixture-two", true),
        (&id, "fixture-one", false),
    ] {
        let selected = db.apply("selectAi", json!({"profileId":which}))?;
        assert_eq!(&selected["ai"]["profileId"], which);
        let (_, key, body) =
            db.ai_request(json!({"prompt":"hello","mode":"ask","profileId":which}))?;
        assert_eq!(key, secret);
        assert_eq!(body["stream"], stream);
        assert!(!body.to_string().contains("fixture-"));
    }
    let before = std::fs::read(&path)?;
    assert!(db
        .apply("selectAi", json!({"profileId":"unknown"}))
        .is_err());
    assert!(db
        .apply("deleteAi", json!({"profileId":"unknown"}))
        .is_err());
    assert_eq!(std::fs::read(&path)?, before);
    db.apply("deleteAi", json!({"profileId":id}))?;
    let mut db = init(dir.path())?;
    assert_eq!(db.snapshot()["ai"]["profileId"], second);
    assert_eq!(
        db.ai_request(json!({"prompt":"hi","mode":"ask"}))?.1,
        "fixture-two"
    );
    assert!(db
        .ai_request(json!({"prompt":"hi","mode":"ask","profileId":id}))
        .is_err());
    db.apply("deleteAi", json!({"profileId":second}))?;
    assert_eq!(db.snapshot()["ai"]["profiles"], json!([]));
    assert!(!std::fs::read_to_string(&path)?.contains("encryptedApiKey"));
    Ok(())
}
