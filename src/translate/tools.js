/**
 * 三套协议（OpenAI Chat / OpenAI Responses / Anthropic Messages）共用的
 * Tool / Function Calling 适配层：
 *   1. 归一化各协议的 tools 与 tool_choice 定义
 *   2. 生成紧凑的 Prompt 工具协议说明（<tool_call>...</tool_call>）
 *   3. 提供非流式与流式状态机解析器，将模型输出还原为标准工具调用事件，
 *      同时避免 <tool_call> 前缀在流式输出中泄漏到正文。
 */
import { randomBytes } from "node:crypto";

const OPEN_TAG = "<tool_call>";
const CLOSE_TAG = "</tool_call>";

export function newToolCallId(prefix = "call") {
  return `${prefix}_${randomBytes(12).toString("hex")}`;
}

/**
 * 归一化三种协议的 tools（及 OpenAI 旧版 functions）数组。
 * @returns {Array<{ name: string, description: string, parameters: object }>}
 */
export function normalizeTools(tools, functions) {
  const raw = [];
  if (Array.isArray(tools)) raw.push(...tools);
  if (Array.isArray(functions)) {
    for (const fn of functions) {
      if (fn && typeof fn === "object") raw.push({ type: "function", function: fn });
    }
  }

  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    // OpenAI Chat: { type: "function", function: { name, description, parameters } }
    // OpenAI Responses: { type: "function", name, description, parameters }
    // Anthropic: { name, description, input_schema }
    const fn = item.type === "function" && item.function && typeof item.function === "object" ? item.function : item;
    const name = typeof fn.name === "string" ? fn.name.trim() : "";
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const description = typeof fn.description === "string" ? fn.description.trim() : "";
    const parameters = fn.parameters ?? fn.input_schema ?? { type: "object", properties: {} };
    out.push({ name, description, parameters });
  }
  return out;
}

/**
 * 归一化三种协议的 tool_choice。
 * @returns {{ mode: "auto" | "none" | "required" | "specific", name?: string }}
 */
export function normalizeToolChoice(toolChoice, functionCall) {
  const raw = toolChoice ?? functionCall;
  if (!raw) return { mode: "auto" };

  if (typeof raw === "string") {
    const s = raw.trim().toLowerCase();
    if (s === "none") return { mode: "none" };
    if (s === "required" || s === "any") return { mode: "required" };
    return { mode: "auto" };
  }

  if (typeof raw === "object") {
    const t = String(raw.type || "").toLowerCase();
    if (t === "none") return { mode: "none" };
    if (t === "any" || t === "required") return { mode: "required" };
    if (t === "auto") return { mode: "auto" };
    const name =
      (typeof raw.function?.name === "string" && raw.function.name.trim()) ||
      (typeof raw.name === "string" && raw.name.trim()) ||
      "";
    if (name) return { mode: "specific", name };
  }

  return { mode: "auto" };
}

/** 构造注入系统指令的工具调用协议说明 */
export function buildToolsSystemPrompt(tools, toolChoice) {
  if (!Array.isArray(tools) || !tools.length) return "";
  const choice = toolChoice?.mode ? toolChoice : normalizeToolChoice(toolChoice);
  if (choice.mode === "none") {
    return "本轮禁止调用任何外部工具，请直接用纯文本回答用户。";
  }

  const lines = [
    "[外部工具调用协议]",
    "客户端为你提供以下外部函数。若需要调用工具，必须严格使用如下格式输出调用请求（支持连续输出多个标签）：",
    '<tool_call>{"name":"函数名","arguments":{"参数名":"参数值"}}</tool_call>',
    "格式要求：",
    "1. 标签内必须是合法 JSON，包含 name（字符串）和 arguments（JSON 对象）两个字段；",
    "2. 调用工具时直接输出 <tool_call>...</tool_call>，不要用 Markdown 代码块包裹，不要伪造工具执行结果；",
    "3. 收到 [工具返回 ...] 后，再结合返回内容回答用户或继续调用其他工具。",
  ];

  if (choice.mode === "required") {
    lines.push("4. 本轮必须至少调用一个已声明的外部工具，不要省略工具调用。");
  } else if (choice.mode === "specific" && choice.name) {
    lines.push(`4. 本轮必须调用外部工具 "${choice.name}"。`);
  } else {
    lines.push("4. 仅在确实需要外部工具时输出 <tool_call>；若无需调用工具，直接正常文本作答，不要输出该标签。");
  }

  lines.push("", "可用工具列表：");
  for (const t of tools) {
    const desc = t.description ? ` - ${t.description}` : "";
    const schema = JSON.stringify(t.parameters || { type: "object", properties: {} });
    lines.push(`- ${t.name}${desc}\n  参数 JSON Schema: ${schema}`);
  }

  return lines.join("\n");
}

