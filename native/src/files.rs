use super::*;
use russh_sftp::protocol::{FileAttributes, OpenFlags};
use std::os::unix::fs::PermissionsExt;
use tokio::{
    fs,
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
};
use winshaw_core::{files, transfer, workflow::Host};
// Serialise the final target check and rename across tabs and clients.
static COMMIT: Mutex<()> = Mutex::const_new(());
const REMOVE_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone)]
struct Fs(Option<Arc<SftpSession>>);
fn path(p: &Path) -> Result<&str> {
    p.to_str().context("仅支持 UTF-8 路径")
}
fn child(dir: &str, name: &str) -> Result<String> {
    files::child(name).map_err(anyhow::Error::msg)?;
    Ok(path(&Path::new(dir).join(name))?.into())
}
fn local_meta(m: std::fs::Metadata) -> V {
    json!({"type":if m.is_dir(){"directory"}else if m.is_file(){"file"}else{"symlink"},"mode":m.permissions().mode()&0o7777,"size":m.len(),"mtime":m.modified().ok().and_then(|t|t.duration_since(UNIX_EPOCH).ok()).map(|t|t.as_millis())})
}
fn remote_meta(m: FileAttributes) -> V {
    // S_IFSOCK includes the directory bit and S_IFLNK the regular-file bit.
    // Compare the full type field, otherwise a socket is treated as a tree.
    let kind = match m.permissions.unwrap_or_default() & 0o170000 {
        0o040000 => "directory",
        0o100000 => "file",
        0o120000 => "symlink",
        _ => "other",
    };
    json!({"type":kind,"mode":m.permissions.unwrap_or_default()&0o7777,"size":m.len(),"mtime":m.mtime.map(|s|s as u64*1000)})
}
impl Fs {
    async fn canonical(&self, p: &str) -> Result<String> {
        if let Some(s) = &self.0 {
            Ok(s.canonicalize(p).await?)
        } else {
            Ok(path(&fs::canonicalize(p).await?)?.to_string())
        }
    }
    async fn stat(&self, p: &str) -> Result<V> {
        if let Some(s) = &self.0 {
            Ok(remote_meta(s.symlink_metadata(p).await?))
        } else {
            Ok(local_meta(fs::symlink_metadata(p).await?))
        }
    }
    async fn exists(&self, p: &str) -> Result<bool> {
        if let Some(s) = &self.0 {
            Ok(s.try_exists(p).await?)
        } else {
            match fs::symlink_metadata(p).await {
                Ok(_) => Ok(true),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
                Err(e) => Err(e.into()),
            }
        }
    }
    async fn entries(&self, p: &str) -> Result<Vec<V>> {
        let mut entries = vec![];
        let mut push = |name: String, mut m: V| -> Result<()> {
            if name == "." || name == ".." {
                return Ok(());
            }
            m["path"] = child(p, &name)?.into();
            m["name"] = name.into();
            ensure!(entries.len() < 100000, "单目录超过 100000 项");
            entries.push(m);
            Ok(())
        };
        if let Some(s) = &self.0 {
            for e in s.read_dir(p).await? {
                push(e.file_name(), remote_meta(e.metadata()))?
            }
        } else {
            let mut d = fs::read_dir(p).await?;
            while let Some(e) = d.next_entry().await? {
                if let (Ok(name), Ok(m)) = (e.file_name().into_string(), e.metadata().await) {
                    push(name, local_meta(m))?
                }
            }
        }
        Ok(entries)
    }
    async fn mkdir(&self, p: &str) -> Result<()> {
        if let Some(s) = &self.0 {
            s.create_dir(p).await?
        } else {
            fs::create_dir(p).await?
        }
        Ok(())
    }
    async fn reader(&self, p: &str) -> Result<Box<dyn AsyncRead + Unpin + Send>> {
        if let Some(s) = &self.0 {
            Ok(Box::new(s.open(p).await?))
        } else {
            Ok(Box::new(fs::File::open(p).await?))
        }
    }
    async fn writer(&self, p: &str) -> Result<Box<dyn AsyncWrite + Unpin + Send>> {
        if let Some(s) = &self.0 {
            Ok(Box::new(
                s.open_with_flags(p, OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUDE)
                    .await?,
            ))
        } else {
            Ok(Box::new(
                fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .mode(0o600)
                    .open(p)
                    .await?,
            ))
        }
    }
    async fn unlink(&self, p: &str) -> Result<()> {
        if let Some(s) = &self.0 {
            s.remove_file(p).await?
        } else {
            fs::remove_file(p).await?
        }
        Ok(())
    }
    async fn rename(&self, p: &str, to: &str, replace: bool) -> Result<()> {
        if let Some(s) = &self.0 {
            if replace && self.exists(to).await? {
                let old = format!("{to}.winshaw-{}", uid());
                s.rename(to, &old).await?;
                if let Err(e) = s.rename(p, to).await {
                    s.rename(&old, to)
                        .await
                        .with_context(|| format!("原件保留在 {old}"))?;
                    return Err(e.into());
                }
                s.remove_file(old).await?;
            } else {
                s.rename(p, to).await?
            }
        } else {
            fs::rename(p, to).await?
        }
        Ok(())
    }
    async fn edit(&self, op: &str, input: &V, loc: &V, body: &str) -> Result<V> {
        let l = if input["location"].is_object() {
            &input["location"]
        } else {
            input
        };
        let orig = text(&loc["path"]);
        let p = text(&l["path"]);
        match op {
            "stat" => return self.stat(p).await,
            "exists" => return Ok(json!(self.exists(p).await?.then_some(true))),
            "mkdir" => self.mkdir(p).await?,
            "children" => {
                let mut rows = self.entries(p).await?;
                for row in &mut rows {
                    row["side"] = loc["side"].clone();
                    row["connectionId"] = loc["connectionId"].clone()
                }
                return Ok(V::Array(rows));
            }
            "rmdir" => {
                if let Some(s) = &self.0 {
                    s.remove_dir(p).await?
                } else {
                    fs::remove_dir(p).await?
                }
            }
            "cleanup" | "unlink" => self.unlink(p).await?,
            "rename" => {
                self.rename(p, text(&input["destination"]["path"]), false)
                    .await?
            }
            "chmod" => {
                let mode = input["mode"].as_u64().unwrap_or_default() as u32;
                if let Some(s) = &self.0 {
                    s.set_metadata(
                        p,
                        FileAttributes {
                            permissions: Some(mode),
                            ..Default::default()
                        },
                    )
                    .await?
                } else {
                    fs::set_permissions(p, std::fs::Permissions::from_mode(mode)).await?
                }
            }
            "read" => {
                let mut data = String::new();
                self.reader(orig)
                    .await?
                    .take(2097153)
                    .read_to_string(&mut data)
                    .await?;
                return Ok(json!({"size":data.len(),"content":data}));
            }
            "writeExclusive" => {
                let mut file = self.writer(p).await?;
                file.write_all(body.as_bytes()).await?;
                file.shutdown().await?;
            }
            "replace" => self.rename(p, orig, true).await?,
            _ => bail!("无效文件操作"),
        }
        Ok(V::Null)
    }
}
impl Client {
    async fn fs(&self, remote: bool, tab: &str) -> Result<Fs> {
        if !remote {
            return Ok(Fs(None));
        }
        let (ssh, cache) = {
            let tabs = self.0.tabs.lock().await;
            let t = tabs.get(tab).context("请连接 SSH 会话")?;
            (
                t.ssh.clone().context("请选择已连接的 SSH 标签")?,
                t.sftp.clone(),
            )
        };
        Ok(Fs(Some(
            cache.get_or_try_init(|| ssh.sftp()).await?.clone(),
        )))
    }
    // Capture the connection before scheduling destructive work. A reconnect
    // must never redirect an old delete to a new session with the same tab ID.
    pub(super) async fn start_remove(&self, a: &V) -> Result<()> {
        let path = text(&a["path"]);
        let side = text(&a["side"]);
        let tab = text(&a["tab"]);
        ensure!(matches!(side, "local" | "remote"), "无效的文件面板");
        ensure!(
            Path::new(path).is_absolute()
                && Path::new(path).file_name().is_some()
                && !path.ends_with('/')
                && !path.split('/').any(|v| matches!(v, "." | ".."))
                && !path.contains('\0'),
            "不能删除根目录或无效路径"
        );
        let remote = if side == "remote" {
            let tabs = self.0.tabs.lock().await;
            let t = tabs.get(tab).context("请连接 SSH 会话")?;
            Some((
                t.ssh.clone().context("SSH 未连接")?,
                t.sftp.clone(),
                t.stop.clone(),
            ))
        } else {
            None
        };
        let stop = remote
            .as_ref()
            .map(|(_, _, s)| s.clone())
            .unwrap_or_else(|| self.0.stop.clone());
        let id = uid();
        let (tx, mut rx) = tokio::sync::watch::channel("run".to_string());
        self.0.jobs.lock().await.insert(id.clone(), tx);
        let mut event = json!({"event":"progress","kind":"remove","id":id,"source":path,"side":side,"tab":tab,
                             "message":"正在删除…","removed":0,"done":false});
        let location = json!({"path":path,"side":side,"connectionId":tab});
        self.send(event.clone()).await;
        let client = self.clone();
        tokio::spawn(async move {
            let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let progress = event.clone();
            let job = async {
                let src = if let Some((ssh, cache, _)) = remote {
                    let session =
                        tokio::time::timeout(REMOVE_TIMEOUT, cache.get_or_try_init(|| ssh.sftp()))
                            .await
                            .context("打开 SFTP 超时")??;
                    Fs(Some(session.clone()))
                } else {
                    Fs(None)
                };
                client
                    .remove_tree(src, location, progress, count.clone())
                    .await
            };
            tokio::pin!(job);
            let result = loop {
                tokio::select! {
                    biased;
                    _=stop.cancelled()=>break Err(anyhow!("连接已断开")),
                    change=rx.changed()=>if change.is_err() || *rx.borrow_and_update()=="cancel" {
                        break Err(anyhow!("已停止删除"));
                    },
                    r=&mut job=>break r
                }
            };
            client.0.jobs.lock().await.remove(&id);
            let n = count.load(std::sync::atomic::Ordering::Relaxed);
            event["done"] = true.into();
            event["removed"] = n.into();
            event["success"] = result.is_ok().into();
            event["message"] = match result {
                Ok(()) => format!("删除完成 · {n} 项"),
                Err(e) => format!("{e:#} · 已确认删除 {n} 项，请核对目录"),
            }
            .into();
            client.send(event).await;
        });
        Ok(())
    }

