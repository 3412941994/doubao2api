# doubao2api · 开发文档

> 给接手这个项目的下一个 agent / 开发者的完整说明。
> 读完这份文档，你应该能：跑起来、改得动、知道哪里有坑、知道下一步该做什么。
>
> 最后更新：2026-11-14 · 对应版本 v0.4.0

---

## 0. 一句话说清这个项目

把**豆包工作（DoubaoWork）**客户端里能用的模型（含 DeepSeek V4.1 Flash、Kimi K3.1 Pro、GLM 5.3 等第三方模型），通过逆向的 Web 接口转成**标准 OpenAI / Anthropic 协议**对外提供，附带登录系统、API Key 管理和网页控制台。

```
OpenAI 客户端 ─┐
Claude 客户端 ─┼─▶ 本服务 :8787 ──▶ www.doubao.com（客户端同款接口）
浏览器        ─┘
```

**核心事实**：上游接口**不校验 `a_bogus` 签名**（实测），所以整个项目零依赖、纯 Node.js，不需要逆向字节的风控算法。这是本项目能成立的前提，详见 §5。

---

## 1. 技术栈与约束

| 项 | 值 | 说明 |
|---|---|---|
| 运行时 | Node.js >= 20（开发用 26.12） | 依赖全局 `fetch`、`AbortSignal.timeout`、`AbortSignal.any` |
| 语言 | 纯 JavaScript (ESM) | 无 TypeScript，无构建步骤 |
| 依赖 | **零第三方依赖** | `package.json` 的 `dependencies` 是空的，别加 |
| 框架 | 无 | HTTP 用 `node:http` 手写路由 |
| 前端 | 原生 JS + CSS | 无框架无打包，`public/` 直接静态托管 |
| 存储 | JSON 文件 | `data/*.json`，原子写（临时文件 + rename） |
| 代码量 | 约 5200 行 | 后端 ~2200，前端 ~1950，测试 ~420 |

**为什么零依赖**：部署即拷贝，`node src/index.js` 就能跑；也避免供应链风险。加依赖前请想清楚。

---

## 2. 目录结构与文件职责

```
doubao2api/
├── src/
│   ├── index.js            (91)  入口：启动 HTTP + 首次创建管理员 + 豆包账号保活定时器
│   ├── server.js          (450)  全部 HTTP 路由：静态站 / 登录 / 管理 API / 三套协议端点
│   ├── config.js           (86)  配置加载（env > data/config.json > 默认值）+ 路径常量
│   ├── logger.js           (23)  分级日志
│   │
│   ├── auth/
│   │   ├── session.js      (94)  系统登录会话（内存 token）
│   │   ├── qrlogin.js     (217)  豆包扫码登录：取二维码 / 轮询 / 换用户信息
│   │   └── cookiejar.js   (114)  cookie 容器 + Set-Cookie 解析
│   │
│   ├── store/
│   │   ├── db.js           (46)  JSON 存储基座（读缓存 / 原子写 / mutate）
│   │   ├── users.js       (153)  系统用户 + scrypt 密码哈希 + 首次建管理员
│   │   ├── accounts.js    (107)  豆包账号（cookie + 设备指纹），多账号
│   │   └── apikeys.js     (107)  API Key（只存 sha256）+ 用量统计
│   │
│   ├── upstream/                  ★ 豆包接口封装，改上游就改这里
│   │   ├── params.js       (51)  通用 query 参数拼装
│   │   ├── client.js      (108)  HTTP 客户端 + 错误类型 + 登录态校验
│   │   ├── models.js      (137)  模型列表拉取 / 缓存 / 名称解析
│   │   └── completion.js  (246)  对话请求构造 + SSE 解析 + 事件流
│   │
│   ├── protocols/                 ★ 三套对外协议
│   │   ├── core.js         (89)  输入归一化（各协议 → OpenAI messages）+ 统一执行
│   │   ├── openai-chat.js  (71)  POST /v1/chat/completions
│   │   ├── openai-responses.js (144) POST /v1/responses
│   │   └── anthropic.js   (109)  POST /v1/messages
│   │
│   └── translate/
│       ├── request.js      (69)  messages 拍平成 prompt / 推理档位映射
│       └── response.js     (62)  OpenAI 响应体构造
│
├── public/                       前端（纯静态，可独立部署）
│   ├── index.html          (16)  唯一 HTML 入口
│   ├── app.js            (1066)  SPA：路由 + 全部页面渲染 + 事件委托
│   ├── ui.js              (178)  图标 / Toast / Modal / 格式化 / 数字滚动
│   ├── api.js              (58)  后端 API 封装
│   └── style.css          (692)  设计系统（白色主题）
│
├── cli/dob.js             (174)  命令行：doctor / models / key / login
├── scripts/                      开发辅助（不属于运行时）
│   ├── shot.mjs            (51)  用 CDP 截图（登录页）
│   ├── shot-admin.mjs      (80)  登录后截图
│   └── check-console.mjs   (76)  抓页面 console 错误
│
├── test/
│   ├── basic.test.js      (143)  请求转换 / SSE 解析 / 参数拼装
│   ├── protocols.test.js  (160)  Responses & Anthropic 输入转换 / cookie jar / API Key
│   └── users.test.js      (117)  密码哈希 / 用户 CRUD / 管理员保护
│
├── data/                         运行期数据，gitignore
└── docs/
    ├── DESIGN.md                 上游协议实测记录（偏技术考古）
    ├── DEVELOPMENT.md            ← 本文件
    └── screenshots/              README 用的截图
```

