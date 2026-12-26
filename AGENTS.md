# winshaw

- 主项目是 `main` 分支的 Rust 工作区。后续开发、修复和打包以这套代码为准。
- Mac 安装包、应用、Docker 离线包和校验文件统一放在主工作树根目录的 `releases/`。不要把交付包放在 `.codex` 下。
- 使用 `cargo run -q --locked -p xtask -- release-dir` 查询输出位置。`xtask` 的 `mac` 和 `docker` 命令会使用同一目录。
- 用户要求版本更新时，验证通过后直接发布正式版，不制作预览应用、不发布预发布标签。纯咨询或明确只改本地的请求不触发发布。
- 发布前检查版本是否已占用。保留 `feat/docker-web` 分支和历史版本，在 `main` 上打正式标签。检查 Mac 安装镜像中的 Applications 快捷方式、签名和校验值，验证 Docker Hub 同一版本标签下的 amd64 和 arm64，并核对 GitHub Releases 的正式附件。
