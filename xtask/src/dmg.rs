use super::run;
use anyhow::{ensure, Context, Result};
use std::{fs, os::unix::fs::symlink, path::Path, process::Command};

fn check_layout(root: &Path) -> Result<()> {
    ensure!(
        root.join("winshaw.app/Contents/MacOS/winshaw").is_file(),
        "安装镜像缺少 winshaw.app"
    );
    let link =
        fs::read_link(root.join("Applications")).context("安装镜像缺少 Applications 快捷方式")?;
    ensure!(
        link == Path::new("/Applications"),
        "Applications 快捷方式目标不正确"
    );
    Ok(())
}

pub(super) fn create(bundle: &Path, output: &Path) -> Result<()> {
    // Build beside the target so the verified image can replace it atomically.
    let parent = output.parent().context("安装镜像输出路径无效")?;
    let scratch = tempfile::tempdir_in(parent.canonicalize()?)?;
    let stage = scratch.path().join("payload");
    fs::create_dir(&stage)?;
    run(Command::new("ditto")
        .arg(bundle)
        .arg(stage.join("winshaw.app")))?;
    symlink("/Applications", stage.join("Applications"))?;

    let image = scratch.path().join("winshaw.dmg");
    run(Command::new("hdiutil")
        .args([
            "create",
            "-volname",
            "winshaw",
            "-format",
            "UDZO",
            "-srcfolder",
        ])
        .arg(&stage)
        .arg(&image))?;
    run(Command::new("hdiutil").arg("verify").arg(&image))?;
    let mount = scratch.path().join("mount");
    fs::create_dir(&mount)?;
    run(Command::new("hdiutil")
        .args(["attach", "-readonly", "-nobrowse", "-mountpoint"])
        .arg(&mount)
        .arg(&image))?;
    // Always eject our own mount, including when the layout check fails.
    let layout = check_layout(&mount);
    run(Command::new("hdiutil").arg("detach").arg(&mount))?;
    layout?;
    fs::rename(image, output)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_missing_or_misdirected_shortcuts() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let bin = tmp.path().join("winshaw.app/Contents/MacOS");
        fs::create_dir_all(&bin)?;
        fs::write(bin.join("winshaw"), b"test fixture")?;
        assert!(check_layout(tmp.path()).is_err());
        symlink("winshaw.app", tmp.path().join("Applications"))?;
        assert!(check_layout(tmp.path()).is_err());
        Ok(())
    }

    #[test]
    fn image_contains_app_and_applications_shortcut() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let bundle = tmp.path().join("winshaw.app");
        let bin = bundle.join("Contents/MacOS");
        fs::create_dir_all(&bin)?;
        fs::write(bin.join("winshaw"), b"test fixture")?;
        let image = tmp.path().join("test.dmg");
        create(&bundle, &image)?;
        ensure!(image.is_file());
        Ok(())
    }
}
