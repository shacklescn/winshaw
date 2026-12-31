# winshaw

- 主项目是 `main` 分支的 Rust 工作区。后续开发、修复和打包以这套代码为准。
- Mac 安装包、应用、Docker 离线包和校验文件统一放在主工作树根目录的 `releases/`。不要把交付包放在 `.codex` 下。
- 使用 `cargo run -q --locked -p xtask -- release-dir` 查询输出位置。`xtask` 的 `mac` 和 `docker` 命令会使用同一目录。
- 用户要求版本更新时，验证通过后直接发布正式版，不制作预览应用、不发布预发布标签。纯咨询或明确只改本地的请求不触发发布。
- 发布前检查版本是否已占用。保留 `feat/docker-web` 分支和历史版本，在 `main` 上打正式标签。检查 Mac 安装镜像中的 Applications 快捷方式、签名和校验值，验证 Docker Hub 同一版本标签下的 amd64 和 arm64，并核对 GitHub Releases 的正式附件。
- 从 0.5.12 起，Mac 应用从公开的 GitHub 最新正式版检查更新。运行 `xtask mac` 后确认每个 DMG 都有同名的 `.dmg.sig` 更新签名，并将两者与当前版本的 `SHA256SUMS` 一起上传。0.5.13 起客户端通过 Latest 的 `SHA256SUMS` 识别新版，保留打包命令生成的文件名和格式。验签公钥为 `assets/update-ed25519.pub`。禁止提交、发布或自动重新生成已有发布私钥。缺少匹配的签名时不要发布损坏的更新。
