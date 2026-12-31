use super::*;
use std::fs;
fn metadata() -> V {
    json!({"tag_name":"v0.10.0","prerelease":false,"draft":false,"body":"release notes",
      "assets":[{"id":700,"name":"winshaw-0.10.0-arm64.dmg","size":10,"digest":format!("sha256:{}", "a".repeat(64))},
         {"id":701,"name":"winshaw-0.10.0-arm64.dmg.sig","size":64}]})
}

#[test]
fn new_release_must_be_stable_newer_and_signed_for_this_architecture() {
    let mut data = metadata();
    assert!(candidate(&data, "0.9.11", "arm64").unwrap().is_some());
    assert!(candidate(&data, "0.10.0", "arm64").unwrap().is_none());
    assert!(candidate(&data, "1.0.0", "arm64").unwrap().is_none());
    assert!(candidate(&data, "0.9.11", "x86_64").is_err());
    for flag in ["prerelease", "draft"] {
        data[flag] = true.into();
        assert!(candidate(&data, "0.9.11", "arm64").unwrap().is_none());
        data[flag] = false.into();
    }
    data["assets"].as_array_mut().unwrap().pop();
    assert!(candidate(&data, "0.9.11", "arm64").is_err());
}
#[test]
fn invalid_version_downgrade_and_excessive_size_are_rejected() {
    let mut data = metadata();
    data["tag_name"] = "v0.10.0-beta.1".into();
    assert!(candidate(&data, "0.9.9", "arm64").unwrap().is_none());
    data["tag_name"] = "../../bad".into();
    assert!(candidate(&data, "0.9.9", "arm64").is_err());
    let mut data = metadata();
    data["assets"][0]["size"] = json!(1024 * 1024 * 1024);
    assert!(candidate(&data, "0.9.9", "arm64").is_err());
}
#[test]
fn signature_rejects_modified_package_or_wrong_signer() {
    use ring::signature::{Ed25519KeyPair, KeyPair};
    let key = Ed25519KeyPair::from_seed_unchecked(&[5; 32]).unwrap();
    let sig = key.sign(b"package");
    let pk = key.public_key().as_ref();
    assert!(verify(b"package", sig.as_ref(), pk).is_ok());
    assert!(verify(b"changed", sig.as_ref(), pk).is_err());
    assert!(verify(b"package", sig.as_ref(), &[7; 32]).is_err());
}
#[test]
fn launch_failure_restores_the_installed_bundle() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let old = dir.path().join("winshaw.app");
    let next = dir.path().join("staged.app");
    for (dir, marker) in [(&old, "old"), (&next, "new")] {
        fs::create_dir(dir)?;
        fs::write(dir.join("id"), marker)?;
    }
    let read = || fs::read_to_string(old.join("id")).unwrap();
    assert!(install::replace(&old, &next, || {
        assert_eq!(read(), "new");
        bail!("启动失败")
    })
    .is_err());
    assert_eq!(read(), "old");
    install::replace(&old, &next, || Ok(()))?;
    assert_eq!(read(), "new");
    Ok(())
}

#[test]
fn static_release_list_works_when_github_api_quota_is_exhausted() {
    let digest = "1".repeat(64);
    let signed=format!("{digest}  winshaw-0.5.12-arm64.dmg\n{digest}  winshaw-0.5.12-arm64.dmg.sig\n{digest}  winshaw-web-0.5.12-linux-amd64.tar.gz\n");
    assert_eq!(
        from_checksums(&signed, "0.5.9", "arm64").unwrap(),
        Some(("0.5.12".to_owned(), digest))
    );
    assert!(from_checksums(&signed, "0.5.12", "arm64")
        .unwrap()
        .is_none());
    assert!(from_checksums(&signed, "0.5.13", "arm64")
        .unwrap()
        .is_none());
    assert!(from_checksums(&signed, "0.5.9", "x86_64").is_err());
    assert!(from_checksums(signed.lines().next().unwrap(), "0.5.9", "arm64").is_err());
    assert!(from_checksums(&signed.replace("0.5.12", "../bad"), "0.5.9", "arm64").is_err());
    assert!(
        from_checksums(&signed.replace("0.5.12", "0.5.12-rc.1"), "0.5.9", "arm64")
            .unwrap()
            .is_none()
    );
    assert!(from_checksums(&signed.repeat(2), "0.5.9", "arm64").is_err());
}
