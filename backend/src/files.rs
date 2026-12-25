use super::*;
use workflow::{error, AsyncResult, Host};
const LIMIT: u64 = 2 * 1024 * 1024;
const TOO_BIG: &str = "Text file too large: maximum 2 MiB";
const EDIT_CONFLICT: &str = "Edit conflict / 文件已改变，请保留编辑并重新打开";

pub fn child(name: &str) -> Result<V> {
    let b = name.as_bytes();
    if matches!(name, "" | "." | "..")
        || name.contains(['\\', '/', '\0'])
        || b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
    {
        return Err("Invalid child name / 文件名称不安全".into());
    }
    Ok(V::Null)
}
pub fn location(l: &V) -> Result<V> {
    let p = text(&l["path"]);
    if !matches!(text(&l["side"]), "local" | "remote") || p.trim().is_empty() || p.contains('\0') {
        return Err("Invalid file path / 文件路径无效".into());
    }
    if l["side"] == "remote" && text(&l["connectionId"]).is_empty() {
        return Err("Remote connection required".into());
    }
    Ok(V::Null)
}
fn mutable(l: &V) -> AsyncResult<()> {
    location(l).map_err(error)?;
    let p = text(&l["path"]);
    if p == "/" || l["side"] == "remote" && matches!(p.trim_end_matches('/'), "." | ".." | "~") {
        return Err(error("Refusing mutation of root / 不能修改根目录"));
    }
    Ok(())
}
pub fn same(a: &V, b: &V) -> bool {
    a["size"] == b["size"] && a["mtime"] == b["mtime"]
}
async fn mutate(host: &Host, a: &V) -> AsyncResult<V> {
    let loc = &a["location"];
    mutable(loc)?;
    match text(&a["kind"]) {
        "mkdir" => host.call("mkdir", loc).await,
        "rename" => {
            mutable(&a["destination"])?;
            if !host.call("exists", &a["destination"]).await?.is_null() {
                return Err(error("Rename conflict / 目标已存在"));
            }
            host.call("rename", a).await
        }
        "chmod" => {
            if !integer(&a["mode"], 0, 0o7777) {
                return Err(error("Invalid permission mode / 权限无效"));
            }
            if host.call("stat", loc).await?["type"] == "symlink" {
                return Err(error("Cannot chmod a symlink"));
            }
            host.call("chmod", a).await
        }
        "delete" => {
            // Post-order traversal. lstat ensures a link itself is unlinked.
            let mut stack = vec![(loc.clone(), false)];
            while let Some((l, visited)) = stack.pop() {
                mutable(&l)?;
                if visited {
                    host.call("rmdir", &l).await?;
                } else if host.call("stat", &l).await?["type"] == "directory" {
                    let entries = host.call("children", &l).await?;
                    stack.push((l, true));
                    // Only descend after lstat. A non-directory is removed with
                    // unlink, which cannot follow links or delete a directory.
                    let mut leaves = Vec::new();
                    for child in list(&entries).iter().rev() {
                        mutable(child)?;
                        if matches!(text(&child["type"]), "file" | "symlink" | "other") {
                            leaves.push(child);
                        } else {
                            stack.push((child.clone(), false))
                        }
                    }
                    // Limit outstanding requests even for very large trees.
                    for chunk in leaves.chunks(6) {
                        let pending = chunk.iter().map(|item| host.call("unlink", item));
                        for result in futures_util::future::join_all(pending).await {
                            result?;
                        }
                    }
                } else {
                    host.call("unlink", &l).await?;
                }
            }
            Ok(V::Null)
        }
        _ => Err(error("Invalid file operation")),
    }
}
async fn read(host: &Host, l: &V) -> AsyncResult<V> {
    let before = host.call("stat", l).await?;
    if before["type"] != "file" {
        return Err(error("Only regular text files can be edited"));
    }
    if !integer(&before["size"], 0, LIMIT) {
        return Err(error(TOO_BIG));
    }
    let doc = host
        .call("read", &json!({"limit":LIMIT,"message":TOO_BIG}))
        .await?;
    if text(&doc["content"])
        .bytes()
        .any(|b| matches!(b,0..=8|11|14..=31))
    {
        return Err(error("Binary file / 二进制文件不能编辑"));
    }
    let after = host.call("stat", l).await?;
    if !same(&before, &after) || doc["size"] != after["size"] || after["type"] != "file" {
        return Err(error("Read conflict: file changed while opening"));
    }
    Ok(json!({"location":l,"content":doc["content"],"size":before["size"],"mtime":before["mtime"]}))
}
pub async fn run(host: &Host, op: &str, a: &V) -> AsyncResult<V> {
    if op == "mutate" {
        return mutate(host, a).await;
    }
    let loc = &a["location"];
    if op == "writeText" {
        mutable(loc)?;
        if !integer(&a["bytes"], 0, LIMIT) {
            return Err(error(TOO_BIG));
        }
        let before = host.call("stat", loc).await?;
        if before["type"] != "file" || !same(&before, a) {
            return Err(error(EDIT_CONFLICT));
        }
        let mut temp = loc.clone();
        temp["path"] = format!(
            "{}.winshaw-{}.tmp",
            text(&loc["path"]),
            uuid::Uuid::new_v4()
        )
        .into();
        let result = async {
            host.call("writeExclusive", &temp).await?;
            let mode = before["mode"].as_u64().unwrap_or_default() & 0o7777;
            let chmod = json!({"kind":"chmod", "location":temp, "mode":mode});
            mutate(host, &chmod).await?;
            let now = host.call("stat", loc).await?;
            if now["type"] != "file" || !same(&now, a) {
                return Err(error(EDIT_CONFLICT));
            }
            host.call("replace", &temp).await
        }
        .await;
        if result.is_err() {
            let _ = host.call("cleanup", &temp).await;
        }
        result?;
    }
    read(host, loc).await
}