---

## 3. 数据模型

全部存在 `data/*.json`，通过 `src/store/db.js` 读写（进程内缓存 + 原子写）。

### 3.1 `users.json` — 系统用户

```jsonc
{
  "users": [{
    "id": "6a8233f7b0d7919f",          // 8 字节 hex
    "username": "admin",               // 3–32 位，[a-zA-Z0-9_.-]
    "passwordHash": "scrypt$<salt>$<hash>",  // scrypt, 64 字节
    "role": "admin",                   // admin | user
    "createdAt": 1794586720219,
    "lastLoginAt": 1794586841388,
    "mustChangePassword": false        // 预留字段，当前未使用
  }]
}
```

**注意**：`listUsers()` 会剥掉 `passwordHash`，对外永远不暴露哈希。

### 3.2 `accounts.json` — 豆包账号

```jsonc
{
  "accounts": [{
    "id": "uuid",
    "name": "示例账号",
    "cookies": [ /* 31 条 {name,value,domain,path,expires,httpOnly,secure} */ ],
    "identity": {
      "deviceId": "100000000000001",   // 上游 query 的 device_id
      "webId": "7700000000000000001",  // 上游 query 的 web_id
      "webTabId": "uuid",              // 上游 query 的 web_tab_id
      "userAgent": "Mozilla/5.0 ... SamanthaDoubaoWork/2.36.11",
      "capturedAt": 1794505493577
    },
    "userInfo": { "uid": "1000000000000001", "name": "示例账号" },
    "status": "ok",                    // ok | invalid
    "lastError": null,
    "lastCheckedAt": 1794550219686
  }],
  "activeId": "uuid"                   // 当前使用的账号
}
```

### 3.3 `apikeys.json` — API Key

```jsonc
{
  "keys": [{
    "id": "ba259991ad1f1c12",
    "name": "默认",
    "keyHash": "<sha256 hex>",         // 明文不落盘
    "masked": "sk-dob--59…66B1",       // 展示用
    "createdAt": 1794547525794,
    "lastUsedAt": 1794547672419,
    "usageCount": 6,
    "quotaPerDay": 0,                  // 0 = 不限
    "dayUsage": { "2026-11-13": 6 },   // 只保留最近 30 天
    "enabled": true
  }]
}
```

