// This module only handles public metadata. Private key parsing, signing and
// encrypted storage stay behind the platform's SSH and secret-store adapters.
use super::*;
use std::collections::HashSet;
const LIMIT: usize = 500;
pub fn algorithm(s: &str) -> bool {
    matches!(
        s,
        "ssh-rsa"
            | "ssh-ed25519"
            | "ecdsa-sha2-nistp256"
            | "ecdsa-sha2-nistp384"
            | "ecdsa-sha2-nistp521"
    )
}
fn fingerprint(v: &V) -> bool {
    text(v).strip_prefix("SHA256:").is_some_and(|s| {
        s.len() == 43
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/'))
    })
}
fn name(v: &V) -> Result<&str> {
    if !clean(v, usize::MAX) {
        return Err("Key 名称无效".into());
    }
    let n = text(v).trim();
    if !(1..=120).contains(&len(n)) {
        return Err("Key 名称须为 1–120 个字符".into());
    }
    Ok(n)
}
fn validate(k: &V) -> Result<()> {
    if !identifier(&k["id"])
        || !algorithm(text(&k["algorithm"]))
        || !fingerprint(&k["fingerprint"])
        || !k["encrypted"].is_boolean()
        || !k["hasSavedPassphrase"].is_boolean()
        || k["hasSavedPassphrase"] == true && k["encrypted"] != true
        || !integer(&k["createdAt"], 1, 9_007_199_254_740_991)
        || name(&k["name"])? != k["name"]
    {
        return Err("SSH Key 库文件已损坏，请从备份恢复".into());
    }
    Ok(())
}
pub fn load(a: &V) -> Result<V> {
    let keys = a.as_array().ok_or("SSH Key 库文件已损坏，请从备份恢复")?;
    if keys.len() > LIMIT {
        return Err("SSH Key 数量超限".into());
    }
    let (mut names, mut ids) = (HashSet::new(), HashSet::new());
    for k in keys {
        validate(k)?;
        if !names.insert(&k["name"]) || !ids.insert(&k["id"]) {
            return Err("SSH Key 库文件已损坏，请从备份恢复".into());
        }
    }
    Ok(V::Null)
}
pub fn lookup(a: &V) -> Result<V> {
    if !identifier(&a["id"]) {
        return Err("SSH Key ID 无效".into());
    }
    list(&a["keys"])
        .iter()
        .position(|k| k["id"] == a["id"])
        .map(V::from)
        .ok_or("SSH Key 不存在，请重新选择".into())
}
pub fn key_name(a: &V) -> Result<V> {
    let n = name(&a["name"])?;
    let keys = list(&a["keys"]);
    if keys.iter().any(|k| k["id"] != a["id"] && k["name"] == n) {
        return Err("该 Key 名称已存在".into());
    }
    if a.get("id").is_none() && keys.len() >= LIMIT {
        return Err("最多保存 500 个 SSH Key".into());
    }
    Ok(n.into())
}
pub fn create(a: &V) -> Result<V> {
    let k = json!({"id":uuid(),"name":key_name(a)?,"algorithm":a["algorithm"],"fingerprint":a["fingerprint"],
        "encrypted":a["encrypted"],"hasSavedPassphrase":a["encrypted"]==true&&a["remember"]==true&&a["hasPhrase"]==true,"createdAt":a["now"]});
    validate(&k)?;
    Ok(k)
}
pub fn binding(a: &V) -> Result<V> {
    let key = &a["key"];
    let material = &a["metadata"];
    if material["version"] != 1
        || material["hasPhrase"] != key["hasSavedPassphrase"]
        || ["id", "algorithm", "fingerprint", "encrypted", "createdAt"]
            .iter()
            .any(|k| material[k] != key[k])
    {
        return Err("SSH Key 与保存的记录不匹配".into());
    }
    Ok(V::Null)
}
