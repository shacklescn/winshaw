use super::*;
use rzsz::{receiver, sender, serial::reader::ModemReader, zmodem::session::Session};
use std::{
    io::{stdin, stdout},
    process::Stdio,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use winshaw_core::terminal::scan_header;

// The modem runs on binary pipes so it never shares the GUI's stdin or changes its cwd.
pub fn helper() -> Result<bool> {
    let mut args = std::env::args().skip(1);
    let Some(mode) = args.next() else {
        return Ok(false);
    };
    if !matches!(mode.as_str(), "--winshaw-rz" | "--winshaw-sz") {
        return Ok(false);
    }
    let mut reader = ModemReader::new(stdin().lock(), 16384);
    let mut out = stdout().lock();
    let mut session = Session::new();
    if mode == "--winshaw-rz" {
        let cfg = receiver::ReceiverConfig {
            restricted: true,
            junk_path: true,
            protect: true,
            binary: true,
            quiet: true,
            ..Default::default()
        };
        receiver::receive_files(&mut session, &mut reader, &mut out, &cfg)?;
    } else {
        let paths = args.map(PathBuf::from).collect::<Vec<_>>();
        let cfg = sender::SenderConfig {
            quiet: true,
            ..Default::default()
        };
        let mut total = 0;
        for p in &paths {
            total += p.metadata()?.len()
        }
        sender::get_receiver_init(&mut session, &mut reader, &mut out)?;
        for (i, p) in paths.iter().enumerate() {
            sender::send_file(
                &mut session,
                &mut reader,
                &mut out,
                p,
                &cfg,
                paths.len() - i,
                total,
                None,
            )?;
            total = total.saturating_sub(p.metadata()?.len());
        }
        sender::finish_session(&mut session, &mut reader, &mut out)?;
    }
    Ok(true)
}
const CANCEL: &[u8] = b"\x18\x18\x18\x18\x18\x18\x18\x18\x08\x08\x08\x08\x08\x08\x08\x08";
pub(super) struct Bridge {
    c: Client,
    tab: String,
    buf: Vec<u8>,
    running: Option<(mpsc::Sender<Vec<u8>>, tokio::task::JoinHandle<()>)>,
    out: mpsc::Receiver<Vec<u8>>,
    tx: mpsc::Sender<Vec<u8>>,
}
impl Drop for Bridge {
    fn drop(&mut self) {
        self.cancel()
    }
}
impl Bridge {
    pub fn new(c: Client, tab: &str) -> Self {
        let (tx, out) = mpsc::channel(32);
        Self {
            c,
            tab: tab.into(),
            buf: vec![],
            running: None,
            out,
            tx,
        }
    }
    pub fn busy(&self) -> bool {
        self.running.is_some()
    }
    pub fn cancel(&mut self) {
        if let Some((_, job)) = self.running.take() {
            job.abort();
            let _ = self.tx.try_send(CANCEL.to_vec());
            let _ = self
                .c
                .0
                .tx
                .try_send(json!({"event":"modem","tab":self.tab,"message":"已取消"}));
        }
    }
    async fn flush(&mut self, n: usize) {
        if n > 0 {
            let data = B64.encode(&self.buf[..n]);
            self.buf.drain(..n);
            self.c
                .send(json!({"event":"terminal","tab":self.tab,"data":data}))
                .await
        }
    }
    pub async fn output(&mut self) -> Vec<u8> {
        if !self.buf.is_empty() {
            tokio::time::sleep(Duration::from_millis(150)).await;
            self.flush(self.buf.len()).await;
            return vec![];
        }
        let bytes = self.out.recv().await.unwrap_or_default();
        if bytes.is_empty() {
            self.running.take();
        }
        bytes
    }
    pub async fn receive(&mut self, data: &[u8]) -> Result<()> {
        if let Some((tx, _)) = &self.running {
            if tx.send(data.to_owned()).await.is_ok() {
                return Ok(());
            }
            self.running.take();
        }
        self.buf.extend_from_slice(data);
        self.flush(scan_header(&self.buf)).await;
        if self.buf.len() >= 18 {
            let upload = self.buf[5] == b'1';
            let (tx, rx) = mpsc::channel(64);
            tx.send(std::mem::take(&mut self.buf)).await?;
            let c = self.c.clone();
            let tab = self.tab.clone();
            let out = self.tx.clone();
            let job = tokio::spawn(async move {
                let res = run(&c, &tab, upload, rx, &out).await;
                if res.is_err() {
                    let _ = out.send(CANCEL.to_vec()).await;
                }
                let _ = out.send(vec![]).await;
                c.send(json!({"event":"modem","tab":tab,"message":res.err().map(|e|e.to_string()).unwrap_or_else(||"传输完成".into())})).await;
            });
            self.running = Some((tx, job));
        }
        Ok(())
    }
}
async fn run(
    c: &Client,
    tab: &str,
    upload: bool,
    mut rx: mpsc::Receiver<Vec<u8>>,
    tx: &mpsc::Sender<Vec<u8>>,
) -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut cmd = tokio::process::Command::new(std::env::current_exe()?);
    let d=c.ask(tab,json!({"title":"ZMODEM","message":if upload{"远端请求上传，请选择文件"}else{"接收远端发送的文件？"},"upload":upload})).await?;
    if upload {
        cmd.arg("--winshaw-sz");
        ensure!(!list(&d["files"]).is_empty(), "未选择文件");
        for f in list(&d["files"]) {
            if let Some(path) = f["path"].as_str() {
                ensure!(
                    Path::new(path).is_absolute() && !c.0.db.lock().await.web,
                    "无效路径"
                );
                cmd.arg(path);
            } else {
                let name = text(&f["name"]);
                core("child", name.into())?;
                let p = tmp.path().join(name);
                tokio::fs::write(&p, B64.decode(text(&f["data"]))?).await?;
                cmd.arg(p);
            }
        }
    } else {
        cmd.arg("--winshaw-rz");
    }
    let mut proc = cmd
        .current_dir(tmp.path())
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut input = proc.stdin.take().unwrap();
    let mut output = proc.stdout.take().unwrap();
    c.send(json!({"event":"modem","tab":tab,"active":true,"message":"ZMODEM 传输中"}))
        .await;
    let mut data = [0; 32768];
    loop {
        tokio::select! {
            n=output.read(&mut data)=>{let n=n?;if n==0{break}tx.send(data[..n].to_owned()).await?;},
            m=rx.recv()=>if let Some(m)=m{if input.write_all(&m).await.is_err(){break}}else{bail!("连接已关闭")}
        }
    }
    ensure!(proc.wait().await?.success(), "ZMODEM 传输失败");
    if !upload {
        for entry in std::fs::read_dir(tmp.path())? {
            let f = entry?;
            if f.file_type()?.is_file() {
                let name = f.file_name().to_string_lossy().to_string();
                if let Some(dir) = d["directory"].as_str().filter(|s| !s.is_empty()) {
                    ensure!(!c.0.db.lock().await.web, "无效路径");
                    let mut dest = tokio::fs::File::create_new(Path::new(dir).join(&name)).await?;
                    tokio::io::copy(&mut tokio::fs::File::open(f.path()).await?, &mut dest).await?;
                } else {
                    ensure!(
                        f.metadata()?.len() <= 64 * 1024 * 1024,
                        "浏览器单文件限制 64 MiB"
                    );
                    c.send(json!({"event":"download","name":name,"data":B64.encode(tokio::fs::read(f.path()).await?)})).await;
                }
            }
        }
    }
    Ok(())
}
