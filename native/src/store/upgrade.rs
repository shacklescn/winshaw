//! Read-only upgrade from the 0.4.7 macOS app. Only used on the default
//! desktop profile. No legacy key or plaintext is sent to the frontend.
use super::*;
use cbc::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use std::collections::HashMap;

const PROGRESS: &str = "upgrade-0.4.7.json";

// Chromium's macOS KeychainKeyProvider and Encryptor define the v10
// envelope used by Electron safeStorage. New writes always use Store::seal.
struct Legacy(Zeroizing<[u8; 16]>);
impl Legacy {
    fn new(password: Zeroizing<Vec<u8>>) -> Result<Self> {
        ensure!(!password.is_empty(), "旧钥匙串项目不可用");
        let mut key = Zeroizing::new([0; 16]);
        pbkdf2::pbkdf2_hmac::<sha1::Sha1>(&password, b"saltysalt", 1003, &mut *key);
        Ok(Self(key))
    }
    fn decrypt(&self, value: &V) -> Result<Zeroizing<Vec<u8>>> {
        ensure!(text(value).len() <= 6 * 1024 * 1024, "凭据记录过大");
        let mut data = Zeroizing::new(B64.decode(text(value))?);
        ensure!(data.starts_with(b"v10"), "旧凭据版本不兼容");
        let len = cbc::Decryptor::<aes::Aes128>::new((&*self.0).into(), &[32; 16].into())
            .decrypt_padded_mut::<Pkcs7>(&mut data[3..])
            .map_err(|_| anyhow!("旧凭据不可用"))?
            .len();
        data.copy_within(3..3 + len, 0);
        data.truncate(len);
        Ok(data)
    }
}

fn check_key(key: &V, bytes: &[u8]) -> Result<()> {
    let mut material: V = serde_json::from_slice(bytes)?;
    ensure!(material.is_object(), "私钥记录格式错误");
    material["hasPhrase"] = material.get("passphrase").is_some().into();
    let raw = text(&material["privateKey"]);
    ensure!(!raw.is_empty() && raw.len() <= 1024 * 1024, "私钥内容无效");
    let phrase = material["passphrase"].as_str();
    ensure!(
        material.get("passphrase").is_none()
            || phrase.is_some_and(|s| !s.is_empty() && s.chars().count() <= 65536),
        "口令格式错误"
    );
    core(
        "keyBinding",
        json!({"key":key,"metadata":{
            "version":material["version"],"id":material["id"],"algorithm":material["algorithm"],
            "fingerprint":material["fingerprint"],"createdAt":material["createdAt"],
            "encrypted":material["encrypted"],"hasPhrase":material["hasPhrase"]
        }}),
    )?;
    // Locked keys for which the user never saved a passphrase stay locked.
    if key["encrypted"] != true || phrase.is_some() {
        let parsed = decode_secret_key(raw, phrase).map_err(|_| anyhow!("私钥格式或口令无效"))?;
        let public = parsed.public_key();
        ensure!(
            public.algorithm().as_str() == text(&key["algorithm"])
                && public.fingerprint(HashAlg::Sha256).to_string() == key["fingerprint"],
            "私钥与记录不匹配"
        );
    }
    Ok(())
}

fn credentials(bytes: &[u8], auth: &str) -> Result<Zeroizing<String>> {
    let value: V = serde_json::from_slice(bytes)?;
    let field = if auth == "password" {
        "password"
    } else {
        "passphrase"
    };
    let secret = value[field].as_str().context("凭据字段无效")?;
    ensure!(
        !secret.is_empty() && secret.chars().count() <= 65536,
        "凭据长度无效"
    );
    Ok(Zeroizing::new(json!({(field):secret}).to_string()))
}

