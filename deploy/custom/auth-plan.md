# Docker 衡枢定制实施计划

> 执行方式：在当前会话按 executing-plans 实施；用户已明确批准实施，不再询问执行方式。仅修改 deploy/custom，不创建 worktree 或 Git 提交。

**目标：** Docker 部署独立认证与衡枢品牌，上游应用与本地开发行为保持原样。
**设计：** [auth-design.md](auth-design.md)。
**技术：** Node.js 24、SQLite、Argon2id、sharp、HTTP 流式代理、原生浏览器脚本。

## 全局约束

- 账号库 /data/auth.sqlite，宿主机 ./volumes/auth-data，仅网关挂载。
- Argon2id 19 MiB / 2 次 / 并行度 1，密码 8 字符至 1024 UTF-8 字节。
- 256 位随机 Cookie、数据库存摘要、30 天到期；退出/重置后最长 1 秒终止旧流。
- 仅根页面注入品牌；用户文档、聊天、终端和技术路径原样保留。
- 自定义 Compose 独立启动，不依赖根 Compose 的密码变量。

## 审阅重点

同域不同端口的 Cookie 隔离；CLI 与网关并发写库；退出后旧 SSE 断开；非根 HTML 原样传递；标题观察器不能产生循环。

## 任务 1：账号、会话及网关

文件：`gateway/store.mjs`、`gateway/server.mjs`、`gateway/proxy.mjs`、`gateway/captcha.mjs`、`gateway/cli.mjs`、`gateway/package.json`、锁文件及 `gateway/*.test.mjs`。

接口：`openStore(databasePath)` 返回账号验证、会话创建/读取/删除/清理、关闭数据库方法；`createGateway(options)` 返回 HTTP Server 与 close 方法，options 提供 databasePath、upstream、publicOrigin。

- [x] 先写真实 SQLite 与 HTTP 集成测试：账号持久化、错误密码、密码重置撤销、验证码一次性、CSRF、Host、登出、匿名 API、上传、SSE、重置后旧流关闭、HTML 导出原样透传。
- [x] 运行 `node --test deploy/custom/gateway/*.test.mjs`，确认新功能缺失导致失败。
- [x] 实现账号存储、认证路由、交互式账号 CLI、受控并发、限流与流式代理。
- [x] 同命令通过所有测试。

## 任务 2：页面与品牌

文件：`gateway/page.mjs`、`gateway/public/brand.js`、`gateway/public/brand.css`、`gateway/public/logo.png`、参考代码许可证。

消费任务 1 的 REST 会话与验证码接口。复用 DSH 登录和首次注册页面，仅无账号时允许注册，创建成功后自动登录；注入脚本适配 React 动态界面与标题行为。

- [x] 增加页面和根页面注入的断言，确认目标行为缺失时失败。
- [x] 复用参考页面与 Logo，提供衡枢产品名称、PWA/图标、用户名和退出入口。
- [x] 浏览器验证标题稳定、聊天与代码不被改写、桌面/窄屏布局及验证码。

## 任务 3：Docker 与交付

文件：`gateway/Dockerfile`、`.dockerignore`、`compose.yaml`、`README.md`。

- [x] 独立 Compose：只网关公开端口，pi-web 数据挂载维持原路径，账号目录独立。
- [x] Docker 构建并使用临时数据、独立项目名和端口验证账号初始化、登录与代理。
- [x] 运行网关测试、Compose 配置检查、适用的静态检查和独立代码审阅。
- [x] 更新操作说明、记录验证结果，输出中文 Commit 建议，不提交。

## 执行记录

- 用户已批准设计；当前分支 feat/custom-login，已有 30141 容器运行，验证不替换它。
- 工作区与提交要求以用户为准：在当前目录仅改 deploy/custom，不运行技能的自动提交或修改 .gitignore 的脚本。

- 验证结果：Docker 网关全套 13/13 测试通过；ESLint、TypeScript 检查、Compose 配置检查和生产网关镜像构建通过。
- 浏览器验证：登录页宽/窄布局与密码显隐，两种侧栏 Logo、聊天空白页、用户名/退出入口及首次加载标题稳定；用户输入中的 pi-web/pi 与 .pi 路径保持不变。
- 审阅问题已修复：会话链接返回、当前离线缓存保留、长请求等待、失效会话回到登录页、品牌作用范围和版本名；React 元数据直接写入标题另有回归用例。
- 测试证明原 30 秒超时返回 502，修复后 31 秒业务请求完成；旧密码验证在密码重置后不能再创建会话。
- 交付保留现有分支与未提交文件，按用户要求不提交、不合并、不推送。
- 后续更正首次使用流程：复用参考插件的网页注册页，仅空账号库开放注册，注册后自动登录，已有账号后关闭入口；CLI 用于可选添加账号及密码重置。
- 首次注册更正已通过完整网关测试及独立临时实例验证：并发仅创建一个首个账号、30 天自动登录、关闭注册与安全回跳均通过；实际账号库未重建。