### 3.4 `models.cache.json` — 模型列表缓存

```jsonc
{
  "savedAt": 1794587206947,
  "models": [{ "key": "person-deepseek-v4-1-flash-261017", "name": "DeepSeek V4.1 Flash", "itemId": 10001, "levels": [3,4,5,6,7], "defaultLevel": 5 }]
}
```
进程首次查询时加载磁盘缓存，之后有效期内从内存读取。缓存有效期为 10 分钟。并发刷新共享同一次上游请求，上游失败时回退 `BUILTIN_MODELS`。

### 3.5 `config.json` — 配置覆盖

```jsonc
{ "port": 8787, "host": "127.0.0.1", "defaultModel": "..." }
```

> ⚠️ **遗留字段**：`adminPassword` 是 v0.3 之前的"管理口令"，v0.4 换成用户系统后已废弃，代码不再读取。同理 `data/cookies.json`、`data/identity.json` 是 v0.1 的单账号遗留文件，现在都从 `accounts.json` 读。可以安全删除。

---

## 4. 后端 API 完整清单

三套鉴权：
- `/api/auth/**` — 无需登录（登录/登出/自查）
- `/api/admin/**` — 需要登录 session；部分接口需要 `role === "admin"`
- `/v1/**` — 需要 API Key（`Authorization: Bearer sk-dob-...` 或 `x-api-key`）

### 4.1 登录

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/api/auth/login` | — | body `{username, password}`，成功下发 `dob_session` cookie |
| POST | `/api/auth/logout` | — | 清 cookie + 销毁 session |
| GET | `/api/auth/me` | session | 返回当前用户 |

### 4.2 管理（需登录）

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/admin/overview` | 任意 | 概览聚合：me / accounts / auth / keys / users(仅 admin) / endpoint |
| POST | `/api/admin/password` | 任意 | 改**自己**的密码，会踢掉自己的会话 |
| GET | `/api/admin/users` | admin | 用户列表 |
| POST | `/api/admin/users` | admin | body `{username, password, role}` |
| DELETE | `/api/admin/users/:id` | admin | 删用户（不能删自己；至少留一个 admin） |
| POST | `/api/admin/users/:id/password` | admin | 重置密码 |
| PATCH | `/api/admin/users/:id` | admin | body `{role}` 改角色 |
| POST | `/api/admin/qr` | 任意 | 生成豆包扫码会话，返回 `{token, qrcode, expireAt}` |
| GET | `/api/admin/qr/:token` | 任意 | 轮询扫码状态：`new`/`scanned`/`success`/`expired`/`canceled` |
| GET | `/api/admin/accounts` | 任意 | 豆包账号列表 |
| POST | `/api/admin/accounts/:id/activate` | 任意 | 设为当前账号 |
| DELETE | `/api/admin/accounts/:id` | 任意 | 删除豆包账号 |
| GET | `/api/admin/keys` | 任意 | Key 列表（无明文） |
| POST | `/api/admin/keys` | 任意 | body `{name, quotaPerDay}`，**返回明文 key（仅此一次）** |
| DELETE | `/api/admin/keys/:id` | 任意 | 删除 |
| PATCH | `/api/admin/keys/:id` | 任意 | body `{enabled}` 启停 |

### 4.3 协议端点

| 方法 | 路径 | 协议 |
|---|---|---|
| GET | `/v1/models` | OpenAI 模型列表 |
| POST | `/v1/chat/completions` | OpenAI Chat Completions（支持 `stream`） |
| POST | `/v1/responses` | OpenAI Responses API（支持 `stream`） |
| POST | `/v1/messages` | Anthropic Messages（支持 `stream`） |

### 4.4 其它

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | `{ok, service, version}`，无鉴权 |
| GET | `/` `/login` `/admin` | 都返回 `public/index.html`（SPA） |
| GET | `/static/*` | 静态资源 |

---

