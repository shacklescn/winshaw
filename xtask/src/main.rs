mod releases;
use anyhow::{bail, ensure, Result};
use std::{env, fs, path::Path, process::Command};
fn run(cmd: &mut Command) -> Result<()> {
    let status = cmd.status()?;
    ensure!(status.success(), "{cmd:?} 未成功执行");
    Ok(())
}
fn web(release: bool) -> Result<()> {
    // Trunk synthesizes the WebAssembly loader. There is no application JS.
    fs::write(
        "web/index.html",
        r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>winshaw</title><link data-trunk rel="rust" data-bin="winshaw-ui" data-wasm-opt="0"></head><body></body></html>"#,
    )?;
    let mut command = Command::new("trunk");
    command
        .env_remove("NO_COLOR")
        .current_dir("web")
        .args(["build", "--locked"]);
    if release {
        command.arg("--release");
    }
    run(&mut command)
}
#[cfg(target_os = "macos")]
mod dmg;
#[cfg(target_os = "macos")]
mod signing;

#[cfg(target_os = "macos")]
fn bundle(dir: &Path) -> Result<()> {
    run(Command::new("cargo").args([
        "build",
        "--locked",
        "-p",
        "winshaw",
        "--bin",
        "winshaw",
        "--release",
    ]))?;
    let version = env!("CARGO_PKG_VERSION");
    let arch = match env::consts::ARCH {
        "aarch64" => "arm64",
        other => other,
    };
    let bundle = dir
        .join(version)
        .join(format!("mac-{arch}"))
        .join("winshaw.app");
    let root = bundle.join("Contents");
    fs::create_dir_all(root.join("MacOS"))?;
    fs::create_dir_all(root.join("Resources"))?;
    fs::copy("target/release/winshaw", root.join("MacOS/winshaw"))?;
    fs::copy("build/icon.icns", root.join("Resources/icon.icns"))?;
    for f in [
        "assets/NotoSansSC-OFL.txt",
        "assets/system-icons.txt",
        "LICENSE",
    ] {
        fs::copy(
            f,
            root.join("Resources")
                .join(Path::new(f).file_name().unwrap()),
        )?;
    }
    fs::write(
        root.join("Info.plist"),
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>winshaw</string>
<key>CFBundleIdentifier</key><string>com.winshaw.native</string>
<key>CFBundleExecutable</key><string>winshaw</string>
<key>CFBundleIconFile</key><string>icon.icns</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSHighResolutionCapable</key><true/>
<key>CFBundleVersion</key><string>{version}</string>
<key>CFBundleShortVersionString</key><string>{version}</string>
</dict></plist>"#
        ),
    )?;
    run(Command::new("codesign")
        .args(["--force", "--sign", "-"])
        .arg(&bundle))?;
    run(Command::new("codesign")
        .args(["--verify", "--strict"])
        .arg(&bundle))?;
    let dmg = dir.join(format!("winshaw-{version}-{arch}.dmg"));
    dmg::create(&bundle, &dmg)?;
    signing::sign(&dmg)
}
fn main() -> Result<()> {
    env::set_current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap())?;
    match env::args().nth(1).as_deref() {
        #[cfg(target_os = "macos")]
        Some("init-update-key") => signing::init(),
        Some("web") => web(true),
        Some("web-dev") => web(false),
        #[cfg(target_os = "macos")]
        Some("mac") => {
            let dir = releases::directory(&env::current_dir()?)?;
            bundle(&dir)?;
            releases::checksums(&dir)
        }
        #[cfg(not(target_os = "macos"))]
        Some("mac") => bail!("请在 macOS 上构建"),
        Some("docker") => {
            let dir = releases::directory(&env::current_dir()?)?;
            releases::docker(&dir)?;
            releases::checksums(&dir)
        }
        Some("release-dir") => {
            println!("{}", releases::directory(&env::current_dir()?)?.display());
            Ok(())
        }
        _ => bail!("cargo run -p xtask -- web | web-dev | mac | docker | release-dir"),
    }
}
