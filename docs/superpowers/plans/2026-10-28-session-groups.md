# 会话分组选择与右键管理 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Track steps with checkboxes.

**Goal:** 修复点击分组不能直接选择的问题，并交付可创建和管理会话目录的侧栏右键操作，版本 0.2.1。
**Architecture:** 沿用 Electron/React 和配置 version:1。新增独立 `groups:string[]` 保存空分组，兼容已有 `Session.group`；使用可信 IPC 操作分组。表单采用明确的可编辑下拉；侧栏独立组件负责分组树和鼠标位置菜单。
**Spec:** 用户本轮明确要求可点击选择已有分组，以及分组下面空白处右键新建会话/目录。实现选择：目录指会话分组，保持单层名称语义；增加分组重命名、删除（保留会话并移至未分组）、展开/收起与导入入口。沿用当前附加工作树，不替换正在运行的应用。

## Constraints and review focus

- 下拉点击显示全部组名，不受输入值、搜索或收藏筛选限制；支持手输新名字、键盘选择、Escape 和外部点击关闭。
- 空分组重启、导出导入后保留，旧配置和旧 JSON/数组导入兼容。
- 名称 trim 后非空、最多120字、无控制字符；拒绝重复或不存在的组。未分组的真实值为空，不能与字面名称“未分组”混用。
- 分组创建/更名/删除先成功写盘再改变内存；删除分组保留会话、凭据和连接。不得调用本地或远端 mkdir。
- 空白右键与分组右键区分，分组中新建会话预填对应组；会话已有右键管理不被空白菜单截获。菜单不超出窗口，可键盘导航/关闭。
- 保留现有 SSH/SFTP、Cmd+W、字号与 AI 行为；无依赖变更。

## Tasks

- [x] 后端：Store 迁移/持久化 `groups`，新增 createGroup/renameGroup/deleteGroup，并连接 shared API、preload、trusted IPC。先写存储行为回归并观察 RED，完成后跑 focused + 全套测试。
- [x] 表单：新增 GroupPicker 可编辑下拉，SessionForm 使用完整分组列表，保留旧调用方的可选兼容；真实 UI 先复现点击无候选的 RED。
- [x] 侧栏：提取 SessionSidebar，空白/组名右键菜单与持久化新建/更名/删除对话框，分组中新建会话预填；空组展示和过滤行为清晰。
- [x] 真实 Electron 回归：鼠标下拉选组、手输新组、空白菜单、边缘菜单、Escape/外部点击、分组预填、重命名/删除保留会话、重启保留空组；现有菜单、快捷键和 AI 回归。
- [x] 独立审查并解决发现，typecheck/全套测试，构建 0.2.1 arm64、签名/DMG/checksum，最终包 focused UI 测试，更新功能与验证记录，提交并交付。

## Execution

根因：表单使用带当前默认值的原生 datalist（输入补全）；侧栏没有空白右键事件，分组由已筛选会话临时派生。用户本轮已明确授权完善这些交互，常规实现选择按现有工程与 Mac 清爽方向推进，不再要求重复确认。

0.2.1 completed: Store92/92 total tests, typecheck, source group/chrome and final-package group/shortcuts/font/full-AI/smoke all passed. Independent review and narrow rereview resolved group validation, IME and sidebar state findings. App signed, DMG verified; SHA recorded in docs/VALIDATION-0.2.1.md.

- [x] Follow-up explicitly requested by user: upload finished code to https://github.com/shacklescn/winshaw. User completed official GitHub CLI device authorization; account confirmed as shacklescn with keyring storage. Existing private repository was empty. Pushed verified 0.2.1 source and history to its default main branch without force or changing visibility; no account passwords were written to project files or Git history.
- [x] User additionally requested the installer in Releases. Published v0.2.1 at the verified source commit with DMG and SHA256SUMS; remote asset sizes and GitHub digests match local files. Added README download entry; repository visibility unchanged.
