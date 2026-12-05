/**
 * The retrieval pipeline. This is the heart of RAG quality.
 *
 *   question ─┬─► embed ─► Vectorize (semantic, top 20) ─┐
 *             └─► FTS5 BM25 in D1 (keyword, top 20) ─────┴─► RRF fuse ─► top 30
 *                                                                  │
 *                                         cross-encoder rerank ◄───┘
 *                                                  │
 *                                              final top K (5)
 *
 * Each mode stops at a different step so the evaluation scripts can measure
 * exactly how much every stage adds:
 *   vector        – semantic search only
 *   bm25          – keyword search only
 *   hybrid        – both, fused with RRF
 *   hybrid_rerank – hybrid + cross-encoder reranking (default)
 */
import { buildFtsQuery, reciprocalRankFusion, type Box, type RetrievalMode, type RetrievedChunk } from "@docrag/core";
import type { Env } from "../env.ts";
import { embed, runAI } from "./llm.ts";

const CANDIDATES_PER_RETRIEVER = 20;
const RERANK_POOL = 30;

interface Ranked {
  id: string;
  score: number;
}

export async function vectorSearch(env: Env, query: string, topK: number, docIds?: string[]): Promise<Ranked[]> {
  const [vector] = await embed(env, [query]);
  const res = await env.VECTORIZE.query(vector!, {
    topK: Math.min(topK, 100),
    returnMetadata: "none",
    // Filtering on docId requires a metadata index (see docs/setup-and-deploy.md).
    ...(docIds?.length ? { filter: { docId: { $in: docIds } } } : {}),
  });
  return res.matches.map((m) => ({ id: m.id, score: m.score }));
}

export async function bm25Search(env: Env, query: string, topK: number, docIds?: string[]): Promise<Ranked[]> {
  const match = buildFtsQuery(query);
  if (!match) return [];
  const docFilter = docIds?.length ? `AND doc_id IN (${docIds.map(() => "?").join(",")})` : "";
  const sql = `SELECT chunk_id, bm25(chunks_fts) AS score
               FROM chunks_fts
               WHERE chunks_fts MATCH ? ${docFilter}
               ORDER BY score
               LIMIT ?`;
  const { results } = await env.DB.prepare(sql)
    .bind(match, ...(docIds ?? []), topK)
    .all<{ chunk_id: string; score: number }>();
  return results.map((r) => ({ id: r.chunk_id, score: r.score }));
}

interface ChunkRow {
  id: string;
  doc_id: string;
  page_number: number;
  chunk_index: number;
  text: string;
  boxes: string;
  title: string;
  filename: string;
}

/** Load full chunk rows (text, page, boxes) for a list of ids, preserving order. */
export async function hydrate(env: Env, ids: string[]): Promise<Map<string, RetrievedChunk>> {
  const map = new Map<string, RetrievedChunk>();
  if (ids.length === 0) return map;
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.doc_id, c.page_number, c.chunk_index, c.text, c.boxes, d.title, d.filename
     FROM chunks c JOIN documents d ON d.id = c.doc_id
     WHERE c.id IN (${ids.map(() => "?").join(",")})`,
  )
    .bind(...ids)
    .all<ChunkRow>();
  for (const r of results) {
    map.set(r.id, {
      id: r.id,
      docId: r.doc_id,
      docTitle: r.title,
      docFilename: r.filename,
      pageNumber: r.page_number,
      chunkIndex: r.chunk_index,
      text: r.text,
      boxes: JSON.parse(r.boxes) as Box[],
      scores: {},
    });
  }
  return map;
}

/**
 * Cross-encoder reranking with Workers AI.
 * A cross-encoder reads (question, passage) TOGETHER and outputs a relevance
 * score. It is much more accurate than comparing two independent embeddings,
 * but too slow to run over the whole corpus, so we only rerank the top ~30.
 */
export async function rerank(env: Env, query: string, chunks: RetrievedChunk[], topK: number) {
  if (chunks.length === 0) return [];
  const out = (await runAI(env, env.RERANK_MODEL, {
    query,
    contexts: chunks.map((c) => ({ text: c.text })),
    top_k: topK,
  })) as { response?: { id: number; score: number }[] };
  // Workers AI already returns a 0..1 relevance probability (verified empirically:
  // relevant ≈ 0.05–1.0, unrelated ≈ 0.00004). No sigmoid needed.
  return (out.response ?? [])
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .map((r) => {
      const c = chunks[r.id]!;
      return { ...c, scores: { ...c.scores, rerank: r.score } };
    });
}

export async function retrieve(
  env: Env,
  query: string,
  mode: RetrievalMode = "hybrid_rerank",
  topK = 5,
  docIds?: string[],
): Promise<{ results: RetrievedChunk[]; timingsMs: Record<string, number> }> {
  const timingsMs: Record<string, number> = {};
  const time = async <T>(label: string, fn: () => Promise<T>) => {
    const t0 = Date.now();
    try {
      return await fn();
    } finally {
      timingsMs[label] = Date.now() - t0;
    }
  };

  const wantVector = mode !== "bm25";
  const wantBm25 = mode !== "vector";
  const poolSize = mode === "vector" || mode === "bm25" ? topK : CANDIDATES_PER_RETRIEVER;

  // Run both retrievers in parallel.
  const [vec, kw] = await Promise.all([
    wantVector ? time("vector", () => vectorSearch(env, query, poolSize, docIds)) : Promise.resolve([] as Ranked[]),
    wantBm25 ? time("bm25", () => bm25Search(env, query, poolSize, docIds)) : Promise.resolve([] as Ranked[]),
  ]);

  let orderedIds: string[];
  let rrfScores = new Map<string, number>();
  if (mode === "vector") orderedIds = vec.map((v) => v.id);
  else if (mode === "bm25") orderedIds = kw.map((k) => k.id);
  else {
    const fused = reciprocalRankFusion([vec.map((v) => v.id), kw.map((k) => k.id)]);
    rrfScores = new Map(fused.map((f) => [f.id, f.score]));
    orderedIds = fused.slice(0, mode === "hybrid" ? topK : RERANK_POOL).map((f) => f.id);
  }

  const rows = await time("hydrate", () => hydrate(env, orderedIds));
  const vecById = new Map(vec.map((v, i) => [v.id, { score: v.score, rank: i + 1 }]));
  const kwById = new Map(kw.map((k, i) => [k.id, { score: k.score, rank: i + 1 }]));
  // Vectors can briefly outlive their D1 rows (e.g. right after a delete), so skip missing ids.
  let results: RetrievedChunk[] = orderedIds
    .map((id) => rows.get(id))
    .filter((c): c is RetrievedChunk => !!c)
    .map((c) => ({
      ...c,
      scores: {
        vector: vecById.get(c.id)?.score,
        vectorRank: vecById.get(c.id)?.rank,
        bm25: kwById.get(c.id)?.score,
        bm25Rank: kwById.get(c.id)?.rank,
        rrf: rrfScores.get(c.id),
      },
    }));

  if (mode === "hybrid_rerank") {
    results = await time("rerank", () => rerank(env, query, results, topK));
  }
  return { results: results.slice(0, topK), timingsMs };
}
