# Docker 衡枢登录与品牌定制设计

## 目标与范围

只修改 `deploy/custom/`。沿用上游已编译的应用镜像，不修改或重新编译根目录的 Next.js 应用，不改变本地 `npm run dev` 的行为，不创建 Git 提交。

登录及首次注册页参考 `deepseek-harness/local-plugins/dsh-web-custom` 的衡枢页面与 PNG Logo，保留浅绿配色、响应式双栏、密码显隐、登录时的四位一次性图片验证码及验证码刷新交互。Docker 界面中的产品名称统一为“衡枢”。现有账号不自动迁移，不读取或复制 DSH 的实际数据库、密钥和密码。

## 方案选择

采用前置认证网关：浏览器 → 衡枢网关 → 上游 pi-web 容器。用户已经接受前置网关方向，并要求只在 Docker 部署时生效。

- 修改上游组件和认证模块需要持续合并补丁，也不符合不修改上游源码的要求，排除。
- 引入完整身份管理系统增加独立服务和运维配置；本次已有本地账号页面，暂不采用。
- 独立网关负责本地认证、静态品牌资源和页面定制，继续复用上游构建产物，作为本次方案。

## 容器与网络

新增独立 Node.js 24 网关镜像，使用运行时提供的 SQLite 和 Argon2id。验证码 PNG 渲染使用独立、锁定版本的 sharp 依赖，不改变根目录依赖。

自定义 Compose 改为可独立启动的完整配置，使用 `docker compose -f deploy/custom/compose.yaml up --build -d`，不再合并根 Compose。原因是根文件的必填密码插值发生在合并之前，仅覆盖环境变量仍会要求旧密码。构建上下文指向仓库根目录，数据路径相对于本文件。

宿主机原来的 30141 端口映射交给网关；pi-web 服务取消宿主机端口映射，通过 Compose 网络供网关访问。保持 pi-web 原有联网能力，供模型和工具使用。网关关闭上游内置密码校验，同时配置受信任的 Host。验证使用独立 Compose 项目和临时端口，不停止当前正在运行的 30141 容器。

HTTP 入口兼容现有局域网部署；HTTPS 入口通过明确配置公共地址开启 Secure Cookie，不信任客户端任意提交的代理头。请求 Host 必须属于配置的公共地址或明确允许的本地入口；状态变更要求同源 Origin。登录会话覆盖页面、API、终端和文件事件流，认证失败的 API 返回 401 JSON，页面重定向到登录页。聊天 SSE、上传和下载保持流式传输，客户端关闭时终止对应上游请求。

## 账号与会话

宿主机数据目录为 `deploy/custom/volumes/auth-data/`，仅挂载给网关容器；容器内账号库位于 `/data/auth.sqlite`。此目录已被现有 Git 忽略规则覆盖，不加入镜像构建上下文，也不挂载给 pi-web 的 Agent 或终端。

SQLite 存储用户名、随机盐、Argon2id 哈希、创建时间和服务端会话。密码参数使用 19 MiB 内存、2 次迭代、并行度 1，至少 8 个字符、最多 1024 UTF-8 字节。只借用 DSH 的实现思路，不复用其用户数据库。

浏览器 Cookie 只携带 256 位随机会话标识，数据库只存标识的 SHA-256 摘要；Cookie 使用 HttpOnly、SameSite=Strict、Path=/，HTTPS 时使用 Secure。会话默认绝对有效期为 30 天。修改配置不改变已有登录的到期时间，新有效期在重新登录后生效。退出删除会话；重置密码撤销该用户全部会话。网关跟踪活动代理连接，以最多 1 秒的周期重验对应数据库会话，确保退出、到期和 CLI 重置也能终止已经打开的 SSE、终端和文件事件流。过期会话定期清理；认证和验证码接口禁止缓存。

登录层仅控制访问，不删除聊天数据、不发送 AI 停止命令、不清理已保存草稿；退出与到期均保留原会话返回地址。上游自身的内存草稿和终端断连回收规则不变。

