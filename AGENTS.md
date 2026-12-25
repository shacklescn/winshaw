# winshaw

- 主项目是 `main` 分支的 Rust 工作区。后续开发、修复和打包以这套代码为准。
- Mac 安装包、应用、Docker 离线包和校验文件统一放在主工作树根目录的 `releases/`。不要把交付包放在 `.codex` 下。
- 使用 `cargo run -q --locked -p xtask -- release-dir` 查询输出位置。`xtask` 的 `mac` 和 `docker` 命令会使用同一目录。
