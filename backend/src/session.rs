use super::*;
use workflow::{AsyncResult, Host};

// Decide which secret is required using presence flags only. Answers stay
// entirely inside the host, as do private-key bytes and keychain operations.
pub fn prompt(a: &V) -> Result<V> {
    let s = &a["session"];
    let name = text(&s["name"]);
    let key = &a["key"];
    let (field, title, detail, prompt) = match text(&s["auth"]) {
        "password" if a["password"] != true => {
            let label = if a["jump"] == true {
                "跳板认证"
            } else {
                "连接"
            };
            (
                "password",
                format!("{label} · {name}"),
                format!(
                    "{}@{}:{}",
                    text(&s["username"]),
                    text(&s["host"]),
                    s["port"]
                ),
                "登录密码（仅本次使用）",
            )
        }
        "key" if s["savedKeyId"].is_string() => {
            if key.is_null() {
                return Err("引用的 SSH Key 不存在，请在会话中重新选择。".into());
            }
            if key["encrypted"] != true || key["hasSavedPassphrase"] == true || a["phrase"] == true
            {
                return Ok(V::Null);
            }
            (
                "passphrase",
                format!("解锁 SSH Key · {name}"),
                format!("{}\n{}", text(&key["name"]), text(&key["fingerprint"])),
                "私钥口令（仅本次使用）",
            )
        }
        "key" if a["lockedFile"] == true => (
            "passphrase",
            format!("解锁私钥 · {name}"),
            text(&s["privateKeyPath"]).to_owned(),
            "私钥口令",
        ),
        _ => return Ok(V::Null),
    };
    Ok(
        json!({"field":field,"prompt":{"name":title,"instructions":detail,"prompts":[{"prompt":prompt,"echo":false}]}}),
    )
}
pub async fn open(host: &Host, a: &V) -> AsyncResult<V> {
    let s = &a["session"];
    if !a["jump"].is_null() {
        host.call("jump", &V::Null).await?;
    }
    host.call("target", &V::Null).await?;
    let login = host.call("login", &V::Null).await?;
    let identity = V::String(json!([s["id"], s["host"], s["port"], s["username"]]).to_string());
    for prev in list(&login["previous"]) {
        if prev["id"] != login["id"]
            && matches!(text(&prev["status"]), "failed" | "disconnected")
            && prev["identity"] == identity
        {
            host.call("rebind", &prev["id"]).await?;
        }
    }
    host.call("identity", &identity).await?;
    host.call("mark", &V::Null).await?;
    if a["remember"] == true && s.get("savedKeyId").is_none() {
        host.call("credentials", &V::Null).await?;
    }
    host.call("changed", &V::Null).await
}
pub fn unused(a: &V) -> Result<V> {
    let count = list(&a["sessions"])
        .iter()
        .filter(|s| s["savedKeyId"] == a["id"])
        .count();
    if count > 0 {
        return Err(format!(
            "该 Key 被 {count} 个会话引用，请先在这些会话中更换 Key。"
        ));
    }
    Ok(V::Null)
}
