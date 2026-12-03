# 衡枢 Docker 部署

本目录在上游镜像前增加独立登录网关，复用衡枢登录页和 Logo。账号认证、页面品牌、浏览器标题、PWA 图标及退出登录只在本 Docker 部署生效；根目录应用源码和本地 `npm run dev` 不变。

## 启动

在仓库根目录执行。自定义 Compose 现在是**独立配置**，不再与根 `compose.yaml` 合并，也不再需要 `PI_WEB_PASSWORD`。

```sh
mkdir -p deploy/custom/volumes/agent-data deploy/custom/volumes/cwd-data \
  deploy/custom/volumes/workspace deploy/custom/volumes/auth-data
docker compose -f deploy/custom/compose.yaml up --build -d
```

Linux 上请先将这四个目录的所有者设置为容器用户 UID/GID `1000:1000`；账号目录建议权限 `700`。账号库文件由网关以 `600` 创建。不要将目录设置为全员可写。

默认项目名是 `pi-web`，浏览器访问 `http://localhost:30141`，也可使用服务器的局域网 IP。只有网关向宿主机公开端口，后端只在 Compose 网络中可见。原来使用本目录部署的同名 `pi-web` 服务会在执行上述命令时更新，三个已有数据目录沿用原路径；旧的共享密码登录不再使用。

首次启动尚无账号时，打开应用会进入注册页，填写用户名、密码和确认密码即可创建首个账号，并自动登录。数据库已有账号后，网页注册入口自动关闭，后续进入登录页。没有默认账号或默认密码。

### 已有增强镜像时，只更新登录与品牌

如果本机已经有完整的 `pi-web:custom` 镜像，这次登录和品牌更新只需要构建网关，再复用已有后端镜像启动。不要为此重新下载 LibreOffice、Python 或浏览器依赖：

```sh
docker compose -f deploy/custom/compose.yaml build gateway
docker compose -f deploy/custom/compose.yaml up -d --no-build
```

`--no-build` 不会构建缺失镜像；首次部署仍使用上面的完整构建命令。更新后端基础版本或内置工具时，才重新构建 `pi-web`。

如果完整构建在 `apt-get install` 阶段报 `Unable to connect to deb.debian.org:80`，这是构建容器连接 Debian 下载站失败，不是账号网关启动错误。检查 Docker 的网络、代理及 DNS；已有增强镜像时可以采用上述复用流程。不要使用 `--fix-missing` 跳过必需的 Office 包。

## 首次注册与账号维护

首次使用直接通过网页注册，无需运行创建账号命令。用户名为 1–80 个字符，首尾不能有空格；密码至少 8 个字符，最多 1024 个 UTF-8 字节。首个账号拥有实例的完整访问权限，首次部署应先由管理员完成注册，再开放给其他使用者。

如需由管理员添加其他账号，仍可在交互式终端执行下面的可选命令。用户名作为参数，密码按提示输入两次，不回显，也不写入命令行或环境变量。

```sh
docker compose -f deploy/custom/compose.yaml exec gateway node cli.mjs create-user operator
```

重置已有账号的密码：

```sh
docker compose -f deploy/custom/compose.yaml exec gateway node cli.mjs reset-password operator
```

重置密码会撤销该账号的全部会话；已经打开的聊天、终端和文件事件流最多 1 秒内断开。页面再次请求 API 或重新获得焦点时返回登录入口。左侧栏底部显示当前用户名与退出按钮；退出只撤销当前浏览器会话。

这里的登录会话与聊天会话分开：到期或退出不删除聊天、项目和文件，不发送停止 AI 任务的指令，也不清理浏览器中已保存的草稿。正常运行的 AI 任务继续在后端执行，重新登录后返回原会话地址。上游仅保存在内存中的新会话草稿、附件等内容无法保证跨页面跳转保留；网页终端也沿用上游的无人连接 2 分钟后回收规则。

**所有账号共享同一实例的聊天、项目、文件和模型配置，并有相同权限。**本部署提供访问认证，不提供用户数据隔离。需要相互隔离时，使用独立应用实例及数据目录。

## 账号密码保存在哪里

| 宿主机目录 | 容器路径 | 用途 |
| --- | --- | --- |
| `deploy/custom/volumes/auth-data` | 网关 `/data` | `auth.sqlite`：账号、密码哈希、会话与验证码 |
| `deploy/custom/volumes/agent-data` | 后端 `/home/node/.pi/agent` | 聊天、模型配置、提供商凭据、扩展和应用状态 |
| `deploy/custom/volumes/cwd-data` | 后端 `/home/node/pi-cwd` | 默认工作目录和生成文件 |
| `deploy/custom/volumes/workspace` | 后端 `/workspace` | 项目代码与文档 |

账号库只挂载给网关，不挂载给后端 Agent 或终端。数据库保存带随机盐的 Argon2id 密码哈希，参数为 19 MiB、2 次迭代、并行度 1，不保存明文密码。浏览器持有 HttpOnly、SameSite=Strict 会话 Cookie；数据库只存随机会话标识的 SHA-256 摘要，默认有效 30 天。修改有效期后，已有登录仍保留原到期时间，重新登录后使用新有效期。四位图片验证码 3 分钟内有效，只能使用一次。

数据目录已被 Git 忽略，也不进入镜像。重建镜像、重启或 `docker compose down` 不会删除这些宿主机文件。备份前停止服务，再备份完整的 `deploy/custom/volumes/`，包括 SQLite 可能存在的 `-wal`、`-shm` 文件；恢复时保留目录所有权和权限。不要把实际数据库、提供商凭据或密码提交到仓库。

