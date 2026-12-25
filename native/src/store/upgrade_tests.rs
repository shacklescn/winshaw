use super::*;

// All data is synthetic. Use a temporary file-backed destination and inject
// the source key so tests never request access to the user's login keychain.
fn open(path: &Path) -> Result<Store> {
    let mut db = Store::open(path.to_owned(), path.join("work"), true)?;
    db.master = Some(Zeroizing::new([7; 32]));
    Ok(db)
}
fn unlock() -> Result<Zeroizing<Vec<u8>>> {
    Ok(Zeroizing::new(b"migration-test-only".to_vec()))
}
fn session(id: &str) -> V {
    json!({"id":id,"name":"测试","host":"127.0.0.1","port":22,"username":"dev","auth":"password"})
}
// Generated independently of the Rust reader with the macOS v10 parameters.
const PASSWORD: &str = "djEwlXaMz6+vWIBH6gZRzoCW3WNyxVSKa0oiC0ZNgahYHd8=";

#[test]
fn upgrade_password_for_new_or_already_opened_preview() -> Result<()> {
    for existing in [false, true] {
        let tmp = tempfile::tempdir()?;
        let old = open(&tmp.path().join("old"))?;
        let state = json!({"version":1,"sessions":[session("a")]});
        old.persist("state.json", &state)?;
        old.persist("secrets.json", &json!({"a":PASSWORD}))?;
        let dir = tmp.path().join("new");
        if existing {
            open(&dir)?.persist("state.json", &state)?;
        }
        let mut db = open(&dir)?;
        db.upgrade_from(&old.dir, unlock)?;
        assert_eq!(db.credentials("a")?["password"], "test-only");
        assert_eq!(read(&old.dir, "secrets.json", V::Null)?["a"], PASSWORD);
        assert!(!db.snapshot().to_string().contains("test-only"));
        assert!(!fs::read_to_string(dir.join("secrets.json"))?.contains("test-only"));
        let mut db = open(&dir)?;
        assert_eq!(db.credentials("a")?["password"], "test-only");
        db.apply("saveSession", json!({"input":session("a"),"clear":true}))?;
        db.upgrade_from(&old.dir, || panic!("must not request access twice"))?;
        assert!(db.credentials("a")?["password"].is_null());
    }
    Ok(())
}

#[test]
fn upgrade_preserves_newer_secrets_and_skips_retargeted_profiles() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let old = open(&tmp.path().join("old"))?;
    let mut db = open(&tmp.path().join("new"))?;
    old.persist(
        "state.json",
        &json!({"version":1,"sessions":[session("a"),session("b"),session("c"),session("d")]}),
    )?;
    old.persist(
        "secrets.json",
        &json!({"a":PASSWORD,"b":PASSWORD,"c":PASSWORD,"d":PASSWORD}),
    )?;
    db.apply(
        "saveSession",
        json!({"input":session("a"),"secret":"edited"}),
    )?;
    let mut b = session("b");
    b["host"] = "other.test".into();
    db.apply("saveSession", json!({"input":b}))?;
    let mut c = session("c");
    c["name"] = "renamed".into();
    db.apply("saveSession", json!({"input":c}))?;
    db.upgrade_from(&old.dir, unlock)?;
    assert_eq!(db.credentials("a")?["password"], "edited");
    assert!(db.credentials("b")?["password"].is_null());
    assert_eq!(db.credentials("c")?["password"], "test-only");
    assert_eq!(db.session("c")?["name"], "renamed");
    assert!(db.session("d").is_err());
    Ok(())
}
#[test]
fn upgrade_keychain_denial_can_retry() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let old = open(&tmp.path().join("old"))?;
    let mut db = open(&tmp.path().join("new"))?;
    old.persist(
        "state.json",
        &json!({"version":1,"sessions":[session("a")]}),
    )?;
    old.persist("secrets.json", &json!({"a":PASSWORD}))?;
    assert!(db.upgrade_from(&old.dir, || bail!("denied")).is_err());
    assert!(!db.dir.join("secrets.json").exists());
    let mut db = open(&db.dir)?;
    db.upgrade_from(&old.dir, unlock)?;
    assert_eq!(db.credentials("a")?["password"], "test-only");
    Ok(())
}

fn legacy_ciphertext(value: &str) -> String {
    use cbc::cipher::{block_padding::Pkcs7, BlockEncryptMut, KeyIvInit};
    let mut bytes = vec![0; value.len() + 16];
    let mut key = [0; 16];
    pbkdf2::pbkdf2_hmac::<sha1::Sha1>(&unlock().unwrap(), b"saltysalt", 1003, &mut key);
    let ciphertext = cbc::Encryptor::<aes::Aes128>::new(&key.into(), &[32; 16].into())
        .encrypt_padded_b2b_mut::<Pkcs7>(value.as_bytes(), &mut bytes)
        .unwrap();
    B64.encode([b"v10".as_slice(), ciphertext].concat())
}

