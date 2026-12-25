use super::*;
use files::same;
use std::collections::HashMap;
use workflow::{error, AsyncResult, Host};

fn under(path: &str, parent: &str) -> bool {
    path.strip_prefix(parent.trim_end_matches('/'))
        .is_some_and(|r| r.starts_with('/'))
}
fn overlap(a: &V, b: &V) -> bool {
    let (l, r) = (text(&a["path"]), text(&b["path"]));
    a["endpoint"] == b["endpoint"] && (l == r || under(l, r) || under(r, l))
}
// Reserve destination trees synchronously, including the time before opening
// a stream. A failed parent propagates through the entire pending subtree.
pub fn schedule(a: &V) -> V {
    let jobs = list(a);
    let mut active: Vec<_> = jobs.iter().filter(|j| j["active"] == true).collect();
    let mut states: HashMap<_, _> = jobs
        .iter()
        .map(|j| (text(&j["id"]), (text(&j["status"]), text(&j["path"]))))
        .collect();
    let mut changes = vec![];
    for j in jobs {
        if active.len() >= 2 {
            break;
        }
        if j["status"] != "queued"
            || j["active"] == true
            || j["rebinding"] == true
            || active.iter().any(|d| overlap(j, d))
        {
            continue;
        }
        if let Some(&(status, path)) = states.get(text(&j["parent"])) {
            if status != "completed" {
                if matches!(status, "failed" | "cancelled" | "skipped") {
                    let next = if status == "skipped" {
                        "skipped"
                    } else {
                        "failed"
                    };
                    changes.push(json!({"id":j["id"],"status":next,"error":format!("Parent directory {status}: {path}")}));
                    states.insert(text(&j["id"]), (next, text(&j["path"])));
                }
                continue;
            }
        }
        active.push(j);
        changes.push(json!({"id":j["id"],"status":"running"}));
    }
    V::Array(changes)
}
pub fn target(a: &V) -> Result<V> {
    let t = &a["target"];
    let skip = a["conflict"] == "skip";
    if a["kind"] == "directory" {
        if !t.is_null() && t["type"] != "directory" {
            if skip {
                return Ok(json!({"action":"skip","reason":"Destination exists"}));
            }
            return Err("Destination exists and is not a directory".into());
        }
        return Ok(json!({"action":"mkdir"}));
    }
    if a["kind"] != "file" {
        return Ok(json!({"action":"skip","reason":"Skipped symlink"}));
    }
    let owned = a["owned"] == true
        && a["partial"].is_object()
        && t["type"] == "file"
        && same(t, &a["partial"]);
    if a["resume"] == true {
        if !owned || t["size"].as_u64() > a["source"]["size"].as_u64() {
            return Ok(json!({"action":"invalidate"}));
        }
        return Ok(json!({"action":"copy","offset":t["size"]}));
    }
    if !t.is_null() {
        if !(owned && a["restart"] == true) {
            if skip {
                return Ok(
                    json!({"action":"skip","reason":"Destination exists; default policy skips"}),
                );
            }
            if a["conflict"] == "rename" {
                return Ok(json!({"action":"rename","offset":0}));
            }
        }
        if t["type"] != "file" {
            return Err("Refusing to overwrite directory or symlink".into());
        }
    }
    Ok(json!({"action":"copy","offset":0}))
}
pub async fn run(host: &Host, a: &V) -> AsyncResult<V> {
    let source = host.call("source", &V::Null).await?;
    if source["type"] != a["kind"] {
        return Err(error("Source file type changed"));
    }
    let changed = !same(&source, &a["source"]);
    if a["resume"] == true && changed {
        return Err(error(
            "Source changed: retry a complete transfer / 源文件已改变",
        ));
    }
    if a["restart"] == true {
        host.call("restart", &source).await?;
    } else if changed {
        return Err(error("Source changed before transfer"));
    }
    let mut job = a.clone();
    job["source"] = source.clone();
    job["target"] = host.call("target", &V::Null).await?;
    let plan = target(&job).map_err(error)?;
    match text(&plan["action"]) {
        "invalidate" => {
            host.call("invalidate", &V::Null).await?;
            return Err(error(
                "Partial destination changed or missing; retry a complete transfer",
            ));
        }
        "skip" => return Ok(plan),
        "mkdir" => {
            host.call("mkdir", &V::Null).await?;
            return Ok(plan);
        }
        "rename" => {
            host.call("rename", &V::Null).await?;
            job["target"] = V::Null;
        }
        _ => (),
    }
    if host.call("identical", &V::Null).await? == true {
        return Err(error("Source and destination are identical"));
    }
    if !job["target"].is_null() && host.call("alias", &V::Null).await? == true {
        return Err(error("Source and destination refer to the same file"));
    }
    host.call("parent", &V::Null).await?;
    let transferred = host
        .call(
            "pipe",
            &json!({"offset":plan["offset"],"exclusive":job["target"].is_null()}),
        )
        .await?;
    let after = host.call("source", &V::Null).await?;
    let dest = host.call("destination", &V::Null).await?;
    if !same(&after, &source) || after["type"] != "file" {
        return Err(error("Source changed during transfer"));
    }
    if dest["type"] != "file" || dest["size"] != source["size"] || transferred != source["size"] {
        return Err(error("Transfer size mismatch"));
    }
    Ok(json!({"action":"complete","size":source["size"]}))
}