仅在账号库为空时开放首次网页注册：填写用户名、密码和确认密码，创建成功后自动登录；已有账号后关闭网页注册，不允许通过注册接口继续添加账号。判空和插入使用同一 SQL 语句，确保并发请求或不同数据库连接只能创建一个首个账号。仍提供交互式 CLI 供管理员添加账号和重置密码，密码不回显、不经过命令行参数或环境变量。所有账号具有同一实例的访问权限，本次不增加用户数据隔离。

验证码默认 3 分钟有效、一次消费，答案只存服务端；使用服务端生成的随机数字与 PNG 图片。限制验证码数量和并发密码计算，登录失败统一提示账号或密码错误；验证码错误单独提示。使用与外部 IP 头无关的有界失败限流，避免伪造转发头绕过限制。

## 品牌与退出

网关直接提供衡枢 Logo，并覆盖应用已有图标路径、favicon 和 PWA manifest。manifest 名称、浏览器标题、登录页、离线页、左上角和聊天空白页的产品名称统一为“衡枢”。两种侧栏布局均检查品牌展示；前端品牌层提供当前用户名和退出操作。

网关在应用 HTML 中注入独立 CSS/JS，在 React 渲染后按明确的界面容器替换品牌文字和无障碍标签，并跟踪动态挂载。技术路径、包名、环境变量、API 标识、工具参数、终端输出、聊天内容、用户文件及代码块均保留原值，避免破坏应用行为或改写用户内容。聊天空白页隐藏整块品牌区域，包括 Logo、名称及版本信息，保留项目选择与输入框。

品牌脚本只修改必要的文本节点和属性，不重建 React 管理的子树；账号操作使用独立挂载容器。上游会通过 MutationObserver 持续恢复 `document.title`，因此标题定制必须在应用脚本启动前安装标题写入适配，同时保持上游读写值一致，不能使用另一个观察器反复覆盖标题。HTML 改写时请求不压缩的上游响应，并移除不再有效的 Content-Length 与 ETag。

不替换上游 JavaScript 编译块的内容，不修改 Next.js 运行产物。处理上游 Service Worker 的品牌资源缓存，使更换 Logo 或退出后的页面导航回到认证入口；已有离线缓存不会包含会话 API 数据。HTML 注入只允许用于应用根页面 `/`，不能处理会话 HTML 导出或用户 HTML 文件预览；其他响应保持原内容并直接流式转发。此方式依赖上游页面的 CSS 类名，固定上游镜像版本并记录升级检查项。

## 接口

- `GET /login`：独立登录页面。
- `GET /register`：仅账号库为空时显示首次注册页，已有账号时跳转登录页。
- `POST /auth/users`：仅账号库为空时创建首个账号并自动登录，已有账号时返回 409。
- `POST /auth/challenges`：创建一次性图片验证码，返回 PNG 与 HttpOnly 验证码标识 Cookie。
- `POST /auth/sessions`：验证账号、密码和验证码，创建登录会话。
- `GET /auth/sessions/current`：读取当前账号。
- `DELETE /auth/sessions/current`：撤销当前会话并清除 Cookie。
- `GET /healthz`：仅暴露网关运行状态，不返回账号或配置信息。
- 品牌静态文件使用固定的 `/hengshu/` 前缀，其余请求经过认证后代理至 pi-web。

## 验证与交付

覆盖账号创建、密码哈希、重置密码撤销、登录成功/失败、验证码过期/重放、同源校验、Host 校验、退出与重启后持久化、匿名 API 拒绝、SSE 流式转发及上传。验证 Compose 最终配置只公开网关端口，构建网关容器并进行 HTTP 与浏览器验证，检查桌面/窄屏登录页与应用品牌显示。

更新 `deploy/custom/README.md`，提供启动、创建账号、密码重置、数据库备份及升级验证步骤。测试中不使用实际用户密码或现有数据目录，不启动或重建本地 Next.js 开发服务。完成后输出中文规范 Commit 信息供用户使用，不执行 Git 提交。

## 参考

- 本地参考插件：`deepseek-harness/local-plugins/dsh-web-custom/`。
- OWASP 密码存储：https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
- OWASP 会话管理：https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
- Node.js 24 SQLite：https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html
- Node.js 24 Crypto：https://nodejs.org/download/release/latest-v24.x/docs/api/crypto.html