    async fn remove_tree(
        &self,
        src: Fs,
        location: V,
        progress: V,
        count: Arc<std::sync::atomic::AtomicUsize>,
    ) -> Result<()> {
        use std::sync::atomic::Ordering;
        let client = self.clone();
        let last = Arc::new(Mutex::new(std::time::Instant::now()));
        let host = Host::new(move |op, item| {
            let (src, client, count, last, progress) = (
                src.clone(),
                client.clone(),
                count.clone(),
                last.clone(),
                progress.clone(),
            );
            async move {
                let path = text(&item["path"]);
                let out = tokio::time::timeout(REMOVE_TIMEOUT, src.edit(op, &item, &item, ""))
                    .await
                    .map_err(|_| anyhow!("删除超时 · {path}"))?
                    .map_err(|e| anyhow!("删除失败 · {path} · {e:#}"))?;
                if matches!(op, "unlink" | "rmdir") {
                    let n = count.fetch_add(1, Ordering::Relaxed) + 1;
                    let mut last = last.lock().await;
                    if last.elapsed() >= Duration::from_millis(150) {
                        *last = std::time::Instant::now();
                        let mut v = progress;
                        v["removed"] = n.into();
                        v["message"] = format!("正在删除 · 已删除 {n} 项").into();
                        let _ = client.0.tx.try_send(v);
                    }
                }
                Ok(out)
            }
        });
        files::run(
            &host,
            "mutate",
            &json!({"kind":"delete","location":location}),
        )
        .await
        .map_err(anyhow::Error::msg)?;
        Ok(())
    }

