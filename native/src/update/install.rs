//! Build the replacement next to the running bundle so both are on one volume.
use super::*;
use std::{
    ffi::CString,
    fs,
    io::{Read, Write},
    os::unix::{
        ffi::OsStrExt,
        fs::{MetadataExt, PermissionsExt},
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use tempfile::TempDir;

pub(super) struct Staged {
    dir: TempDir,
    target: PathBuf,
    ino: u64,
    version: String,
}

const BIN: &str = "Contents/MacOS/winshaw";
const START: &str = "--winshaw-update-start";

pub(crate) fn notify_parent() {
    // Only the child launched by the updater has a readiness pipe.
    if std::env::args().nth(1).as_deref() == Some(START) {
        let _ = std::io::stdout().write_all(b"1");
        let _ = std::io::stdout().flush();
    }
}

fn bundle() -> Result<PathBuf> {
    let executable = std::env::current_exe()?.canonicalize()?;
    let path = executable
        .ancestors()
        .nth(3)
        .context("请先把 winshaw.app 安装到应用程序目录")?;
    ensure!(
        path.extension().is_some_and(|v| v == "app") && path.join(BIN) == executable,
        "请先把 winshaw.app 安装到应用程序目录"
    );
    ensure!(
        !path.starts_with("/Volumes")
            && !path
                .components()
                .any(|c| c.as_os_str() == "AppTranslocation"),
        "请将 winshaw.app 拖入应用程序目录，并从那里打开后更新"
    );
    Ok(path.to_owned())
}

fn check_info(app: &Path, version: &str) -> Result<()> {
    let info = app.join("Contents/Info.plist");
    for (key, expected) in [
        ("CFBundleIdentifier", "com.winshaw.native"),
        ("CFBundleExecutable", "winshaw"),
        ("CFBundleShortVersionString", version),
        ("CFBundleVersion", version),
    ] {
        let out = Command::new("/usr/bin/plutil")
            .args(["-extract", key, "raw"])
            .arg(&info)
            .output()?;
        ensure!(
            out.status.success() && String::from_utf8_lossy(&out.stdout).trim() == expected,
            "应用标识或版本不一致，请重新检查更新"
        );
    }
    Ok(())
}

fn run(command: &mut Command, reason: &str) -> Result<()> {
    let output = command
        .stdin(Stdio::null())
        .output()
        .context("无法启动 macOS 安装工具")?;
    ensure!(output.status.success(), "{reason}");
    Ok(())
}

fn validate(app: &Path, version: &str) -> Result<()> {
    ensure!(
        app.symlink_metadata()?.is_dir() && app.join(BIN).symlink_metadata()?.is_file(),
        "安装包中的应用不完整"
    );
    check_info(app, version)?;
    run(
        Command::new("/usr/bin/lipo")
            .arg(app.join(BIN))
            .args(["-verify_arch", arch()]),
        "新版本不支持这台 Mac 的处理器",
    )?;
    run(
        Command::new("/usr/bin/codesign")
            .args(["--verify", "--strict", "--deep"])
            .arg(app),
        "新版本应用签名检查失败",
    )
}

struct Mounted(PathBuf);
impl Drop for Mounted {
    fn drop(&mut self) {
        if run(
            Command::new("/usr/bin/hdiutil").arg("detach").arg(&self.0),
            "卸载安装镜像失败",
        )
        .is_err()
        {
            let _ = Command::new("/usr/bin/hdiutil")
                .args(["detach", "-force"])
                .arg(&self.0)
                .output();
        }
    }
}

fn extract(bytes: &[u8], to: &Path) -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dmg = tmp.path().join("update.dmg");
    let volume = tmp.path().join("mount");
    fs::create_dir(&volume)?;
    fs::write(&dmg, bytes)?;
    run(
        Command::new("/usr/bin/hdiutil")
            .args([
                "attach",
                "-readonly",
                "-nobrowse",
                "-noautoopen",
                "-mountpoint",
            ])
            .arg(&volume)
            .arg(dmg),
        "无法挂载更新镜像，请检查磁盘空间并重试",
    )?;
    let media = Mounted(volume);
    run(
        Command::new("/usr/bin/ditto")
            .arg(media.0.join("winshaw.app"))
            .arg(to),
        "无法复制新版本，请检查磁盘空间和应用程序目录的写入权限",
    )
}

pub(super) fn prepare(bytes: Vec<u8>, version: String) -> Result<Staged> {
    stage(&bytes, version, bundle()?, env!("CARGO_PKG_VERSION"))
}

fn stage(bytes: &[u8], version: String, target: PathBuf, current: &str) -> Result<Staged> {
    ensure!(
        semver::Version::parse(&version)? > semver::Version::parse(current)?,
        "禁止安装旧版本"
    );
    check_info(&target, current)?;
    let ino = target.symlink_metadata()?.ino();
    let dir = tempfile::Builder::new()
        .prefix(".winshaw-update-")
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(target.parent().context("找不到应用目录")?)
        .context("无法写入应用目录。请将应用移至可写目录，或手动安装新版。")?;
    let app = dir.path().join("winshaw.app");
    extract(bytes, &app)?;
    validate(&app, &version)?;
    Ok(Staged {
        dir,
        target,
        ino,
        version,
    })
}

fn swap(a: &Path, b: &Path) -> Result<()> {
    let a = CString::new(a.as_os_str().as_bytes())?;
    let b = CString::new(b.as_os_str().as_bytes())?;
    // SAFETY: both paths are live, terminated C strings. macOS swaps two
    // directory entries atomically, never leaving a missing .app at the old path.
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_SWAP) } != 0 {
        return Err(std::io::Error::last_os_error())
            .context("无法替换应用，请检查应用管理权限和磁盘格式");
    }
    Ok(())
}

pub(super) fn replace(old: &Path, new: &Path, start: impl FnOnce() -> Result<()>) -> Result<()> {
    swap(old, new)?;
    if let Err(e) = start() {
        swap(old, new)?;
        bail!("{e}。已恢复旧版本");
    }
    Ok(())
}

fn launch(target: &Path) -> Result<()> {
    let mut child = Command::new(target.join(BIN))
        .arg(START)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("无法启动新版本")?;
    let mut pipe = child.stdout.take().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut byte = [0];
        if pipe.read_exact(&mut byte).is_ok() && byte == *b"1" {
            let _ = tx.send(());
        }
    });
    if rx.recv_timeout(Duration::from_secs(90)).is_err() {
        let _ = child.kill();
        let _ = child.wait();
        bail!("新版本未能正常启动");
    }
    Ok(())
}

impl Staged {
    pub(super) fn apply(self) -> Result<()> {
        let Self {
            dir,
            target,
            ino,
            version,
        } = self;
        let new = dir.path().join("winshaw.app");
        validate(&new, &version)?;
        ensure!(
            target.symlink_metadata()?.ino() == ino,
            "应用已被其他进程替换，请重新启动后检查更新"
        );
        let result = replace(&target, &new, || launch(&target));
        if result.is_err() && new.symlink_metadata().is_ok_and(|m| m.ino() == ino) {
            let saved = dir.keep();
            bail!("还原未完成，旧版本保留在 {}", saved.display());
        }
        result
    }
}
