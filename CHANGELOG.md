# 变更日志

本项目所有值得记录的变更。
格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。

> 项目曾用名 `doubao-openai-bridge`，v0.3.0 起改名为 `doubao2api`。

---

## [未发布]

### 计划中
- 调用明细日志（当前只有计数，没有每次请求的模型/耗时记录）
- `cli/dob.js reset-password` —— 忘记管理员密码时不用删 `users.json` 丢全部用户
- session 持久化（现在存内存，重启即失效）

---

## [0.4.0] - 2026-11-14

引入完整用户系统，前端换成白色简洁风。这是第一次把"谁能用"和"怎么用"分开。

### 新增

- **用户系统**（`src/store/users.js`）
  - 用户名 + 密码登录，密码用 scrypt 加盐哈希，不存明文
  - 角色 `admin` / `user`，普通用户看不到用户管理页，接口返回 403
  - 首次部署自动创建 `admin`，14 位随机密码打印到终端方框
  - **没有注册接口**，新用户只能管理员在后台添加（可自动生成密码）
  - 删用户 / 改密码会立即踢掉该用户所有会话
  - 至少保留一个管理员，删最后一个会被拒绝
- **登录页**（`public/app.js` 的 `renderAuth`）：用户名密码表单，错误抖动提示
- **用户管理页**：列表、添加、重置密码、删除
- `src/auth/session.js`：内存 session（7 天 TTL）+ `revokeUserSessions`
- 14 个新测试（密码哈希、用户名校验、管理员保护等）

### 变更

- 前端整体换成**白色简洁主题**：浅灰底 + 白卡片 + 细边框 + 极轻阴影，主色改靛蓝紫渐变
- 侧边栏底部显示「当前豆包账号 + 当前系统用户」
- 豆包扫码从「登录方式」降级为「登录后的绑定操作」，挪到账号页

### 破坏性变更

- **移除了「管理口令」机制**（`data/config.json` 的 `adminPassword` 字段已废弃，代码不再读取）
- 登录接口从 `POST /api/admin/login` 改为 `POST /api/auth/login`
- session cookie 名从 `dob_admin` 改为 `dob_session`
- 扫码接口 `/api/admin/qr*` 现在需要登录
- **所有旧 session 失效**，升级后需重新登录
- 首次升级时会自动创建 `admin` 账号，密码打印在终端（只此一次）

### 修复

- 用量统计的「今日」改用本地日期（之前用 UTC，东八区晚上 8 点后会算到第二天）

---

## [0.3.0] - 2026-11-13

前端从多页静态页重做成单页应用。

### 新增

- **SPA 架构**：hash 路由（`#/overview` `#/accounts` `#/keys` `#/settings`），无刷新切换
- **设计系统**（`public/style.css`）：CSS 变量、玻璃拟态、渐变光晕
- **组件库**（`public/ui.js`）：内联 SVG 图标、Toast、Modal、数字滚动、剪贴板降级
- 登录页左右分栏：品牌区 + 扫码区，二维码带扫描线动画，三步状态机
- 概览页：四张统计卡（数字滚动）、7 天调用柱状图（今天高亮）、接口地址一键复制
- API Key 页：每日额度进度条
- 移动端：侧边栏变底部 tab bar，统计卡 2×2
- 扫码成功后**直接签发管理会话**（能扫码进豆包账号的人就是账号主人，信任传递合理）
- `scripts/` 开发辅助：CDP 截图、console 错误检查

### 变更

- 项目改名 `doubao-openai-bridge` → `doubao2api`
- 前端从 `admin.html` / `login.js` / `admin.js` 三个文件合并为 `index.html` + `app.js`
- `/admin` 路由改为返回 SPA 入口

### 破坏性变更

- 删除 `public/admin.html`、`public/admin.js`、`public/login.js`

### 修复

- CookieJar 的 `set()` 没给 domain 默认值时，`key()` 算出来和 `parseSetCookie` 不一致，导致 `Max-Age=0` 删不掉 cookie

---

## [0.2.0] - 2026-11-13

从"能跑的命令行工具"变成"有界面的服务"。改动最大的一版。

### 新增

