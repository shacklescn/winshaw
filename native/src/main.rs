#[cfg(target_os = "macos")]
mod update;
use anyhow::Result;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::{json, Value as V};
use std::collections::VecDeque;
use tokio::sync::mpsc;
struct Link {
    config: std::path::PathBuf,
    tx: mpsc::Sender<V>,
    rx: mpsc::Receiver<V>,
    local: VecDeque<V>,
    #[cfg(target_os = "macos")]
    updater: update::Updater,
    #[cfg(target_os = "macos")]
    started: bool,
}
impl winshaw_ui::Transport for Link {
    fn poll(&mut self) -> Option<V> {
        #[cfg(target_os = "macos")]
        {
            if !self.started {
                self.started = true;
                update::notify_parent();
            }
            if let Some(msg) = self.updater.poll() {
                return Some(msg);
            }
        }
        self.local.pop_front().or_else(|| self.rx.try_recv().ok())
    }
    fn send(&mut self, v: V) {
        #[cfg(target_os = "macos")]
        if v["op"] == "macUpdate" {
            self.updater
                .command(v["action"].as_str().unwrap_or_default());
            return;
        }
        if self.tx.try_send(v).is_err() {
            self.local
                .push_back(json!({"event":"error","message":"工作区繁忙，请重试"}))
        }
    }
    fn pick(&mut self, kind: &str) {
        let dlg = rfd::FileDialog::new();
        let paths = match kind {
            "dir" | "receive" | "folder" => dlg.pick_folder().into_iter().collect(),
            "send" | "upload" => dlg.pick_files().unwrap_or_default(),
            _ => dlg.pick_file().into_iter().collect(),
        };
        let mut files = vec![];
        for p in paths {
            let mut item =
                json!({"name":p.file_name().unwrap_or_default().to_string_lossy(),"path":p});
            if matches!(kind, "key" | "import") {
                match std::fs::read(&p) {
                    Ok(bytes) if bytes.len() < 16 * 1024 * 1024 => {
                        item["data"] = B64.encode(bytes).into()
                    }
                    _ => {
                        self.local
                            .push_back(json!({"event":"error","message":"文件过大或无法读取"}));
                        return;
                    }
                }
            }
            files.push(item)
        }
        self.local
            .push_back(json!({"event":"picked","kind":kind,"files":files}))
    }
    fn save(&mut self, v: V) {
        let name = v["name"].as_str().unwrap_or("download.bin");
        let Some(path) = rfd::FileDialog::new().set_file_name(name).save_file() else {
            return;
        };
        let result = (|| -> Result<()> {
            use std::io::Write;
            anyhow::ensure!(
                !path
                    .parent()
                    .unwrap()
                    .canonicalize()?
                    .starts_with(&self.config),
                "请选择配置目录以外的位置"
            );
            let mut f = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
            f.write_all(&B64.decode(v["data"].as_str().unwrap_or(""))?)?;
            f.as_file().sync_all()?;
            f.persist(path)?;
            Ok(())
        })();
        if let Err(e) = result {
            self.local
                .push_back(json!({"event":"error","message":e.to_string()}))
        }
    }
}
fn main() -> Result<()> {
    if winshaw::helper()? {
        return Ok(());
    }
    let rt = tokio::runtime::Runtime::new()?;
    let _enter = rt.enter();
    let db = winshaw::open(false)?;
    let config = db.try_lock()?.dir.canonicalize()?;
    let (tx, rx) = winshaw::start(db);
    let link = Link {
        config,
        tx,
        rx,
        local: VecDeque::new(),
        #[cfg(target_os = "macos")]
        updater: Default::default(),
        #[cfg(target_os = "macos")]
        started: false,
    };
    let icon = eframe::icon_data::from_png_bytes(include_bytes!("../../build/icon.png"))?;
    let viewport = eframe::egui::ViewportBuilder::default()
        .with_icon(icon)
        .with_title_shown(false)
        .with_titlebar_shown(false)
        .with_fullsize_content_view(true)
        .with_titlebar_buttons_shown(true)
        .with_inner_size([1320., 860.])
        .with_min_inner_size([1060., 700.]);
    eframe::run_native(
        "winshaw",
        eframe::NativeOptions {
            viewport,
            ..Default::default()
        },
        Box::new(move |cc| Ok(Box::new(winshaw_ui::App::new(cc, Box::new(link), false)))),
    )
    .map_err(|e| anyhow::anyhow!(e.to_string()))
}
