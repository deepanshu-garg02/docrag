# Learning notes — index

These notes explain every concept used in DocRAG, tied to the actual code.
Read them in order the first time; later, use them as reference.

| # | Note | What you'll learn |
|---|------|-------------------|
| 01 | [RAG basics](01-rag-basics.md) | What Retrieval-Augmented Generation is, the two pipelines (ingestion & query), and how RAG fails |
| 02 | [PDF parsing & highlighting](02-pdf-parsing-and-highlighting.md) | How pdf.js gives us text + positions, coordinate systems, how a highlight lands on the right line |
| 03 | [Chunking](03-chunking.md) | Why and how we split pages into overlapping, sentence-aligned, page-bounded chunks |
| 04 | [Embeddings & Vectorize](04-embeddings-and-vectorize.md) | What an embedding is, cosine similarity, 1024 vs 1536 dims, Vectorize limits and quirks |
| 05 | [Hybrid search: BM25 + RRF](05-hybrid-search-bm25-rrf.md) | Keyword search with SQLite FTS5, and fusing it with vector search |
| 06 | [Reranking](06-reranking.md) | Bi-encoders vs cross-encoders, and why we rerank only the top 30 |
| 07 | [Generation & citations](07-generation-and-citations.md) | Prompt design, numbered sources, `[n]` → page highlight, streaming with SSE |
| 08 | [Evaluation](08-evaluation.md) | Golden datasets, hit@k / MRR / nDCG, LLM-as-judge, and the experiment loop |
| 09 | [Cloudflare platform](09-cloudflare-platform.md) | Pages, Workers, D1, KV, Vectorize, Workers AI, limits, costs, security |

## The whole system on one screen

```
 INGESTION (once per PDF)                         QUERY (every question)
 ───────────────────────                          ──────────────────────
 Browser                                          Browser ── question ──► Worker
  pdf.js → text + boxes        (02)                                        │
  chunker → chunks + boxes     (03)               embed question ─► Vectorize ─┐ (04)
      │ batches of 32                             FTS5 BM25 in D1 ─────────────┤ (05)
      ▼                                                              RRF fuse ─┘
 Worker                                                        rerank top 30   (06)
  embeddings (bge-m3)──► Vectorize (04)                        top 5 → LLM     (07)
  text + boxes + FTS ──► D1                                    stream answer + sources
  original PDF       ──► KV                       Browser: click [n] → page + highlight (02)
```

## Where the code lives

- `packages/core/src/` — shared, pure logic (extraction, chunking, RRF, metrics, SSE, text helpers)
- `apps/api/src/` — the Cloudflare Worker (routes, retrieval, LLM providers, prompt)
- `apps/web/src/` — the React app (upload, chat, PDF viewer)
- `tools/src/` — CLI ingestion and evaluation scripts

Every note ends with **Try it yourself** exercises. Doing them is the fastest
way to really own this material.