- **前后端分离**：`public/` 纯静态前端 + REST 管理 API
- **豆包扫码登录**（`src/auth/qrlogin.js`）：不再依赖客户端 CDP 导凭证，网页就能扫码绑定
- **cookie jar**（`src/auth/cookiejar.js`）：扫码链路需要保持 cookie 连续
- **API Key 系统**（`src/store/apikeys.js`）：只存 sha256，支持启停、删除、每日额度、调用计数
- **多账号**（`src/store/accounts.js`）：可绑多个豆包账号，一键切换
- **账号保活**：定时（默认 30 分钟）探测豆包登录态，失效打标记
- **OpenAI Responses 协议**：`POST /v1/responses`，含完整流式事件序列
- **Anthropic Messages 协议**：`POST /v1/messages`，Claude Code / Claude SDK 可直接接
- JSON 存储层（`src/store/db.js`）：进程内缓存 + 临时文件 rename 的原子写
- 管理台：账号管理、Key 管理、端点展示

### 变更

- 三套协议共用 `src/protocols/core.js` 的归一化层
- 请求体精简：去掉客户端原始的 `general_task_param`（含本机工作区路径），`agent_mode` 设 `0` 依然可用 → 服务不再绑任何本机路径
- 每次请求新建豆包会话（`local_conversation_id` + `need_create_conversation`），无状态、并发安全

### 破坏性变更

- 移除 v0.1 的单账号 `data/cookies.json` / `data/identity.json` 读取逻辑（文件保留但不再使用）
- 移除 `config.apiKey`，改为 API Key 表

### 修复

- **扫码轮询报 `error_code 2035 非法请求`**：带上 `passport_csrf_token` 会触发，轮询前过滤掉所有 `passport_csrf*` cookie 后正常
- 扫码缺 `next` 参数报「缺少参数」：必须带 `next=https://www.doubao.com/chat`

### 技术发现

- `check_qrconnect` 每次响应都会刷新 `passport_csrf_token`，但请求里带上它就报错——是"下发了但别带回来"的奇怪设计
- 手机端确认走 `passportApi.confirmLogin({decision:1, token, csrf_token, csrf_ts})`

---

## [0.1.0] - 2026-11-13

初版。目标只有一个：把豆包里的模型变成 OpenAI 接口。

### 新增

- 逆向 `POST /chat/completion` 接口，SSE 流式解析
- 模型列表拉取（`/alice/slot/action_bar_v3/brief_list`）+ 内置兜底表
- `GET /v1/models`、`POST /v1/chat/completions`（流式 + 非流式）
- OpenAI `messages` 拍平成豆包单轮 prompt（system / 历史 / 当前问题）
- `reasoning_effort` 映射到豆包推理档位（3/4/5/6/7）
- CLI：`login`（从客户端 CDP 导 cookie）、`doctor`（自检）、`models`
- 16 个单元测试

### 技术发现（决定了整个项目形态）

- **上游不校验 `a_bogus` 签名**。实测四种情况——不带、带真签名、带假签名 `FAKE1234567890`、只带 `msToken`——全部正常返回 200。这推翻了最初"必须逆向字节风控"的判断，让项目得以零依赖
- `last_message_index` 必须是 `null`，传 `0` 报 `710020202 invalid param`
- 新建会话靠 `client_meta.local_conversation_id`（`local_<ts>`），缺了没法建
- `model_item_key` 要在 `option.model_config` 和 `option.aggregate_params` 各写一遍
- 客户端请求里的 `general_task_param` 可以整个删掉，`agent_mode: 0` 仍正常工作

### 已知问题

- 依赖客户端以 `--remote-debugging-port` 启动才能导凭证
- 单账号，无多用户概念
- 只有 OpenAI Chat 一套协议

---

## 版本对照

| 版本 | 日期 | 一句话 |
|---|---|---|
| 0.1.0 | 2026-11-13 | 能跑了：CLI + OpenAI Chat，发现不用签名 |
| 0.2.0 | 2026-11-13 | 有界面了：扫码登录 + API Key + 三套协议 |
| 0.3.0 | 2026-11-13 | 好看了：SPA + 深色主题，改名 doubao2api |
| 0.4.0 | 2026-11-14 | 能管人了：用户系统 + 白色主题 |
