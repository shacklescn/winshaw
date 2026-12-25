use anyhow::{ensure, Context, Result};
use std::{path::PathBuf, process::Stdio};
use tokio::process::Command;
async fn roundtrip(upload: bool) -> Result<()> {
    let bin = PathBuf::from(
        std::env::var("LRZSZ_BIN").context("set LRZSZ_BIN to the lrzsz binary directory")?,
    );
    let tmp = tempfile::tempdir()?;
    let recv = tmp.path().join("receive");
    std::fs::create_dir(&recv)?;
    let file = tmp.path().join("z-test.bin");
    let bytes: Vec<u8> = (0..=255).cycle().take(1024 * 50 + 2).collect();
    std::fs::write(&file, &bytes)?;
    let helper = env!("CARGO_BIN_EXE_winshaw-web");
    let mut send = if upload {
        let mut c = Command::new(helper);
        c.arg("--winshaw-sz");
        c
    } else {
        let mut c = Command::new(bin.join("lsz"));
        c.arg("-bq");
        c
    };
    let mut receive = if upload {
        let mut c = Command::new(bin.join("lrz"));
        c.arg("-bq");
        c
    } else {
        let mut c = Command::new(helper);
        c.arg("--winshaw-rz");
        c
    };
    let mut a = send
        .arg(&file)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut b = receive
        .current_dir(&recv)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut ar = a.stdout.take().unwrap();
    let mut aw = a.stdin.take().unwrap();
    let mut br = b.stdout.take().unwrap();
    let mut bw = b.stdin.take().unwrap();
    let forward = tokio::spawn(async move { tokio::io::copy(&mut ar, &mut bw).await });
    let back = tokio::spawn(async move { tokio::io::copy(&mut br, &mut aw).await });
    let (s, r) = tokio::time::timeout(std::time::Duration::from_secs(15), async {
        tokio::join!(a.wait(), b.wait())
    })
    .await?;
    forward.abort();
    back.abort();
    ensure!(s?.success() && r?.success(), "ZMODEM failed");
    ensure!(
        std::fs::read(recv.join("z-test.bin"))? == bytes,
        "content mismatch"
    );
    Ok(())
}
#[tokio::test]
#[ignore = "requires local lrzsz"]
async fn sz_download() -> Result<()> {
    roundtrip(false).await
}
#[tokio::test]
#[ignore = "requires local lrzsz"]
async fn rz_upload() -> Result<()> {
    roundtrip(true).await
}
