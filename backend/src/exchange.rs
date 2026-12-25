use super::*;
use std::collections::{HashMap, HashSet};
pub fn unquote(s: &str) -> &str {
    if s.len() >= 2
        && (s.starts_with('"') && s.ends_with('"') || s.starts_with('\'') && s.ends_with('\''))
    {
        &s[1..s.len() - 1]
    } else {
        s
    }
}
fn identity(home: &str, path: &str) -> String {
    let Some(rest) = path.strip_prefix("~/") else {
        return path.into();
    };
    let mut parts = Vec::new();
    for part in home.split('/').chain(rest.split('/')) {
        match part {
            "" | "." => (),
            ".." => {
                parts.pop();
            }
            p => parts.push(p),
        }
    }
    format!("/{}", parts.join("/"))
}
pub fn openssh(a: &V) -> Result<V> {
    let tokens = regex_lite::Regex::new(r#""(?:[^"\\]|\\.)*"|'[^']*'|[^\s=]+"#).unwrap();
    let mut blocks = vec![];
    let mut current = None;
    let mut warnings = vec![];
    let mut seen = HashSet::new();
    let mut warn = |w: String| {
        if seen.insert(w.clone()) {
            warnings.push(w)
        }
    };
    for line in text(&a["text"]).lines() {
        let mut iter = tokens
            .find_iter(line)
            .map(|m| m.as_str())
            .take_while(|s| !s.starts_with('#'));
        let Some(key) = iter.next() else { continue };
        let lower = key.to_ascii_lowercase();
        let values: Vec<_> = iter.map(unquote).collect();
        match lower.as_str() {
            "host" => {
                blocks.push((values, HashMap::<String, String>::new()));
                current = blocks.last_mut()
            }
            "match" => {
                current = None;
                warn("已跳过 Match 条件段".into())
            }
            "hostname" | "user" | "port" | "identityfile" | "serveraliveinterval" => {
                if let Some((_, props)) = current.as_mut() {
                    props.entry(lower).or_insert_with(|| values.join(" "));
                }
            }
            _ => warn(format!("未导入 {key}（不会执行配置中的命令）")),
        }
    }
    let mut sessions = vec![];
    for (names, p) in blocks {
        let get = |k: &str| p.get(k).map(String::as_str).filter(|s| !s.is_empty());
        for name in names {
            if name.contains(['*', '!', '?']) {
                warn(format!("已跳过模式 Host {name}"));
                continue;
            }
            let mut path = get("identityfile").unwrap_or_default();
            if path.contains('%') {
                warn(format!("Host {name} 的 IdentityFile 包含未支持的变量"));
                path = ""
            }
            let s = json!({"name":name,"group":"SSH Config","host":get("hostname").unwrap_or(name),
                "port":get("port").unwrap_or("22").parse::<u64>().ok(),
                "username":get("user").unwrap_or(text(&a["username"])),
                "auth":if path.is_empty(){"agent"}else{"key"},
                "privateKeyPath":identity(text(&a["home"]),path),
                "keepalive":get("serveraliveinterval").unwrap_or("30").parse::<u64>().ok()});
            sessions.push(profile::normalize(&s)?);
        }
    }
    Ok(json!({"sessions":sessions,"warnings":warnings}))
}
pub fn import(mut a: V) -> Result<V> {
    let mut state = a["state"].take();
    let mut names = list(&state["groups"]).to_vec();
    let source = text(&a["text"]);
    if len(source) > 10 * 1024 * 1024 {
        return Err("导入文件过大".into());
    }
    let (mut sessions, mut warnings) = if a["format"] == "openssh" {
        let mut parsed = openssh(&a)?;
        (
            std::mem::take(parsed["sessions"].as_array_mut().unwrap()),
            std::mem::take(parsed["warnings"].as_array_mut().unwrap()),
        )
    } else {
        let d: V = serde_json::from_str(source).map_err(|_| "无效的会话文件")?;
        let rows = d
            .as_array()
            .or_else(|| d["sessions"].as_array())
            .filter(|v| v.len() <= 5000)
            .ok_or("无效的会话文件")?;
        if let Some(groups) = d.get("groups") {
            names.extend(profile::groups(groups)?)
        }
        (
            rows.iter()
                .map(profile::normalize)
                .collect::<Result<Vec<_>>>()?,
            Vec::new(),
        )
    };
    let mut ids = HashMap::new();
    for s in &sessions {
        if ids.insert(s["id"].clone(), uuid()).is_some() {
            return Err("导入文件包含重复会话 ID".into());
        }
    }
    for s in &mut sessions {
        if remove(s, "savedKeyId").is_some() {
            warnings.push(
                format!(
                    "会话「{}」使用本机保存的 Key，导入后请重新选择 Key。",
                    text(&s["name"])
                )
                .into(),
            )
        }
        remove(s, "remoteSystem");
        s["id"] = ids[&s["id"]].clone();
        if let Some(next) = remove(s, "jumpSessionId").and_then(|j| ids.get(&j)) {
            s["jumpSessionId"] = next.clone()
        }
    }
    let linked: HashSet<_> = sessions
        .iter()
        .filter(|s| s.get("jumpSessionId").is_some())
        .map(|s| &s["id"])
        .collect();
    if sessions
        .iter()
        .any(|s| linked.contains(&s["jumpSessionId"]))
    {
        return Err("导入文件包含多级或循环跳板".into());
    }
    state["sessions"]
        .as_array_mut()
        .ok_or("会话列表无效")?
        .extend(sessions);
    profile::merge(&mut state, names);
    Ok(json!({"state":state,"warnings":warnings}))
}
pub fn export(mut a: V) -> Result<V> {
    let state = &mut a["state"];
    let mut all = state["sessions"].take();
    let mut groups = state["groups"].take();
    if let Some(sel) = a.get("selection") {
        if !sel["sessionIds"].is_array()
            || !sel["groups"].is_array()
            || sel
                .get("omitUnselectedJumpLinks")
                .is_some_and(|b| !b.is_boolean())
        {
            return Err("导出选择无效。".into());
        }
        let ids: HashSet<_> = list(&sel["sessionIds"]).iter().cloned().collect();
        let mut selected: HashSet<_> = list(&sel["groups"]).iter().cloned().collect();
        if ids.is_empty() && selected.is_empty() {
            return Err("请选择要导出的会话或分组。".into());
        }
        let names = groups.as_array_mut().ok_or("分组列表无效")?;
        if !selected.is_subset(&names.iter().cloned().collect()) {
            return Err("所选分组已更改，请重新选择。".into());
        }
        let sessions = all.as_array_mut().ok_or("会话列表无效")?;
        let labels: HashMap<_, _> = sessions
            .iter()
            .map(|s| (s["id"].clone(), s["name"].clone()))
            .collect();
        sessions.retain(|s| ids.contains(&s["id"]));
        if sessions.len() != ids.len() {
            return Err("所选会话已更改，请重新选择。".into());
        }
        for s in sessions {
            if s["group"] != "" {
                selected.insert(s["group"].clone());
            }
            if let Some(j) = s.get("jumpSessionId").filter(|j| !ids.contains(*j)) {
                if sel["omitUnselectedJumpLinks"] != true {
                    return Err(format!(
                        "「{}」使用了未选择的跳板「{}」。请选中跳板或确认移除导出副本中的引用。",
                        text(&s["name"]),
                        text(labels.get(j).unwrap_or(j))
                    ));
                }
                remove(s, "jumpSessionId");
            }
        }
        names.retain(|n| selected.contains(n));
    }
    Ok(json!({"version":1,"sessions":all,"groups":groups}))
}
