use super::*;

// ai.json retains the current profile at the top level. Older single-model
// files are read as-is and acquire a stable ID on the next write.
fn id(profile: &V) -> &str {
    profile["profileId"].as_str().unwrap_or("legacy")
}

fn public(profile: &V) -> V {
    json!({"profileId":id(profile),"profileName":text(&profile["profileName"]),
        "provider":profile["provider"], "model":profile["model"], "baseUrl":profile["baseUrl"],
        "stream":profile["stream"]==true, "hasApiKey":profile["encryptedApiKey"].is_string()})
}

impl Store {
    pub(super) fn ai_profiles(&self) -> impl Iterator<Item = &V> {
        std::iter::once(&self.ai)
            .filter(|p| !text(&p["model"]).is_empty() || p["encryptedApiKey"].is_string())
            .chain(list(&self.ai["otherProfiles"]))
    }

    pub(super) fn public_ai(&self) -> V {
        let mut active = public(&self.ai);
        active["profiles"] = self.ai_profiles().map(public).collect::<Vec<_>>().into();
        active
    }

    fn profile(&self, a: &V) -> Result<&V> {
        if a.get("profileId").is_none() {
            return Ok(&self.ai);
        }
        let selected = text(&a["profileId"]);
        std::iter::once(&self.ai)
            .chain(list(&self.ai["otherProfiles"]))
            .find(|p| id(p) == selected)
            .context("模型配置已不存在，请重新选择")
    }

    fn write_profiles(&mut self, mut next: V, omit: &str) -> Result<()> {
        let mut others = Vec::new();
        for profile in self.ai_profiles() {
            if id(profile) != omit && id(profile) != id(&next) {
                let mut p = profile.clone();
                p.as_object_mut()
                    .context("模型配置异常")?
                    .remove("otherProfiles");
                others.push(p);
            }
        }
        next["otherProfiles"] = V::Array(others);
        next["version"] = 1.into();
        self.persist("ai.json", &next)
            .map_err(|_| anyhow!("无法保存 AI 配置，请检查数据目录权限和可用空间"))?;
        self.ai = next;
        Ok(())
    }

    pub(super) fn change_ai(&mut self, a: &V, delete: bool) -> Result<()> {
        let selected = text(&a["profileId"]);
        ensure!(
            !selected.is_empty() && self.ai_profiles().any(|p| id(p) == selected),
            "模型配置已不存在，请重新选择"
        );
        let next = if delete {
            self.ai_profiles()
                .find(|p| id(p) != selected)
                .cloned()
                .unwrap_or_else(|| {
                    json!({
                        "provider":"ollama","baseUrl":"http://127.0.0.1:11434/v1","model":""
                    })
                })
        } else {
            self.profile(a)?.clone()
        };
        self.write_profiles(next, selected)
    }

    // Testing and saving use the same credential policy. New profiles have
    // no source credential, even if a caller sends a stale profile ID.
    fn ai_draft<'a>(&self, a: &'a V) -> Result<(V, &'a str)> {
        let mut next = ai_config(a)?;
        let key = text(&a["apiKey"]).trim();
        ensure!(
            key.bytes().all(|b| b.is_ascii_graphic()),
            "API 密钥中不能包含空格、换行或非英文字符"
        );
        let old = if a["newProfile"] == true {
            &V::Null
        } else {
            self.profile(a)?
        };
        let name = a
            .get("profileName")
            .map_or_else(|| text(&old["profileName"]), text)
            .trim();
        ensure!(
            name.chars().count() <= 64 && !name.chars().any(char::is_control),
            "配置名称最多 64 个字符，请勿包含换行"
        );
        core(
            "aiRotate",
            json!({
                "current":public(old),"next":next,"replace":!key.is_empty(),
                "clear":a["clear"]==true,"confirmOrigin":a["confirmOrigin"]
            }),
        )?;
        next["profileName"] = name.into();
        next["profileId"] = if old.is_null()
            || text(&old["model"]).is_empty() && !old["encryptedApiKey"].is_string()
        {
            uid().into()
        } else {
            id(old).into()
        };
        if key.is_empty() && a["clear"] != true && old["encryptedApiKey"].is_string() {
            next["encryptedApiKey"] = old["encryptedApiKey"].clone();
        }
        Ok((next, key))
    }

    pub(super) fn save_ai(&mut self, a: &V) -> Result<()> {
        let (mut next, key) = self.ai_draft(a)?;
        if !key.is_empty() {
            next["encryptedApiKey"] = self
                .seal(key)
                .map_err(|_| anyhow!("无法加密 API 密钥，请检查安全存储是否可用"))?;
        }
        self.write_profiles(next, "")
    }

    fn saved_ai_key(&mut self, encrypted: &V) -> Result<String> {
        if !encrypted.is_string() {
            return Ok(String::new());
        }
        self.unseal(encrypted)
            .map_err(|_| anyhow!("无法读取已保存的 API 密钥，请检查安全存储或重新输入密钥"))
    }

    pub(crate) fn ai_test_request(&mut self, a: &V) -> Result<(String, String, V)> {
        let (cfg, key) = self.ai_draft(a)?;
        let secret = if key.is_empty() {
            self.saved_ai_key(&cfg["encryptedApiKey"])?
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
        let profile = self.profile(&a)?;
        let cfg = ai_config(profile)?;
        if let Some(target) = a.get("expected") {
            ensure!(
                ["baseUrl", "provider", "model"]
                    .iter()
                    .all(|k| target[k] == profile[k]),
                "模型配置已更改，请重新选择后发送"
            );
        }
        let encrypted = profile["encryptedApiKey"].clone();
        let config = public(profile);
        let secret = self.saved_ai_key(&encrypted)?;
        a["id"] = uid().into();
        let request = core(
            "aiRequest",
            json!({"input":a,"config":config,"available":true}),
        )?;
        Ok((
            format!("{}/chat/completions", text(&cfg["baseUrl"])),
            secret,
            request,
        ))
    }
}