## 5. 上游协议（核心，改这里之前务必读）

> 全部是 2026-11 在 DoubaoWork 2.36.11 上抓包实测的结论。详细原始记录见 `docs/DESIGN.md`。

### 5.1 通用 query 参数

几乎所有 `www.doubao.com` 接口都要带（`src/upstream/params.js`）：

```
version_code=20800&language=zh&device_platform=web&doubao_device_platform=desktop
&aid=1044603&real_aid=1044603&pkg_type=release_version
&device_id=<identity.deviceId>&pc_version=2.36.11&doubao_pc_version=2.36.11
&region=CN&sys_region=CN&samantha_web=1&web_platform=desktop
&use-olympus-account=1&runtime=web&runtime_version=3.45.3
&client_platform=pc_client&chromium_version=147.0.7727.149
&channel=win&fp=verify_<deviceId>&web_tab_id=<uuid>
&web_id=<webId>&tea_uuid=<deviceId>&tz_name=Asia/Shanghai
&msToken=<cookie 里的 msToken>
```

缺参数会报 `710020202 common invalid param`。

### 5.2 签名：**不需要**

浏览器发的请求 URL 尾部有 `&a_bogus=<140 字符>`，由 `window.bdms.frontierSign`（字节 `byted_acrawler` 体系）生成。

实测四种情况结果一致（全部 200 正常返回）：

| 请求 | 结果 |
|---|---|
| 不带 `a_bogus` | ✅ |
| 带真签名 | ✅ |
| 带假签名 `FAKE1234567890` | ✅ |
| 只带 `msToken` | ✅ |

**所以本项目不实现签名。** 如果哪天上游开始强校验，表现是对话返回 `STREAM_ERROR` 或 502——那时才需要补（`frontierSign` 是纯 JS，可 dump 到 `vm` 里跑）。

### 5.3 扫码登录

`src/auth/qrlogin.js`

```
1) 取二维码
   GET https://accounts.doubao.com/passport/web/get_qrcode/
       ?aid=1044603&app_name=doubao&service=https://www.doubao.com
       &sdk_version=2.2.11-doubao.0&device_platform=desktop&device_id=<dev>
       &language=zh&region=CN&sys_region=CN&pkg_type=release_version
       &version_code=20800&next=https://www.doubao.com/chat
   → data.qrcode (data:image/png;base64,...) / data.token / data.expire_time
   → Set-Cookie: passport_csrf_token, odin_tt

2) 轮询
   GET https://accounts.doubao.com/passport/web/check_qrconnect/?<同上>&token=<token>
   → data.status: new → scanned → confirmed

3) 手机端：豆包 App → 对话 → 右下角 + → 扫一扫 → 确认

4) confirmed 后响应 Set-Cookie 下发 sessionid / sessionid_ss / sid_tt
```

**两个必踩的坑**：

| 坑 | 现象 | 解法 |
|---|---|---|
| 轮询时带 `passport_csrf_token` | `error_code 2035 非法请求` | 轮询前过滤掉所有 `passport_csrf*` cookie |
| 缺 `next` 参数 | `error_code 3 缺少参数` | 必须带 `next=https://www.doubao.com/chat` |

另外整个扫码链路必须复用**同一个 cookie jar**（`src/auth/cookiejar.js`），否则 csrf 对不上。

### 5.4 模型列表

```
POST /alice/slot/action_bar_v3/brief_list
body: {"bot_id":"7338286299411103781","language_code":"zh"}
```

模型在 `data.entry_list[].active_switch_conf` 下，两个位置都要看：

- `menu_conf.item_list[]`（扁平）
- `menu_conf_v2.mode_list.item_list[].model_list.item_list[]`（按模式分组）

每项：

```jsonc
{
  "model_item_key": "person-deepseek-v4-1-flash-261017",
  "item_id": 10001,
  "name": "DeepSeek V4.1 Flash",
  "agent_mode": 1,
  "reasoning_effort_config": { "default_level": 5, "option_list": [{"level":3,"name":"低"}, ...] }
}
```

