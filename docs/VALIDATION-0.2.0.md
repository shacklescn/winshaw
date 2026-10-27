# winshaw 0.2.0 — Mac 清爽与 AI 助手

日期：2026-10-27，Asia/Shanghai。基线 `bffb9eb`（0.1.4），分支 `codex/modern-mac-ai`，应用源码最终修复为 `9f73bee`。实现位于独立 managed worktree，原工作区和已有应用进程未被替换。

## 交付内容

用户在可交互草图中选择 Mac 清爽布局。实际应用采用标题栏快速连接、240px 会话栏、中央标签与操作行，以及可收起的 320px AI 面板；宽度不超过 1200px 时面板覆盖工作区右侧。保留深色终端、已有字号与最低文字对比度设置，最小窗口为 1060×700。原七组命令可从“应用菜单”和 macOS 原生菜单访问。

AI 提供命令建议、报错解释、日志分析三个模式。实际请求使用主进程 HTTP Chat Completions 接口，支持用户配置兼容 API 或本地 Ollama。仅发送用户输入与主动附加、可编辑的上下文。回答中的 shell 代码可载入原有组合输入，清空已有广播选择，再由用户选择目标和发送；AI 不直接运行命令。切换目标、断线或关闭面板会取消请求并拒绝晚到回复。

API Key 独立使用 safeStorage 加密保存，公开配置只返回 `hasApiKey`。服务类型或地址变化需要明确替换/移除已有密钥。成功回答若原样反射本次请求密钥，整体拒绝并返回固定错误，避免把密钥通过 IPC 返回，也避免默默改写 shell 文本。

## 已通过的验证

- `pnpm test`：81 项通过，0 失败；包含原有 SSH/SFTP/auth/存储测试及 AI 配置、HTTP、取消、大小、错误净化、密钥反射与文本解析回归。
- `pnpm typecheck`、`pnpm package:mac`：通过。生产构建、arm64 本地 ad-hoc 签名与 `codesign --verify --deep --strict` 通过，Info.plist 版本为 0.2.0。
- 源码构建的 `test:chrome`、`test:ui`、`test:contrast`、`test:font`、`test:shortcuts`、`smoke`：通过。
- 最终 `.app` 的 `test:chrome`、`smoke`、`test:font`、`test:shortcuts`：通过。覆盖真实 loopback SSH/SFTP、文件内容、远程编辑、标签与分屏、广播、菜单焦点、主题、配置持久化、字号及关闭保护。
- 最终 `.app` 的 `WINSHAW_AI_TEST_NO_KEY=1 pnpm test:ai`：通过。使用实际 HTTP 模型测试服务和真实 loopback SSH；覆盖显式上下文及编辑后提交、草稿不执行和广播清空、目标切换及取消无晚到回答、HTML 按文本、1060×700 和深浅主题、面板开合后终端仍可输入。此模式不保存密钥，不包含原生加密和密钥反射界面检查。
- `pnpm package:dmg`、`hdiutil verify`、SHA-256 核对：通过。

最终包测试指向 `release/0.2.0/mac-arm64/winshaw.app/Contents/MacOS/winshaw`。所有网络与密钥均为临时本机测试资料，没有连接生产服务器或使用真实云端 API Key。macOS 关闭快捷键回归调用实际注册的原生 MenuItem；CDP 合成按键不等同于物理键盘经过 Cocoa 的完整路径，范围沿用 0.1.3 验证记录。

## 待完成的原生钥匙串检查

完整 `pnpm test:ai` 默认会保存临时 dummy key、核对 `ai.json` 无明文，并通过真实 HTTP 回答验证密钥反射被拒绝。最终包运行到“保存配置”时未能完成；系统 UI 工具明确报告 Mac 已锁定，需要用户手动解锁。没有代填系统密码或绕过安全存储。

此前 `4e5e729` 源码构建的完整 AI 工作流（含真实 safeStorage 保存）已经通过；新增反射回归在旧构建上复现失败，`9f73bee` 的服务层真实 HTTP 测试已通过。但这不能替代最终包的完整原生密钥测试，该项仍待解锁后重跑。

```sh
WINSHAW_APP="/Users/wenxiang.qin/.codex/worktrees/modern-mac-ai/Winshaw/release/0.2.0/mac-arm64/winshaw.app/Contents/MacOS/winshaw" pnpm test:ai
```

## 独立审查与修复记录

- 主进程配置/HTTP 服务、界面外框、AI 面板分别做独立审查；之后审查了整个分支及组合行为。
- 浅色次级文字和广播提示对比度不足已修复。18 组计算检查均达到 4.5:1，最低浅色 4.80、深色 4.85。
- 真实 Electron 检查发现取消按钮状态切换会复用为提交按钮，导致原生表单再次提交。增加不同 React key 后，由失败的 2 次请求/1 次取消变为 1 次请求/1 次取消且不显示晚到回答；最终包回归通过。
- 最终审查发现成功回答可反射 Authorization 密钥。`9f73bee` 在 IPC 返回前拒绝该回答，新增正文与代码块两项失败后通过的回归；独立复审确认问题已解决，无新 P1/P2。最终包原生密钥界面 GREEN 仍待上节条件满足。
- 说明文档另经只读核对，修正模型设置入口、地址限制和当前测试边界。

## 文件与限制

安装镜像：`release/winshaw-0.2.0-arm64.dmg`。

SHA-256：`d95bb7fe626aa5ea70d5a3395954b880c188a84ae1beb5c2068bfeed12fd742c`。

本次交付 Apple Silicon 本地测试包，最低声明 macOS 13，未在所有最低版本或 Intel 上实测；未做 Developer ID 签名或公证。Vite 的既有 chunk 体积建议和 hdiutil 语法弃用提示未影响构建与校验。真实服务商、具体模型和已安装的 Ollama 实例未做连通性验收。
