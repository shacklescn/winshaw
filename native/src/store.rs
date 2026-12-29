use super::*;
use aes_gcm::{aead::AeadInPlace, Aes256Gcm, KeyInit};
use russh::keys::{decode_secret_key, HashAlg};
use std::fs;
use std::io::Write;
use tempfile::NamedTempFile;
use zeroize::Zeroizing;

pub(crate) fn atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut f = NamedTempFile::new_in(path.parent().context("无效路径")?)?;
    f.write_all(bytes)?;
    f.as_file().sync_all()?;
    f.persist(path)?;
    Ok(())
}

pub struct Store {
    pub dir: PathBuf,
    pub home: PathBuf,
    pub web: bool,
    pub state: V,
    pub hosts: V,
    keys: V,
    key_error: Option<String>,
    pub(crate) migrated: bool,
    pub(crate) migration_error: Option<String>,
    secrets: V,
    ai: V,
    master: Option<Zeroizing<[u8; 32]>>,
}
fn read(dir: &Path, file: &str, default: V) -> Result<V> {
    let path = dir.join(file);
    if !path.try_exists()? {
        return Ok(default);
    }
    serde_json::from_slice(&fs::read(path)?).with_context(|| format!("无法读取 {file}"))
}
fn same_login(a: &V, b: &V) -> bool {
    [
        "id",
        "host",
        "port",
        "username",
        "auth",
        "jumpSessionId",
        "privateKeyPath",
        "savedKeyId",
    ]
    .iter()
    .all(|k| a[*k] == b[*k])
}

fn web_master(secret: &str) -> Result<Zeroizing<[u8; 32]>> {
    let mut bytes = Zeroizing::new([0; 32]);
    scrypt::scrypt(
        secret.as_bytes(),
        b"winshaw-container-secret-v1",
        &scrypt::Params::new(14, 8, 1, 32).unwrap(),
        &mut *bytes,
    )
    .map_err(|_| anyhow!("主密钥初始化失败"))?;
    Ok(bytes)
}