### 5.5 对话

```
POST /chat/completion?<通用参数>
Content-Type: application/json
→ text/event-stream
```

请求体（`src/upstream/completion.js` 的 `buildCompletionBody`）：

```jsonc
{
  "client_meta": {
    "local_conversation_id": "local_<timestamp><rand>",  // ← 新建会话的关键
    "conversation_id": "",
    "bot_id": "7338286299411103781",
    "last_section_id": "",
    "last_message_index": null,                          // ← 必须是 null，不能是 0
    "local_permissions": [...]
  },
  "messages": [{
    "local_message_id": "<uuid>",
    "content_block": [{
      "block_type": 10000,
      "content": { "text_block": { "text": "用户输入", "icon_url": "", "icon_url_dark": "", "summary": "" }, "pc_event_block": "" },
      "block_id": "<uuid>", "parent_id": "", "meta_info": [], "extra_info": {}, "append_fields": []
    }],
    "message_status": 0
  }],
  "option": {
    "agent_mode": 0,                    // 0 = 纯对话，不需要客户端工作区
    "need_create_conversation": true,
    "unique_key": "<uuid>",
    "create_time_ms": 1794504178367,
    "need_deep_think": 9,
    "sse_recv_event_options": { "support_chunk_delta": true },
    "support_lazy_fetch_stream": true,
    "model_config": {
      "model_item_key": "<模型>",
      "model_extra_params": { "total_window_size": "256000" },
      "reasoning_effort": 5
    },
    "aggregate_params": {
      "model_item_key": "<同一个模型>",   // ← 这里也要写一遍
      "mode_id": "3",
      "reasoning_effort": "5"
    }
    // ...还有 20 多个布尔/字符串字段，见代码
  }
}
```

> 客户端的原始请求还带 `general_task_param`（含本机工作区路径、沙箱 ID）。
> 实测**可以整个删掉**，把 `agent_mode` 设成 `0` 依然正常工作——这让服务不依赖任何本机路径。

SSE 事件（`parseSSE` + `streamCompletion`）：

| 事件 | 用途 |
|---|---|
| `SSE_HEARTBEAT` | 心跳，忽略 |
| `SSE_ACK` | `ack_client_meta.conversation_id` = 新建的会话 ID |
| `FULL_MSG_NOTIFY` | 用户消息回显 |
| `STREAM_MSG_NOTIFY` | 整段消息（首帧） |
| `STREAM_CHUNK` | **正文增量** |
| `STREAM_ERROR` | 错误，带 `error_code` / `error_msg` |
| `SSE_REPLY_END` | 结束，`end_type` 1/2/3 |

正文提取路径：

```
STREAM_CHUNK.data.patch_op[]
  → patch_object === 1
  → patch_value.content_block[]
  → block_type === 10000
  → content.text_block.text     // 增量文本
  → is_finish === true          // 该块结束
```

### 5.6 其它上游接口（当前未使用，可扩展）

| 用途 | 路径 |
|---|---|
| 会话列表 | `POST /im/chain/recent_conv`（cmd 3200） |
| 会话详情 | `POST /im/conversation/info`（cmd 1110） |
| 消息拉取 | `POST /im/chain/single`（cmd 3100） |
| 账号信息 | `GET accounts.doubao.com/passport/account/info/v2/` |

---

## 6. 三套协议适配

三层结构：

```
协议层 (protocols/*.js)     解析各自输入 → 归一化成 OpenAI messages
    ↓
归一化 (protocols/core.js)   messagesToPrompt() 拍平成一段 prompt
    ↓
上游层 (upstream/completion.js)  发请求 → SSE 事件流 {type:"text"|"end"|"error"}
    ↓
协议层 (protocols/*.js)     把事件流翻译回各自格式
```

### 6.1 输入归一化规则

