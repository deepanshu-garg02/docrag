/**
 * Model access, provider-agnostic. Two capabilities:
 *  - embed(texts)        -> vectors
 *  - chatStream(messages) -> streamed answer tokens
 *
 * Providers (chosen in wrangler.jsonc vars, see docs/adr/0008-model-providers.md):
 *  - "openai"     : OpenAI HTTP API (needs OPENAI_API_KEY secret + prepaid credits)
 *  - "workers-ai" : Cloudflare Workers AI via the AI binding (free daily allowance,
 *                   no API key, runs on Cloudflare's GPUs)
 *
 * ⚠ Embedding provider/model/dimensions must match what is stored in the
 * Vectorize index. Vectors from different models are NOT comparable, so switching
 * the embedding model means a new index + re-ingesting all documents.
 */
import type { Env } from "../env.ts";

export class LLMError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface ChatCompletionMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface StreamUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

const MAX_ANSWER_TOKENS = 1024;

// ---------------------------------------------------------------------------
// Embeddings
// ---------------------------------------------------------------------------
export async function embed(env: Env, inputs: string[]): Promise<number[][]> {
  const vectors = env.EMBEDDING_PROVIDER === "workers-ai" ? await embedWorkersAI(env, inputs) : await embedOpenAI(env, inputs);
  const dims = Number(env.EMBEDDING_DIMENSIONS);
  if (vectors[0] && vectors[0].length !== dims) {
    throw new LLMError(500, `Embedding model returned ${vectors[0].length} dims but EMBEDDING_DIMENSIONS=${dims}`);
  }
  return vectors;
}

/**
 * OpenAI: `dimensions` uses the Matryoshka property of text-embedding-3 models:
 * the vector is truncated + renormalized server-side, trading a little quality
 * for a lot of storage (1024 instead of 1536 to fit Vectorize's free tier).
 */
async function embedOpenAI(env: Env, inputs: string[]): Promise<number[][]> {
  const res = await openaiPost(env, "/embeddings", {
    model: env.EMBEDDING_MODEL,
    input: inputs,
    dimensions: Number(env.EMBEDDING_DIMENSIONS),
  });
  const json = (await res.json()) as { data: { index: number; embedding: number[] }[] };
  return json.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

/** Workers AI: bge-m3 natively outputs 1024-dim vectors (no truncation option). */
async function embedWorkersAI(env: Env, inputs: string[]): Promise<number[][]> {
  const out = (await runAI(env, env.EMBEDDING_MODEL, { text: inputs })) as { data?: number[][]; response?: number[][] };
  const data = out.data ?? out.response;
  if (!Array.isArray(data) || data.length !== inputs.length) {
    throw new LLMError(502, `Workers AI embedding returned an unexpected shape: ${JSON.stringify(out).slice(0, 200)}`);
  }
  return data;
}

// ---------------------------------------------------------------------------
// Chat (streaming)
// ---------------------------------------------------------------------------
export function chatStream(
  env: Env,
  messages: ChatCompletionMessage[],
  onUsage?: (u: StreamUsage) => void,
): AsyncGenerator<string> {
  return env.CHAT_PROVIDER === "workers-ai" ? chatWorkersAI(env, messages, onUsage) : chatOpenAI(env, messages, onUsage);
}

async function* chatOpenAI(env: Env, messages: ChatCompletionMessage[], onUsage?: (u: StreamUsage) => void) {
  const res = await openaiPost(env, "/chat/completions", {
    model: env.CHAT_MODEL,
    messages,
    stream: true,
    stream_options: { include_usage: true }, // usage arrives in the final chunk
  });
  yield* parseChatSSE(res.body!, onUsage);
}

async function* chatWorkersAI(env: Env, messages: ChatCompletionMessage[], onUsage?: (u: StreamUsage) => void) {
  // With stream: true the binding returns an SSE byte stream.
  const stream = (await runAI(env, env.CHAT_MODEL, { messages, stream: true, max_tokens: MAX_ANSWER_TOKENS })) as ReadableStream<Uint8Array>;
  yield* parseChatSSE(stream, onUsage);
}

/**
 * Parse a chat SSE stream. Handles both formats:
 *  - OpenAI:     data: {"choices":[{"delta":{"content":"Hel"}}], "usage": {...}}
 *  - Workers AI: data: {"response":"Hel", "usage": {...}}
 * Both end with `data: [DONE]`.
 */
async function* parseChatSSE(stream: ReadableStream<Uint8Array>, onUsage?: (u: StreamUsage) => void): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      let chunk: { response?: string; choices?: { delta?: { content?: string | null } }[]; usage?: StreamUsage | null };
      try {
        chunk = JSON.parse(data);
      } catch {
        continue; // ignore keep-alives / partial garbage
      }
      const delta = chunk.choices?.[0]?.delta?.content ?? chunk.response;
      if (delta) yield delta;
      if (chunk.usage) onUsage?.(chunk.usage);
    }
  }
}

// ---------------------------------------------------------------------------
// Transport helpers
// ---------------------------------------------------------------------------
async function openaiPost(env: Env, path: string, body: unknown): Promise<Response> {
  if (!env.OPENAI_API_KEY) throw new LLMError(500, "OPENAI_API_KEY is not configured on the server");
  const base = (env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.OPENAI_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new LLMError(res.status, `OpenAI ${path} failed (${res.status}): ${text.slice(0, 500)}`);
  }
  return res;
}

/**
 * Call a Workers AI model, retrying transient failures (timeouts, capacity).
 * Shared GPU capacity occasionally returns errors like "3046: Request timeout"
 * or "3040: Capacity temporarily exceeded"; a quick retry almost always works.
 */
export async function runAI(env: Env, model: string, input: unknown, attempts = 3): Promise<unknown> {
  for (let i = 1; ; i++) {
    try {
      return await env.AI.run(model as Parameters<Ai["run"]>[0], input as never);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const transient = /timeout|capacity|3040|3046|overloaded|temporarily|5\d\d/i.test(msg);
      if (!transient || i >= attempts) throw new LLMError(502, `Workers AI ${model} failed: ${msg}`);
      await new Promise((r) => setTimeout(r, 400 * 2 ** (i - 1)));
    }
  }
}
