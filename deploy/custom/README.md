# 自定义 Docker 部署

这个目录为上游镜像增加办公文档、Python 和浏览器工具。根目录的 `Dockerfile`、`.dockerignore`、`compose.yaml` 和 `docs/docker.md` 保持上游原样，后续同步上游时只需维护本目录。

## 使用

在仓库根目录执行，使用 Docker Compose 2.24.4 或更高版本（挂载列表使用 `!override`）。首次部署先按根目录 `.env.example` 准备 `.env`，设置 `PI_WEB_PASSWORD`，并确保下面三个数据目录允许容器的 `node` 用户（UID 1000）读写。

```sh
mkdir -p deploy/custom/volumes/agent-data deploy/custom/volumes/cwd-data deploy/custom/volumes/workspace
docker compose -f compose.yaml -f deploy/custom/compose.yaml up --build -d
```

自定义配置覆盖镜像名、构建参数和挂载列表，沿用上游的端口、密码等环境配置。镜像名为 `pi-web:custom`，浏览器访问 `http://localhost:30141`。

单独构建镜像时必须显式传入基础镜像；`docker build` 不会读取 Compose 配置或根目录 `.env`：

```sh
docker build -f deploy/custom/Dockerfile -t pi-web:custom \
  --build-arg PI_WEB_BASE_IMAGE=ghcr.io/agegr/pi-web:0.20.0 .
```

## 数据目录

三个持久化目录统一放在 `deploy/custom/volumes/` 下，相对路径以根目录 `compose.yaml` 为基准：

| 宿主机目录 | 容器路径 | 用途 |
| --- | --- | --- |
| `deploy/custom/volumes/agent-data` | `/home/node/.pi/agent` | 会话、模型配置、认证凭据、扩展和应用状态 |
| `deploy/custom/volumes/cwd-data` | `/home/node/pi-cwd` | 默认新会话工作目录及生成的文件 |
| `deploy/custom/volumes/workspace` | `/workspace` | 项目代码、文档等工作文件 |

挂载列表通过 `!override` 完整替换上游配置，因此不再使用命名卷或 `.env` 中的 `WORKSPACE_DIR`、`WORKSPACE_CONTAINER_DIR`。目录内的修改会同步到宿主机；这些数据已加入 Git 忽略规则，也不会进入自定义镜像的构建上下文。

如果之前已经使用命名卷或其他工作目录，切换挂载前先停止原容器，保留原数据，并将其分别复制到对应的新目录。切换挂载不会自动迁移数据，迁移并验证完成前不要删除原数据卷。

备份时先停止容器，再备份整个 `deploy/custom/volumes/` 目录。重建容器或执行 `docker compose down -v` 不会删除这些宿主机目录。

## 内置工具

- LibreOffice，以及中文和拉丁字体，可无界面转换 Word、Excel、PowerPoint 文档。
- Python 3.12，默认 `python`、`python3`、`pip` 和 `pip3` 指向 `/opt/python` 虚拟环境。登录 shell 也会使用这一环境。
- pip 包复用 `scripts/python/requirements.lock`，与此前离线包保持相同版本，覆盖 Office、PDF、图片、NumPy、pandas、requests、Beautiful Soup 和相关依赖。
- `pypandoc_binary` 自带 Pandoc，可通过 `import pypandoc` 转换 Markdown、HTML、Word 等文档。
- 全局 `@playwright/cli@latest`，以及通过 `playwright-cli install-browser chromium --with-deps` 安装的 Chromium、无头 shell 和系统依赖。浏览器位于 `/opt/playwright-browsers`，普通 `node` 用户可直接使用。

在容器中可运行 `playwright-cli open about:blank --browser=chromium`。

## 缓存与升级

基础镜像的默认值统一在 `deploy/custom/compose.yaml` 中设置，当前为 `ghcr.io/agegr/pi-web:0.20.0`；Dockerfile 仅接收 `PI_WEB_BASE_IMAGE` 构建参数。应用直接复用上游发布的构建产物，不执行 `npm ci` 或 Next.js 编译；本地前后端源码的修改不会进入这个增强镜像。

Python 依赖独立构建，npm、pip 和 apt 下载使用 BuildKit 缓存。修改 Python 锁文件不会使浏览器安装层失效。专属 `Dockerfile.dockerignore` 只允许 Python 锁文件进入构建上下文，源码、本地依赖、离线包和凭据均不会被发送。

在根目录 `.env` 中设置以下变量可选择上游版本和 CLI 版本，然后重新执行上述 Compose 命令：

```dotenv
PI_WEB_BASE_IMAGE=ghcr.io/agegr/pi-web:0.20.0
PLAYWRIGHT_CLI_VERSION=latest
```

`latest` 在安装层执行时解析；命中缓存时会保留已安装版本。需要强制重新解析时，可先执行：

```sh
docker compose -f compose.yaml -f deploy/custom/compose.yaml build --no-cache pi-web
```

升级基础镜像前，检查其操作系统和默认运行用户。当前 Python 阶段及系统依赖面向 Debian 12，上游镜像使用 `node` 用户。升级后应验证 Python 包导入、Office 文档转换、浏览器启动和应用启动。
