use super::*;
use workflow::{error, AsyncResult, Host};

fn validate(s: &V, jump: &V, multi: bool) -> Result<()> {
    if let Some(j) = s.get("jumpSessionId").filter(|j| !text(j).is_empty()) {
        if j == &s["id"] {
            return Err("Jump host cycle is not allowed".into());
        }
        if jump.is_null() {
            return Err("Jump host session does not exist".into());
        }
        if let Some(next) = jump.get("jumpSessionId").filter(|n| !text(n).is_empty()) {
            return Err(if next == j || next == &s["id"] {
                "Jump host cycle is not allowed"
            } else if !multi {
                "Jump host session does not exist"
            } else {
                "Only a single jump host is supported"
            }
            .into());
        }
    }
    for target in [s, jump].into_iter().filter(|t| !t.is_null()) {
        if text(&target["host"]).is_empty()
            || text(&target["username"]).is_empty()
            || !integer(&target["port"], 1, 65535)
        {
            return Err("Invalid SSH host, username or port".into());
        }
        if !target["keepalive"]
            .as_f64()
            .is_some_and(|n| (0.0..=86400.0).contains(&n))
        {
            return Err("Invalid keepalive interval".into());
        }
    }
    for rule in list(&s["tunnels"]) {
        if !matches!(text(&rule["kind"]), "local" | "remote")
            || text(&rule["targetHost"]).is_empty()
            || !integer(&rule["bindPort"], 1, 65535)
            || !integer(&rule["targetPort"], 1, 65535)
        {
            return Err("Invalid tunnel rule".into());
        }
    }
    Ok(())
}
pub async fn connect(host: &Host, a: &V, duplicate: bool) -> AsyncResult<V> {
    if !duplicate {
        validate(&a["session"], &a["jump"], a["multi"] == true).map_err(error)?;
        if !a["jump"].is_null() {
            host.call("jump", &V::Null).await?;
            host.call("forward", &V::Null).await?;
        }
        host.call("login", &V::Null).await?;
    }
    host.call("shell", &V::Null).await?;
    if !duplicate {
        host.call("tunnels", &V::Null).await?;
    }
    host.call("ready", &V::Null).await
}
pub fn auth(a: &V) -> Result<V> {
    let mut order = vec![];
    match text(&a["auth"]) {
        "key" => {
            if a["saved"] != true && a["path"] != true {
                return Err("Select a private key file".into());
            }
            order.push("publickey")
        }
        "agent" => {
            if a["agent"] != true {
                return Err("SSH agent is unavailable (SSH_AUTH_SOCK is not set)".into());
            }
            order.push("agent")
        }
        "password" => {
            if a["password"] == true {
                order.push("password")
            }
        }
        _ => return Err("认证方式无效".into()),
    }
    order.push("keyboard-interactive");
    Ok(json!(order))
}
pub fn prompt(a: &V) -> V {
    let key = text(&a["key"]);
    let f = text(&a["fingerprint"]);
    let prev = text(&a["previous"]);
    if prev == f && !f.is_empty() {
        return V::Null;
    }
    let mut dialog = if prev.is_empty() {
        json!({"type":"question","title":"确认服务器身份","message":format!("首次连接 {key}"),
        "detail":format!("SHA256 主机指纹：\n{f}\n\n请通过可信渠道核对后连接。"),"buttons":["取消","信任并连接"]})
    } else {
        json!({"type":"warning","title":"主机指纹已改变","message":format!("{key} 的主机身份与记录不一致"),
        "detail":format!("原指纹：{prev}\n当前指纹：{f}\n\n重装系统或重置 SSH 服务可能导致指纹变化，也可能连接到了另一台服务器。请核对后再确认。\n选择信任后将替换旧指纹并继续登录认证。"),"buttons":["取消连接","信任新指纹并连接"]})
    };
    dialog["defaultId"] = json!(0);
    dialog["cancelId"] = json!(0);
    dialog["noLink"] = json!(true);
    dialog
}
pub fn mouse(s: &str) -> bool {
    let mut iter = s.chars();
    iter.next() == Some('\x1b')
        && iter.next() == Some('[')
        && iter.next() == Some('M')
        && matches!(iter.next(), Some(' '..='ÿ'))
        && (0..2).all(|_| matches!(iter.next(), Some('!'..='ÿ')))
        && iter.next().is_none()
}
pub fn filename(s: &str) -> String {
    let name: String = s
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}') {
                '_'
            } else {
                c
            }
        })
        .collect();
    match name.trim() {
        "" | "." | ".." => "download.bin".into(),
        n => n.into(),
    }
}

// ZHEX transmits five bytes and a big-endian CRC-16/XMODEM as fourteen
// ASCII hex digits. Ignore other frames until ZRQINIT or ZRINIT arrives.
fn handshake(header: &[u8]) -> bool {
    let mut raw = [0u8; 7];
    for (pair, out) in header.chunks_exact(2).zip(raw.iter_mut()) {
        let Some(high) = (pair[0] as char).to_digit(16) else {
            return false;
        };
        let Some(low) = (pair[1] as char).to_digit(16) else {
            return false;
        };
        *out = (high * 16 + low) as u8;
    }
    if !matches!(raw[0], 0 | 1) {
        return false;
    }
    let mut crc = 0u16;
    for b in &raw[..5] {
        crc ^= (*b as u16) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 != 0 {
                (crc << 1) ^ 0x1021
            } else {
                crc << 1
            }
        }
    }
    crc == u16::from_be_bytes([raw[5], raw[6]])
}
#[wasm_bindgen]
pub fn scan_header(bytes: &[u8]) -> usize {
    const PREFIX: &[u8] = b"**\x18B";
    for (i, b) in bytes.iter().enumerate() {
        if *b != b'*' {
            continue;
        }
        let tail = &bytes[i..];
        if tail.len() < 4 {
            if PREFIX.starts_with(tail) {
                return i;
            }
            continue;
        }
        if tail.starts_with(PREFIX) && (tail.len() < 18 || handshake(&tail[4..18])) {
            return i;
        }
    }
    bytes.len()
}

fn valid_host(key: &str, fp: &V) -> bool {
    len(key) <= 512
        && !key.bytes().any(|b| b < 32 || b == 127)
        && text(fp).strip_prefix("SHA256:").is_some_and(|s| {
            !s.is_empty()
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/'))
        })
}
pub fn load_hosts(a: V) -> V {
    let V::Object(mut hosts) = a else {
        return json!({});
    };
    hosts.retain(|key, fp| valid_host(key, fp));
    V::Object(hosts)
}
pub fn trust(a: &V) -> Result<V> {
    let key = a["key"].as_str().ok_or("主机指纹无效")?;
    if !a["hosts"].is_object() || !valid_host(key, &a["fingerprint"]) {
        return Err("主机指纹无效".into());
    }
    let mut hosts = a["hosts"].clone();
    hosts[key] = a["fingerprint"].clone();
    Ok(hosts)
}
