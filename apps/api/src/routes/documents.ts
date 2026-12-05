/**
 * Document ingestion and management.
 *
 * Ingestion is CLIENT-DRIVEN and BATCHED (see docs/adr/0003-client-side-parsing.md):
 *   1. POST /api/documents                 upload the PDF (stored in Workers KV), get an id
 *   2. POST /api/documents/:id/chunks      send ≤ 64 chunks at a time; server embeds + stores
 *   3. POST /api/documents/:id/complete    mark the document as ready
 *
 * Why? Parsing PDFs is CPU heavy, and the Workers free plan allows only ~10 ms
 * of CPU per request. The browser parses + chunks; the Worker only does cheap
 * I/O work (waiting on OpenAI / D1 / Vectorize doesn't count as CPU time).
 * Small batches also give the UI a real progress bar, and each batch is
 * idempotent, so a failed batch can simply be retried.
 */
import type { Box, ChunkInput, DocumentInfo } from "@docrag/core";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Env } from "../env.ts";
import { bad } from "../lib/http.ts";
import { embed } from "../lib/llm.ts";

// Workers KV caps a single value at 25 MiB; stay a little under it.
const MAX_PDF_BYTES = 24 * 1024 * 1024;
const MAX_CHUNKS_PER_BATCH = 64;
const MAX_CHUNK_CHARS = 8000;

export const documents = new Hono<{ Bindings: Env }>();

interface DocRow {
  id: string;
  title: string;
  filename: string;
  page_count: number;
  chunk_count: number;
  status: DocumentInfo["status"];
  size_bytes: number | null;
  created_at: string;
}

const toInfo = (r: DocRow): DocumentInfo => ({
  id: r.id,
  title: r.title,
  filename: r.filename,
  pageCount: r.page_count,
  chunkCount: r.chunk_count,
  status: r.status,
  sizeBytes: r.size_bytes,
  createdAt: r.created_at,
});

const pdfKey = (id: string) => `docs/${id}.pdf`;
export const vectorId = (docId: string, chunkIndex: number) => `${docId}:${chunkIndex}`;

async function getDoc(env: Env, id: string): Promise<DocRow> {
  const row = await env.DB.prepare("SELECT * FROM documents WHERE id = ?").bind(id).first<DocRow>();
  if (!row) throw new HTTPException(404, { message: "document not found" });
  return row;
}

documents.get("/", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM documents ORDER BY created_at DESC").all<DocRow>();
  return c.json({ documents: results.map(toInfo) });
});

documents.post("/", async (c) => {
  const form = await c.req.formData();
  const file = form.get("file");
  const pageCount = Number(form.get("pageCount"));
  if (!file || typeof file === "string") bad("file is required (multipart field 'file')");
  const f = file as File;
  if (f.size > MAX_PDF_BYTES) bad(`PDF too large (max ${MAX_PDF_BYTES / 1024 / 1024} MB)`);
  if (!Number.isInteger(pageCount) || pageCount < 1) bad("pageCount is required");
  // Cheap sanity check: real PDFs start with "%PDF-"
  const head = new Uint8Array(await f.slice(0, 5).arrayBuffer());
  if (new TextDecoder().decode(head) !== "%PDF-") bad("file is not a PDF");

  const filename = (f.name || "document.pdf").slice(0, 200);
  const title = String(form.get("title") || filename.replace(/\.pdf$/i, "")).slice(0, 200);
  const id = crypto.randomUUID();

  // Original PDF -> Workers KV (free plan: 1 GB, 1,000 writes/day). See docs/adr/0009-pdf-storage-kv.md.
  await c.env.FILES.put(pdfKey(id), await f.arrayBuffer(), { metadata: { filename } });
  await c.env.DB.prepare(
    "INSERT INTO documents (id, title, filename, page_count, status, size_bytes) VALUES (?, ?, ?, ?, 'uploading', ?)",
  )
    .bind(id, title, filename, pageCount, f.size)
    .run();
  return c.json({ id }, 201);
});

