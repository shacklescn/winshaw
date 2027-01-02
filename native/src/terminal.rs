use super::*;
use portable_pty::{CommandBuilder, PtySize};
use russh::{
    client,
    keys::{self, HashAlg, PrivateKeyWithHashAlg},
    ChannelMsg,
};
use std::io::{Read, Write};
use std::sync::Weak;
use tokio::{
    io::copy_bidirectional,
    net::{TcpListener, TcpStream},
};
type Handle = client::Handle<Handler>;
pub(super) struct Connection {
    handle: Handle,
    _jump: Option<Handle>,
    cancel: CancellationToken,
}
impl Drop for Connection {
    fn drop(&mut self) {
        self.cancel.cancel()
    }
}
struct Handler {
    owner: Weak<Inner>,
    tab: String,
    host: String,
    rules: V,
    cancel: CancellationToken,
}
impl client::Handler for Handler {
    type Error = anyhow::Error;
    async fn check_server_key(&mut self, key: &keys::PublicKeyOrCertificate) -> Result<bool> {
        let c = Client(self.owner.upgrade().context("工作区已关闭")?);
        let fingerprint = key.public_key().fingerprint(HashAlg::Sha256).to_string();
        let old = c.0.db.lock().await.hosts[&self.host].clone();
        let prompt = core(
            "hostPrompt",
            json!({"key":self.host,"previous":old,"fingerprint":fingerprint}),
        )?;
        if !prompt.is_null() {
            c.ask(&self.tab, prompt).await?;
            let mut db = c.0.db.lock().await;
            if db.hosts[&self.host] == fingerprint {
                return Ok(true);
            }
            ensure!(db.hosts[&self.host] == old, "指纹记录已改变，请重连");
            let next = core(
                "trustHost",
                json!({"key":self.host,"hosts":db.hosts,"fingerprint":fingerprint}),
            )?;
            db.persist("hosts.json", &next)?;
            db.hosts = next;
        }
        Ok(true)
    }
    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: russh::Channel<client::Msg>,
        _: &str,
        port: u32,
        _: &str,
        _: u32,
        reply: client::ChannelOpenHandle,
        _: &mut client::Session,
    ) -> Result<()> {
        if let Some(t) = list(&self.rules)
            .iter()
            .find(|v| v["kind"] == "remote" && v["bindPort"] == port)
        {
            let dest = (text(&t["targetHost"]).to_string(), number(t, "targetPort"));
            let stop = self.cancel.clone();
            tokio::spawn(async move {
                tokio::select! {
                    _ = stop.cancelled() => {},
                    _ = async {
                        match TcpStream::connect(dest).await {
                            Ok(mut stream) => {
                                reply.accept().await;
                                let _ = copy_bidirectional(&mut stream, &mut channel.into_stream()).await;
                            }
                            Err(_) => reply.reject(russh::ChannelOpenFailure::ConnectFailed).await,
                        }
                    } => {}
                }
            });
        }
        Ok(())
    }
}
fn number(a: &V, k: &str) -> u16 {
    a[k].as_u64().unwrap_or_default() as u16
}
impl Connection {
    async fn forwards(self: &Arc<Self>, rules: &V) -> Result<()> {
        for t in list(rules) {
            let bind = number(t, "bindPort");
            if t["kind"] == "remote" {
                self.handle
                    .tcpip_forward("127.0.0.1", u32::from(bind))
                    .await?;
                continue;
            }
            let addr = text(&t["targetHost"]).to_owned();
            let port = number(t, "targetPort") as u32;
            let listener = TcpListener::bind(("127.0.0.1", bind)).await?;
            let conn = Arc::downgrade(self);
            let stop = self.cancel.clone();
            tokio::spawn(async move {
                loop {
                    let Ok((mut stream, from)) =
                        (tokio::select! {_=stop.cancelled()=>break,r=listener.accept()=>r})
                    else {
                        break;
                    };
                    let Some(c) = conn.upgrade() else { break };
                    let addr = addr.clone();
                    let stop = stop.clone();
                    tokio::spawn(async move {
                        let ch = c
                            .handle
                            .channel_open_direct_tcpip(
                                addr,
                                port,
                                from.ip().to_string(),
                                from.port() as u32,
                            )
                            .await;
                        drop(c);
                        if let Ok(ch) = ch {
                            let mut s = ch.into_stream();
                            tokio::select! {_=stop.cancelled()=>{},_=copy_bidirectional(&mut stream,&mut s)=>{}}
                        }
                    });
                }
            });
        }
        Ok(())
    }
    async fn system(&self, cmd: &str) -> Result<V> {
        let mut ch = self.handle.channel_open_session().await?;
        ch.exec(true, cmd).await?;
        let mut data = vec![];
        while let Some(m) = ch.wait().await {
            match m {
                ChannelMsg::Data { data: bytes } => {
                    ensure!(data.len() + bytes.len() < 16384, "系统信息过长");
                    data.extend_from_slice(&bytes)
                }
                ChannelMsg::Close | ChannelMsg::Eof | ChannelMsg::Failure => break,
                _ => {}
            }
        }
        core(
            "parseSystem",
            String::from_utf8_lossy(&data).to_string().into(),
        )
    }
    pub async fn sftp(&self) -> Result<Arc<SftpSession>> {
        let channel = self.handle.channel_open_session().await?;
        channel.request_subsystem(true, "sftp").await?;
        Ok(Arc::new(SftpSession::new(channel.into_stream()).await?))
    }
}
impl Client {
    async fn password(&self, tab: &str, s: &V, kind: &str, label: &str) -> Result<String> {
        let host = text(&s["host"]);
        let host = if host.contains(':') {
            format!("[{host}]")
        } else {
            host.to_string()
        };
        let a=self.ask(tab,json!({
            "title":s["name"],"message":format!("{}@{host}:{}",text(&s["username"]),number(s,"port")),
            "detail":label,"password":true,"kind":kind
        })).await?;
        Ok(text(&a["value"]).to_owned())
    }
    async fn login(
        &self,
        tab: &str,
        s: &V,
        jump: Option<&Handle>,
        cancel: &CancellationToken,
        via: bool,
    ) -> Result<Handle> {
        let host = text(&s["host"]);
        let port = number(s, "port");
        let secs = number(s, "keepalive") as u64;
        let mut cfg = client::Config::default();
        cfg.keepalive_interval = (secs > 0).then(|| Duration::from_secs(secs));
        cfg.keepalive_max = 3;
        let cfg = Arc::new(cfg);
        let handler = Handler {
            owner: Arc::downgrade(&self.0),
            tab: tab.into(),
            host: format!("{host}:{port}"),
            rules: if via { V::Null } else { s["tunnels"].clone() },
            cancel: cancel.clone(),
        };
        let mut h = if let Some(j) = jump {
            let channel = j
                .channel_open_direct_tcpip(host, port as u32, "127.0.0.1", 0)
                .await?;
            client::connect_stream(cfg, channel.into_stream(), handler).await?
        } else {
            let tcp =
                tokio::time::timeout(Duration::from_secs(15), TcpStream::connect((host, port)))
                    .await??;
            tcp.set_nodelay(true)?;
            client::connect_stream(cfg, tcp, handler).await?
        };
        let user = text(&s["username"]);
        let creds = if !text(&s["once"]).is_empty() {
            json!({"password":s["once"],"passphrase":s["once"]})
        } else {
            self.0.db.lock().await.credentials(text(&s["id"]))?
        };
        let ok = match text(&s["auth"]) {
            "key" => {
                let (raw, mut phrase) = if let Some(id) = s["savedKeyId"].as_str() {
                    let key = self.0.db.lock().await.key(id)?;
                    (
                        text(&key["privateKey"]).to_owned(),
                        text(&key["passphrase"]).to_owned(),
                    )
                } else {
                    let p = text(&s["privateKeyPath"]);
                    ensure!(!p.is_empty(), "请选择私钥文件");
                    let path = if let Some(rel) = p.strip_prefix("~/") {
                        dirs::home_dir().context("用户目录无效")?.join(rel)
                    } else {
                        PathBuf::from(p)
                    };
                    ensure!(
                        tokio::fs::metadata(&path).await?.len() < 1024 * 1024,
                        "私钥文件过大"
                    );
                    (tokio::fs::read_to_string(path).await?, String::new())
                };
                let key = if let Ok(k) = keys::decode_secret_key(&raw, None) {
                    k
                } else {
                    if phrase.is_empty() {
                        phrase = text(&creds["passphrase"]).into()
                    }
                    if phrase.is_empty() {
                        phrase = self.password(tab, s, "key", "私钥口令").await?
                    }
                    keys::decode_secret_key(&raw, Some(&phrase)).context("无法解锁私钥")?
                };
                let hash = h.best_supported_rsa_hash().await?.flatten();
                h.authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key), hash))
                    .await?
                    .success()
            }
            "agent" => {
                let mut agent = keys::agent::client::AgentClient::connect_env().await?;
                let hash = h.best_supported_rsa_hash().await?.flatten();
                let mut ok = false;
                for identity in agent.request_identities().await? {
                    if let keys::agent::AgentIdentity::PublicKey { key, .. } = identity {
                        if h.authenticate_publickey_with(user, key, hash, &mut agent)
                            .await
                            .map_err(|e| anyhow!("{e:?}"))?
                            .success()
                        {
                            ok = true;
                            break;
                        }
                    }
                }
                ok
            }
            _ => {
                let pass = if let Some(pass) = creds["password"].as_str() {
                    pass.to_owned()
                } else {
                    self.password(tab, s, "password", "登录密码").await?
                };
                h.authenticate_password(user, pass).await?.success()
            }
        };
        if !ok {
            use client::KeyboardInteractiveAuthResponse::*;
            let mut step = h
                .authenticate_keyboard_interactive_start(user, None)
                .await?;
            for _ in 0..8 {
                match step {
                    Success => return Ok(h),
                    Failure { .. } => break,
                    InfoRequest {
                        instructions,
                        prompts,
                        ..
                    } => {
                        let mut answers = vec![];
                        for p in prompts {
                            answers.push(
                                self.password(
                                    tab,
                                    s,
                                    "interactive",
                                    &format!("{instructions}\n{}", p.prompt),
                                )
                                .await?,
                            )
                        }
                        step = h.authenticate_keyboard_interactive_respond(answers).await?;
                    }
                }
            }
            bail!("SSH 认证失败，请检查登录方式和凭据")
        }
        Ok(h)
    }
    async fn remote(&self, tab: &str, s: &V) -> Result<Arc<Connection>> {
        let jump = if let Some(id) = s["jumpSessionId"].as_str() {
            self.0.db.lock().await.session(id)?
        } else {
            V::Null
        };
        winshaw_core::terminal::validate(s, &jump, false).map_err(anyhow::Error::msg)?;
        let cancel = self.0.stop.child_token();
        let j = if jump.is_null() {
            None
        } else {
            Some(self.login(tab, &jump, None, &cancel, true).await?)
        };
        let handle = self.login(tab, s, j.as_ref(), &cancel, false).await?;
        let conn = Arc::new(Connection {
            handle,
            _jump: j,
            cancel,
        });
        conn.forwards(&s["tunnels"]).await?;
        Ok(conn)
    }
    pub(super) async fn terminal(
        &self,
        tab: &str,
        a: &V,
        mut rx: mpsc::Receiver<V>,
        shared: Option<Arc<Connection>>,
    ) -> Result<()> {
        let (rows, cols) = dims(a);
        let mut z = zmodem::Bridge::new(self.clone(), tab);
        if text(&a["id"]).is_empty() {
            return self.local(tab, rx, rows, cols, &mut z).await;
        }
        let mut s = self.0.db.lock().await.session(text(&a["id"]))?;
        s["once"] = a["once"].clone();
        let conn = if let Some(shared) = shared {
            shared
        } else {
            tokio::time::timeout(Duration::from_secs(200), self.remote(tab, &s)).await??
        };
        s.as_object_mut().unwrap().remove("once");
        let mut ch = conn.handle.channel_open_session().await?;
        ch.request_pty(true, "xterm-256color", cols as u32, rows as u32, 0, 0, &[])
            .await?;
        ch.request_shell(true).await?;
        if let Some(entry) = self.0.tabs.lock().await.get_mut(tab) {
            entry.ssh = Some(conn.clone())
        }
        self.send(json!({"event":"ready","tab":tab})).await;
        let c = self.clone();
        let detect = Arc::downgrade(&conn);
        tokio::spawn(async move {
            let result =
                c.0.db
                    .lock()
                    .await
                    .apply("markConnected", json!({"id":s["id"],"now":now()}));
            if let Ok(v) = result {
                c.send(v).await
            }
            if let Some(conn) = detect.upgrade() {
                let guess = tokio::time::timeout(Duration::from_secs(5), async {
                    let sys = conn
                        .system("uname -s; cat /etc/os-release 2>/dev/null")
                        .await?;
                    if sys.is_null() {
                        conn.system(
                            "powershell -NoProfile -Command [Environment]::OSVersion.Platform",
                        )
                        .await
                    } else {
                        Ok(sys)
                    }
                })
                .await;
                if let Ok(Ok(sys)) = guess {
                    let result = c.0.db.lock().await.apply(
                        "rememberRemoteSystem",
                        json!({"id":s["id"],"host":s["host"],"port":s["port"],"input":sys}),
                    );
                    if let Ok(v) = result {
                        c.send(v).await
                    }
                }
            }
        });
        loop {
            tokio::select! {
                m=ch.wait()=>match m{
                    Some(ChannelMsg::Data{data}|ChannelMsg::ExtendedData{data,..})=>z.receive(&data).await?,
                    Some(ChannelMsg::Failure)=>bail!("服务器拒绝了终端请求"),
                    None|Some(ChannelMsg::Close|ChannelMsg::Eof)=>break,_=>{}
                },
                data=z.output()=>{if !data.is_empty(){ch.data(&data[..]).await?}},
                msg=rx.recv()=>if let Some(v)=msg{match text(&v["op"]){
                    "resize"=>{let (r,c)=dims(&v);ch.window_change(c as u32,r as u32,0,0).await?},
                    "cancelZ"=>z.cancel(),
                    _ if !z.busy()=>ch.data(text(&v["data"]).as_bytes()).await?,_=>{}
                }}else{break}
            }
        }
        Ok(())
    }
    async fn local(
        &self,
        tab: &str,
        mut rx: mpsc::Receiver<V>,
        rows: u16,
        cols: u16,
        z: &mut zmodem::Bridge,
    ) -> Result<()> {
        let pair = portable_pty::native_pty_system().openpty(PtySize {
            rows,
            cols,
            ..Default::default()
        })?;
        let mut cmd = CommandBuilder::new(if Path::new("/bin/bash").exists() {
            "/bin/bash"
        } else {
            "/bin/sh"
        });
        cmd.arg("-i");
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "winshaw");
        cmd.env("BASH_SILENCE_DEPRECATION_WARNING", "1");
        // Finder launches and slim container images often have no locale.
        // ls substitutes '?' before bytes reach the terminal in the C locale.
        let locale = ["LC_ALL", "LC_CTYPE", "LANG"].into_iter().find_map(|key| {
            cmd.get_env(key)
                .and_then(|v| v.to_str())
                .filter(|v| !v.is_empty())
                .map(|v| (key, v))
        });
        if matches!(locale, None | Some((_, "C" | "POSIX"))) {
            let utf8 = if cfg!(target_os = "macos") {
                "en_US.UTF-8"
            } else {
                "C.UTF-8"
            };
            cmd.env(locale.map_or("LANG", |(key, _)| key), utf8);
        }
        cmd.cwd(&self.0.db.lock().await.home);
        for k in ["WINSHAW_SECRET_KEY", "WINSHAW_PASSWORD"] {
            cmd.env_remove(k);
        }
        let mut child = pair.slave.spawn_command(cmd)?;
        drop(pair.slave);
        struct Guard(Box<dyn portable_pty::ChildKiller + Send + Sync>);
        impl Drop for Guard {
            fn drop(&mut self) {
                let _ = self.0.kill();
            }
        }
        let _guard = Guard(child.clone_killer());
        tokio::task::spawn_blocking(move || child.wait());
        let mut reader = pair.master.try_clone_reader()?;
        let mut writer = pair.master.take_writer()?;
        let (tx, mut output) = mpsc::channel(32);
        tokio::task::spawn_blocking(move || {
            let mut buf = [0; 16384];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 || tx.blocking_send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
        self.send(json!({"event":"ready","tab":tab})).await;
        loop {
            tokio::select! {
                bytes=output.recv()=>if let Some(bytes)=bytes{z.receive(&bytes).await?}else{break},
                data=z.output()=>writer.write_all(&data)?,
                msg=rx.recv()=>if let Some(v)=msg{match text(&v["op"]){
                    "resize"=>{let (rows,cols)=dims(&v);pair.master.resize(PtySize{rows,cols,..Default::default()})?}
                    "cancelZ"=>z.cancel(),
                    _ if !z.busy()=>writer.write_all(text(&v["data"]).as_bytes())?,_=>{}
                }}else{break}
            }
        }
        Ok(())
    }
}
