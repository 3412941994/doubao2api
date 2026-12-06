/**
 * OpenAI <-> 豆包 协议转换。
 *
 * 豆包是「一个会话一次提问」的有状态模型，OpenAI 是「每次带全量 messages」的无状态模型。
 * 这里采用无状态策略：每次请求都新建一个豆包会话，把历史 messages 拍平进 prompt。
 * 好处是并发/分支不会互相污染，代价是历史上下文要重复传（和 OpenAI 原生行为一致）。
 */

/** 把 OpenAI 的 content（string | 数组）压成纯文本 */
export function contentToText(content) {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part?.type === "text") return part.text || "";
        if (part?.type === "image_url") return "[图片]";
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return String(content);
}

/**
 * 把 OpenAI messages 拍平成一段给豆包的提问文本。
 * @param {Array} messages
 * @returns {string}
 */
export function messagesToPrompt(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error("messages 不能为空");
  }

  const system = messages
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => contentToText(m.content))
    .filter(Boolean)
    .join("\n\n");

  const rest = messages.filter((m) => m.role !== "system" && m.role !== "developer");
  if (rest.length === 0) throw new Error("messages 里没有用户消息");

  const last = rest[rest.length - 1];
  const history = rest.slice(0, -1);

  const parts = [];
  if (system) parts.push(`[系统指令]\n${system}`);
  if (history.length) {
    parts.push("[对话历史]");
    for (const m of history) {
      const role = m.role === "user" ? "用户" : m.role === "assistant" ? "助手" : m.role;
      parts.push(`${role}：${contentToText(m.content)}`);
    }
  }
  parts.push(contentToText(last.content));
  return parts.join("\n\n").trim();
}

/** 从 OpenAI 请求里取推理档位，映射到豆包的 3/5/7 */
export function resolveReasoningEffort(req) {
  const raw = req?.reasoning_effort ?? req?.reasoning;
  if (raw == null) return null;
  const map = { minimal: 3, low: 3, medium: 5, high: 7, xhigh: 7, max: 7 };
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  return map[String(raw).toLowerCase()] ?? null;
}