function validateChunks(body: unknown, pageCount: number): ChunkInput[] {
  const chunks = (body as { chunks?: unknown })?.chunks;
  if (!Array.isArray(chunks) || chunks.length === 0 || chunks.length > MAX_CHUNKS_PER_BATCH) {
    bad(`chunks must be a non-empty array of at most ${MAX_CHUNKS_PER_BATCH}`);
  }
  return (chunks as ChunkInput[]).map((ch, i) => {
    const ok =
      ch &&
      Number.isInteger(ch.chunkIndex) &&
      ch.chunkIndex >= 0 &&
      Number.isInteger(ch.pageNumber) &&
      ch.pageNumber >= 1 &&
      ch.pageNumber <= pageCount &&
      typeof ch.text === "string" &&
      ch.text.trim().length > 0 &&
      ch.text.length <= MAX_CHUNK_CHARS &&
      Array.isArray(ch.boxes) &&
      ch.boxes.length <= 400 &&
      ch.boxes.every((b: Box) => [b?.x, b?.y, b?.w, b?.h].every((n) => typeof n === "number" && n >= 0 && n <= 1));
    if (!ok) bad(`chunk #${i} is invalid`);
    return {
      chunkIndex: ch.chunkIndex,
      pageNumber: ch.pageNumber,
      text: ch.text,
      boxes: ch.boxes,
      tokenEstimate: Number(ch.tokenEstimate) || Math.ceil(ch.text.length / 4),
    };
  });
}

documents.post("/:id/chunks", async (c) => {
  const doc = await getDoc(c.env, c.req.param("id"));
  const chunks = validateChunks(await c.req.json(), doc.page_count);

  // Contextual embedding: prefix the doc title + page so the vector also
  // "knows" where the text comes from (helps questions that name the document).
  const vectors = await embed(
    c.env,
    chunks.map((ch) => `${doc.title} (page ${ch.pageNumber})\n\n${ch.text}`),
  );

  // 1) Store text + boxes + keyword index in D1 (one atomic batch).
  const stmts = chunks.flatMap((ch) => {
    const id = vectorId(doc.id, ch.chunkIndex);
    return [
      c.env.DB.prepare(
        `INSERT OR REPLACE INTO chunks (id, doc_id, page_number, chunk_index, text, boxes, token_estimate)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, doc.id, ch.pageNumber, ch.chunkIndex, ch.text, JSON.stringify(ch.boxes), ch.tokenEstimate),
      c.env.DB.prepare("DELETE FROM chunks_fts WHERE chunk_id = ?").bind(id),
      c.env.DB.prepare("INSERT INTO chunks_fts (text, chunk_id, doc_id) VALUES (?, ?, ?)").bind(ch.text, id, doc.id),
    ];
  });
  await c.env.DB.batch(stmts);

  // 2) Store vectors. upsert = insert or overwrite, so retries are safe.
  await c.env.VECTORIZE.upsert(
    chunks.map((ch, i) => ({
      id: vectorId(doc.id, ch.chunkIndex),
      values: vectors[i]!,
      metadata: { docId: doc.id, page: ch.pageNumber },
    })),
  );
  return c.json({ stored: chunks.length });
});

documents.post("/:id/complete", async (c) => {
  const doc = await getDoc(c.env, c.req.param("id"));
  const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM chunks WHERE doc_id = ?").bind(doc.id).first<number>("n");
  await c.env.DB.prepare("UPDATE documents SET status = 'ready', chunk_count = ? WHERE id = ?").bind(count ?? 0, doc.id).run();
  return c.json({ id: doc.id, chunkCount: count ?? 0 });
});

documents.get("/:id/file", async (c) => {
  const doc = await getDoc(c.env, c.req.param("id"));
  const body = await c.env.FILES.get(pdfKey(doc.id), "stream");
  if (!body) throw new HTTPException(404, { message: "file not found" });
  return new Response(body, {
    headers: {
      "content-type": "application/pdf",
      // the file for a given id never changes, so browsers may cache it
      "cache-control": "private, max-age=86400, immutable",
    },
  });
});

documents.delete("/:id", async (c) => {
  const doc = await getDoc(c.env, c.req.param("id"));
  const { results } = await c.env.DB.prepare("SELECT id FROM chunks WHERE doc_id = ?").bind(doc.id).all<{ id: string }>();
  const ids = results.map((r) => r.id);
  for (let i = 0; i < ids.length; i += 500) {
    await c.env.VECTORIZE.deleteByIds(ids.slice(i, i + 500));
  }
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM chunks_fts WHERE doc_id = ?").bind(doc.id),
    c.env.DB.prepare("DELETE FROM chunks WHERE doc_id = ?").bind(doc.id),
    c.env.DB.prepare("DELETE FROM documents WHERE id = ?").bind(doc.id),
  ]);
  await c.env.FILES.delete(pdfKey(doc.id));
  return c.json({ deleted: doc.id, chunks: ids.length });
});
