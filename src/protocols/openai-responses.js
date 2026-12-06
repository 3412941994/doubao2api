/**
 * OpenAI Responses 协议  POST /v1/responses
 *
 * 这是 OpenAI 2025 年推出的新接口，和 chat/completions 并行存在。
 * 文档：https://platform.openai.com/docs/api-reference/responses
 */
import { randomBytes } from "node:crypto";
import { config } from "../config.js";
import { normalize, run, responsesToMessages, peekConversationMeta } from "./core.js";
import { estimateTokens, buildUsage } from "../translate/response.js";

const rid = (p) => `${p}_${randomBytes(16).toString("hex")}`;

function errResp(message, { status = 400, code = null } = {}) {
  return {
    status,
    body: {
      error: { message, type: status >= 500 ? "upstream_error" : "invalid_request_error", param: null, code },
    },
  };
}

function toResponsesUsage(promptText, completionText) {
  const u = buildUsage(promptText, completionText);
  return {
    input_tokens: u.prompt_tokens,
    output_tokens: u.completion_tokens,
    total_tokens: u.total_tokens,
  };
}

export async function handleResponses(
  payload,
  { signal, conversationId = "", keepConversation = false, _run = run } = {},
) {
  const { model, input, instructions, stream = false } = payload || {};
  if (!input) return { error: errResp("input 不能为空") };

  const messages = responsesToMessages({ instructions, input });
  if (!messages.some((m) => m.role !== "system")) {
    return { error: errResp("input 里没有用户消息") };
  }

  let norm;
  try {
    const effort = payload?.reasoning?.effort
      ? { minimal: 3, low: 3, medium: 5, high: 7 }[String(payload.reasoning.effort).toLowerCase()]
      : undefined;
    norm = await normalize({ model, messages, reasoning: effort, defaultEffort: config.defaultReasoningEffort });
  } catch (e) {
    return { error: errResp(e.message) };
  }

  const responseId = rid("resp");
  const msgId = rid("msg");
  const createdAt = Math.floor(Date.now() / 1000);
  const modelName = model || norm.modelKey;
  const inputTokens = estimateTokens(norm.prompt);

  let events = _run({ ...norm, conversationId, keepConversation, signal });
  let resolvedCid = conversationId || "";

  const baseResponse = (status, output, usage) => ({
    id: responseId,
    object: "response",
    created_at: createdAt,
    status,
    model: modelName,
    output,
    usage: usage || { input_tokens: inputTokens, output_tokens: 0, total_tokens: inputTokens },
    parallel_tool_calls: true,
    tool_choice: "auto",
    tools: [],
  });

  if (stream) {
    if (keepConversation && !resolvedCid) {
      const peeked = await peekConversationMeta(events, { signal });
      resolvedCid = peeked.conversationId;
      events = peeked.events;
    }

    return {
      stream: true,
      contentType: "text/event-stream",
      conversationId: resolvedCid || undefined,
      async *sse() {
        const send = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

        yield send("response.created", { response: baseResponse("in_progress", []) });
        yield send("response.in_progress", { response: baseResponse("in_progress", []) });

        const item = {
          type: "message",
          id: msgId,
          status: "in_progress",
          role: "assistant",
          content: [],
        };
        yield send("response.output_item.added", { output_index: 0, item });
        yield send("response.content_part.added", {
          item_id: msgId,
          output_index: 0,
          content_index: 0,
          part: { type: "output_text", text: "", annotations: [] },
        });

        let full = "";
        for await (const ev of events) {
          if (ev.type === "text") {
            full += ev.text;
            yield send("response.output_text.delta", {
              item_id: msgId,
              output_index: 0,
              content_index: 0,
              delta: ev.text,
            });
          } else if (ev.type === "error") {
            yield send("response.failed", {
              response: baseResponse("failed", [], toResponsesUsage(norm.prompt, full)),
              error: { code: ev.code || "upstream_error", message: ev.message },
            });
            return;
          }
        }

        const finalUsage = toResponsesUsage(norm.prompt, full);
        const finalItem = {
          type: "message",
          id: msgId,
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: full, annotations: [] }],
        };
        yield send("response.output_text.done", {
          item_id: msgId,
          output_index: 0,
          content_index: 0,
          text: full,
        });
        yield send("response.content_part.done", {
          item_id: msgId,
          output_index: 0,
          content_index: 0,
          part: { type: "output_text", text: full, annotations: [] },
        });
        yield send("response.output_item.done", { output_index: 0, item: finalItem });
        yield send("response.completed", {
          response: baseResponse("completed", [finalItem], finalUsage),
        });
      },
    };
  }

  let content = "";
  for await (const ev of events) {
    if (ev.conversationId && !resolvedCid) resolvedCid = String(ev.conversationId);
    if (ev.type === "text") content += ev.text;
    else if (ev.type === "error") return { error: errResp(ev.message, { status: ev.httpStatus || 502, code: ev.code ?? null }) };
  }

  const item = {
    type: "message",
    id: msgId,
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text: content, annotations: [] }],
  };

  return {
    conversationId: keepConversation ? resolvedCid || undefined : undefined,
    body: baseResponse("completed", [item], toResponsesUsage(norm.prompt, content)),
  };
}
