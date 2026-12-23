# winshaw 0.4.6 终端文件传输验证

0.4.5 把远端 sz 的 ZRQINIT 握手直接按 UTF-8 送到终端，导致用户看到 `**B00000000000000` 等字符。0.4.6 在字符解码前识别带校验的 ZMODEM 帧，为每个终端单独维护传输状态。文件数据不进入终端日志，也不依赖 SFTP。

## 验证结果

- 0.4.5 对照测试复现握手泄漏。0.4.6 的 Apple Silicon 打包应用分别与 lrzsz 0.12.20、0.13.1 通过回环 SSH 和真实 Bash PTY 互传文件。测试自动应答系统文件对话框，不接触用户服务器或下载目录。
- 按字节核对 2 MiB + 257 字节的随机二进制样本，覆盖绝对路径、JAR 文件名、中文、空格、零字节、多文件、取消选取、同名文件跳过、上传和下载中 Ctrl+C、保留已有文件和恢复 Shell。
- `pnpm run typecheck` 与 163 项自动化测试通过，覆盖分片握手、错误校验、并发通道隔离、断开后晚到的选择、损坏数据清理及文件名处理。
- 打包应用通过 smoke、终端尺寸、滚轮、标签菜单、Mac 快捷键和文件拖放回归。通过 codesign 与 hdiutil verify 校验。采用本机临时签名，未获 Apple 公证。

## 复测

在 macOS 上安装开发依赖和 lrzsz，运行 `pnpm run build` 与 `pnpm run test:lrzsz`。可用环境变量 `WINSHAW_SZ` 和 `WINSHAW_RZ` 指向指定版本的可执行文件，`WINSHAW_APP` 指向已打包的 winshaw.app/Contents/MacOS/winshaw。测试需要 Python 3 提供真实 PTY。

仅覆盖默认 ZMODEM 模式。XMODEM、YMODEM、断点续传及经 tmux 等中间层改写字节流的情况未验证。

## 浏览器和 linux/amd64

- Web 分支类型检查、167 项测试及原有浏览器端到端测试通过。普通 HTTP 页面分别与 0.12.20 和 0.13.1 的回环 SSH 服务器互传文件，核对下载字节、多文件、空文件、中文名、一次性下载链接、取消和终端恢复。
- 发布镜像使用本地 0.4.5-amd64-r1 运行环境，加入 Debian bookworm 的 lrzsz 0.12.21-10+b1 和本版 Web 构建产物。Docker Hub 获取构建前端超时，本次未完成从头联网构建。Apple Silicon 上运行 linux/amd64 容器，通过健康检查和真实浏览器内的容器本地终端双向传输验证。离线包通过 docker load 校验。
- 在该分支构建 Web 后执行 `pnpm run test:web:lrzsz` 可运行 SSH 互传测试。设置 `WINSHAW_TEST_CONTAINER_PORT` 与 `WINSHAW_TEST_PASSWORD` 可改测绑定回环地址的临时容器。只在空白测试容器里运行该模式，测试会在工作目录写入同名样本。