| 协议 | 输入 | 转换 |
|---|---|---|
| OpenAI Chat | `messages[]` | 直接用 |
| OpenAI Responses | `input`（string / 数组）+ `instructions` | `instructions`→system；`input_text` 项取 `.text` |
| Anthropic | `messages[]` + `system` | `system` 支持字符串或 block 数组；`content` 支持 `text`/`image`/`tool_result` |

### 6.2 输出格式

| 协议 | 非流式 | 流式事件 |
|---|---|---|
| Chat | `chat.completion` | `data: {chunk}` … `data: [DONE]` |
| Responses | `response` 对象，`output[].content[].type=output_text` | `response.created` → `response.output_text.delta` → `response.completed` |
| Anthropic | `message` 对象，`content[].type=text` | `message_start` → `content_block_delta` → `message_stop` |

### 6.3 会话策略

默认每次请求新建临时会话，将客户端传入的历史消息拼入请求。客户端可通过 `x-doubao-conversation-id: new` 新建可复用会话，后续请求提交响应头返回的 ID。

HTTP 响应提前关闭时，服务取消整条对话链路并释放账号并发槽。流式转发遇到写入背压时等待 `drain`，会话预读阶段已取得的上游流也会随取消关闭。

---

## 7. 前端结构

纯静态 SPA，无框架无构建。

### 7.1 启动流程

```
index.html 加载 /static/app.js
  → boot()
    → API.overview()          // 探活
      → 成功：renderShell() + 15s 轮询
      → 401：renderAuth()      // 登录页
```

### 7.2 路由

hash 路由，`#/overview` `#/accounts` `#/keys` `#/users` `#/settings`。

`ALL_ROUTES` 里 `adminOnly: true` 的项按 `state.me.role` 过滤，普通用户看不到「用户」页。

### 7.3 渲染模式

**全量重渲染**：任何状态变化 → 生成 HTML 字符串 → `content.innerHTML = ...`。

- 简单，不会有状态残留 bug
- 事件全靠**事件委托**（`data-act` / `data-copy` / `data-nav`），不给元素单独绑事件
- 重渲染会丢输入焦点，所以表单类操作（登录、Modal 输入）单独处理，避免整页重绘

### 7.4 关键文件

| 文件 | 职责 |
|---|---|
| `app.js` | `state` 对象 + `renderAuth` / `renderShell` / `pageXxx` 各页面 + `onContentClick` 事件分发 |
| `ui.js` | `icon()` 内联 SVG、`toast()`、`modal()`、`fmtTime()`、`animateNumber()`、`copyText()` |
| `api.js` | 所有后端调用的薄封装 |
| `style.css` | CSS 变量设计系统，白色主题，响应式断点 900px / 520px |

### 7.5 加一个新页面

1. `ALL_ROUTES` 加一项
2. `DESCS` 加描述
3. 写 `pageXxx()` 返回 HTML 字符串
4. `renderPage()` 的映射表里注册
5. 需要交互就在 `onContentClick` 的 `switch` 里加 case

---

## 8. 开发流程

### 8.1 本地起服务

```bash
node src/index.js
# 或开发时自动重启（Node 20+ 原生 watch）
node --watch src/index.js
```

**注意**：没有热重载，改后端必须重启。改前端（`public/`）刷新浏览器即可，但 `app.js` 有模块缓存，建议 Ctrl+Shift+R。

### 8.2 首次启动会做什么

1. 建 `data/` 目录
2. 若无管理员 → 创建 `admin` + 随机密码，打印方框
3. 若无 API Key → 生成一个默认 Key 并打印
4. 启动 HTTP 监听
5. 注册保活定时器（默认 30 分钟探一次豆包登录态）

### 8.3 调试上游（重要）

抓包靠豆包工作客户端的 CDP。步骤：

```powershell
# 1. 完全退出客户端，带调试端口启动
& "$env:LOCALAPPDATA\DoubaoWork\Application\app\DoubaoWork.exe" --remote-debugging-port=9222
```

