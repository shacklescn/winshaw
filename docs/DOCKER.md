# winshaw Web · 0.5.0-alpha.4

此预览版在本地构建。Docker Hub 上的历史版本仍使用各自的启动方式。请在项目根目录操作。

## 启动

为当前终端设置独立的 `WINSHAW_PASSWORD`，或在项目的 `.env` 中配置，避免把密码提交到仓库。在 zsh 中可以这样输入。

```sh
read -rs 'WINSHAW_PASSWORD?输入工作区密码 '
export WINSHAW_PASSWORD
docker compose up -d --build
curl -f http://127.0.0.1:3000/healthz
```

打开 [本机工作区](http://127.0.0.1:3000/)，输入工作区密码。新建 SSH 会话时另行设置服务器认证方式。单个工作区的访问者共享会话和文件，可以运行容器内的 shell，请限制访问范围。远程使用时配置受控的 HTTPS 入口，保留原始 Host、Origin 和 `/ws` 的 WebSocket 升级。不要将 Docker 套接字或宿主机的敏感目录挂入容器。

| 配置 | 用途 |
| --- | --- |
| `WINSHAW_PASSWORD` | 工作区访问密码。Compose 必填 |
| `WINSHAW_PORT` | Compose 发布到本机的端口，默认 3000 |
| `WINSHAW_SECRET_KEY` | 可选的持久化加密密钥材料，独立于登录密码。配置后保持不变 |
| `WINSHAW_DATA_VOLUME` | 挂载到 `/data` 的卷全名。默认沿用 0.5 的 `<项目名>_winshaw-rust-data` |
| `/data/workspace` | 文件面板左栏的默认位置。容器进程以 UID 10001 运行 |

未配置 `WINSHAW_SECRET_KEY` 时会按需生成 `/data/.master.key`。使用环境变量提供密钥时，程序采用 scrypt 派生主密钥。不要在更新时改变密钥来源或丢失原始值，否则原有凭据无法解密。应限制对整个数据卷的访问。

## 文件与更新

在浏览器中先用“上传到容器”把电脑文件放到左栏，再拖到已连接的远端目录。反向操作时先下载到容器，再从左栏下载到电脑。浏览器文件选择单次合计上限 64 MiB。容器和远端之间的 SFTP 传输采用分块读写。

切到要部署的源码版本后，沿用相同项目名、端口、数据卷和密钥配置。先结束正在进行的传输与终端操作，再执行以下命令。

```sh
docker compose up -d --build --force-recreate
docker compose ps
docker compose logs --tail=40 winshaw
```

刷新网页并重新登录。重建后需要重新连接终端，队列不会跨重启保留。请勿用 `docker compose down -v` 更新，它会移除命名卷。两个版本不能同时写同一个目录。

## 从 0.4.7 容器升级

0.4.7 与 0.5 使用兼容的 WSH1 密文和主密钥格式。升级时必须沿用完整的 `/data` 和原来的密钥来源。原来使用 `WINSHAW_SECRET_KEY` 就保留相同值，原来留空就继续留空并保留卷内的 `.master.key`。单独导入会话 JSON 不会带入凭据。

用下列命令查原容器的挂载。若容器名称有改动，请替换 `winshaw-web`。

```sh
docker inspect winshaw-web --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}} {{.Name}} {{.Source}}{{end}}{{end}}'
```

- 输出为 `volume` 时，在新版 Compose 的 `.env` 设置 `WINSHAW_DATA_VOLUME` 为查到的卷全名，例如 `winshaw_winshaw-data`。先用 `docker volume inspect winshaw_winshaw-data` 核实卷存在，名称填错会创建空卷。
- 输出为 `bind` 时，在 Compose 中用原宿主机目录挂载到 `/data`，确保容器用户 UID 10001 有读写权限。
- 先停止旧容器，再运行新版。若之前已经在独立的 0.5 卷里新建了会话，切换卷不会合并两个工作区。

## 本地双架构构建

```sh
docker buildx build --platform linux/amd64,linux/arm64 --provenance=false \
  --load -t winshaw-web:0.5.0-alpha.4 .
docker image ls --tree winshaw-web:0.5.0-alpha.4
```

需要支持多架构镜像的本地镜像存储以及可执行目标架构的构建器。单机只需当前架构时使用上面的 Compose 命令即可。
