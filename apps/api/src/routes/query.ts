/**
 * Query endpoints:
 *   POST /api/retrieve       retrieval only (used by the UI debug view and the eval scripts)
 *   POST /api/chat           retrieval + streamed LLM answer (Server-Sent Events)
 *   GET  /api/chunks/sample  random chunks (used to generate synthetic eval questions)
 */
import { encodeSSE, type ChatMessage, type ChatRequest } from "@docrag/core";
import { Hono } from "hono";
import type { Env } from "../env.ts";
import { bad, parseDocIds, parseMode, parseQuery, parseTopK } from "../lib/http.ts";
import { chatStream, type StreamUsage } from "../lib/llm.ts";
import { buildMessages } from "../lib/prompt.ts";
import { retrieve } from "../lib/retrieval.ts";

export const query = new Hono<{ Bindings: Env }>();

/** Chunks with a rerank probability below this are treated as irrelevant (tune with evals). */
const MIN_RERANK_SCORE = 0.01;

query.post("/retrieve", async (c) => {
  const body = await c.req.json<Record<string, unknown>>();
  const mode = parseMode(body.mode);
  const { results, timingsMs } = await retrieve(
    c.env,
    parseQuery(body.query),
    mode,
    parseTopK(body.topK, 10),
    parseDocIds(body.docIds),
  );
  return c.json({ mode, results, timingsMs });
});

function parseHistory(v: unknown): ChatMessage[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) bad("history must be an array");
  return (v as ChatMessage[])
    .filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string")
    .slice(-10);
}

query.post("/chat", async (c) => {
  const body = await c.req.json<ChatRequest>();
  const question = parseQuery(body.question, "question");
  const mode = parseMode(body.mode);
  const topK = parseTopK(body.topK, 5);
  const docIds = parseDocIds(body.docIds);
  const history = parseHistory(body.history);

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  const send = (event: string, data: unknown) => writer.write(enc.encode(encodeSSE(event, data)));

  // Produce the stream in the background; the Response is returned immediately.
  const run = async () => {
    const t0 = Date.now();
    try {
      const retrieved = await retrieve(c.env, question, mode, topK, docIds);
      const { timingsMs } = retrieved;
      // Relevance gate: the cross-encoder gives ~0.0000x to unrelated passages.
      // If nothing clears the bar, send NO sources so the model refuses cleanly
      // instead of citing irrelevant text (and we spend fewer tokens).
      const results = retrieved.results.filter((r) => r.scores.rerank === undefined || r.scores.rerank >= MIN_RERANK_SCORE);
      // Send sources FIRST so the UI can show them while the answer streams in.
      await send("sources", { sources: results, timingsMs });

      let usage: StreamUsage | undefined;
      const tLlm = Date.now();
      let firstTokenMs: number | undefined;
      for await (const delta of chatStream(c.env, buildMessages(question, results, history), (u) => (usage = u))) {
        firstTokenMs ??= Date.now() - tLlm;
        await send("delta", { text: delta });
      }
      await send("done", {
        timingsMs: { ...timingsMs, llmFirstToken: firstTokenMs ?? 0, llmTotal: Date.now() - tLlm, total: Date.now() - t0 },
        usage,
      });
    } catch (err) {
      console.error("chat failed", err);
      await send("error", { message: err instanceof Error ? err.message : "unknown error" }).catch(() => {});
    } finally {
      await writer.close().catch(() => {});
    }
  };
  c.executionCtx.waitUntil(run());

  return new Response(readable, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
});

query.get("/chunks/sample", async (c) => {
  const n = Math.min(Math.max(Number(c.req.query("n") ?? 20) || 20, 1), 200);
  const minTokens = Number(c.req.query("minTokens") ?? 80) || 0;
  const { results } = await c.env.DB.prepare(
    `SELECT c.id, c.doc_id AS docId, d.filename AS docFilename, d.title AS docTitle,
            c.page_number AS pageNumber, c.text
     FROM chunks c JOIN documents d ON d.id = c.doc_id
     WHERE d.status = 'ready' AND c.token_estimate >= ?
     ORDER BY RANDOM() LIMIT ?`,
  )
    .bind(minTokens, n)
    .all();
  return c.json({ chunks: results });
});
