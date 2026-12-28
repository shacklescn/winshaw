use super::*;
use std::collections::HashSet;
fn system(family: &str, dist: &str) -> V {
    match family {
        "linux"
            if matches!(
                dist,
                "ubuntu"
                    | "debian"
                    | "fedora"
                    | "rhel"
                    | "centos"
                    | "rocky"
                    | "almalinux"
                    | "alpine"
                    | "arch"
                    | "opensuse"
                    | "sles"
                    | "kali"
                    | "raspbian"
            ) =>
        {
            json!({"family":family,"distribution":dist})
        }
        "linux" | "windows" | "freebsd" | "macos" => json!({"family":family}),
        _ => V::Null,
    }
}
fn remote(s: &V) -> V {
    system(text(&s["family"]), text(&s["distribution"]))
}
pub fn parse_system(output: &str) -> V {
    let mut lines = output.trim().lines();
    match lines.next().unwrap_or_default().trim() {
        "Darwin" => system("macos", ""),
        "FreeBSD" => system("freebsd", ""),
        "Linux" => {
            let raw = lines
                .find_map(|l| l.strip_prefix("ID="))
                .unwrap_or_default()
                .trim_end();
            let value = exchange::unquote(raw);
            system(
                "linux",
                match value {
                    "opensuse-leap" | "opensuse-tumbleweed" => "opensuse",
                    v => v,
                },
            )
        }
        s if s == "Win32NT"
            || regex_lite::Regex::new(r"^(MINGW|MSYS|CYGWIN)\w*_NT-[0-9.]+")
                .unwrap()
                .is_match(s) =>
        {
            system("windows", "")
        }
        _ => V::Null,
    }
}
fn host(v: &V) -> bool {
    clean(v, 253)
        && !text(v).is_empty()
        && !text(v).contains(|c: char| c.is_whitespace() || c == '/' || c == '\\')
}
fn group(v: &V) -> Result<V> {
    if !clean(v, usize::MAX) {
        return Err("分组名称无效".into());
    }
    let s = text(v).trim();
    if !(1..=120).contains(&len(s)) {
        return Err("分组名称须为 1–120 个字符".into());
    }
    Ok(s.into())
}
pub fn groups(v: &V) -> Result<Vec<V>> {
    v.as_array()
        .ok_or("分组列表无效")?
        .iter()
        .map(group)
        .collect()
}
pub fn merge(state: &mut V, mut names: Vec<V>) {
    names.extend(
        list(&state["sessions"])
            .iter()
            .filter(|s| s["group"] != "")
            .map(|s| s["group"].clone()),
    );
    let mut seen = HashSet::new();
    names.retain(|v| seen.insert(v.clone()));
    state["groups"] = V::Array(names);
}
pub fn normalize(s: &V) -> Result<V> {
    if !s.is_object() {
        return Err("无效的会话配置".into());
    }
    if !clean(&s["name"], 120) || text(&s["name"]).trim().is_empty() {
        return Err("请输入会话名称".into());
    }
    if !host(&s["host"]) {
        return Err("主机地址无效".into());
    }
    if !integer(&s["port"], 1, 65535) {
        return Err("端口必须为 1–65535".into());
    }
    if !clean(&s["username"], 256) || text(&s["username"]).trim().is_empty() {
        return Err("请输入用户名".into());
    }
    if !matches!(text(&s["auth"]), "password" | "key" | "agent") {
        return Err("认证方式无效".into());
    }
    for (k, msg) in [
        ("id", "会话 ID 无效"),
        ("jumpSessionId", "跳板会话无效"),
        ("savedKeyId", "已保存的 Key 引用无效"),
    ] {
        if s.get(k)
            .is_some_and(|v| !identifier(v) && (k == "id" || v != ""))
        {
            return Err(msg.into());
        }
    }
    for (k, msg) in [
        ("privateKeyPath", "私钥路径无效"),
        ("remotePath", "远端路径无效"),
    ] {
        if s.get(k).is_some_and(|v| !clean(v, 4096)) {
            return Err(msg.into());
        }
    }
    let mut tunnels = vec![];
    if list(&s["tunnels"]).len() > 32 {
        return Err("转发规则数量超限".into());
    }
    for t in list(&s["tunnels"]) {
        if !matches!(text(&t["kind"]), "local" | "remote")
            || !integer(&t["bindPort"], 1, 65535)
            || !integer(&t["targetPort"], 1, 65535)
            || !host(&t["targetHost"])
        {
            return Err("端口转发规则无效".into());
        }
        tunnels.push(json!({"id":id(&t["id"]),"kind":t["kind"],"bindPort":t["bindPort"],"targetHost":t["targetHost"],"targetPort":t["targetPort"]}));
    }
    let color = text(&s["color"]);
    let mut out = json!({
        "id":id(&s["id"]),"name":text(&s["name"]).trim(),
        "group": if clean(&s["group"],120){text(&s["group"]).trim()}else{"默认分组"},
        "host":s["host"],"port":s["port"],"username":text(&s["username"]).trim(),"auth":s["auth"],
        "favorite":s["favorite"]==true,
        "color":if color.len()==7&&color.starts_with('#')&&color[1..].bytes().all(|b|b.is_ascii_hexdigit()){color}else{"#63d6b3"},
        "tags":list(&s["tags"]).iter().filter(|v|clean(v,60)).take(20).collect::<Vec<_>>(),
        "keepalive":if integer(&s["keepalive"],0,3600){s["keepalive"].clone()}else{json!(30)},
        "remotePath":if text(&s["remotePath"]).is_empty(){"."}else{text(&s["remotePath"])},
        "tunnels":tunnels
    });
    for key in ["privateKeyPath", "savedKeyId", "jumpSessionId"] {
        if !text(&s[key]).is_empty() && (key != "savedKeyId" || s["auth"] == "key") {
            out[key] = s[key].clone()
        }
    }
    if out["savedKeyId"].is_string() && out["privateKeyPath"].is_string() {
        return Err("请选择文件路径或已保存的 Key，不能同时指定".into());
    }
    if out["id"] == out["jumpSessionId"] {
        return Err("跳板不能引用自身".into());
    }
    if s["lastConnected"].is_number() {
        out["lastConnected"] = s["lastConnected"].clone()
    }
    let sys = remote(&s["remoteSystem"]);
    if !sys.is_null() {
        out["remoteSystem"] = sys
    }
    Ok(out)
}
fn settings(defaults: &mut V, input: &V) {
    for (key, ok) in [
        ("theme", matches!(text(&input["theme"]), "light" | "dark")),
        ("fontSize", integer(&input["fontSize"], 10, 28)),
        ("sidebarWidth", integer(&input["sidebarWidth"], 215, 540)),
        (
            "localPath",
            clean(&input["localPath"], 4096) && input["localPath"] != "",
        ),
        ("showHidden", input["showHidden"].is_boolean()),
        (
            "terminalCopyOnSelect",
            input["terminalCopyOnSelect"].is_boolean(),
        ),
        (
            "terminalWheelSendsArrows",
            input["terminalWheelSendsArrows"].is_boolean(),
        ),
    ] {
        if ok {
            defaults[key] = input[key].clone()
        }
    }
}
fn items(input: &V, snippets: bool) -> Result<V> {
    let values = input.as_array().ok_or(if snippets {
        "快捷命令无效"
    } else {
        "书签无效"
    })?;
    if values.len() > 500 {
        return Err(if snippets {
            "快捷命令数量超限"
        } else {
            "书签数量超限"
        }
        .into());
    }
    let mut out = vec![];
    for s in values {
        let valid = clean(&s["name"], 120);
        if snippets {
            if !valid
                || !s["command"]
                    .as_str()
                    .is_some_and(|c| len(c) <= 65536 && !c.contains('\0'))
            {
                return Err("快捷命令无效".into());
            }
            out.push(json!({"id":id(&s["id"]),"name":s["name"],"command":s["command"]}))
        } else {
            if !valid || !clean(&s["path"], 4096) || !matches!(text(&s["side"]), "local" | "remote")
            {
                return Err("路径书签无效".into());
            }
            let mut b =
                json!({"id":id(&s["id"]),"name":s["name"],"path":s["path"],"side":s["side"]});
            if identifier(&s["sessionId"]) {
                b["sessionId"] = s["sessionId"].clone()
            }
            out.push(b)
        }
    }
    Ok(V::Array(out))
}
pub fn load(a: &V) -> Result<V> {
    let mut state = json!({"version":1,"sessions":[],"groups":[],"bookmarks":[],"snippets":[{"id":uuid(),"name":"系统状态","command":"uptime"},{"id":uuid(),"name":"磁盘空间","command":"df -h"}],
        "settings":{"theme":"light","fontSize":13,"localPath":a["home"],"showHidden":false,"terminalWheelSendsArrows":false,"terminalCopyOnSelect":false}});
    let d = &a["data"];
    if !d.is_null() {
        if d["version"] != 1 || !d["sessions"].is_array() {
            return Err("配置版本无效或文件损坏，请备份配置目录后修复".into());
        }
        state["sessions"] = V::Array(
            list(&d["sessions"])
                .iter()
                .map(normalize)
                .collect::<Result<_>>()?,
        );
        settings(&mut state["settings"], &d["settings"]);
        for key in ["snippets", "bookmarks"] {
            if d[key].is_array() {
                state[key] = items(&d[key], key == "snippets")?
            }
        }
        merge(
            &mut state,
            d.get("groups").map(groups).transpose()?.unwrap_or_default(),
        );
    }
    Ok(state)
}
fn save(state: &mut V, mut input: V) -> Result<()> {
    if let Some(g) = input.get("group") {
        if !clean(g, usize::MAX) {
            return Err("分组名称无效".into());
        }
        let n = text(g).trim();
        if len(n) > 120 {
            return Err("分组名称不能超过 120 个字符".into());
        }
        input["group"] = n.into()
    }
    let mut s = normalize(&input)?;
    remove(&mut s, "remoteSystem");
    let all = state["sessions"].as_array_mut().ok_or("会话列表无效")?;
    if let Some(prev) = all.iter().find(|p| p["id"] == s["id"]) {
        if prev["host"] == s["host"] && prev["port"] == s["port"] && !prev["remoteSystem"].is_null()
        {
            s["remoteSystem"] = prev["remoteSystem"].clone()
        }
    }
    if let Some(j) = s.get("jumpSessionId") {
        let jump = all.iter().find(|p| p["id"] == *j).ok_or("跳板会话不存在")?;
        if jump.get("jumpSessionId").is_some() {
            return Err("首版仅支持单级跳板".into());
        }
        if all.iter().any(|p| p["jumpSessionId"] == s["id"]) {
            return Err("首版不支持多级或循环跳板".into());
        }
    }
    all.retain(|p| p["id"] != s["id"]);
    all.push(s);
    let names = state["groups"]
        .take()
        .as_array()
        .cloned()
        .unwrap_or_default();
    merge(state, names);
    Ok(())
}
pub fn apply(op: &str, mut a: V) -> Result<V> {
    let mut s = a["state"].take();
    if !s.is_object() {
        return Err("Unsupported operation".into());
    }
    match op {
        "saveSession" => save(&mut s, a["input"].take())?,
        "createGroup" | "renameGroup" | "deleteGroup" => {
            let old = group(&a["name"])?;
            let names = s["groups"].as_array_mut().ok_or("分组列表无效")?;
            if op == "createGroup" {
                if names.contains(&old) {
                    return Err("该分组已存在".into());
                }
                names.push(old)
            } else {
                let index = names.iter().position(|g| *g == old).ok_or("分组不存在")?;
                let next = if op == "renameGroup" {
                    let n = group(&a["next"])?;
                    if names.contains(&n) {
                        return Err("该分组已存在".into());
                    }
                    names[index] = n.clone();
                    n
                } else {
                    names.remove(index);
                    json!("")
                };
                for item in s["sessions"].as_array_mut().ok_or("会话列表无效")? {
                    if item["group"] == old {
                        item["group"] = next.clone()
                    }
                }
            }
        }
        "deleteSession" => {
            let sessions = s["sessions"].as_array_mut().ok_or("会话列表无效")?;
            sessions.retain(|p| p["id"] != a["id"]);
            for p in sessions {
                if p["jumpSessionId"] == a["id"] {
                    remove(p, "jumpSessionId");
                }
            }
        }
        "markConnected" | "rememberRemoteSystem" => {
            let Some(p) = s["sessions"]
                .as_array_mut()
                .and_then(|l| l.iter_mut().find(|p| p["id"] == a["id"]))
            else {
                return Ok(V::Null);
            };
            if op == "markConnected" {
                p["lastConnected"] = a["now"].take()
            } else {
                let sys = remote(&a["input"]);
                if sys.is_null()
                    || p["host"] != a["host"]
                    || p["port"] != a["port"]
                    || p["remoteSystem"] == sys
                {
                    return Ok(V::Null);
                }
                p["remoteSystem"] = sys;
            }
        }
        "saveSettings" => settings(&mut s["settings"], &a["input"]),
        "saveSnippets" => s["snippets"] = items(&a["input"], true)?,
        "saveBookmarks" => s["bookmarks"] = items(&a["input"], false)?,
        _ => return Err("Unsupported operation".into()),
    }
    Ok(s)
}
