use serde_json::{json, Value as V};

type Result<T> = std::result::Result<T, String>;
mod assistant;
mod exchange;
pub mod files;
mod profile;
pub mod session;
pub mod terminal;
pub mod transfer;
mod vault;
pub mod workflow;
pub fn text(v: &V) -> &str {
    v.as_str().unwrap_or_default()
}
pub fn list(v: &V) -> &[V] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn len(s: &str) -> usize {
    s.encode_utf16().count()
}
fn clean(v: &V, max: usize) -> bool {
    v.as_str()
        .is_some_and(|s| len(s) <= max && !s.bytes().any(|c| c < 32 || c == 127))
}
fn integer(v: &V, min: u64, max: u64) -> bool {
    v.as_u64().is_some_and(|n| (min..=max).contains(&n))
}
fn identifier(v: &V) -> bool {
    let s = text(v);
    (1..=128).contains(&s.len())
        && !matches!(s, "__proto__" | "constructor" | "prototype")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
fn uuid() -> V {
    uuid::Uuid::new_v4().to_string().into()
}
fn id(v: &V) -> V {
    if identifier(v) {
        v.clone()
    } else {
        uuid()
    }
}
fn remove(v: &mut V, key: &str) -> Option<V> {
    v.as_object_mut()?.remove(key)
}
pub fn dispatch(method: &str, a: V) -> Result<V> {
    match method {
        "normalizeSession" => profile::normalize(&a),
        "parseSystem" => Ok(profile::parse_system(text(&a))),
        "parseOpenSSH" => exchange::openssh(&a),
        "importSessions" => exchange::import(a),
        "exportSessions" => exchange::export(a),
        "load" => profile::load(&a),
        "geometry" => Ok(json!(integer(&a[0], 1, 1000) && integer(&a[1], 1, 1000))),
        "mouse" => Ok(json!(terminal::mouse(text(&a)))),
        "auth" => terminal::auth(&a),
        "loadHosts" => Ok(terminal::load_hosts(a)),
        "trustHost" => terminal::trust(&a),
        "hostPrompt" => Ok(terminal::prompt(&a)),
        "filename" => Ok(terminal::filename(text(&a)).into()),
        "location" => files::location(&a),
        "child" => files::child(text(&a)),
        "control" => transfer::control(&a),
        "credentialPrompt" => session::prompt(&a),
        "unusedKey" => session::unused(&a),
        "loadKeys" => vault::load(&a),
        "keyName" => vault::key_name(&a),
        "keyIndex" => vault::lookup(&a),
        "keyAlgorithm" => Ok(json!(vault::algorithm(text(&a)))),
        "createKey" => vault::create(&a),
        "keyBinding" => vault::binding(&a),
        #[cfg(test)]
        "target" => transfer::target(&a),
        "schedule" => Ok(transfer::schedule(&a)),
        "aiRequest" => assistant::request(&a),
        "aiReply" => assistant::reply(&a),
        "aiConfig" => assistant::config(&a),
        "aiRotate" => assistant::rotate(&a),
        _ if a.is_object() => profile::apply(method, a),
        _ => Err("Unsupported operation".into()),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migrate_filter_and_export() {
        let legacy = json!({"version":1,"sessions":[{"id":"s","name":"示例","group":"生产","host":"example.org","port":22,"username":"test","auth":"password","password":"not-exportable"}]});
        let state = dispatch("load", json!({"data":legacy,"home":"/test"})).unwrap();
        assert_eq!(state["groups"], json!(["生产"]));
        assert_eq!(state["settings"]["terminalWheelSendsArrows"], false);
        assert_eq!(state["settings"]["terminalCopyOnSelect"], false);
        let updated = dispatch(
            "saveSettings",
            json!({"state":state,"input":{"terminalCopyOnSelect":true}}),
        )
        .unwrap();
        assert_eq!(updated["settings"]["terminalCopyOnSelect"], true);
        assert!(state["sessions"][0].get("password").is_none());
        let renamed = dispatch(
            "renameGroup",
            json!({"state":state,"name":"生产","next":"主机"}),
        )
        .unwrap();
        let export = dispatch(
            "exportSessions",
            json!({"state":renamed,"selection":{"groups":[],"sessionIds":["s"]}}),
        )
        .unwrap();
        assert_eq!(export["groups"], json!(["主机"]));
        assert_eq!(export["sessions"][0]["group"], "主机");
    }
    #[test]
    fn never_accept_unknown_methods_or_untrusted_destinations() {
        assert!(dispatch("__proto__", V::Null).is_err());
        assert!(dispatch("normalizeSession", json!({"id":"__proto__"})).is_err());
        assert_eq!(
            dispatch("parseSystem", json!("Linux\nID=ubuntu\n")).unwrap()["distribution"],
            "ubuntu"
        );
    }
}

#[cfg(test)]
mod io_tests {
    use super::*;
    #[test]
    fn path_and_transfer_guards() {
        assert!(dispatch("child", json!("../x")).is_err());
        assert!(dispatch("child", json!("anything.txt")).is_ok());
        let mut job = json!({"kind":"file","source":{"size":8,"mtime":6},"target":{"type":"file","size":2,"mtime":3},"partial":{"size":2,"mtime":3},"resume":true,"owned":true});
        assert_eq!(dispatch("target", job.clone()).unwrap()["offset"], 2);
        job["target"]["mtime"] = json!(50);
        assert_eq!(dispatch("target", job).unwrap()["action"], "invalidate");
    }
    #[test]
    fn ssh_and_ai_guards() {
        assert_eq!(dispatch("geometry", json!([100, 80])).unwrap(), true);
        assert_eq!(dispatch("geometry", json!([0, 80])).unwrap(), false);
        assert!(dispatch("aiRequest", json!({"input":{"id":"bad","mode":"shell"}})).is_err());
        assert_eq!(
            dispatch(
                "aiReply",
                json!({"choices":[{"message":{"content":"你好"}}]})
            )
            .unwrap(),
            "你好"
        );
    }
}

#[cfg(test)]
mod lifecycle {
    use super::*;
    #[test]
    fn vault_metadata_never_contains_key_bytes() {
        let data = json!({"name":" 开发 ","keys":[],"algorithm":"ssh-ed25519","fingerprint":format!("SHA256:{}","A".repeat(43)),"encrypted":true,"remember":true,"hasPhrase":true,"now":42,"privateKey":"never return this"});
        let key = dispatch("createKey", data).unwrap();
        assert_eq!(key["name"], "开发");
        assert_eq!(key["hasSavedPassphrase"], true);
        assert!(key.get("privateKey").is_none());
        assert!(dispatch("loadKeys", json!([key, key])).is_err());
    }
    #[test]
    fn queue_does_not_reserve_descendants_or_reactivate_cancelled_jobs() {
        let jobs = json!([{"id":"a","endpoint":"server","path":"/a","status":"running","active":true},
            {"id":"b","endpoint":"server","path":"/a/file","status":"queued"},
            {"id":"c","endpoint":"other","path":"/a/file","status":"queued"}]);
        assert_eq!(
            dispatch("schedule", jobs).unwrap(),
            json!([{"id":"c","status":"running"}])
        );
        assert_eq!(
            dispatch("control", json!({"action":"resume","status":"cancelled"})).unwrap(),
            V::Null
        );
    }
    #[test]
    fn binary_handshake_skips_bad_crc_and_retains_partial_headers() {
        assert_eq!(
            terminal::scan_header(b"**\x18B0100000027ffff**\x18B01000400236290"),
            18
        );
        assert_eq!(terminal::scan_header(b"abc**\x18"), 3);
        assert_eq!(terminal::scan_header(b"**\x18B00000000000000"), 0);
    }
}
