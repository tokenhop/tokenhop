// Gemini <-> OpenAI conversion helpers for the native /v1beta/models route
// (YAN-1252: moved verbatim out of the route file; no behavior change).

function contentTextLength(content) {
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  return parts.reduce(
    (sum, part) => sum + (typeof part?.text === "string" ? part.text.length : 0),
    0,
  );
}

/**
 * Local token estimate for :countTokens (chars/4, same heuristic as
 * /v1/messages/count_tokens). Accepts both the top-level and the
 * `generateContentRequest` request shapes.
 * ponytail: text-only; inlineData/fileData media parts count as 0. Forward to
 * upstream :countTokens when a client needs exact counts.
 */
export function countGeminiTextTokens(body) {
  let chars = 0;
  for (const req of [body, body?.generateContentRequest]) {
    const contents = Array.isArray(req?.contents) ? req.contents : [];
    for (const content of contents) chars += contentTextLength(content);
    chars += contentTextLength(req?.systemInstruction);
  }
  return Math.ceil(chars / 4);
}

/**
 * Convert Gemini request format to OpenAI/internal format.
 *
 * @param {object} geminiBody  - parsed Gemini request body
 * @param {string} model       - resolved model string (e.g. "gemini-pro-high")
 * @param {boolean} stream     - whether to stream (from URL action)
 */
export function convertGeminiToInternal(geminiBody, model, stream) {
  const messages = [];

  // Convert system instruction
  if (geminiBody.systemInstruction) {
    const systemText = geminiBody.systemInstruction.parts?.map((p) => p.text).join("\n") || "";
    if (systemText) {
      messages.push({ role: "system", content: systemText });
    }
  }

  // Convert contents to messages
  if (geminiBody.contents) {
    for (const content of geminiBody.contents) {
      const role = content.role === "model" ? "assistant" : "user";
      const text = content.parts?.map((p) => p.text).join("\n") || "";
      messages.push({ role, content: text });
    }
  }

  return {
    model,
    messages,
    stream,
    max_tokens: geminiBody.generationConfig?.maxOutputTokens,
    temperature: geminiBody.generationConfig?.temperature,
    top_p: geminiBody.generationConfig?.topP,
  };
}

/** Map OpenAI finish_reason => Gemini finishReason */
const FINISH_REASON_MAP = {
  stop: "STOP",
  length: "MAX_TOKENS",
  tool_calls: "STOP",
  content_filter: "SAFETY",
};

/** Convert one OpenAI SSE line to a Gemini chunk, or null to skip it. */
function openAISSELineToGeminiChunk(line, model) {
  if (!line.startsWith("data:")) return null;

  const data = line.slice(5).trim();

  // Drop empty lines and the OpenAI [DONE] sentinel.
  // Gemini SSE ends by stream close, no sentinel needed.
  if (!data || data === "[DONE]") return null;

  let parsed;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }

  const choice = parsed.choices?.[0];
  if (!choice) return null;

  const delta = choice.delta || {};

  const parts = [];
  if (delta.reasoning_content) {
    parts.push({ text: delta.reasoning_content, thought: true });
  }
  if (delta.content) {
    parts.push({ text: delta.content });
  }

  // Skip pure role-only deltas with no content and no finish signal
  if (parts.length === 0 && !choice.finish_reason) return null;

  const candidate = {
    content: {
      role: "model",
      parts: parts.length > 0 ? parts : [{ text: "" }],
    },
    index: 0,
  };

  if (choice.finish_reason) {
    candidate.finishReason = FINISH_REASON_MAP[choice.finish_reason] || "STOP";
  }

  const geminiChunk = { candidates: [candidate] };

  // Attach usage + modelVersion on the final chunk (when finish_reason is set)
  if (choice.finish_reason && parsed.usage) {
    geminiChunk.usageMetadata = {
      promptTokenCount: parsed.usage.prompt_tokens || 0,
      candidatesTokenCount: parsed.usage.completion_tokens || 0,
      totalTokenCount: parsed.usage.total_tokens || 0,
    };
    const reasoningTokens = parsed.usage.completion_tokens_details?.reasoning_tokens;
    if (reasoningTokens) {
      geminiChunk.usageMetadata.thoughtsTokenCount = reasoningTokens;
    }
    geminiChunk.modelVersion = parsed.model || model;
  }

  return geminiChunk;
}

/**
 * Transform an OpenAI SSE stream into a Gemini SSE stream.
 *
 * OpenAI SSE format (what handleChat returns):
 *   data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":null}]}
 *   data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{...}}
 *   data: [DONE]
 *
 * Gemini SSE format (what @google/genai SDK expects):
 *   data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Hi"}]},"index":0}]}
 *   data: {"candidates":[{"content":{"role":"model","parts":[{"text":""}]},"finishReason":"STOP","index":0}],"usageMetadata":{...}}
 *   (stream closes — no [DONE])
 *
 * Lines are buffered across chunks, so an event split by the network is
 * converted once it is complete.
 */
export function transformOpenAISSEToGeminiSSE(upstreamResponse, model) {
  if (!upstreamResponse.ok || !upstreamResponse.body) {
    return upstreamResponse;
  }

  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  // Network chunks can end mid-line; carry the partial line to the next chunk.
  let buffer = "";

  const emitLine = (line, controller) => {
    const geminiChunk = openAISSELineToGeminiChunk(line.replace(/\r$/, ""), model);
    if (geminiChunk) {
      controller.enqueue(encoder.encode("data: " + JSON.stringify(geminiChunk) + "\r\n\r\n"));
    }
  };

  const transformStream = new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) emitLine(line, controller);
    },
    // Gemini SSE ends by stream close (no sentinel); just drain the last line.
    flush(controller) {
      buffer += decoder.decode();
      if (buffer) emitLine(buffer, controller);
    },
  });

  return new Response(upstreamResponse.body.pipeThrough(transformStream), {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Convert an OpenAI chat.completion JSON response into a Gemini
 * GenerateContentResponse so that Gemini CLI can parse it.
 */
export async function convertOpenAIResponseToGemini(response, model) {
  if (!response.ok) return response;

  let body;
  try {
    body = await response.json();
  } catch {
    return response;
  }

  if (body.candidates)
    return Response.json(body, {
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
    });

  if (body.error)
    return Response.json(body, {
      status: response.status,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
    });

  const choice = body.choices?.[0];
  if (!choice) {
    return Response.json(body, {
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
    });
  }

  const { message, finish_reason } = choice;

  const parts = [];
  if (message.reasoning_content) {
    parts.push({ text: message.reasoning_content, thought: true });
  }
  parts.push({ text: message.content || "" });

  const finishReason = FINISH_REASON_MAP[finish_reason] || "STOP";

  const geminiResponse = {
    candidates: [
      {
        content: { role: "model", parts },
        finishReason,
        index: 0,
      },
    ],
    modelVersion: body.model || model,
  };

  if (body.usage) {
    geminiResponse.usageMetadata = {
      promptTokenCount: body.usage.prompt_tokens || 0,
      candidatesTokenCount: body.usage.completion_tokens || 0,
      totalTokenCount: body.usage.total_tokens || 0,
    };
    const reasoningTokens = body.usage.completion_tokens_details?.reasoning_tokens;
    if (reasoningTokens) {
      geminiResponse.usageMetadata.thoughtsTokenCount = reasoningTokens;
    }
  }

  return Response.json(geminiResponse, {
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  });
}