## 域名、HTTPS 与端口

部署设置可以放在根目录 `.env`，Compose 从仓库根目录启动时自动读取。`.env` 中已有的旧 `PI_WEB_PASSWORD` 会被本配置忽略，可以移除。

```dotenv
PI_WEB_PORT=30141
HENGSHU_BIND_ADDRESS=0.0.0.0
HENGSHU_PUBLIC_ORIGIN=
HENGSHU_SESSION_SECONDS=2592000
PI_WEB_BASE_IMAGE=ghcr.io/agegr/pi-web:0.20.0
PLAYWRIGHT_CLI_VERSION=latest
```

- 不设置公共源时，只接受 `localhost` 和 IP 地址形式的 HTTP Host，适用于可信局域网。
- 使用域名或 HTTPS 时，设置唯一的公共源，例如 `HENGSHU_PUBLIC_ORIGIN=https://hengshu.example.com`，不要附加路径。浏览器必须从这个源访问。网关根据该配置设置 Secure Cookie，不依赖客户端提交的 `X-Forwarded-Proto`。
- HTTPS 由外部反向代理终止。代理应保留浏览器原始 Host/Origin，不缓冲 SSE 响应，并允许最长 100 MB 的文件上传。仅同机反代访问时，可设置 `HENGSHU_BIND_ADDRESS=127.0.0.1`。
- HTTP 不加密密码及会话，只用于可信局域网。公网使用 HTTPS。
- 按公共源命名 Cookie 能避免两个网关误用登录状态，但浏览器仍会向同一主机的其他端口发送 Cookie。需要与同机其他服务隔离凭据时，使用独立主机名与 HTTPS。

## 品牌资源与升级

登录页和 Logo 来自本地 `dsh-web-custom` 参考实现，保留 MIT 许可于 `gateway/LICENSE.reference`。此仓库不读取、不迁移该项目实际账号库或密钥。

品牌代码位于 `gateway/public/`。网关覆盖已有图标路径和 manifest，只在应用根页面注入品牌 CSS/JS，界面产品名统一为“衡枢”。浏览器标题适配保留上游的逻辑读写值，避免其标题观察器反复改名。聊天空白页隐藏整块品牌区域，包括 Logo、名称及版本信息，保留项目选择与输入框。

包名、环境变量、命令、技术路径、API 标识、聊天消息、终端输出和用户文件保留原值。会话 HTML 导出与用户 HTML 预览不注入脚本。界面层定制依赖上游 CSS 类名，Service Worker 的缓存适配也依赖上游脚本结构，升级镜像后需要验证：登录/退出、标题是否稳定、两种侧栏布局、聊天空白页、设置与项目信任提示、PWA 图标与离线页、SSE、文件上传下载。

基础镜像的默认值统一在 `deploy/custom/compose.yaml` 中设置，当前为 `ghcr.io/agegr/pi-web:0.20.0`；Dockerfile 仅接收 `PI_WEB_BASE_IMAGE` 构建参数。应用直接复用上游镜像的已编译产物；本地 Next.js 源码不会进入增强镜像。网关使用独立的 Node.js 24 镜像和锁定依赖，不改变根目录依赖。更改品牌或网关后重建网关即可：

```sh
docker compose -f deploy/custom/compose.yaml up --build -d gateway
```

单独构建后端增强镜像时必须显式传入基础镜像；`docker build` 不会读取 Compose 配置或根目录 `.env`：

```sh
docker build -f deploy/custom/Dockerfile -t pi-web:custom \
  --build-arg PI_WEB_BASE_IMAGE=ghcr.io/agegr/pi-web:0.20.0 .
```

## 内置工具

后端增强镜像继续提供以下工具：

- LibreOffice、中文和拉丁字体，可无界面转换 Office 文档。
- Python 3.12 虚拟环境 `/opt/python`，`python`、`python3`、`pip`、`pip3` 默认指向该环境；pip 包复用 `scripts/python/requirements.lock`，覆盖 Office、PDF、图片及常用数据处理库。
- `pypandoc_binary` 自带 Pandoc，可通过 `import pypandoc` 转换 Markdown、HTML、Word 等文档。
- 全局 `@playwright/cli` 与 Chromium，浏览器位于 `/opt/playwright-browsers`，普通 `node` 用户可以使用。

Python、npm、apt 下载使用独立 BuildKit 缓存。修改 Python 锁文件不会使浏览器安装层失效。后端专属 `Dockerfile.dockerignore` 仍只允许 Python 锁文件进入构建上下文，网关使用自己的构建上下文。升级基础镜像时确认 Debian 12、默认 `node` 用户以及 Python、LibreOffice 和浏览器可用。

`PLAYWRIGHT_CLI_VERSION=latest` 仅在安装层执行时解析；若要强制重新解析，执行：

```sh
docker compose -f deploy/custom/compose.yaml build --no-cache pi-web
```

## 验证网关

验证使用独立测试镜像，不接触实际账号数据，也不启动 Next.js 构建：

```sh
docker build --target test -t hengshu-gateway:test deploy/custom/gateway
docker run --rm hengshu-gateway:test
docker compose -f deploy/custom/compose.yaml config --quiet
```

测试涵盖首次网页注册、并发注册仅创建一个账号、已有账号关闭注册、账号持久化、哈希存储、会话撤销、验证码一次性/过期、Host/Origin、登录限流、会话链接返回、上传、SSE 和密码重置后的流关闭。
