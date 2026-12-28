# winshaw 0.5.2 正式版验证记录

## 终端

| 场景 | 验证结果 |
| --- | --- |
| 跨屏选区 | 旧版在三行窗口内反向选择九行中文日志只返回两行。修复后向上和向下选择都返回九行，复制后滚动位置不变 |
| 按住左键滚动 | 在共享界面注入拖动和滚轮事件，松手后滚回底部，核对复制命令中的文本仍包含超过一屏的内容 |
| 中文和长行 | 验证中文宽字符的后一格、跨页自动折行、行首空格和新输出滚入历史时的选区 |
| Tab 补全 | 旧版按 Tab 再回车会误开会话窗口。新版在本机和两种容器架构中，用 Bash 补全预建文件的名字，回车后核对该文件内容。另测连续 Tab、Shift+Tab 和编辑框焦点 |
| 标签排序 | 验证按住拖动时的光标、松手排序、保持当前会话和 Esc 取消。浏览器截图检查相邻标签让位与排序结果 |
| 终端样式 | 参考 [JumpServer Koko 默认配色](https://github.com/jumpserver/luna/blob/dev/ui/koko/utils/config.ts)。通过测试日志检查绿色背景目录、彩色文本、中文、选区和光标 |

## 构建和回归

- Rust 1.91.1，使用锁定依赖。格式检查、全工作区 Clippy 和 WebAssembly Clippy 通过。
- `cargo test --workspace --locked -- --include-ignored` 共 45 项通过，零失败、零跳过。另用 Chrome 在 1 倍和 2 倍像素密度下运行界面测试，涵盖回环 SSH、SFTP、会话表单和本地终端。
- 选区依赖每个标签保留的 4000 行历史，终端行列数变化会清除选区。输入法正在组词时先由输入法处理按键。

## macOS

Apple Silicon DMG 通过 `hdiutil verify`。只读挂载后核对 0.5.2 版本、Applications 快捷方式、应用文件和签名。使用独立测试目录从挂载卷启动，打开本地终端，输入 `source term`，按 Tab 补全为 `source termproof`，回车后验证临时文件中的执行结果。原生窗口的自动鼠标操作未能完成验证，拖选和标签排序的验证来自共享 Rust 界面和浏览器。应用采用本地临时签名，未通过 Apple 公证。

## Docker 与离线包

在 Apple Silicon 上分别启动 linux/arm64 与 linux/amd64 测试容器，后者使用 Docker Desktop 模拟。两个平台均通过浏览器登录、创建会话、终端补全和文件面板测试。校验了两个离线包的 OCI 清单、平台、配置及各层摘要。单架构包和双架构包中的 amd64 清单相同。

| 镜像 | 摘要 |
| --- | --- |
| `qinwenxiang/winshaw:0.5.2` | `sha256:4ff2fc6937140ec52c8569d7f4c8dc345b66edf1ae6f852d452e5398392c0c67` |
| `linux/amd64` | `sha256:8f6f95a2e754747ecafb76edba715c231af320f32bd4cd2068fcfe7eab1043df` |
| `linux/arm64` | `sha256:fad98aa6c138c0434784df74c0904fe817321b76a94a9876f1db93cd1c16ecc7` |

## 发布文件

| 文件 | SHA-256 |
| --- | --- |
| `winshaw-0.5.2-arm64.dmg` | `4ef8eeb1dee5c0854a4b5618f5e1e72a3e76510ca54aa8c78a82e2364fcf8355` |
| `winshaw-web-0.5.2-linux-amd64-arm64.tar.gz` | `58cbf4c8e8b097e9f9a08320b73179e0443fbc64a2349312f320bffcfcbe4c2f` |
| `winshaw-web-0.5.2-linux-amd64.tar.gz` | `a8169e76a65b7c075bb128635edca4a42b82e22a1f13c232705de3e1994c46f1` |