impl Store {
    pub(crate) fn upgrade_from(
        &mut self,
        old: &Path,
        unlock: impl FnOnce() -> Result<Zeroizing<Vec<u8>>>,
    ) -> Result<()> {
        let progress = read(&self.dir, PROGRESS, V::Null)?;
        if progress["done"] == true || !old.try_exists()? {
            return Ok(());
        }
        let has_state = old.join("state.json").try_exists()?;
        let source = if has_state {
            let raw = read(old, "state.json", V::Null)?;
            core("load", json!({"data":raw,"home":self.home}))?
        } else {
            V::Null
        };
        if has_state && !self.dir.join("state.json").try_exists()? {
            if old.join("hosts.json").try_exists()? && !self.dir.join("hosts.json").try_exists()? {
                self.hosts = core("loadHosts", read(old, "hosts.json", V::Null)?)?;
                self.persist("hosts.json", &self.hosts)?;
            }
            self.persist("state.json", &source)?;
            self.state = source.clone();
            self.migrated = true;
        }

        // A damaged file must not prevent unrelated credentials from migrating.
        // Record only failed categories/IDs, never material or connection details.
        let pending = |id: &str| progress.is_null() || progress["pending"][id] == true;
        let mut failed = json!({});
        let mut source_file = |category: &str, file: &str, validate: fn(&V) -> bool| {
            if !pending(category)
                && !progress["pending"]
                    .as_object()
                    .is_some_and(|map| map.keys().any(|id| id.split('/').next() == Some(category)))
            {
                return V::Null;
            }
            match read(old, file, V::Null) {
                Ok(v) if v.is_null() || validate(&v) => v,
                _ => {
                    failed[category] = true.into();
                    V::Null
                }
            }
        };
        let previous = source_file("session", "secrets.json", V::is_object);
        let vault = source_file("key", "ssh-keys.json", |v| {
            v["version"] == 1 && core("loadKeys", v["keys"].clone()).is_ok()
        });
        let ai = if self.dir.join("ai.json").try_exists()? {
            V::Null
        } else {
            source_file("ai", "ai.json", V::is_object)
        };
        let mut todo = vec![];
        let mut profile = HashMap::new();
        for s in list(&source["sessions"]) {
            ensure!(
                profile.insert(text(&s["id"]), s).is_none(),
                "旧会话编号重复"
            );
        }
        for s in list(&self.state["sessions"]) {
            let id = text(&s["id"]);
            let tag = format!("session/{id}");
            if (pending("session") || pending(&tag))
                && previous.get(id).is_some()
                && self.secrets.get(id).is_none()
                // 0.4.7 ignored stale per-session passwords after switching to a saved key.
                && !s["savedKeyId"].is_string()
                && s["auth"] != "agent"
                && profile.get(id).is_some_and(|p| same_login(p, s))
                && s["jumpSessionId"].as_str().is_none_or(|j| {
                    profile
                        .get(j)
                        .is_some_and(|p| self.session(j).is_ok_and(|q| same_login(p, &q)))
                })
            {
                todo.push((
                    tag,
                    Task::Session(id.to_owned(), text(&s["auth"]).to_owned()),
                ));
            }
        }
        for k in list(&vault["keys"]) {
            let tag = format!("key/{}", text(&k["id"]));
            if (pending("key") || pending(&tag))
                && !list(&self.keys["keys"])
                    .iter()
                    .any(|dest| dest["id"] == k["id"])
            {
                todo.push((tag, Task::Key(k)));
            }
        }
        if pending("ai") && ai["encryptedApiKey"].is_string() {
            todo.push(("ai".to_owned(), Task::Ai));
        }
        if todo.is_empty() {
            if progress.is_null() && !has_state && vault.is_null() && failed == json!({}) {
                return Ok(());
            }
            return self.finish_upgrade(failed);
        }
        let legacy = Legacy::new(unlock()?)?;
        // Obtain the destination key once. If the user declines either system
        // prompt, leave all encrypted files and the retry state untouched.
        self.cipher().context("无法访问新版钥匙串")?;
        let mut keys = self.keys.clone();
        let mut secrets = self.secrets.clone();
        for (tag, task) in todo {
            let result = (|| -> Result<()> {
                match task {
                    Task::Session(id, auth) => {
                        let plain = legacy.decrypt(&previous[&id])?;
                        secrets[&id] = self.seal(&credentials(&plain, &auth)?)?;
                    }
                    Task::Key(k) => {
                        self.upgrade_key(&legacy, &mut keys, k)?;
                    }
                    Task::Ai => {
                        ensure!(ai["version"] == 1, "AI 配置版本不兼容");
                        let mut next = ai_config(&ai)?;
                        let plain = legacy.decrypt(&ai["encryptedApiKey"])?;
                        ensure!(!plain.is_empty() && plain.len() <= 49152, "AI 密钥无效");
                        next["encryptedApiKey"] = self.seal(std::str::from_utf8(&plain)?)?;
                        next["version"] = json!(1);
                        self.persist("ai.json", &next)?;
                        self.ai = next;
                    }
                }
                Ok(())
            })();
            if result.is_err() {
                failed[tag] = true.into();
            }
        }
        if keys != self.keys {
            core("loadKeys", keys["keys"].clone())?;
            self.persist("ssh-keys.json", &keys)?;
            self.keys = keys;
        }
        if secrets != self.secrets {
            self.persist("secrets.json", &secrets)?;
            self.secrets = secrets;
        }
        self.finish_upgrade(failed)
    }

    fn upgrade_key(&mut self, legacy: &Legacy, keys: &mut V, k: &V) -> Result<()> {
        ensure!(self.key_error.is_none(), "新版密钥库无法读取");
        let plain = legacy.decrypt(&k["ciphertext"])?;
        check_key(k, &plain)?;
        let mut item = json!({"id":k["id"],"name":k["name"],"algorithm":k["algorithm"],
                "fingerprint":k["fingerprint"],"createdAt":k["createdAt"],"encrypted":k["encrypted"],
                "hasSavedPassphrase":k["hasSavedPassphrase"]});
        item["ciphertext"] = self.seal(std::str::from_utf8(&plain)?)?;
        let entries = keys["keys"].as_array_mut().unwrap();
        ensure!(entries.len() < 500, "密钥数量超限");
        if entries.iter().any(|e| e["name"] == item["name"]) {
            let stem: String = text(&item["name"]).chars().take(45).collect();
            for i in 1..=501 {
                let name = format!("{stem} (0.4.7-{i})");
                if !entries.iter().any(|e| e["name"] == name) {
                    item["name"] = name.into();
                    break;
                }
            }
        }

        entries.push(item);
        Ok(())
    }
    fn finish_upgrade(&mut self, failed: V) -> Result<()> {
        let count = failed.as_object().unwrap().len();
        self.persist(PROGRESS, &json!({"done":count==0,"pending":failed}))?;
        ensure!(count == 0, "还有 {count} 项未能读取或校验");
        self.migrated = true;
        Ok(())
    }
}

enum Task<'a> {
    Session(String, String),
    Key(&'a V),
    Ai,
}
