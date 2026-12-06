# doubao2api · 演进开发指南（Roadmap）

> 面向接手开发的 Agent / 开发者（如 Gemini 4 Neon）。
> 本文档总结了参考 [Nu0vo1212/doubao2api](https://github.com/Nu0vo1212/doubao2api) 后的高价值借鉴项，并结合当前项目的**零依赖 Node.js ESM + 扫码多用户网关**架构，拆分为按依赖顺序推进的 5 个开发阶段。
>
> 创建日期：2026-12-06 · 基线版本：v0.4.0

---

## 0. 全局约束与基线前提

开始任何改动前，请务必确认以下架构红线：

1. **严格保持零第三方依赖**：[package.json](../package.json) 中 `dependencies` 必须保持 `{}`，仅使用 Node.js（≥ 20）内置模块与原生 `fetch`；[public/](../public/app.js) 保持原生 JS + CSS 无构建托管。
2. **保留现有核心能力**：
   - 三协议端点：OpenAI Chat（`/v1/chat/completions`）、OpenAI Responses（`/v1/responses`）、Anthropic Messages（`/v1/messages`）。
   - 多用户管理台鉴权、豆包 App 扫码绑定流程、多 API Key 与每日配额/30 天统计。
   - 自动清理临时会话开关（`config.autoDeleteConversation`，默认开启，通过 `/samantha/im/conversation/batch_delete` 删除）。
3. **切勿直接照搬对标仓库的参数**：
   - 对标仓库针对普通豆包桌面客户端（`aid=582478`），且工作模式硬编码了 `need_deep_think = 10001`；
   - 本项目面向豆包工作（DoubaoWork，`aid=1044603`，见 [src/upstream/params.js](../src/upstream/params.js)），**必须保留** [src/upstream/models.js](../src/upstream/models.js) 中按模型动态解析 `itemId`（`9` / `5` / `10001`）与 [src/protocols/core.js](../src/protocols/core.js) 中 `clampEffort()` 对齐合法推理档位的逻辑。
4. **单实例存储约束**：[src/store/db.js](../src/store/db.js) 采用内存缓存 + 临时文件原子 `rename` 写 JSON，多进程/Cluster 部署会导致缓存不一致，所有新状态字段沿用 `mutateStore` 即可。

---

## 1. 阶段规划总览

| 阶段 | 主题 | 核心产出 | 优先级 |
|---|---|---|---|
| **Stage 1** | 上游错误分级、频控退避与并发控制 | 错误分类、Per-Account 信号量、指数退避重试 | P0（地基） |
| **Stage 2** | 多账号调度池、故障转移与真实积分探测 | 积分/轮询路由、流前自动切号、面板积分刷新 | P0（高价值） |
| **Stage 3** | SSE 提前收尾、Thinking 提取与 Usage 估算 | 降低尾延迟、暴露 `reasoning_content`、补齐 `usage` | P1 |
| **Stage 4** | 普通对话模式与可选会话复用（实验性） | 验证 `agent_mode=2` 去办公人设、`x-doubao-conversation-id` | P2 |
| **Stage 5** | 单元测试补全、测试面板（可选）与全量回归 | 完整覆盖率测试、`doctor` 与多协议实机回归 | P0（收口） |

---

## 2. 分阶段开发详述

### Stage 1：上游错误分级、频控退避与并发控制

**目标**：区分不同上游故障语义，避免失效账号重复无效重试，为 Stage 2 自动切号提供依据，并防止单账号高并发触发豆包风控。

- **涉及文件**：
  - [src/config.js](../src/config.js)
  - [src/upstream/client.js](../src/upstream/client.js)
  - [src/upstream/completion.js](../src/upstream/completion.js)
- **实现方向**：
  1. **新增配置项**（`src/config.js`）：
     - `maxConcurrencyPerAccount`：`DOB_MAX_CONCURRENCY`，默认 `1`（豆包单账号对并发敏感）。
     - `maxRetries`：`DOB_MAX_RETRIES`，默认 `2`（仅用于可重试错误）。
  2. **扩展 `UpstreamError` 与分类器**（`src/upstream/client.js`、`completion.js`）：
     - 为 `UpstreamError` 增加 `kind`、`httpStatus`、`retryable` 字段。
     - 统一错误映射规则：
       | 上游表现 | `kind` | 下游 HTTP 状态 | 是否重试 |
       |---|---|---|---|
       | HTTP 401/403、错误码 `710012000`、文本含 `user invalid` | `auth` | `401` | 否（直接标失效） |
       | 错误码 `710022004`（风控/滑块） | `risk` | `503` | 否 |
       | 错误码 `710022002`、HTTP 429 | `rate` | `429` | 是（指数退避） |
       | 错误文本含 `积分`/`额度`/`余额`/`credit`/`quota`/`insufficient` | `exhausted` | `429` 或 `502` | 否（触发切号） |
       | 网络/超时异常 | `transport` | `502` | 仅连接前可重试 |
       | 其他业务报错 | `upstream` | `502` | 否 |
     - 同步处理上游 SSE `gateway-error` 与 `STREAM_ERROR` 两类错误帧。
  3. **按账号粒度的信号量（Per-Account Semaphore）**：
     - 使用原生 `Promise` 队列按 `account.id` 维护并发锁，不要使用全局单信号量（否则多账号池无法并发）。
     - 结合请求 `AbortSignal`，若调用方在排队等待信号量期间取消请求，立即清理等待节点并退出。
  4. **指数退避重试**：
     - 在单账号建连/未产出任何事件之前遭遇 `rate` / `transport` 时重试，等待 `min(2 ** attempt, 8) * 1000 + Math.random() * 500` ms。

---

### Stage 2：多账号调度池、故障转移与真实积分探测

**目标**：将现状的「多账号仅手工激活单个 `activeId`」升级为「按策略自动路由 + 流前无缝切号 + 积分查询管理」。

- **涉及文件**：
  - [src/store/accounts.js](../src/store/accounts.js)
  - [src/upstream/client.js](../src/upstream/client.js)
  - [src/upstream/completion.js](../src/upstream/completion.js)
  - [src/protocols/core.js](../src/protocols/core.js)
  - [src/server.js](../src/server.js)
  - [public/api.js](../public/api.js)、[public/app.js](../public/app.js)
- **实现方向**：
  1. **扩展账号存储结构（兼容存量 `data/accounts.json`）**（`src/store/accounts.js`）：
     - 顶层新增 `strategy`：支持 `"credits"`（积分高优先，未查积分排后，同分 `lastUsedAt` 最早优先）、`"round_robin"`（轮询 `lastUsedAt` 最早优先）、`"manual"`（兼容只用 `activeId`）。读旧数据时缺省可默认 `"credits"` 或 `"manual"`。
     - 账号对象补字段（读取时做默认值兜底）：
       - `credits`（`number | null`）、`creditsUpdatedAt`、`creditsNote`
       - `lastUsedAt`、`requests`、`failures`
       - `status`（`"ok"` | `"invalid"` | `"exhausted"`）
     - 新增导出方法：`getCandidateAccounts()`、`setStrategy(strategy)`、`markAccountSuccess(id)`、`markAccountFailure(id, err)`、`setAccountCredits(id, credits, note)`、`restoreAccount(id)`。
  2. **显式传递 `account` 实例（关键避坑点）**：
     - 让 `streamCompletion()`、`deleteConversation()` 与 `scheduleDeleteConversation()` 显式接收 `account` 参数并透传给 `upstreamFetch()`，而不是内部隐式调 `requireAccount()`。
     - *原因*：并发或故障切号时，必须保证「A 账号创建的临时会话，也由 A 账号调用 `batch_delete` 清理」，切号到 B 账号后不会错删或权限失败。
  3. **流前缓冲与自动切号（核心容错）**（`src/protocols/core.js`）：
     - `run()` 从 `getCandidateAccounts()` 获取候选列表依次尝试。
     - 维护 `committed = false`：在收到上游首个有效输出（`text` 或 `reasoning`）前，遇到 `auth` / `risk` / `rate` / `exhausted` 均不向下游吐出错误，先执行 `markAccountFailure(acc.id, err)`（其中 `auth` 将账号置 `invalid`、`exhausted` 将积分清零并置 `exhausted`），再尝试下一个候选账号。
     - 一旦收到首个有效输出，立即 `markAccountSuccess(acc.id)` 并置 `committed = true`；此后若发生异常**禁止切号**（防止半截输出拼接错乱），直接向下游返回错误。
  4. **豆包真实积分探测接口**：
     - 在 `src/upstream/client.js` 新增 `fetchAccountCredits(account)`：
       - 请求 `POST /commerce/benefit_supply/credit/get_credit_num_optional_tasks`，使用该账号自身 Cookie 与 `buildQuery(account.identity)`，body 为 `{ need_tasks: true }`。
       - 解析 `data.credit_info.total_credit_num` 作为积分余额；可顺便统计 `data.optional_tasks` 中 `String(t.button_status) === "1"` 的待领取任务数写入 `creditsNote`。
       - 若接口返回 `auth` 错误，同步标记账号 `invalid`。
  5. **管理 API 与前端面板联动**：
     - 在 `src/server.js` 新增管理端接口：
       - `PUT /api/admin/accounts/strategy`（切换路由策略）
       - `POST /api/admin/accounts/:id/refresh-credits`（刷新单号积分）
       - `POST /api/admin/accounts/:id/restore`（重置账号状态为 `ok`）
     - 扩展 `GET /api/admin/overview` 与 `GET /api/admin/accounts` 返回策略与积分汇总信息。
     - 在 `public/api.js` 与 `public/app.js` 的「账号」页增加路由策略切换、积分列与手动编辑/刷新按钮、失效/耗尽徽标与「恢复」按钮。

---

### Stage 3：SSE 提前收尾、Thinking 映射与 Usage 估算

**目标**：缩短响应尾延迟、输出推理过程标题文案、兼容依赖 `usage` 与 `stream_options.include_usage` 的客户端。

- **涉及文件**：
  - [src/upstream/completion.js](../src/upstream/completion.js)
  - [src/translate/response.js](../src/translate/response.js)
  - [src/protocols/openai-chat.js](../src/protocols/openai-chat.js)
  - [src/protocols/openai-responses.js](../src/protocols/openai-responses.js)
  - [src/protocols/anthropic.js](../src/protocols/anthropic.js)
- **实现方向**：
  1. **`SSE_REPLY_END` `end_type === 1` 提前收尾**：
     - 在 `consumeSSEEvents()` 中，收到 `event === "SSE_REPLY_END"` 且 `data?.end_type === 1` 时，正文实际已完整下发（之后上游只会继续推送推荐追问等尾部事件）。
     - 此时可直接产出 `meta`（含 `conversationId`、`sectionId`、`messageId`）与 `end` 后 `return`，并在外层主动取消 `res.body` 读取，实测可节省 2~3 秒尾延迟。
     - *注意*：务必确认 `SSE_ACK` 阶段拿到的 `createdConversationId` 在提前 `return` 时依然进入 `finally` 并触发 `scheduleDeleteConversation(createdConversationId, account)`。
  2. **Thinking 块提取（`block_type === 10040`）**：
     - 在 `STREAM_MSG_NOTIFY` 和 `STREAM_CHUNK`（`patch_object === 1`）中检查 `b?.block_type === 10040`：读取 `b.content?.thinking_block?.streaming_title || b.content?.thinking_block?.finish_title`。
     - 豆包该字段为标题级快照（同文案可能重复下发），需按 `lastReasoning` 去重后产出 `{ type: "reasoning", text }`。
     - 在 `openai-chat.js` 中：流式转发到 `delta: { reasoning_content: ev.text }`；非流式通过 `makeCompletion({ ..., reasoningContent })` 输出（[src/translate/response.js](../src/translate/response.js#L21) 已预留该字段）。
     - *提示*：在注释/文档中注明豆包仅下发标题级文案（且 GLM 系列可能不下发），非完整思维链。
  3. **Token 估算与 `stream_options.include_usage`**：
     - 在 `src/translate/response.js` 新增：
       - `estimateTokens(text)`：CJK 字符（`\u4e00-\u9fff`、`\u3040-\u30ff`）每字计 `1`，其余字符按 `Math.ceil(other / 4)` 估算。
       - `buildUsage(promptText, completionText)`：返回 `{ prompt_tokens, completion_tokens, total_tokens }`。
     - 替换 `openai-chat.js`、`openai-responses.js`（`input_tokens` / `output_tokens`）、`anthropic.js`（`input_tokens` / `output_tokens`、`message_delta.usage.output_tokens`）中写死的 `0`。
     - 在 `openai-chat.js` 中检查 `payload?.stream_options?.include_usage === true`：若开启，在 `finish_reason: "stop"` chunk 之后、`data: [DONE]` 之前，额外发出一条 `choices: []` 且带 `usage` 的 SSE chunk。

---

### Stage 4（实验性探索）：普通对话模式与可选会话复用

**目标**：验证通过普通对话模式（`agent_mode=2`）规避「工作模式默认系统人设」的可行性，并按需支持上游会话复用。

- **涉及文件**：
  - [src/upstream/models.js](../src/upstream/models.js)
  - [src/upstream/completion.js](../src/upstream/completion.js)
  - [src/protocols/core.js](../src/protocols/core.js)
  - [src/protocols/openai-chat.js](../src/protocols/openai-chat.js)
  - [src/server.js](../src/server.js)
- **实现方向**：
  1. **先写隔离验证脚本再落主代码**：
     - 测试在当前 `aid=1044603`（DoubaoWork）或 `aid=582478` 下，请求体传入 `doubao-fast`（`model_item_key: "0"`）与 `doubao-expert`（`model_item_key: "3"`）配合 `agent_mode: 2`、`conversation_mode: "1"`（或 `1`）、`mode_id: "1"`、`need_deep_think: 0` 是否能正常请求，以及是否不再被注入 DoubaoWork 办公系统提示词。
     - 若实测可行，将其纳入 `BUILTIN_MODELS` 并让 `buildCompletionBody()` 根据 `agentMode` 分支构造。
  2. **可选服务端会话复用**：
     - 若请求携带 `x-doubao-conversation-id`（或显式启用复用），将 `client_meta.conversation_id` 设为该值、`option.need_create_conversation` 设为 `false`，并在响应头返回 `x-doubao-conversation-id`。
     - 复用模式下**必须跳过** `autoDeleteConversation`，避免把正在续聊的会话删掉。

---

### Stage 5：测试覆盖与回归验证

**目标**：确保每项新增逻辑都有自动化单测保护，并经过真实端到端验证。

- **新增单元测试**（放在 `test/` 下，使用 `node:test` + `node:assert`）：
  1. `UpstreamError` 错误码分类与可重试判断测试。
  2. `accounts.js` 多账号排序（`credits` / `round_robin` / 旧版 `accounts.json` 字段兼容）。
  3. 模拟多账号故障转移测试：
     - 账号 A 首字前返回 `710012000` / `710022004` / 额度报错 → 自动切账号 B 成功返回且 A 被标记状态；
     - 账号 A 吐出部分正文后报错 → 不切换 B，直接返回错误。
  4. `consumeSSEEvents` 测试：`end_type === 1` 提前中止、仍保留 `conversationId`、以及 `block_type === 10040` 去重提取 `reasoning`。
  5. `estimateTokens`、`buildUsage` 与 `stream_options.include_usage` 输出格式测试。
- **验收步骤**：
  1. `npm test`（`node --test test/`）全部通过，零跳过或放宽断言。
  2. `npm run doctor` 自检全绿；新积分接口可真实返回当前已绑定账号的余额。
  3. 实际发起 `/v1/chat/completions`（流式 + 非流式 + `include_usage`）与 `/v1/messages` 请求，确认响应完整、延迟降低、且 `autoDeleteConversation` 开启时豆包侧临时会话仍被正常清理。
  4. 同步更新 [README.md](../README.md) 与 [docs/DEPLOY.md](../docs/DEPLOY.md) 中新增的环境变量（如 `DOB_MAX_CONCURRENCY`、`DOB_MAX_RETRIES`）与功能说明。