```bash
# 2. 列页面
curl -s http://127.0.0.1:9222/json/list
```

然后可以用 `scripts/` 下的脚本，或者写个临时 CDP 脚本（参考 `scripts/check-console.mjs` 的连接方式）：

```js
const ver = await (await fetch("http://127.0.0.1:9222/json/version")).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl);
// send("Target.createBrowserContext") → createTarget → attachToTarget
// 然后 Network.enable 抓请求，Runtime.evaluate 执行 JS
```

常用手法：
- **抓完整请求体**：`Network.requestWillBeSent` 的 `params.request.postData`
- **抓完整 URL（含签名）**：同上 `params.request.url`（不要截断）
- **看调用栈**：`params.initiator.stack.callFrames`（注意会被监控 SDK 包一层）
- **在页面上下文执行**：`Runtime.evaluate({expression, returnByValue:true})`

### 8.4 截图（改 UI 后更新文档图）

```bash
export DOB_SHOT_PASS="<管理员密码>"

node scripts/shot.mjs docs/screenshots/login.png 5000                    # 登录页
node scripts/shot-admin.mjs docs/screenshots/overview.png 8787 "#/overview" 1100 1150
node scripts/shot-admin.mjs docs/screenshots/users.png    8787 "#/users"    1100 720
node scripts/shot-admin.mjs docs/screenshots/mobile.png   8787 "#/overview" 390  844
```

参数顺序：`输出路径 端口 hash 宽 高`。

### 8.5 跑测试

```bash
node --test                    # 全部
node --test test/users.test.js   # 单个
```

测试用临时 `DOB_DATA_DIR`。HTTP 回归通过本机端口请求网关，豆包上游由测试模拟，覆盖三套协议、SSE 背压和客户端断开后释放账号并发槽。改核心逻辑请同步补测试。

### 8.6 加一个新模型能力（例如图片输入）

1. `translate/request.js` 的 `contentToText()` 现在把 `image_url` 压成 `[图片]`，要真正传图得改这里 + `buildCompletionBody` 的 `content_block`
2. 上游 block 类型需要抓包确认（`block_type` 不只是 10000）
3. `protocols/core.js` 的 `anthropicToMessages` / `responsesToMessages` 也要同步

### 8.7 加一个新协议（例如 Gemini）

1. 新建 `src/protocols/gemini.js`，导出一个 `handleGemini(payload, {signal})`
2. 用 `core.normalize()` 把输入转成 OpenAI messages，`core.run()` 拿事件流
3. 返回 `{ body }` 或 `{ stream: true, sse: async function* }`（参考 `openai-chat.js`）
4. `server.js` 加一条路由 + 在 `handleProtocol` 的 switch 里加分支
5. 补测试

---

## 9. 已知坑与注意事项

### 9.1 上游相关

| 坑 | 说明 |
|---|---|
| `a_bogus` 不校验 | 但上游随时可能改，`doctor` 是第一个该跑的东西 |
| `last_message_index` 必须 `null` | 传 `0` 报 `710020202 invalid param` |
| `local_conversation_id` 必须带 | 缺了没法新建会话 |
| `model_item_key` 要写两处 | `model_config` 和 `aggregate_params` 各一份 |
| 轮询扫码剔除 csrf cookie | 否则 `2035 非法请求` |
| 响应头 `content-type` 必须是 `text/event-stream` | 否则说明被降级/拦截了 |
| 账号额度 | 第三方模型按次消耗账号额度，`STREAM_ERROR` 可能是额度耗尽 |

### 9.2 代码相关

