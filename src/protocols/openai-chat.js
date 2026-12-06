/**
 * OpenAI Chat Completions 协议  POST /v1/chat/completions
 *
 * 说明：
 * - 思考过程通过 delta.reasoning_content / message.reasoning_content 透出
 *   （豆包仅下发标题级思考文案，GLM 等模型可能不下发，非完整思维链）。
 * - usage 采用本地字符估算（CJK 1 token/字，其余 ceil(len/4)），支持 stream_options.include_usage。
 */
import { config } from "../config.js";
import { normalize, run, resolveReasoningEffort, peekConversationMeta } from "./core.js";
import { newCompletionId, makeChunk, makeUsageChunk, makeCompletion, makeError, buildUsage } from "../translate/response.js";

export async function handleChatCompletions(
  payload,
  { signal, conversationId = "", keepConversation = false, _run = run } = {},
) {
  const { model, messages, stream = false } = payload || {};

  if (!Array.isArray(messages) || !messages.length) {
    return { error: makeError("messages 不能为空", { type: "invalid_request_error", status: 400 }) };
  }
  if (payload.tools || payload.functions) {
    return {
      error: makeError("当前版本暂不支持 tools/function calling", {
        type: "invalid_request_error",
        code: "unsupported_parameter",
        status: 400,
      }),
    };
  }

  let norm;
  try {
    norm = await normalize({
      model,
      messages,
      reasoning: resolveReasoningEffort(payload) ?? undefined,
      defaultEffort: config.defaultReasoningEffort,
    });
  } catch (e) {
    return { error: makeError(e.message, { type: "invalid_request_error", status: 400 }) };
  }

  const id = newCompletionId();
  const created = Math.floor(Date.now() / 1000);
  const responseModel = model || norm.modelKey;
  const includeUsage = payload?.stream_options?.include_usage === true;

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
      model: responseModel,
      conversationId: resolvedCid || undefined,
      async *sse() {
        let fullText = "";
        let fullReasoning = "";
        let reasoningSent = false;
        let finishSent = false;

        yield `data: ${JSON.stringify(makeChunk({ id, model: responseModel, created, delta: { role: "assistant", content: "" } }))}\n\n`;
        for await (const ev of events) {
          if (ev.type === "reasoning") {
            const deltaText = reasoningSent ? `\n${ev.text}` : ev.text;
            reasoningSent = true;
            if (includeUsage) fullReasoning += deltaText;
            yield `data: ${JSON.stringify(makeChunk({ id, model: responseModel, created, delta: { reasoning_content: deltaText } }))}\n\n`;
          } else if (ev.type === "text") {
            if (includeUsage) fullText += ev.text;
            yield `data: ${JSON.stringify(makeChunk({ id, model: responseModel, created, delta: { content: ev.text } }))}\n\n`;
          } else if (ev.type === "error") {
            yield `data: ${JSON.stringify({ error: { message: ev.message, type: "upstream_error", code: ev.code ?? null } })}\n\n`;
            yield "data: [DONE]\n\n";
            return;
          } else if (ev.type === "end") {
            finishSent = true;
            yield `data: ${JSON.stringify(makeChunk({ id, model: responseModel, created, delta: {}, finishReason: ev.reason || "stop" }))}\n\n`;
          }
        }
        if (!finishSent) {
          yield `data: ${JSON.stringify(makeChunk({ id, model: responseModel, created, delta: {}, finishReason: "stop" }))}\n\n`;
        }
        if (includeUsage) {
          const usage = buildUsage(norm.prompt, fullText + fullReasoning);
          yield `data: ${JSON.stringify(makeUsageChunk({ id, model: responseModel, created, usage }))}\n\n`;
        }
        yield "data: [DONE]\n\n";
      },
    };
  }

  let content = "";
  const reasoningParts = [];
  let finishReason = "stop";
  for await (const ev of events) {
    if (ev.conversationId && !resolvedCid) resolvedCid = String(ev.conversationId);
    if (ev.type === "reasoning") reasoningParts.push(ev.text);
    else if (ev.type === "text") content += ev.text;
    else if (ev.type === "error") return { error: makeError(ev.message, { code: ev.code ?? null, status: ev.httpStatus || 502 }) };
    else if (ev.type === "end") finishReason = ev.reason || "stop";
  }

  const reasoningContent = reasoningParts.join("\n");
  const usage = buildUsage(norm.prompt, content + reasoningContent);
  return {
    conversationId: keepConversation ? resolvedCid || undefined : undefined,
    body: makeCompletion({
      id,
      model: responseModel,
      created,
      content,
      finishReason,
      reasoningContent: reasoningContent || undefined,
      usage,
    }),
  };
}
