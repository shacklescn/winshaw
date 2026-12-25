# Winshaw 0.4.7 正式版

Mac 版和 Web 版共享 `backend/` 中的 Rust 核心。React、xterm.js、快捷键和前端调用接口保持原样。Rust 编译为 WebAssembly，分别在 Electron 主进程与 Web 服务的 Node.js 进程执行。浏览器只访问 Web 服务，无需下载或安装 Rust。

## 安装与回退

- **Mac** 打开 `release/winshaw-0.4.7-arm64.dmg`。安装包使用本地临时签名，未通过 Apple 公证。如果要隔离试用，先退出旧版，在仓库根目录执行下方命令。它会创建独立的临时配置目录。
- **Docker** 发布镜像为 `qinwenxiang/winshaw:0.4.7`，包含 `linux/amd64` 和 `linux/arm64`。下面的命令仅在本机 3100 端口提供服务，使用单独的数据卷。运行前设置环境变量 `WINSHAW_PASSWORD`。
- **使用已有配置** 先退出旧版并备份。Mac 沿用 `~/Library/Application Support/winshaw/` 与原用户的钥匙串。容器沿用完整的 `/data`，包括隐藏文件 `.master.key`。若原来设置了 `WINSHAW_SECRET_KEY`，继续提供原值。避免让两个实例同时写入同一个目录。
- **回退** 先停止 0.4.7，再用 0.4.6 打开同一份配置。需要撤销升级后的修改时，恢复备份。会话导出文件不包含私钥和密码，完整备份需保留配置目录和对应的密钥来源。

```sh
WINSHAW_DATA_DIR="$(mktemp -d)" release/0.4.7/mac-arm64/winshaw.app/Contents/MacOS/winshaw
```

```sh
test -n "$WINSHAW_PASSWORD" && docker run --rm --name winshaw-047-test \
  -p 127.0.0.1:3100:3000 -e WINSHAW_PASSWORD \
  -v winshaw-047-test:/data qinwenxiang/winshaw:0.4.7
```

## 离线加载 Docker 镜像

从 GitHub Releases 下载压缩包和 `SHA256SUMS`，放在同一目录。支持多架构镜像存储时运行下列命令。旧版 Docker 若只识别单一平台，x86_64 服务器请改用 `winshaw-web-0.4.7-linux-amd64.tar.gz`。两个压缩包内都使用 `winshaw-web:0.4.7` 这个标签，按需选其中一份。

```sh
file=winshaw-web-0.4.7-linux-amd64-arm64.tar.gz
grep -F "  $file" SHA256SUMS | shasum -a 256 -c - && docker image load -i "$file"
```

Linux 服务器也可将 `shasum -a 256 -c -` 换为 `sha256sum -c -`。加载后按上方命令启动，将镜像名换成 `winshaw-web:0.4.7`，再打开 `http://127.0.0.1:3100/`。

## 分工

| 功能 | Rust | 平台适配 |
| --- | --- | --- |
| 会话和分组 | 旧配置读取、字段校验、增删改、选择性导出、JSON 和 OpenSSH 导入、跳板引用重建 | 文件落盘、变更通知 |
| SSH 与终端 | 认证提示、认证顺序、主机指纹确认、系统识别、连接与渠道复用流程、重连匹配、鼠标和窗口参数 | ssh2、端口转发、PTY、终端流、对话框 |
| SSH Key | 公开元数据、引用与删除校验、密钥记录匹配 | 私钥解析、签名、导入导出文件、钥匙串或容器加解密 |
| 文件与传输 | 路径校验、递归操作、编辑冲突检查、目录展开、队列并发与路径互斥、暂停续传、重试、完整性检查 | 文件系统与 SFTP 请求、流量统计、取消信号、流式管道 |
| lrzsz | ZHEX 握手识别、CRC-16 校验、下载文件名处理 | zmodem2 帧收发、用户选取文件、背压与取消 |
| AI | 服务地址规则、密钥更换规则、消息构造、响应校验 | URL 解析、HTTP 请求、响应大小限制、密钥保护、超时与取消 |

`src/main/core.ts` 是进程内入口。同步调用负责数据转换，异步流程只接收当前操作的回调。IPC 和 Web RPC 仍使用原有方法。连接、流句柄、认证答案和加解密接口由宿主持有。SFTP 文件传输直接在两个流之间进行。Rust 和宿主通过元数据决定下一步操作。

## 从源码构建

本机验证使用 Node.js 24、pnpm 11、Rust 1.91.1 和 wasm-bindgen CLI 0.2.105。已安装 rustup 的开发机可执行以下命令。CLI 版本要与 Cargo.lock 一致。

```sh
rustup toolchain install 1.91.1 --profile minimal
export RUSTUP_TOOLCHAIN=1.91.1
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.105 --locked
pnpm install --frozen-lockfile
pnpm run build:core
pnpm typecheck
pnpm test
pnpm run build:web
pnpm test:web
```

Mac 构建另需 Electron。构建脚本会把同一份 Wasm 放到 `dist/main` 和 `dist/server` 各自的入口旁。修改 Rust 后请重新构建并重启开发进程。

```sh
pnpm setup:electron
pnpm package:mac
pnpm package:dmg
(cd release && grep -F "  winshaw-0.4.7-arm64.dmg" SHA256SUMS | shasum -a 256 -c -)
```

Docker 在独立构建阶段编译 Rust。使用支持多架构本地加载的 Docker Buildx，可以一次构建两个平台。运行镜像保留 Node.js 和终端工具，不包含 Rust 工具链。

```sh
docker buildx build --platform linux/amd64,linux/arm64 --provenance=false \
  --load -t winshaw-web:0.4.7 .
```

## 验证版本兼容性

`scripts/verify-upgrade.mjs` 按 0.4.6 → 0.4.7 → 0.4.6 的顺序启动三个实例。测试会生成临时私钥和密码，检查分组、跳板引用、密码保存标记、设置、AI 密钥标记和私钥导出字节。测试结束后清理临时目录或卷。

```sh
# Mac 需要 release 下两个版本的 Apple Silicon 应用
node scripts/verify-upgrade.mjs mac
# 需要本地已有 qinwenxiang/winshaw:0.4.6 与双架构本地镜像 `winshaw-web:0.4.7`
node scripts/verify-upgrade.mjs docker
```

Docker 测试使用 ARM64 旧版创建数据，AMD64 0.4.7 读取和修改，再交回 ARM64 旧版读取。通过 `WINSHAW_BASE_VERSION=0.4.7-rust.1` 可验证预览版与正式版之间的升级和回退。旧镜像名称可通过 `WINSHAW_BASE_IMAGE` 指定，脚本只使用本地镜像。额外的传输测试可通过 `WINSHAW_SZ` 和 `WINSHAW_RZ` 指向本机 lrzsz 可执行文件，再运行 `pnpm test:lrzsz` 和 `pnpm test:web:lrzsz`。
