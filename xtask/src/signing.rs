use anyhow::{anyhow, ensure, Context, Result};
use ring::{
    rand::SystemRandom,
    signature::{Ed25519KeyPair, KeyPair},
};
use std::{
    env, fs,
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};
use zeroize::Zeroizing;

const PUBLIC: &str = "assets/update-ed25519.pub";
fn private_path() -> Result<PathBuf> {
    Ok(
        PathBuf::from(env::var_os("HOME").context("找不到发布用户目录")?)
            .join("Library/Application Support/Winshaw Release/ed25519.pk8"),
    )
}

fn write_new(path: &Path, bytes: &[u8], mode: u32) -> Result<()> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .open(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}

pub fn init() -> Result<()> {
    ensure!(
        !Path::new(PUBLIC).try_exists()?,
        "已有发布公钥，禁止重新生成"
    );
    let key = private_path()?;
    fs::DirBuilder::new()
        .mode(0o700)
        .recursive(true)
        .create(key.parent().unwrap())?;
    let doc = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new())
        .map_err(|_| anyhow!("生成签名密钥失败"))?;
    let pair = parse(doc.as_ref())?;
    write_new(&key, doc.as_ref(), 0o600)?;
    write_new(
        Path::new(PUBLIC),
        format!("{}\n", hex::encode(pair.public_key())).as_bytes(),
        0o644,
    )
}

fn parse(bytes: &[u8]) -> Result<Ed25519KeyPair> {
    Ed25519KeyPair::from_pkcs8(bytes).map_err(|_| anyhow!("发布密钥格式错误"))
}

pub fn sign(dmg: &Path) -> Result<()> {
    let output = dmg.with_extension("dmg.sig");
    if output.try_exists()? {
        fs::remove_file(&output)?;
    }
    let private = private_path()?;
    if !private.try_exists()? {
        eprintln!("未配置发布签名密钥。仅生成手动安装包，不能用于自动更新。");
        return Ok(());
    }
    let md = private.symlink_metadata()?;
    ensure!(
        md.is_file() && md.permissions().mode() & 0o077 == 0,
        "请将发布密钥权限设置为 600"
    );
    let pair = parse(&Zeroizing::new(fs::read(private)?))?;
    let public = hex::decode(fs::read_to_string(PUBLIC)?.trim())?;
    ensure!(
        pair.public_key().as_ref() == public,
        "发布密钥和应用公钥不匹配"
    );
    let bytes = fs::read(dmg)?;
    let signature = pair.sign(&bytes);
    ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, public)
        .verify(&bytes, signature.as_ref())
        .map_err(|_| anyhow!("安装包签名校验失败"))?;
    write_new(&output, signature.as_ref(), 0o644)?;
    println!("已签名 {}", output.display());
    Ok(())
}