/** 将工具调用对象序列化为历史消息文本 */
export function formatToolCallTag(name, args) {
  let argObj = {};
  if (typeof args === "string") {
    try {
      const parsed = JSON.parse(args);
      argObj = parsed && typeof parsed === "object" ? parsed : { value: parsed };
    } catch {
      argObj = args.trim() ? { raw: args } : {};
    }
  } else if (args && typeof args === "object") {
    argObj = args;
  }
  return `${OPEN_TAG}${JSON.stringify({ name, arguments: argObj })}${CLOSE_TAG}`;
}

/** 尝试解析 <tool_call>...</tool_call> 内部的 JSON */
function parseToolCallBody(raw, allowedNames, idPrefix) {
  let s = String(raw || "").trim();
  if (!s) return null;
  // 容错：部分模型偶尔会套一层 ```json ... ```
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) s = fence[1].trim();

  let obj;
  try {
    obj = JSON.parse(s);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;

  const name = typeof obj.name === "string" ? obj.name.trim() : "";
  if (!name) return null;
  if (allowedNames && allowedNames.size > 0 && !allowedNames.has(name)) return null;

  let args = obj.arguments ?? obj.parameters ?? obj.input ?? {};
  if (typeof args === "string") {
    try {
      const parsed = JSON.parse(args);
      args = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      args = {};
    }
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    args = {};
  }

  return {
    id: newToolCallId(idPrefix),
    name,
    arguments: args,
    argumentsJson: JSON.stringify(args),
  };
}

/** 计算 buffer 尾部与 target 前缀的最大重叠长度（避免流式泄漏半截 "<tool_call>"） */
function trailingPrefixLength(str, target) {
  const max = Math.min(str.length, target.length - 1);
  for (let len = max; len > 0; len--) {
    if (str.endsWith(target.slice(0, len))) return len;
  }
  return 0;
}

/**
 * 创建流式工具调用解析器。
 * - feed(chunk): 返回数组，元素为 { type: "text", text } 或 { type: "tool_call", call }
 * - flush():     流结束时冲刷残余缓冲，返回同格式数组
 */
export function createToolStreamParser({ allowedNames = null, idPrefix = "call" } = {}) {
  const allowed = allowedNames ? new Set(allowedNames) : null;
  let state = "text"; // "text" | "in_tag"
  let buffer = "";

  function drain(events) {
    while (buffer.length > 0) {
      if (state === "text") {
        const idx = buffer.indexOf(OPEN_TAG);
        if (idx >= 0) {
          if (idx > 0) events.push({ type: "text", text: buffer.slice(0, idx) });
          buffer = buffer.slice(idx + OPEN_TAG.length);
          state = "in_tag";
          continue;
        }
        const hold = trailingPrefixLength(buffer, OPEN_TAG);
        const safeLen = buffer.length - hold;
        if (safeLen > 0) {
          events.push({ type: "text", text: buffer.slice(0, safeLen) });
          buffer = buffer.slice(safeLen);
        }
        break;
      }

      // state === "in_tag"
      const endIdx = buffer.indexOf(CLOSE_TAG);
      if (endIdx < 0) break;

      const rawBody = buffer.slice(0, endIdx);
      buffer = buffer.slice(endIdx + CLOSE_TAG.length);
      state = "text";

      const call = parseToolCallBody(rawBody, allowed, idPrefix);
      if (call) {
        events.push({ type: "tool_call", call });
      } else {
        // 非法或未声明的工具调用，原样回退为正文避免吞字
        events.push({ type: "text", text: `${OPEN_TAG}${rawBody}${CLOSE_TAG}` });
      }
    }
  }

  return {
    feed(chunk) {
      if (!chunk) return [];
      buffer += chunk;
      const events = [];
      drain(events);
      return events;
    },
    flush() {
      const events = [];
      if (!buffer) return events;
      if (state === "in_tag") {
        // 容错：若模型漏写闭合标签 </tool_call>，仍尝试解析
        const call = parseToolCallBody(buffer, allowed, idPrefix);
        if (call) events.push({ type: "tool_call", call });
        else events.push({ type: "text", text: `${OPEN_TAG}${buffer}` });
      } else {
        events.push({ type: "text", text: buffer });
      }
      buffer = "";
      state = "text";
      return events;
    },
  };
}

/** 一次性解析完整文本中的正文与工具调用 */
export function parseToolCallsFromText(text, { allowedNames = null, idPrefix = "call" } = {}) {
  const parser = createToolStreamParser({ allowedNames, idPrefix });
  const events = [...parser.feed(String(text || "")), ...parser.flush()];
  let content = "";
  const toolCalls = [];
  for (const ev of events) {
    if (ev.type === "text") content += ev.text;
    else if (ev.type === "tool_call") toolCalls.push(ev.call);
  }
  return {
    text: toolCalls.length ? content.trim() : content,
    toolCalls,
  };
}