    pub(super) async fn files(&self, a: &V) -> Result<V> {
        let op = text(&a["op"]);
        let tab = text(&a["tab"]);
        let remote = a["side"] == "remote";
        let p = text(&a["path"]);
        ensure!(!p.is_empty(), "路径不能为空");
        let src = self.fs(remote, tab).await?;
        if op == "list" {
            let dir = src.canonical(p).await?;
            let entries = src.entries(&dir).await?;
            return Ok(
                json!({"event":"list","tab":tab,"side":a["side"],"path":dir,"items":entries,"seq":a["seq"]}),
            );
        }
        if op == "copy" {
            let dst = self.fs(!remote, tab).await?;
            let id = uid();
            let (tx, mut control) = tokio::sync::watch::channel("run".to_string());
            self.0.jobs.lock().await.insert(id.clone(), tx);
            self.send(json!({"event":"progress","id":id,"message":"等待传输","source":p}))
                .await;
            let res = self.copy(&src, &dst, a, &id, &mut control).await;
            self.0.jobs.lock().await.remove(&id);
            let retry = res.is_err().then_some(a);
            let (message, arrival) = match res {
                Ok((msg, Some(path))) => (
                    msg,
                    json!({"tab":tab,"side":if remote{"local"}else{"remote"},"dir":a["dest"],"path":path}),
                ),
                Ok((msg, None)) => (msg, V::Null),
                Err(e) => (format!("传输中止 · {e:#}"), V::Null),
            };
            return Ok(
                json!({"event":"progress","id":id,"done":true,"source":p,"retry":retry,"message":message,"arrival":arrival}),
            );
        }
        if op == "download" {
            let m = src.stat(p).await?;
            ensure!(
                m["type"] == "file" && m["size"].as_u64().unwrap_or(u64::MAX) <= 64 * 1024 * 1024,
                "请选择小于 64 MiB 的普通文件"
            );
            let mut data = vec![];
            src.reader(p)
                .await?
                .take(64 * 1024 * 1024 + 1)
                .read_to_end(&mut data)
                .await?;
            ensure!(data.len() <= 64 * 1024 * 1024, "文件过大");
            return Ok(
                json!({"event":"download","name":Path::new(p).file_name().and_then(|s|s.to_str()),"data":B64.encode(data)}),
            );
        }
        if op == "upload" {
            let data = B64.decode(text(&a["data"]))?;
            let target = child(p, text(&a["name"]))?;
            let mut f = src.writer(&target).await?;
            f.write_all(&data).await?;
            f.shutdown().await?;
            return Ok(
                json!({"event":"refresh","arrival":{"tab":tab,"side":a["side"],"dir":p,"path":target}}),
            );
        }
        let loc = json!({"side":a["side"],"path":p,"connectionId":tab});
        if !matches!(op, "read" | "write") {
            ensure!(
                Path::new(p).file_name().is_some() && !p.ends_with("/..") && !p.ends_with("/."),
                "禁止修改根目录"
            )
        }
        let mut input = json!({"location":loc,"kind":op,"bytes":text(&a["content"]).len(),"size":a["size"],"mtime":a["mtime"],"mode":a["mode"]});
        if op == "rename" {
            input["destination"] = loc.clone();
            input["destination"]["path"] = child(
                path(Path::new(p).parent().context("路径无效")?)?,
                text(&a["name"]),
            )?
            .into();
        }
        let body = Arc::new(text(&a["content"]).to_owned());
        let host = Host::new(move |op, v| {
            let fs = src.clone();
            let l = loc.clone();
            let body = body.clone();
            async move { fs.edit(op, &v, &l, &body).await }
        });
        let result = files::run(
            &host,
            match op {
                "read" => "readText",
                "write" => "writeText",
                _ => "mutate",
            },
            &input,
        )
        .await
        .map_err(anyhow::Error::msg)?;
        Ok(if op == "read" {
            json!({"event":"editor","doc":result})
        } else {
            json!({"event":"refresh","request":a["request"]})
        })
    }
    async fn copy(
        &self,
        src: &Fs,
        dst: &Fs,
        a: &V,
        id: &str,
        control: &mut tokio::sync::watch::Receiver<String>,
    ) -> Result<(String, Option<String>)> {
        let permit = self.0.transfers.acquire();
        tokio::pin!(permit);
        let _permit = loop {
            tokio::select! {
                permit=&mut permit=>break permit?,
                v=control.changed()=>{v?;check(control).await?;}
            }
        };
        let from = text(&a["path"]);
        let mut stack = vec![(
            from.to_owned(),
            child(
                text(&a["dest"]),
                path(Path::new(from).file_name().context("无效文件名")?.as_ref())?,
            )?,
        )];
        let mut arrival = None;
        let mut total = 0u64;
        let mut skipped = 0u32;
        let mut buf = vec![0; 65536];
        let mut last = std::time::Instant::now();
        while let Some((p, mut dest)) = stack.pop() {
            check(control).await?;
            let m = src.stat(&p).await?;
            let target = if dst.exists(&dest).await? {
                dst.stat(&dest).await?
            } else {
                V::Null
            };
            let conflict = match text(&a["conflict"]) {
                "overwrite" => "overwrite",
                "rename" => "rename",
                _ => "skip",
            };
            let plan = transfer::target(
                &json!({"kind":m["type"],"source":m,"target":target,"conflict":conflict}),
            )
            .map_err(anyhow::Error::msg)?;
            match text(&plan["action"]) {
                "skip" => {
                    skipped += 1;
                    continue;
                }
                "mkdir" => {
                    if target.is_null() {
                        dst.mkdir(&dest).await?
                    }
                    if p == from {
                        arrival = Some(dest.clone());
                    }
                    for row in src.entries(&p).await? {
                        stack.push((text(&row["path"]).into(), child(&dest, text(&row["name"]))?))
                    }
                    continue;
                }
                "rename" => dest = format!("{dest}.{}", &uid()[..6]),
                _ => {}
            }
            let mut input = src.reader(&p).await?;
            let tmp = format!("{dest}.winshaw-{}.part", uid());
            let mut file = dst.writer(&tmp).await?;
            let result=async{
                loop{
                    check(control).await?;
                    let n=input.read(&mut buf).await?;if n==0{break}
                    file.write_all(&buf[..n]).await?;total+=n as u64;
                    if last.elapsed().as_millis()>=180{
                        self.send(json!({"event":"progress","id":id,"source":p,"message":format!("{:.2} MiB",total as f64/1048576.)})).await;
                        last=std::time::Instant::now();
                    }
                }
                file.shutdown().await?;
                check(control).await?;
                let _commit=COMMIT.lock().await;
                ensure!(files::same(&src.stat(&p).await?,&m),"源文件已变化");
                if dst.exists(&dest).await?{
                    let current=dst.stat(&dest).await?;
                    ensure!(conflict=="overwrite" && current["type"]=="file" && files::same(&target,&current),"目标已变化")
                }
                dst.rename(&tmp,&dest,conflict=="overwrite").await
            }.await;
            if let Err(e) = result {
                let _ = dst.unlink(&tmp).await;
                return Err(e);
            }
            if p == from {
                arrival = Some(dest);
            }
        }
        Ok((format!("传输完成 · {total} B · 跳过 {skipped} 项"), arrival))
    }
}
async fn check(rx: &mut tokio::sync::watch::Receiver<String>) -> Result<()> {
    while *rx.borrow_and_update() == "pause" {
        rx.changed().await?
    }
    ensure!(*rx.borrow() != "cancel", "已取消");
    Ok(())
}
