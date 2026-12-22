# SHT Board

可自托管的离线看板。Go 后端和 React 前端共用一个端口，SQLite 保存帖子和阅读记录，图片按需生成多档缩略图。Docker 镜像内置独立运行的 Mihomo 核心，支持在网页里管理后端出口。

## Docker 部署

从 [Release](https://github.com/mcxen/sht-board-oss/releases) 下载 `compose.yaml`，放在独立目录。默认仅监听本机 `127.0.0.1:6970`，使用 `board-data` 命名卷持久化 `/app/data`。

```sh
docker compose pull
docker compose up -d --no-build
docker compose exec board cat /app/data/clash/admin-token
```

也可以从 Release 下载匹配 CPU 的 `linux-amd64` 或 `linux-arm64` 压缩包、`SHA256SUMS` 和 `compose.yaml`，在同一目录校验并导入。以下以 Linux amd64 为例。

```sh
sha256sum --check --ignore-missing SHA256SUMS
docker load -i sht-board-v1.0.0-linux-amd64.tar.gz
docker compose up -d --no-build --pull never
docker compose exec board cat /app/data/clash/admin-token
```

从源码构建可在项目根目录运行 `docker compose up -d --build`。已有服务占用端口时，在 `.env` 设置 `SHT_PORT=16970`。不要将看板直接暴露到公网，远程访问应使用带身份验证的 HTTPS 反向代理。管理密钥仅保护 Clash 接口，其他看板接口供可信用户使用。

## 设置代理

1. 打开 `http://127.0.0.1:6970`，进入「设置 → Clash 代理」。输入上一步读取的密钥。如果通过 `SHT_CLASH_TOKEN` 指定了密钥，直接使用该值。
2. 导入可信的 HTTPS 订阅、YAML 文件或文本。后端一次性直连下载订阅，不保存订阅地址。仅提取 `proxies` 列表，最大 2 MiB。仅含 `proxy-providers` 的配置需要先导出为节点列表。
3. 选择节点或「直连」。首次启动默认「阻止出站」，同步、正文和图片共用选定出口。点击测速会通过对应节点访问 `www.gstatic.com`，不改变当前选择。
4. 更新订阅时重新导入。同名节点自动保留选择，当前节点消失或清空列表时恢复「阻止出站」。核心异常退出时看板一同停止，Compose 会按重启策略恢复。

示例节点仅演示格式，使用前请替换服务器地址和端口。

```yaml
proxies:
  - {name: Office, type: http, server: proxy.example.org, port: 8080}
```

代理仅监听容器回环地址，控制接口使用私有 Unix 套接字。配置与密钥保存于 `data/clash/`，磁盘上的节点可能包含明文凭据，请限制目录访问并保护备份。容器内的 `127.0.0.1` 指向容器自身。

## 站点及会话

默认不配置任何内容源。仅连接你有权访问的站点，解析器依赖相应论坛模板。按需在 `compose.yaml` 同目录的 `.env` 中配置一组或两组站点，然后执行 `docker compose up -d --no-build --pull never`。以下域名均为占位符。

```dotenv
SHT_URL=https://forum-a.example.org/
SHT_FID=1
SHT_SP_URL=https://forum-b.example.org/
SHT_SP_BOARDS=1:讨论,2:分享
```

- 站点 A 使用 Discuz 风格列表，单个版块。可选 `SHT_IMAGE_MIRROR` 为额外的图片镜像基础地址。
- 站点 B 使用 PHPWind 风格列表，支持多个版块，需要有效的 `winduser` 会话。已有逻辑会自动确认标价为零的内容，付费操作需手动触发。
- 站点 A 会话为 `data/session.json`，站点 B 为 `data/sessions/<主机名>.json`。JSON 包含 `ua` 和 `cookies` 数组，每个 Cookie 至少有 `name` 和 `value`。仅使用本人授权的会话，切换域名前先移除旧会话，避免将凭据发送给新站点。

把本地会话写入命名卷时，可按需运行以下命令，替换示例主机名。命令会覆盖相应会话文件。

```sh
docker compose exec -T board sh -c 'umask 077; cat > data/session.json' < session.json
docker compose exec -T board sh -c 'umask 077; mkdir -p data/sessions; cat > data/sessions/forum-b.example.org.json' < site-b.json
docker compose restart board
```

## 本地开发

使用 Go 1.27.2 和 Bun 1.4.0。先设置站点环境变量，或留空进行离线开发。

```sh
bun install --frozen-lockfile
bun run build
SHT_CLASH_BIN=/absolute/path/to/mihomo go run .
```

默认服务地址为 `127.0.0.1:6970`。前端热更新可另开终端执行 `bun run dev`，访问 `127.0.0.1:6969`。未设置 `SHT_CLASH_BIN` 时沿用 `SHT_PROXY`、系统代理环境变量或 macOS 代理设置。可通过 `SHT_PROXY=direct` 强制直连。启用内置核心后由 Clash 统一控制出口。

```sh
go test ./...
SHT_TEST_MIHOMO=/absolute/path/to/mihomo go test -race -run TestClash ./...
```

## 许可

SHT Board 使用 [GNU AGPL v3](LICENSE)（AGPL-3.0-only）。[获取项目源码](https://github.com/mcxen/sht-board-oss)。

镜像单独包含未经修改的 [Mihomo v1.19.35](https://github.com/MetaCubeX/mihomo/tree/v1.19.35)，其 [GPL v3 许可证](LICENSE.mihomo) 和 [对应源码](https://github.com/MetaCubeX/mihomo/archive/refs/tags/v1.19.35.tar.gz) 独立提供。其他依赖保留各自的许可。