fn master(dir: &Path, web: bool, allow_create: bool) -> Result<Zeroizing<[u8; 32]>> {
    let mut bytes = Zeroizing::new([0; 32]);
    #[cfg(target_os = "macos")]
    if !web {
        use security_framework::passwords::*;
        let service = "com.winshaw.native.vault";
        match get_generic_password(service, "master-v1") {
            Ok(key) => {
                ensure!(key.len() == 32, "钥匙串数据异常");
                bytes.copy_from_slice(&Zeroizing::new(key));
            }
            Err(e) if e.code() == -25300 => {
                ensure!(allow_create, "找不到原有钥匙串主密钥，请检查钥匙串");
                *bytes = rand::random();
                set_generic_password(service, "master-v1", &*bytes)?;
            }
            Err(e) => return Err(e.into()),
        }
        return Ok(bytes);
    }
    if web {
        if let Ok(secret) = std::env::var("WINSHAW_SECRET_KEY") {
            if !secret.trim().is_empty() {
                return web_master(&secret);
            }
        }
    }
    let file = dir.join(".master.key");
    if !file.try_exists()? {
        ensure!(
            allow_create,
            "找不到原有主密钥，请检查数据卷和 WINSHAW_SECRET_KEY"
        );
        let mut f = NamedTempFile::new_in(dir)?;
        writeln!(f, "{}", hex::encode(rand::random::<[u8; 32]>()))?;
        f.as_file().sync_all()?;
        if let Err(e) = f.persist_noclobber(&file) {
            if e.error.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(e.into());
            }
        }
    }
    hex::decode_to_slice(fs::read_to_string(file)?.trim(), &mut *bytes)?;
    Ok(bytes)
}
impl Store {
    pub fn open(dir: PathBuf, home: PathBuf, web: bool) -> Result<Self> {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&dir)?;
        if web {
            fs::create_dir_all(&home)?;
        }
        let state = core(
            "load",
            json!({"data":read(&dir,"state.json",V::Null)?,"home":home}),
        )?;
        let hosts = core("loadHosts", read(&dir, "hosts.json", json!({}))?)?;
        let empty = json!({"version":1,"keys":[]});
        let load_keys = || -> Result<V> {
            let keys = read(&dir, "ssh-keys.json", empty.clone())?;
            ensure!(keys["version"] == 1, "密钥库版本不兼容");
            core("loadKeys", keys["keys"].clone())?;
            ensure!(
                list(&keys["keys"])
                    .iter()
                    .all(|k| k["ciphertext"].as_str().is_some_and(|s| !s.is_empty())),
                "密钥库记录缺失"
            );
            Ok(keys)
        };
        let (keys, key_error) = match load_keys() {
            Ok(keys) => (keys, None),
            Err(e) => (empty, Some(format!("密钥库无法读取，已暂停密钥修改。{e}"))),
        };
        let secrets = read(&dir, "secrets.json", json!({}))?;
        ensure!(secrets.is_object(), "凭据文件无效");
        let ai = read(
            &dir,
            "ai.json",
            json!({"version":1,"provider":"ollama","baseUrl":"http://127.0.0.1:11434/v1","model":""}),
        )?;
        Ok(Self {
            dir,
            home,
            web,
            state,
            hosts,
            keys,
            key_error,
            migrated: false,
            migration_error: None,
            secrets,
            ai,
            master: None,
        })
    }
    fn cipher(&mut self) -> Result<Aes256Gcm> {
        if self.master.is_none() {
            let empty = self.secrets.as_object().is_some_and(|m| m.is_empty())
                && list(&self.keys["keys"]).is_empty()
                && !self.ai["encryptedApiKey"].is_string();
            self.master = Some(master(&self.dir, self.web, empty)?)
        }
        Ok(Aes256Gcm::new_from_slice(&**self.master.as_ref().unwrap()).unwrap())
    }
    fn seal(&mut self, s: &str) -> Result<V> {
        let iv = rand::random::<[u8; 12]>();
        let mut buf = Zeroizing::new(s.as_bytes().to_vec());
        let tag = self
            .cipher()?
            .encrypt_in_place_detached((&iv).into(), b"", &mut buf)
            .map_err(|_| anyhow!("加密失败"))?;
        Ok(B64
            .encode([b"WSH1".as_slice(), &iv, &tag, &buf].concat())
            .into())
    }
    fn unseal(&mut self, s: &V) -> Result<String> {
        let bytes = B64.decode(text(s))?;
        ensure!(
            bytes.len() >= 32 && bytes.starts_with(b"WSH1"),
            "不兼容的凭据，请重新保存"
        );
        let mut buf = bytes[32..].to_vec();
        self.cipher()?
            .decrypt_in_place_detached(bytes[4..16].into(), b"", &mut buf, bytes[16..32].into())
            .map_err(|_| anyhow!("凭据解密失败"))?;
        Ok(String::from_utf8(buf)?)
    }
    pub fn credentials(&mut self, id: &str) -> Result<V> {
        let secret = self.secrets[id].clone();
        if secret.is_null() {
            return Ok(json!({}));
        }
        Ok(serde_json::from_str(&self.unseal(&secret)?)?)
    }
    fn public_ai(&self) -> V {
        json!({"provider":self.ai["provider"],"model":self.ai["model"],"baseUrl":self.ai["baseUrl"],"hasApiKey":self.ai["encryptedApiKey"].is_string(),"stream":self.ai["stream"] == true})
    }
    pub fn snapshot(&self) -> V {
        let keys:Vec<_>=list(&self.keys["keys"]).iter().map(|k|json!({"name":k["name"],"id":k["id"],"algorithm":k["algorithm"],"fingerprint":k["fingerprint"],"encrypted":k["encrypted"],"hasSavedPassphrase":k["hasSavedPassphrase"]})).collect();
        json!({"event":"state","state":self.state,"keys":keys,"keyError":self.key_error,"migrated":self.migrated,"migrationError":self.migration_error,"ai":self.public_ai(),"home":self.home,"hosts":self.hosts,"stored":self.secrets.as_object().unwrap().keys().collect::<Vec<_>>()})
    }
    pub fn persist(&self, file: &str, value: &V) -> Result<()> {
        atomic(&self.dir.join(file), &serde_json::to_vec_pretty(value)?)
    }
    pub fn session(&self, id: &str) -> Result<V> {
        list(&self.state["sessions"])
            .iter()
            .find(|v| v["id"] == id)
            .cloned()
            .context("会话不存在")
    }
    pub fn key(&mut self, id: &str) -> Result<V> {
        let k = list(&self.keys["keys"])
            .iter()
            .find(|v| v["id"] == id)
            .cloned()
            .context("请重新导入并选择 SSH Key")?;
        let mut val: V = serde_json::from_str(&self.unseal(&k["ciphertext"])?)?;
        val["hasPhrase"] = json!(!text(&val["passphrase"]).is_empty());
        core("keyBinding", json!({"key":k,"metadata":val}))?;
        Ok(val)
    }
    fn edit_key(&mut self, op: &str, a: &V) -> Result<()> {
        if let Some(e) = &self.key_error {
            bail!("{e}")
        }
        let mut all = self.keys.clone();
        let keys = &mut all["keys"];
        if op == "addKey" {
            let raw = text(&a["privateKey"]);
            ensure!(raw.len() <= 1024 * 1024, "私钥文件过大");
            let p = text(&a["passphrase"]);
            let encrypted = decode_secret_key(raw, None).is_err();
            let key = decode_secret_key(raw, encrypted.then_some(p))
                .map_err(|_| anyhow!("私钥格式或口令错误"))?;
            let pk = key.public_key();
            let mut meta = core(
                "createKey",
                json!({"keys":keys,"name":a["name"],"algorithm":pk.algorithm().as_str(),"fingerprint":pk.fingerprint(HashAlg::Sha256).to_string(),"encrypted":encrypted,"remember":a["remember"],"hasPhrase":!p.is_empty(),"now":now()}),
            )?;
            let mut payload = json!({"version":1,"privateKey":raw,"algorithm":meta["algorithm"],"id":meta["id"],"fingerprint":meta["fingerprint"],"encrypted":encrypted,"createdAt":meta["createdAt"]});
            if meta["hasSavedPassphrase"] == true {
                payload["passphrase"] = p.into()
            }
            meta["ciphertext"] = self.seal(&payload.to_string())?;
            keys.as_array_mut().unwrap().push(meta);
        } else {
            let i = core("keyIndex", json!({"keys":keys,"id":a["id"]}))?
                .as_u64()
                .unwrap() as usize;
            if op == "deleteKey" {
                core(
                    "unusedKey",
                    json!({"id":a["id"],"sessions":self.state["sessions"]}),
                )?;
                keys.as_array_mut().unwrap().remove(i);
            } else {
                keys[i]["name"] = core(
                    "keyName",
                    json!({"keys":keys,"id":a["id"],"name":a["name"]}),
                )?;
            }
        }
        self.persist("ssh-keys.json", &all)?;
        self.keys = all;
        Ok(())
    }
    pub fn apply(&mut self, op: &str, mut a: V) -> Result<V> {
        match op {
            "init" => {}
            "addKey" | "deleteKey" | "renameKey" => self.edit_key(op, &a)?,
            "exportKey" => {
                return Ok(
                    json!({"event":"download","name":"id_winshaw","data":B64.encode(text(&self.key(text(&a["id"]))?["privateKey"]))}),
                )
            }
            "exportSessions" => {
                a["state"] = self.state.clone();
                let out = core(op, a)?;
                return Ok(
                    json!({"event":"download","name":"winshaw-sessions.json","data":B64.encode(serde_json::to_vec_pretty(&out)?)}),
                );
            }
            "forgetHost" => {
                let mut hosts = self.hosts.clone();
                hosts.as_object_mut().unwrap().remove(text(&a["key"]));
                self.persist("hosts.json", &hosts)?;
                self.hosts = hosts;
            }
            "saveAi" => {
                let (mut next, key) = self.ai_draft(&a)?;
                if !key.is_empty() {
                    next["encryptedApiKey"] = self
                        .seal(key)
                        .map_err(|_| anyhow!("无法加密 API 密钥，请检查安全存储是否可用"))?
                } else if a["clear"] != true && self.ai["encryptedApiKey"].is_string() {
                    next["encryptedApiKey"] = self.ai["encryptedApiKey"].clone()
                }
                next["version"] = json!(1);
                self.persist("ai.json", &next)
                    .map_err(|_| anyhow!("无法保存 AI 配置，请检查数据目录权限和可用空间"))?;
                self.ai = next;
            }
            "saveSession"
            | "deleteSession"
            | "createGroup"
            | "renameGroup"
            | "deleteGroup"
            | "saveSettings"
            | "saveSnippets"
            | "saveBookmarks"
            | "importSessions"
            | "markConnected"
            | "rememberRemoteSystem" => {
                a["state"] = self.state.clone();
                a["home"] = json!(self.home);
                a["username"] = std::env::var("USER")
                    .unwrap_or_else(|_| "root".into())
                    .into();
                let mut next = core(op, a.clone())?;
                if next.is_null() {
                    return Ok(self.snapshot());
                }
                if op == "importSessions" {
                    next = next["state"].take()
                }
                let mut secrets = self.secrets.clone();
                if op == "saveSession" {
                    let s = list(&next["sessions"]).last().unwrap();
                    let id = text(&s["id"]);
                    if let Some(k) = s["savedKeyId"].as_str() {
                        ensure!(
                            list(&self.keys["keys"]).iter().any(|key| key["id"] == k),
                            "找不到 SSH Key"
                        )
                    }
                    let changed = self
                        .session(id)
                        .map(|old| !same_login(&old, s))
                        .unwrap_or(true);
                    if changed || a["clear"] == true {
                        secrets.as_object_mut().unwrap().remove(id);
                    }
                    let secret = text(&a["secret"]);
                    if !secret.is_empty() && s["auth"] != "agent" {
                        let field = if s["auth"] == "password" {
                            "password"
                        } else {
                            "passphrase"
                        };
                        secrets[id] = self.seal(&json!({(field):secret}).to_string())?
                    }
                } else if op == "deleteSession" {
                    secrets.as_object_mut().unwrap().remove(text(&a["id"]));
                }
                if secrets != self.secrets {
                    self.persist("secrets.json", &secrets)?;
                    self.secrets = secrets;
                }
                self.persist("state.json", &next)?;
                self.state = next;
            }
            _ => bail!("不支持的操作"),
        }
        Ok(self.snapshot())
    }
    // Both testing and saving approve the same destination before reusing a key.
    fn ai_draft<'a>(&self, a: &'a V) -> Result<(V, &'a str)> {
        let next = ai_config(a)?;
        let key = text(&a["apiKey"]).trim();
        ensure!(
            key.bytes().all(|b| b.is_ascii_graphic()),
            "API 密钥中不能包含空格、换行或非英文字符"
        );
        core(
            "aiRotate",
            json!({
                "current":self.public_ai(),"next":next,"replace":!key.is_empty(),
                "clear":a["clear"]==true,"confirmOrigin":a["confirmOrigin"]
            }),
        )?;
        Ok((next, key))
    }
    fn saved_ai_key(&mut self) -> Result<String> {
        let key = self.ai["encryptedApiKey"].clone();
        if !key.is_string() {
            return Ok(String::new());
        }
        self.unseal(&key)
            .map_err(|_| anyhow!("无法读取已保存的 API 密钥，请检查安全存储或重新输入密钥"))
    }
    pub(super) fn ai_test_request(&mut self, a: &V) -> Result<(String, String, V)> {
        let (cfg, key) = self.ai_draft(a)?;
        let secret = if key.is_empty() && a["clear"] != true {
            self.saved_ai_key()?
        } else {
            key.to_owned()
        };
        let body = json!({"model":cfg["model"],"stream":cfg["stream"],
            "messages":[{"role":"user","content":"请只回复 OK"}]});
        Ok((
            format!("{}/chat/completions", text(&cfg["baseUrl"])),
            secret,
            body,
        ))
    }
    pub fn ai_request(&mut self, mut a: V) -> Result<(String, String, V)> {
        let cfg = ai_config(&self.ai)?;
        let secret = self.saved_ai_key()?;
        a["id"] = uid().into();
        let request = core(
            "aiRequest",
            json!({"input":a,"config":self.public_ai(),"available":true}),
        )?;
        Ok((
            format!("{}/chat/completions", text(&cfg["baseUrl"])),
            secret,
            request,
        ))
    }
}
fn ai_config(a: &V) -> Result<V> {
    core(
        "aiConfig",
        json!({"baseUrl":a["baseUrl"],"provider":a["provider"],"model":a["model"],"stream":a["stream"]}),
    )
}

#[cfg(target_os = "macos")]
mod upgrade;
#[cfg(all(test, target_os = "macos"))]
mod upgrade_tests;

#[cfg(test)]
mod compatibility_tests {
    use super::*;
    #[test]
    fn upgrade_web_047_file_and_environment_formats() -> Result<()> {
        // Encrypted by the server/crypto.ts codec in tag v0.4.7 with synthetic data.
        let temp = tempfile::tempdir()?;
        let mut db = Store::open(temp.path().into(), temp.path().join("work"), true)?;
        db.master = Some(Zeroizing::new([7; 32]));
        db.secrets = json!({"file":"V1NIMUqwzG7UnGGbUxD8Xuo39BYnSHSLcZW3NLBqnBVu7Djwp+pY78FC3eQaf33IOkCxOV/yqIc=",
                          "env":"V1NIMWb5Y46+wrcmdPwuAP3GBGTI8e7AreW6l6PBLx4viPtFFake5sBPaSkaFbjYFM6Y0p7p2ek="});
        assert_eq!(db.credentials("file")?["password"], "test-only");
        assert!(db.credentials("env").is_err());
        db.master = Some(web_master("migration-test-only")?);
        assert_eq!(db.credentials("env")?["password"], "test-only");
        Ok(())
    }
}
