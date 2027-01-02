# winshaw 0.5.14 安全更新验证记录

## Docker Hub 镜像

按平台用 [Docker Scout](https://docs.docker.com/reference/cli/docker/scout/cves/) 对比 0.5.13 和 0.5.14。以下为 2027 年 1 月 2 日的扫描结果。两个架构的报告各自计数，同一个漏洞在不同架构上可能重复。

| 版本 | 架构 | 严重 | 高危 | 中危 | 低危 | 未分级 | 合计 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.5.13 | amd64 | 2 | 10 | 14 | 45 | 16 | 87 |
| 0.5.13 | arm64 | 2 | 10 | 14 | 45 | 16 | 87 |
| 0.5.14 | amd64 | 0 | 0 | 0 | 0 | 0 | 0 |
| 0.5.14 | arm64 | 0 | 0 | 0 | 0 | 0 | 0 |

0.5.13 的 87 项来自 17 个 Debian 软件包，Scout 对当时的 bookworm 包均未列出修复版本。两项严重告警来自 Perl，十项高危告警涉及 Perl、OpenSSL、glibc 和 zlib。macOS 应用不包含这个 Linux 运行环境。通过 `otool -L` 核对了两个版本的应用程序，它们的动态链接项均为 macOS 系统框架及系统库。

0.5.14 使用 Alpine Linux 3.25.1 的多架构镜像，以同一版本的 musl 环境构建和运行 Web 服务。浏览器 WebAssembly 使用独立的 Rust 1.91.1 构建阶段，最终镜像只复制前端产物、服务程序及许可文件。构建使用本地 Cargo 缓存和锁文件，运行镜像保留 Alpine 软件包记录。扫描未过滤严重等级或忽略基础镜像。

## 共享依赖

使用 cargo-audit 0.23.0 和同一份 [RustSec 公告库](https://github.com/RustSec/advisory-db/tree/4aa6f0f063d6bc82de71ffb96c2e6ac5477029e2) 复查两版 Cargo.lock。漏洞公告命中数从 11 降至 0。锁文件覆盖整个工作区，不能将所有命中都算作 Mac 应用可触发的漏洞。

- 两端都使用 russh（0.60.3 → 0.67.1）、crypto-bigint（0.7.0-rc.28 → 0.7.12）、curve25519-dalek（5.0.0-pre.6 → 5.1.1）和 rsa（0.10.0-rc.16 → 0.10.0）。相关公告包括 [SSH 通道检查](https://rustsec.org/advisories/RUSTSEC-2026-0492.html)、[解压上限](https://rustsec.org/advisories/RUSTSEC-2026-0493.html)和[协议字段长度检查](https://rustsec.org/advisories/RUSTSEC-2026-0494.html)。
- zbus 和 zvariant 在锁文件中同步更新，两个发布目标的常规依赖树未包含它们。
- 仍有 5 条停止维护的提醒，涉及 chrono、ttf-parser、zbus_names、zvariant、zvariant_derive。扫描只覆盖当前公告库能识别的已知问题。

## 回归检查

- `cargo fmt --all -- --check`、工作区全目标和 WebAssembly Clippy 检查通过。`cargo test --locked --workspace -- --include-ignored` 通过 118 项，覆盖旧版凭据迁移、加密 SSH 私钥、密码及密钥登录、主机指纹变更、远程端口转发、SFTP、ZMODEM、浏览器和更新验签。
- Mac 版由 `xtask mac` 打包。只读挂载检查 Applications 快捷方式、应用版本、arm64 架构和应用内容，通过 `hdiutil verify` 和 `codesign --verify --strict --deep`。使用仓库公钥独立验证 DMG 的 64 字节 Ed25519 签名。应用使用本地临时签名，未经过 Apple 公证。
- 两个平台均使用临时数据卷，依次在 0.5.13 创建会话和文件、换用 0.5.14、重启新容器。验证凭据保存标记、登录和会话持久化、终端缩放、中文文件读写，以及 /data 所有者 10001:10001 和目录权限 0700。
- 使用 Chrome 分别验证两个架构的容器，包括登录、创建会话、终端分屏及还原、Tab 补全和命令执行。amd64 在 Apple Silicon 上由 Docker Desktop 模拟，SSH 和 SFTP 互通测试使用本机回环测试服务。
- 核对两个离线包内的 OCI 清单、平台、运行配置及各层 SHA-256，单架构包和双架构包的 amd64 摘要一致。推送后核对 Docker Hub 索引及每个平台的摘要，并按平台从注册表复扫。

## 发布摘要

| 镜像 | SHA-256 |
| --- | --- |
| qinwenxiang/winshaw:0.5.14 | sha256:ba2c87b689a8d83e51960dcd0eca2aac180ad29f62d7f97057a8179cc2fd0b49 |
| linux/amd64 | sha256:19700090351218875658a47f7702a9a6945b920c3783f2ddad1b2fe10c1b10c9 |
| linux/arm64 | sha256:c207d75246cf7992ebaf56164fbbd16ec44d0e0530d27eb5d0d5f9a3fb7a57d7 |

| 附件 | SHA-256 |
| --- | --- |
| winshaw-0.5.14-arm64.dmg | 212ce3f925f897f9b182733d04a60429759325d88bf4ad8eb57f849ede123b28 |
| winshaw-0.5.14-arm64.dmg.sig | 5fda9cbba311b4c0d38a4098a6c3bbbdc08002b0e7be6012bf412a39351ba5d7 |
| winshaw-web-0.5.14-linux-amd64-arm64.tar.gz | 68f838e2b9637082896097f7d0bfef6962d732e1e660d665362c642d46889290 |
| winshaw-web-0.5.14-linux-amd64.tar.gz | 989a44ed7ab074e1a9a3b05e54f8716657e001e9e3c6cc39b269b717d813138a |