pub fn control(a: &V) -> Result<V> {
    let state = text(&a["status"]);
    let active = matches!(state, "queued" | "running" | "paused");
    match text(&a["action"]) {
        "remove" => Ok(json!({"action":"remove","cancel":active})),
        "pause" | "cancel" if active => {
            let cancel = a["action"] == "cancel";
            Ok(
                json!({"action":"stop","status":if cancel{"cancelled"}else{"paused"},"cascade":cancel}),
            )
        }
        "pause" | "cancel" => Ok(V::Null),
        "retry" | "resume" if a["disposed"] == true => Err("Transfer queue is closed".into()),
        "retry" if matches!(state, "failed" | "cancelled" | "skipped") => {
            Ok(json!({"action":"queue","restart":true}))
        }
        "resume" if state == "paused" => Ok(json!({"action":"queue","restart":false})),
        "retry" | "resume" => Ok(V::Null),
        _ => Err("Invalid transfer action".into()),
    }
}

// Both host drivers return normalized POSIX paths. Keep original basenames and
// reject separators before composing either side of a recursive transfer.
fn child_location(base: &V, parent: &str, name: &str) -> V {
    let mut result = base.clone();
    result["path"] = match parent.trim_end_matches('/') {
        "." => name.to_string(),
        p => format!("{p}/{name}"),
    }
    .into();
    result
}

pub async fn enqueue(host: &Host, request: &V) -> AsyncResult<V> {
    let policy = text(&request["conflict"]);
    if !matches!(policy, "skip" | "overwrite" | "rename") {
        return Err(error("Invalid conflict policy"));
    }
    let source = &request["source"];
    let dest = &request["destination"];
    let same = request["same"] == true;
    if same && source["path"] == dest["path"] {
        return Err(error("Source and destination are identical"));
    }
    let root = host.call("stat", source).await?;
    if root["type"] == "directory" && same && under(text(&dest["path"]), text(&source["path"])) {
        return Err(error("Cannot copy a directory into itself"));
    }
    // A stack avoids growing the call stack on deeply nested server listings.
    // The host publishes staged tasks only after successful expansion.
    let mut stack = vec![(source.clone(), dest.clone(), root, None::<V>)];
    while let Some((src, mut dst, entry, parent)) = stack.pop() {
        let kind = text(&entry["type"]);
        if kind == "directory" && policy == "rename" && host.call("exists", &dst).await? == true {
            dst = host.call("unused", &dst).await?;
        }
        let id = uuid();
        let name = text(&src["path"])
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .unwrap_or_default();
        let mut task = json!({
            "source":src, "destination":dst, "conflict":policy, "id":id, "name":name,
            "status":"queued", "transferred":0, "speed":0, "createdAt":request["now"],
            "total":if kind=="file"{entry["size"].clone()}else{json!(0)}
        });
        if kind == "symlink" {
            task["status"] = "skipped".into();
            task["error"] = "Skipped symlink: symbolic links are not followed".into();
            task["completedAt"] = request["now"].clone();
        }
        let mut job = json!({"task":task,"kind":kind,"source":entry,"owned":false,"resume":false,"restart":false});
        if let Some(p) = parent {
            job["parent"] = p
        }
        host.call("stage", &job).await?;
        if kind == "directory" {
            let listing = host.call("list", &src).await?;
            for item in list(&listing["entries"]).iter().rev() {
                let child = text(&item["name"]);
                files::child(child).map_err(error)?;
                stack.push((
                    child_location(&src, text(&listing["path"]), child),
                    child_location(&dst, text(&dst["path"]), child),
                    item.clone(),
                    Some(id.clone()),
                ));
            }
        }
    }
    Ok(V::Null)
}
