# winshaw Web · 0.5.15

[Docker Hub](https://hub.docker.com/r/qinwenxiang/winshaw/tags) 的 `qinwenxiang/winshaw:0.5.15` 同时支持 linux/amd64 和 linux/arm64。请在含有本版本 `docker-compose.yml` 的目录中运行命令。升级前请先核对原容器的挂载和密钥配置。

从 0.5.0 至 0.5.14 升级时，沿用原来的 Compose 项目名、数据卷和环境变量。如果设置了 `WINSHAW_IMAGE`，请将其更新为 `qinwenxiang/winshaw:0.5.15`，避免仍拉取旧镜像。

## 0.5.14 起的运行环境

Web 服务使用 Alpine Linux 3.25 和 musl。容器内的本地终端保留 Bash，常用命令由 BusyBox 提供。如果在容器本地运行依赖 GNU 特定参数、glibc 或 apt 的脚本，请先验证兼容性。通过 SSH 连接的远端系统和命令不受影响。

保留非特权用户 winshaw（UID 和 GID 均为 10001）、端口 3000 和数据目录 /data。替换容器会清空写在容器可写层的自定义内容，请先确认数据已放在持久化卷内。

## 启动

为当前终端设置独立的 `WINSHAW_PASSWORD`，或在项目的 `.env` 中配置，避免把密码提交到仓库。在 zsh 中可以这样输入。

```sh
read -rs 'WINSHAW_PASSWORD?输入工作区密码 '
export WINSHAW_PASSWORD
docker compose pull
docker compose up -d --no-build
curl -f http://127.0.0.1:3000/healthz
```

打开 [本机工作区](http://127.0.0.1:3000/)，输入工作区密码。新建 SSH 会话时另行设置服务器认证方式。单个工作区的访问者共享会话和文件，可以运行容器内的 shell，请限制访问范围。远程使用时配置受控的 HTTPS 入口，保留原始 Host、Origin 和 `/ws` 的 WebSocket 升级。不要将 Docker 套接字或宿主机的敏感目录挂入容器。

| 配置 | 用途 |
| --- | --- |
| `WINSHAW_PASSWORD` | 工作区访问密码。Compose 必填 |
| `WINSHAW_PORT` | Compose 发布到本机的端口，默认 3000 |
| `WINSHAW_SECRET_KEY` | 可选的持久化加密密钥材料，独立于登录密码。配置后保持不变 |
| `WINSHAW_DATA_VOLUME` | 挂载到 `/data` 的卷全名。默认沿用 0.4.7 的 `<项目名>_winshaw-data` |
| `WINSHAW_VOLUME_EXTERNAL` | 指定已有外部卷时设置为 `true`，卷不存在时会停止启动 |
| `WINSHAW_IMAGE` | 默认 `qinwenxiang/winshaw:0.5.15`，离线包使用 `winshaw-web:0.5.15` |
| `/data/workspace` | 文件面板左栏的默认位置。容器进程以 UID 10001 运行 |

未配置 `WINSHAW_SECRET_KEY` 时会按需生成 `/data/.master.key`。使用环境变量提供密钥时，程序采用 scrypt 派生主密钥。不要在更新时改变密钥来源或丢失原始值，否则原有凭据无法解密。应限制对整个数据卷的访问。

## AI 助手

点击“AI 助手”的齿轮添加模型，测试后点击“保存并使用”。点击输入框下方的模型名切换。请求由容器内的 winshaw 发出，`127.0.0.1` 指向容器自身。访问其他主机时请填写容器能访问的 HTTPS 基础地址，按服务商要求添加路径。

同一工作区共享已保存的模型和当前选择。保留 `/data` 和原密钥来源即可继续使用旧配置。对话和草稿只保留在各自窗口的内存里。详见[添加和切换模型](FEATURES.md#添加和切换模型)。

## 文件与更新

在浏览器中先用“上传到容器”把电脑文件放到左栏，再拖到已连接的远端目录。反向操作时先下载到容器，再从左栏下载到电脑。浏览器文件选择单次合计上限 64 MiB。容器和远端之间的 SFTP 传输采用分块读写。

切到要部署的源码版本后，沿用相同项目名、端口、数据卷和密钥配置。先结束正在进行的传输与终端操作，再执行以下命令。

```sh
docker compose pull
docker compose up -d --no-build --force-recreate
docker compose ps
docker compose logs --tail=40 winshaw
```

刷新网页并重新登录。重建后需要重新连接终端，队列不会跨重启保留。请勿用 `docker compose down -v` 更新，它会移除命名卷。两个版本不能同时写同一个目录。

## 从 0.4.7 或 0.5 预览版升级

0.4.7 与 0.5 使用兼容的 WSH1 密文和主密钥格式。升级时必须沿用完整的 `/data` 和原来的密钥来源。原来使用 `WINSHAW_SECRET_KEY` 就保留相同值，原来留空就继续留空并保留卷内的 `.master.key`。单独导入会话 JSON 不会带入凭据。

用下列命令查原容器的挂载。若容器名称有改动，请用 `docker ps -a` 查看实际名称并替换 `winshaw-web`。

```sh
docker inspect winshaw-web --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}} {{.Name}} {{.Source}}{{end}}{{end}}'
```

- 同一 Compose 项目从 0.4.7 默认卷升级时，卷名保持不变。
- 预览版或自定义卷的挂载类型为 `volume` 时，请在 `.env` 设置 `WINSHAW_DATA_VOLUME` 为查到的卷全名，例如 `winshaw_winshaw-rust-data`，并设置 `WINSHAW_VOLUME_EXTERNAL=true`。不要混用多个版本的卷。
- 输出为 `bind` 时，在 Compose 中用原宿主机目录挂载到 `/data`，确保容器用户 UID 10001 有读写权限。
- 先停止旧容器，再运行新版。若之前已经在独立的 0.5 卷里新建了会话，切换卷不会合并两个工作区。

## 离线安装

从 [0.5.15 发布页](https://github.com/shacklescn/winshaw/releases/tag/v0.5.15) 下载离线包并核对 `SHA256SUMS`。仅支持单架构导入的 x86_64 主机使用 `winshaw-web-0.5.15-linux-amd64.tar.gz`。先配置工作区密码和数据卷，在 `.env` 中设置 `WINSHAW_IMAGE=winshaw-web:0.5.15`，再运行以下命令。

```sh
docker load -i winshaw-web-0.5.15-linux-amd64-arm64.tar.gz
docker compose up -d --no-build --pull never
```

## 本地双架构构建

```sh
docker buildx build --platform linux/amd64,linux/arm64 --provenance=false \
  --no-cache-filter base,runtime \
  --load -t winshaw-web:0.5.15 .
docker image ls --tree winshaw-web:0.5.15
```

生成离线包时，在 Rust 项目中运行以下命令。它会从本地 `winshaw-web:0.5.15` 导出双架构包及 AMD64 单架构包，写入主项目的 `releases/` 并更新 `SHA256SUMS`。

```sh
cargo run --locked -p xtask -- docker
out="$(cargo run -q --locked -p xtask -- release-dir)"
(cd "$out" && shasum -a 256 -c SHA256SUMS)
```

需要支持多架构镜像的本地镜像存储以及可执行目标架构的构建器。`--no-cache-filter base,runtime` 让构建器重新获取 Alpine 软件包更新。更换基础镜像时，同时核对并更新 Dockerfile 中的多架构摘要。只需当前架构时，使用 `WINSHAW_IMAGE=winshaw-web:0.5.15 docker compose up -d --build` 即可。

## 复查镜像和 Rust 依赖

用 Docker Scout 按架构检查已发布的镜像。要复查某次发布的具体内容，可将版本标签替换为验证记录中的镜像摘要。

```sh
for arch in amd64 arm64; do
  docker scout cves --platform "linux/$arch" registry://qinwenxiang/winshaw:0.5.15
done
```

在对应版本的源代码目录中使用 [cargo-audit](https://github.com/rustsec/rustsec/tree/main/cargo-audit) 运行 `cargo audit`，单独检查 Rust 锁文件。镜像扫描对编译进二进制的依赖可能识别不全，锁文件也可能包含未编入目标平台的包。两项结果均会随安全公告更新。