#[test]
fn upgrade_keys_keep_ids_binding_and_saved_phrases() -> Result<()> {
    use russh::keys::{Algorithm, PrivateKey};
    let tmp = tempfile::tempdir()?;
    let old = open(&tmp.path().join("old"))?;
    let mut db = open(&tmp.path().join("new"))?;
    let mut rng = rand10::rng();
    let key = PrivateKey::random(&mut rng, Algorithm::Ed25519)?;
    let raw = key
        .encrypt(&mut rng, "test-phrase")?
        .to_openssh(Default::default())?;
    let mut p = session("a");
    p["auth"] = "key".into();
    p["savedKeyId"] = "original".into();
    old.persist("state.json", &json!({"version":1,"sessions":[p]}))?;
    let mut k = json!({"id":"original","name":"test","algorithm":"ssh-ed25519",
        "fingerprint":key.public_key().fingerprint(HashAlg::Sha256).to_string(),"encrypted":true,
        "createdAt":1234,"hasSavedPassphrase":true});
    let mut payload = k.clone();
    payload["version"] = json!(1);
    payload["privateKey"] = raw.as_str().into();
    payload["passphrase"] = "test-phrase".into();
    k["ciphertext"] = legacy_ciphertext(&payload.to_string()).into();
    old.persist("ssh-keys.json", &json!({"version":1,"keys":[k]}))?;
    db.apply(
        "addKey",
        json!({"name":"test","privateKey":key.to_openssh(Default::default())?.as_str()}),
    )?;
    db.upgrade_from(&old.dir, unlock)?;
    let mut db = open(&db.dir)?;
    assert_eq!(db.snapshot()["keys"].as_array().unwrap().len(), 2);
    assert_eq!(db.session("a")?["savedKeyId"], "original");
    let saved = db.key("original")?;
    assert_eq!(saved["passphrase"], "test-phrase");
    assert!(
        decode_secret_key(text(&saved["privateKey"]), Some(text(&saved["passphrase"]))).is_ok()
    );
    for output in [
        db.snapshot().to_string(),
        fs::read_to_string(db.dir.join("ssh-keys.json"))?,
    ] {
        assert!(!output.contains("test-phrase") && !output.contains("BEGIN OPENSSH"));
    }
    Ok(())
}

#[test]
fn upgrade_partial_failure_only_retries_missing_items() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let old = open(&tmp.path().join("old"))?;
    let mut db = open(&tmp.path().join("new"))?;
    old.persist(
        "state.json",
        &json!({"version":1,"sessions":[session("a"),session("b")]}),
    )?;
    old.persist("secrets.json", &json!({"a":PASSWORD,"b":"corrupt"}))?;
    assert!(db.upgrade_from(&old.dir, unlock).is_err());
    assert_eq!(db.credentials("a")?["password"], "test-only");
    db.apply("saveSession", json!({"input":session("a"),"clear":true}))?;
    old.persist("secrets.json", &json!({"a":PASSWORD,"b":PASSWORD}))?;
    let mut db = open(&db.dir)?;
    db.upgrade_from(&old.dir, unlock)?;
    assert!(db.credentials("a")?["password"].is_null());
    assert_eq!(db.credentials("b")?["password"], "test-only");
    Ok(())
}

#[path = "../../tests/support/ssh.rs"]
mod ssh;

#[tokio::test]
async fn upgrade_saved_key_and_password_connect_without_prompts() -> Result<()> {
    use russh::{
        keys::{Algorithm, PrivateKey},
        server,
    };
    let tmp = tempfile::tempdir()?;
    let old = open(&tmp.path().join("old"))?;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let host = PrivateKey::random(&mut rand10::rng(), Algorithm::Ed25519)?;
    let fingerprint = host.public_key().fingerprint(HashAlg::Sha256).to_string();
    old.persist(
        "hosts.json",
        &json!({(format!("127.0.0.1:{port}")):fingerprint}),
    )?;
    tokio::spawn(async move {
        let config = Arc::new(server::Config {
            keys: vec![host],
            ..Default::default()
        });
        for _ in 0..2 {
            let (stream, _) = listener.accept().await.unwrap();
            let s = server::run_stream(config.clone(), stream, ssh::Fixture::default())
                .await
                .unwrap();
            tokio::spawn(async move {
                let _ = s.await;
            });
        }
    });
    let key = PrivateKey::random(&mut rand10::rng(), Algorithm::Ed25519)?;
    let raw = key.to_openssh(Default::default())?;
    let mut meta = json!({"id":"vault","algorithm":"ssh-ed25519","createdAt":123,
        "fingerprint":key.public_key().fingerprint(HashAlg::Sha256).to_string(),"encrypted":false});
    let mut body = meta.clone();
    body["version"] = json!(1);
    body["privateKey"] = raw.as_str().into();
    meta["name"] = "旧密钥".into();
    meta["hasSavedPassphrase"] = false.into();
    meta["ciphertext"] = legacy_ciphertext(&body.to_string()).into();
    old.persist("ssh-keys.json", &json!({"version":1,"keys":[meta]}))?;
    let mut password = session("password");
    let mut saved = session("saved");
    for profile in [&mut password, &mut saved] {
        profile["port"] = port.into();
    }
    saved["auth"] = "key".into();
    saved["savedKeyId"] = "vault".into();
    old.persist(
        "state.json",
        &json!({"version":1,"sessions":[password,saved]}),
    )?;
    // 0.4.7 ignores old password entries left after switching to a saved key.
    old.persist(
        "secrets.json",
        &json!({"password":PASSWORD,"saved":PASSWORD}),
    )?;
    let mut db = open(&tmp.path().join("new"))?;
    db.upgrade_from(&old.dir, unlock)?;
    let mut db = open(&db.dir)?;
    assert_eq!(db.credentials("saved")?, json!({}));
    let (tx, mut rx) = start(Arc::new(Mutex::new(db)));
    for id in ["password", "saved"] {
        tx.send(json!({"op":"connect","tab":id,"id":id})).await?;
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let msg = rx.recv().await.context("workspace closed")?;
                match text(&msg["event"]) {
                    "ready" if msg["tab"] == id => return Ok::<(), anyhow::Error>(()),
                    "prompt" | "error" | "closed" => bail!("unexpected {} for {id}", msg["event"]),
                    _ => {}
                }
            }
        })
        .await??;
    }
    Ok(())
}

