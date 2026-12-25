# Winshaw 容器化与浏览器端部署指南

[Winshaw 0.4.7](RUST.md) 的 Docker Hub 标签 `qinwenxiang/winshaw:0.4.7` 同时包含 AMD64 和 ARM64 镜像。Winshaw 可以作为独立 Docker 容器运行，并通过任意现代浏览器访问，功能与 macOS 桌面端保持一致：

- 多标签 SSH2 终端、拖拽排序、双终端分屏、显式广播、命令片段、终端搜索、字号/滚轮与主题设置
- 点击标签栏 `+` 新建容器本地 `bash` 终端，支持自适应窗口尺寸与退出清理
- 对标 Xshell 的终端顶部右键菜单（复制会话、免重认证复制 SSH 渠道、重新连接、断开连接、批量关闭标签、属性）
- 刷新浏览器自动保留已连接的会话标签与近期终端输出缓冲
- SFTP 双栏文件浏览与传输队列、远端 UTF-8 文本在线编辑、浏览器直接拖放/选择文件或文件夹上传到远端、双击容器本地文件直接下载到浏览器
- 主机 SHA256 指纹首次信任与变更确认弹窗、密码/私钥口令/交互式（MFA/OTP）认证弹窗
- 加密保存会话凭据、SSH Key 库与 AI 助手配置（AES-256-GCM 落盘到持久化卷 `/data`）
- 会话分组管理、选择性导出 JSON、导入 JSON / OpenSSH 配置、导出终端日志与 SSH 私钥（浏览器自动下载）

## 在浏览器内使用 lrzsz

本版镜像包含 lrzsz，支持容器本地终端。使用 SSH 时，对应命令需要安装在远端主机上。

- 在远端输入 `sz /path/to/file.jar`，核对会话名和文件名，点击「下载文件」保存到浏览器。多文件逐一确认，下载链接仅对本次请求有效。
- 执行 `rz` 后点击「选择文件」可多选上传。单个文件最多 512 MiB。浏览器会先上传到容器的临时目录，传输结束或取消后自动清理。
- 点击「取消」或在传输时按 `Ctrl+C` 中止批次。传输需要保持页面和连接可用。请根据反向代理的请求大小及超时配置选择合适的文件大小。

## 从 Docker Hub 安装

先把登录密码设置到环境变量 `WINSHAW_PASSWORD`。下面的命令只在本机的 3000 端口提供服务。容器内可以打开 shell，远程访问请使用带认证的 HTTPS 反向代理。

```sh
docker pull qinwenxiang/winshaw:0.4.7
test -n "$WINSHAW_PASSWORD" && docker run -d --name winshaw-web --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -e WINSHAW_PASSWORD \
  -v winshaw-data:/data qinwenxiang/winshaw:0.4.7
```

## 从旧版升级

先停止传输并备份完整的 `/data` 卷，包括隐藏文件 `.master.key`。按原部署方式保留数据挂载、端口和环境变量。若原来指定了 `WINSHAW_SECRET_KEY`，请继续使用原值。Compose 自动创建的卷可能带项目前缀，请核对实际卷名。

如果使用 Docker Compose 管理发布镜像，修改原配置里的 `image` 为 `qinwenxiang/winshaw:0.4.7`，执行 `docker compose pull winshaw` 和 `docker compose up -d --no-build winshaw`。如果使用 `docker run`，先拉取镜像，再停止旧容器并保留它，按原参数使用新镜像启动。不要让两个实例同时写入同一份数据。需要回退时先停新版，恢复旧镜像和对应的配置。

## 从源码构建（Docker Compose，默认 x86_64 / `linux/amd64`）

```bash
# 1. 构建并启动 linux/amd64 镜像（建议设置访问密码）
WINSHAW_PASSWORD='your-strong-password' docker compose up -d --build

# 2. 浏览器访问
open http://127.0.0.1:3000
```

如果不设置 `WINSHAW_PASSWORD`，服务会在无登录页模式下直接进入工作区（适合仅绑定本机回环或已由前置网关鉴权的场景）。

## 构建 x86_64（`linux/amd64`）镜像并导出部署包

`Dockerfile` 的构建与依赖阶段使用 `--platform=$BUILDPLATFORM`，在 Apple Silicon Mac 上交叉构建 `linux/amd64` 镜像时速度依然很快，最终产出的运行时镜像架构为 `linux/amd64`：

```bash
# 构建并加载到本地 Docker（linux/amd64）
docker buildx build --platform linux/amd64 \
  -t winshaw-web:0.4.7-amd64 \
  --load .

# 核对镜像架构（应输出 linux/amd64）
docker image inspect winshaw-web:0.4.7-amd64 --format '{{.Os}}/{{.Architecture}}'

# 如需拷贝到离线 / x86 Linux 服务器导入运行：
docker save winshaw-web:0.4.7-amd64 | gzip -c > release/winshaw-web-0.4.7-linux-amd64.tar.gz
# 在目标 x86 服务器上加载并启动：
# gunzip -c winshaw-web-0.4.7-linux-amd64.tar.gz | docker load
docker run -d --name winshaw-web \
  -p 3000:3000 \
  -e WINSHAW_PASSWORD='your-strong-password' \
  -v winshaw-data:/data \
  winshaw-web:0.4.7-amd64
```

如需将宿主机目录挂载为文件工作区的「容器本地」根目录，可附加挂载 `-v /path/on/host:/data/workspace`。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `WINSHAW_PORT` / `PORT` | `3000` | HTTP 与 WebSocket 监听端口 |
| `WINSHAW_HOST` / `HOST` | `0.0.0.0` | 监听地址 |
| `WINSHAW_DATA_DIR` | `/data` | 会话配置、SSH Key 库、已知主机、加密主密钥与上传中转目录 |
| `WINSHAW_LOCAL_DIR` | `/data/workspace` | 文件工作区左侧默认目录及本地 `bash` 终端初始目录 |
| `WINSHAW_PASSWORD` | 空 | 可选浏览器登录密码；启用后使用 `HttpOnly + SameSite=Strict` Cookie 鉴权并限制暴力尝试 |
| `WINSHAW_SECRET_KEY` | 空 | 可选主加密口令（AES-256-GCM）；留空时首次启动自动生成 32 字节随机密钥保存至 `/data/.master.key`（权限 `0600`） |

## 反向代理（Nginx / Caddy / Traefik）

部署在 HTTPS 反向代理后时，需确保代理转发 `/ws` 的 WebSocket Upgrade 头以及 `Host`、`X-Forwarded-Proto`：

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_read_timeout 3600s;
  client_max_body_size 512m;
}
```

## 本地直接运行 Web 模式（无需 Docker）

```bash
pnpm run build:web
WINSHAW_PORT=3000 pnpm run start:web
```

健康检查接口：`GET /healthz`（返回 `{"ok":true,"version":"..."}`）。
