# 设计与实测记录

> 所有接口、字段、行为都是在本机豆包工作 2.36.11 上跑通的实测结论，不是推测。



---

## 一、结论先行

| 结论                                | 影响                          |
| --------------------------------- | --------------------------- |
| **`a_bogus` 签名不是必须的**             | 不用逆向字节风控，零依赖纯 Node 就能跑      |
| **模型列表有现成接口**                     | `brief_list` 直接给全量模型，含第三方模型 |
| **新建会话靠 `local_conversation_id`** | 每次请求独立会话，无状态、并发安全           |
| **扫码登录可纯 HTTP 完成**                | 不依赖客户端，网页端就能登录              |
| **轮询要剔除 `passport_csrf_token`**   | 带上它会返回「非法请求 2035」           |

---

## 二、扫码登录

### 2.1 链路

```
1) 取二维码
   GET https://accounts.doubao.com/passport/web/get_qrcode/
       ?aid=1044603&app_name=doubao&service=https://www.doubao.com
       &sdk_version=2.2.11-doubao.0&device_platform=desktop&device_id=<dev>
       &language=zh&region=CN&sys_region=CN&pkg_type=release_version
       &version_code=20800&next=https://www.doubao.com/chat
   → { data: { qrcode: "data:image/png;base64,...", token, expire_time } }
   → Set-Cookie: passport_csrf_token, odin_tt

2) 轮询状态
   GET https://accounts.doubao.com/passport/web/check_qrconnect/
       ?<同上参数>&token=<token>
   → { data: { status: "new" | "scanned" | "confirmed" | "expired" | "canceled" } }

3) 手机端
   豆包 App → 对话 → + → 扫一扫 → 确认
   手机侧调 passportApi.confirmLogin({ decision: 1, token, csrf_token, csrf_ts })

4) 确认后
   check_qrconnect 的响应 Set-Cookie 里下发 sessionid / sessionid_ss / sid_tt
```

### 2.2 坑

| 坑                | 现象                     | 解法                                     |
| ---------------- | ---------------------- | -------------------------------------- |
| 带 csrf cookie 轮询 | `error_code 2035 非法请求` | 轮询时过滤掉 `passport_csrf*`                |
| `next` 参数缺失      | 返回「缺少参数」`error_code 3` | 必须带 `next=https://www.doubao.com/chat` |
| cookie 不连续       | 拿不到登录态                 | 整个扫码会话复用一个 cookie jar                  |

### 2.3 实现

`src/auth/qrlogin.js` + `src/auth/cookiejar.js`。

扫码会话存在内存（`token -> { jar, expireAt }`），10 分钟过期。确认成功后写 `data/accounts.json`。

---

## 三、API Key 系统

- 格式：`sk-dob-<32字节 base64url>`
- 落盘只存 `sha256(key)`，明文只在生成时返回一次
- 支持：名称、启用/禁用、删除、每日额度、调用计数、最后使用时间
- 校验：`Authorization: Bearer` 或 `x-api-key` 均可（后者给 Claude 客户端用）

`src/store/apikeys.js`。每日用量只保留最近 30 天。

---

## 四、三套协议

| 协议                 | 端点                          | 输入                                  | 流式事件                                                                     |
| ------------------ | --------------------------- | ----------------------------------- | ------------------------------------------------------------------------ |
| OpenAI Chat        | `POST /v1/chat/completions` | `messages[]`                        | `data: {chunk}` + `[DONE]`                                               |
| OpenAI Responses   | `POST /v1/responses`        | `input`（string 或数组）+ `instructions` | `response.created` → `response.output_text.delta` → `response.completed` |
| Anthropic Messages | `POST /v1/messages`         | `messages[]` + `system`             | `message_start` → `content_block_delta` → `message_stop`                 |

三者共用 `src/protocols/core.js` 的归一化：转成 OpenAI 风格 messages → 拍平成一段 prompt → 调上游 SSE。

### 4.1 请求归一化

- **Responses**：`instructions` → system；`input` 支持字符串、消息数组、`input_text` 项
- **Anthropic**：`system` 支持字符串或 block 数组；`content` 支持字符串或 `text`/`image`/`tool_result` block

### 4.2 上游协议（三套共用）

```
POST /chat/completion?<通用参数>
body.client_meta.local_conversation_id = "local_<ts>"   ← 新建会话靠这个
body.client_meta.last_message_index    = null          ← 不能是 0
body.option.need_create_conversation   = true
body.option.model_config.model_item_key = <模型>
body.option.aggregate_params.model_item_key = <同一个模型>
```

响应 `text/event-stream`：

| 事件              | 用途                                                                    |
| --------------- | --------------------------------------------------------------------- |
| `SSE_ACK`       | 新会话 conversation_id                                                   |
| `STREAM_CHUNK`  | 正文增量：`patch_op[].patch_value.content_block[].content.text_block.text` |
| `STREAM_ERROR`  | 错误                                                                    |
| `SSE_REPLY_END` | 结束                                                                    |

---

## 五、账号与保活

- `data/accounts.json`：多账号，同一时刻一个 `activeId`
- 每个账号存：cookies、device 指纹、userInfo、status、lastCheckedAt
- 保活：每 30 分钟（`DOB_KEEPALIVE_MS`）探一次 `account/info`，失效标 `invalid`
- 探活时用该账号自己的 cookie，不切 active

---

## 六、安全边界

| 面      | 现状                                 |
| ------ | ---------------------------------- |
| 管理 API | 管理口令换 session token，存内存，7 天        |
| 扫码接口   | **免鉴权**（它本身就是身份验证），默认只监听 127.0.0.1 |
| 协议端点   | API Key                            |
| 静态站    | 公开                                 |
| 凭证     | `data/` 明文，已 gitignore             |

> 如果把 `DOB_HOST` 改成 `0.0.0.0` 暴露到局域网，扫码接口等于对所有人开放——请自行加反代鉴权或只在内网用。

---

## 七、已知限制

| 限制                         | 说明                                  |
| -------------------------- | ----------------------------------- |
| 无 tools / function calling | 三套协议都明确报 400，不静默忽略                  |
| usage 恒为 0                 | 上游 SSE 不返回 token 统计                 |
| 不支持图片                      | `image_url` / `image` 只压成 `[图片]` 占位 |
| 会话不持久                      | 每次新建豆包会话，没有 conversation 映射         |
| 扫码会话在内存                    | 进程重启后未完成的扫码失效                       |

## 八、风险

1. 走客户端同款接口，非官方 API，可能违反服务条款。
2. 第三方模型按次消耗账号额度。
3. 客户端升级可能改接口，升级后先跑 `doctor`。
4. `data/` 里是登录态和 Key，别提交、别外发。