| 坑 | 说明 |
|---|---|
| `store/db.js` 是进程内缓存 | 多进程同时写会互相覆盖，**不要起多实例** |
| session 在内存 | 服务重启后所有登录态失效，用户要重新登录 |
| 扫码会话在内存 | 进程重启后未完成的扫码作废 |
| `data/` 不能提交 | `.gitignore` 已配，但别手滑 `git add -f` |
| 前端全量重渲染 | 表单输入时不要触发 `renderPage()`，会丢焦点 |
| `AbortSignal.any` | 需要 Node 20+，低版本会炸 |

### 9.3 安全边界

| 面 | 现状 |
|---|---|
| 管理 API | session token，7 天，HttpOnly cookie |
| 扫码接口 | 需要登录（v0.4 起），不再是公开接口 |
| 协议端点 | API Key，可设每日额度 |
| 静态站 | 公开 |
| 凭证 | `data/` 明文，靠文件权限 |
| 监听地址 | 默认 `127.0.0.1`，改 `0.0.0.0` 前请自行评估 |

---

## 10. 扩展路线（按优先级）

| # | 事项 | 说明 |
|---|---|---|
| 1 | **调用日志** | 记录每次请求的 key / 模型 / 耗时 / 是否流式，前端加一页。当前只有计数，没有明细 |
| 2 | **忘记密码 CLI** | `node cli/dob.js reset-password <user>`，免得删 `users.json` 丢所有用户 |
| 3 | **多进程/持久化 session** | 现在 session 在内存，重启全掉。可换成 SQLite 或写文件 |
| 4 | **tools / function calling** | 上游没有通用工具协议，需要先摸清 `action_bar` 和技能体系，工作量大 |
| 5 | **图片输入** | 见 §8.6 |
| 6 | **用量按 Key 隔离到用户** | 现在 Key 是全局的，多用户场景下应该归属到创建者 |
| 7 | **Docker 化** | 零依赖，一个 `FROM node:22-alpine` + `COPY` 就够，但要注意 `data/` 挂载 |
| 8 | **前端独立部署** | `public/` 是纯静态，改 `api.js` 的 base URL 就能扔到 Nginx/CDN |

---

## 11. 交接检查清单

接手后按顺序确认：

- [ ] `npm test` 全绿
- [ ] `node src/index.js` 能起来，终端打印 `服务已启动`
- [ ] `curl http://127.0.0.1:8787/health` 返回 `{"ok":true,...}`
- [ ] 浏览器打开 `http://127.0.0.1:8787/`，能用 `data/users.json` 里的账号登录
- [ ] 登录后「账号」页能看到已绑定的豆包账号，状态「登录态有效」
- [ ] `node cli/dob.js doctor` 全部 `[ok]`
- [ ] 管理台生成一个 Key，用 curl 打 `/v1/chat/completions` 能拿到回答
- [ ] 读一遍 `docs/DESIGN.md`，理解为什么不需要 `a_bogus`

**最容易踩的三个坑**（按踩中概率排序）：
1. 改完后端忘了重启
2. 动上游请求体时漏了 `local_conversation_id` 或把 `last_message_index` 写成 `0`
3. 加依赖（项目约定零依赖）

---

## 12. 附：常用命令速查

```bash
# 启动
node src/index.js

# 自检
node cli/dob.js doctor

# 列模型
node cli/dob.js models

# 命令行发 Key
node cli/dob.js key

# 从客户端导入豆包凭证（备用通道）
node cli/dob.js login

# 测试
node --test

# 截图
DOB_SHOT_PASS=xxx node scripts/shot-admin.mjs out.png 8787 "#/overview" 1100 1150

# 抓页面 console 错误
node scripts/check-console.mjs "http://127.0.0.1:8787/" 5000

# 健康检查
curl -s http://127.0.0.1:8787/health

# 登录拿 cookie
curl -c /tmp/ck.txt -X POST http://127.0.0.1:8787/api/auth/login \
  -H "Content-Type: application/json" -d '{"username":"admin","password":"xxx"}'

# 用 cookie 调管理接口
curl -b /tmp/ck.txt http://127.0.0.1:8787/api/admin/overview
```