#[test]
fn upgrade_file_passphrase_and_ai_remain_private() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let old = open(&tmp.path().join("old"))?;
    let mut db = open(&tmp.path().join("new"))?;
    let mut file = session("file");
    file["auth"] = "key".into();
    file["privateKeyPath"] = "~/.ssh/example".into();
    old.persist("state.json", &json!({"version":1,"sessions":[file]}))?;
    old.persist(
        "secrets.json",
        &json!({"file":legacy_ciphertext(r#"{"passphrase":"测试口令"}"#)}),
    )?;
    old.persist("ai.json",&json!({"version":1,"provider":"compatible","model":"tests","baseUrl":"https://example.test/v1",
        "encryptedApiKey":legacy_ciphertext("ai-test-material")}))?;
    db.upgrade_from(&old.dir, unlock)?;
    let mut db = open(&db.dir)?;
    assert_eq!(db.credentials("file")?["passphrase"], "测试口令");
    let (endpoint, token, _) = db.ai_request(json!({"mode":"command","prompt":"example"}))?;
    assert_eq!(endpoint, "https://example.test/v1/chat/completions");
    assert_eq!(token, "ai-test-material");
    assert!(!db.snapshot().to_string().contains("ai-test-material"));
    assert!(!fs::read_to_string(db.dir.join("ai.json"))?.contains("ai-test-material"));
    Ok(())
}

#[test]
fn upgrade_rsa_pem_matches_openssh_fingerprint() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let file = tmp.path().join("test-key");
    let status = std::process::Command::new("/usr/bin/ssh-keygen")
        .args(["-q", "-t", "rsa", "-b", "2048", "-m", "PEM", "-N", "", "-f"])
        .arg(&file)
        .status()?;
    assert!(status.success());
    let result = std::process::Command::new("/usr/bin/ssh-keygen")
        .args(["-lf"])
        .arg(file.with_extension("pub"))
        .output()?;
    assert!(result.status.success());
    let output = String::from_utf8(result.stdout)?;
    let fp = output
        .split_whitespace()
        .nth(1)
        .context("missing fingerprint")?;
    let old = open(&tmp.path().join("old"))?;
    let mut db = open(&tmp.path().join("new"))?;
    let mut meta = json!({"id":"legacy-rsa","algorithm":"ssh-rsa","createdAt":123,
        "fingerprint":fp,"encrypted":false});
    let mut body = meta.clone();
    body["version"] = json!(1);
    body["privateKey"] = fs::read_to_string(&file)?.into();
    meta["name"] = "旧版 RSA".into();
    meta["hasSavedPassphrase"] = false.into();
    meta["ciphertext"] = legacy_ciphertext(&body.to_string()).into();
    old.persist("ssh-keys.json", &json!({"version":1,"keys":[meta]}))?;
    db.upgrade_from(&old.dir, unlock)?;
    assert_eq!(db.key("legacy-rsa")?["fingerprint"], fp);
    Ok(())
}

#[test]
fn upgrade_unreadable_old_key_file_does_not_block_passwords() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let old = open(&tmp.path().join("old"))?;
    let mut db = open(&tmp.path().join("new"))?;
    old.persist(
        "state.json",
        &json!({"version":1,"sessions":[session("a")]}),
    )?;
    old.persist("secrets.json", &json!({"a":PASSWORD}))?;
    fs::write(old.dir.join("ssh-keys.json"), b"invalid")?;
    assert!(db.upgrade_from(&old.dir, unlock).is_err());
    assert_eq!(db.credentials("a")?["password"], "test-only");
    assert_eq!(fs::read(old.dir.join("ssh-keys.json"))?, b"invalid");
    Ok(())
}
