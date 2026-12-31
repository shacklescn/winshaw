use anyhow::{ensure, Context, Result};
use flate2::{write::GzEncoder, Compression};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use tempfile::NamedTempFile;

const VERSION: &str = env!("CARGO_PKG_VERSION");

// A linked checkout has a .git file. Git lists the primary worktree first.
// Source tarballs and ordinary clones work without invoking Git.
pub(super) fn directory(project: &Path) -> Result<PathBuf> {
    let root = if project.join(".git").is_file() {
        let result = Command::new("git")
            .current_dir(project)
            .args(["worktree", "list", "--porcelain", "-z"])
            .output()?;
        ensure!(result.status.success(), "无法查询 Git 主工作目录");
        let first = result.stdout.split(|b| *b == 0).next().unwrap_or_default();
        PathBuf::from(
            std::str::from_utf8(first)?
                .strip_prefix("worktree ")
                .context("无法定位主项目")?,
        )
    } else {
        project.to_owned()
    };
    let dir = root.canonicalize()?.join("releases");
    let dir = if dir.try_exists()? {
        dir.canonicalize()?
    } else {
        dir
    };
    ensure!(
        !dir.iter().any(|part| part == ".codex"),
        "发布目录不能位于 .codex 下"
    );
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub(super) fn docker(dir: &Path) -> Result<()> {
    let image = format!("winshaw-web:{VERSION}");
    let mut archives = Vec::new();
    for (suffix, platform) in [
        ("amd64-arm64", "linux/amd64,linux/arm64"),
        ("amd64", "linux/amd64"),
    ] {
        let output = dir.join(format!("winshaw-web-{VERSION}-linux-{suffix}.tar.gz"));
        let mut file = NamedTempFile::new_in(dir)?;
        let mut save = Command::new("docker")
            .args(["image", "save", "--platform", platform, &image])
            .stdout(Stdio::piped())
            .spawn()?;
        let mut gzip = GzEncoder::new(&mut file, Compression::fast());
        let copied = io::copy(&mut save.stdout.take().unwrap(), &mut gzip);
        ensure!(save.wait()?.success(), "Docker 导出 {platform} 失败");
        ensure!(copied? > 0, "Docker 导出为空");
        gzip.finish()?;
        archives.push((file, output));
    }
    for (file, output) in archives {
        file.persist(output)?;
    }
    Ok(())
}

// Match the published manifest format. Keep older versions out of the current checksum list.
pub(super) fn checksums(dir: &Path) -> Result<()> {
    let mut sums = NamedTempFile::new_in(dir)?;
    for name in [
        format!("winshaw-{VERSION}-arm64.dmg"),
        format!("winshaw-{VERSION}-x86_64.dmg"),
        format!("winshaw-{VERSION}-arm64.dmg.sig"),
        format!("winshaw-{VERSION}-x86_64.dmg.sig"),
        format!("winshaw-web-{VERSION}-linux-amd64-arm64.tar.gz"),
        format!("winshaw-web-{VERSION}-linux-amd64.tar.gz"),
    ] {
        let path = dir.join(&name);
        if path.try_exists()? {
            let mut hash = Sha256::new();
            io::copy(&mut fs::File::open(path)?, &mut hash)?;
            writeln!(sums, "{:x}  {name}", hash.finalize())?;
        }
    }
    sums.persist(dir.join("SHA256SUMS"))?;
    println!("发布目录 {}", dir.display());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_checkout_uses_releases() -> Result<()> {
        let root = tempfile::tempdir()?;
        let project = root.path().canonicalize()?;
        assert_eq!(directory(&project)?, project.join("releases"));
        Ok(())
    }

    #[test]
    fn linked_checkout_uses_the_main_project() -> Result<()> {
        let root = tempfile::tempdir()?;
        let main = root.path().canonicalize()?.join("项目 winshaw");
        let linked = root.path().join(".codex/worktrees/test");
        fs::create_dir(&main)?;
        let git = |args: &[&str]| -> Result<()> {
            super::super::run(Command::new("git").current_dir(&main).args(args))
        };
        git(&["init", "-q"])?;
        git(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.hooksPath=/dev/null",
            "commit",
            "-qm",
            "test",
            "--allow-empty",
        ])?;
        git(&[
            "-c",
            "core.hooksPath=/dev/null",
            "worktree",
            "add",
            "--detach",
            "-q",
            linked.to_str().unwrap(),
        ])?;
        assert_eq!(directory(&linked)?, main.join("releases"));
        assert!(!linked.join("releases").exists());
        Ok(())
    }

    #[test]
    fn manifest_only_lists_current_packages() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dmg = format!("winshaw-{VERSION}-arm64.dmg");
        fs::write(tmp.path().join(&dmg), b"abc")?;
        fs::write(tmp.path().join("winshaw-old-arm64.dmg"), b"old")?;
        checksums(tmp.path())?;
        assert_eq!(
            fs::read_to_string(tmp.path().join("SHA256SUMS"))?,
            format!("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  {dmg}\n")
        );
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn refuse_a_release_symlink_into_codex() -> Result<()> {
        let root = tempfile::tempdir()?;
        let inner = root.path().join(".codex");
        fs::create_dir(&inner)?;
        std::os::unix::fs::symlink(inner, root.path().join("releases"))?;
        assert!(directory(root.path()).is_err());
        Ok(())
    }
}

#[cfg(test)]
#[test]
fn signed_dmg_and_signature_are_listed_together() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let dmg = format!("winshaw-{VERSION}-arm64.dmg");
    fs::write(dir.path().join(&dmg), b"package")?;
    fs::write(dir.path().join(format!("{dmg}.sig")), [0; 64])?;
    checksums(dir.path())?;
    let sums = fs::read_to_string(dir.path().join("SHA256SUMS"))?;
    assert!(sums.contains(&format!("  {dmg}.sig\n")));
    Ok(())
}
