/**
 * Anthropic Messages 协议  POST /v1/messages
 *
 * 供 Claude Code / Claude SDK / 各类支持 Anthropic 协议的客户端使用。
 * 文档：https://docs.anthropic.com/en/api/messages
 */
import { randomBytes } from "node:crypto";
import { config } from "../config.js";
import { normalize, run, anthropicToMessages, peekConversationMeta } from "./core.js";
import { estimateTokens } from "../translate/response.js";

const mid = () => `msg_${randomBytes(16).toString("hex")}`;

function errResp(message, { status = 400, type = "invalid_request_error" } = {}) {
  return { status, body: { type: "error", error: { type, message } } };
}

export async function handleAnthropicMessages(
  payload,
  { signal, conversationId = "", keepConversation = false, _run = run } = {},
) {
  const { model, messages, system, stream = false } = payload || {};
  if (!Array.isArray(messages) || !messages.length) {
    return { error: errResp("messages 不能为空") };
  }

  const openaiMessages = anthropicToMessages({ system, messages });
  if (!openaiMessages.some((m) => m.role !== "system")) {
    return { error: errResp("messages 里没有用户消息") };
  }

  let norm;
  try {
    norm = await normalize({
      model,
      messages: openaiMessages,
      reasoning: undefined,
      defaultEffort: config.defaultReasoningEffort,
    });
  } catch (e) {
    return { error: errResp(e.message) };
  }

  const id = mid();
  const modelName = model || norm.modelKey;
  const inputTokens = estimateTokens(norm.prompt);

  let events = _run({ ...norm, conversationId, keepConversation, signal });
  let resolvedCid = conversationId || "";

  if (stream) {
    if (keepConversation && !resolvedCid) {
      const peeked = await peekConversationMeta(events, { signal });
      resolvedCid = peeked.conversationId;
      events = peeked.events;
    }

    return {
      stream: true,
      conversationId: resolvedCid || undefined,
      async *sse() {
        const send = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

        yield send("message_start", {
          message: {
            id,
            type: "message",
            role: "assistant",
            model: modelName,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: inputTokens, output_tokens: 0 },
          },
        });

        yield send("content_block_start", {
          index: 0,
          content_block: { type: "text", text: "" },
        });
        yield send("ping", {});

        let fullText = "";
        for await (const ev of events) {
          if (ev.type === "text") {
            fullText += ev.text;
            yield send("content_block_delta", {
              index: 0,
              delta: { type: "text_delta", text: ev.text },
            });
          } else if (ev.type === "error") {
            yield send("error", { error: { type: "api_error", message: ev.message } });
            return;
          }
        }

        yield send("content_block_stop", { index: 0 });
        yield send("message_delta", {
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: estimateTokens(fullText) },
        });
        yield send("message_stop", {});
      },
    };
  }

  let content = "";
  for await (const ev of events) {
    if (ev.conversationId && !resolvedCid) resolvedCid = String(ev.conversationId);
    if (ev.type === "text") content += ev.text;
    else if (ev.type === "error") return { error: errResp(ev.message, { status: ev.httpStatus || 502, type: "api_error" }) };
  }

  return {
    conversationId: keepConversation ? resolvedCid || undefined : undefined,
    body: {
      id,
      type: "message",
      role: "assistant",
      model: modelName,
      content: [{ type: "text", text: content }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: inputTokens, output_tokens: estimateTokens(content) },
    },
  };
}
