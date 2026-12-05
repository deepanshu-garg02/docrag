# Architecture

## 1. Goals and constraints
| Goal | How it is met |
|---|---|
| Answers grounded in the user's PDFs, with verifiable sources | RAG with numbered sources and `[n]` citations |
| Show *where* an answer came from | Each chunk stores its page and normalized bounding boxes, which are drawn over the rendered page |
| Measurably good retrieval | Hybrid search, then reranking, plus an offline evaluation harness |
| Hosted on Cloudflare, close to free | Pages, Workers, D1, KV, Vectorize and Workers AI (free plan, no payment method) |
| Keep the API key safe | The key exists only as a Worker secret and never reaches the browser |

Hard platform constraint: a Worker on the free plan gets about **10 ms of CPU per request**. Time spent waiting on the network (OpenAI, D1, Vectorize) does not count. This is why PDF parsing and chunking run **in the browser** ([ADR-0003](adr/0003-client-side-parsing.md)).

## 2. Components
| Component | Tech | Responsibility | Code |
|---|---|---|---|
| Web app | React 19, Vite, pdf.js | Upload, parse, chunk, chat UI, PDF viewer and highlights | `apps/web/src` |
| API | Cloudflare Worker + Hono | Ingestion endpoints, retrieval pipeline, LLM streaming | `apps/api/src` |
| Core library | TypeScript (no runtime deps) | Extraction math, chunker, RRF, metrics, SSE | `packages/core/src` |
| File storage | Workers KV | Original PDFs (key `docs/<id>.pdf`, ≤ 24 MB each) | [ADR-0009](adr/0009-pdf-storage-kv.md) |
| Relational DB | D1 (SQLite) | `documents`, `chunks`, `chunks_fts` (FTS5) | `apps/api/migrations` |
| Vector DB | Vectorize (1024 dimensions, cosine) | One vector per chunk, metadata `{docId, page}` | |
| Reranker | Workers AI `@cf/baai/bge-reranker-base` | Cross-encoder relevance scores | `apps/api/src/lib/retrieval.ts` |
| LLM + embeddings | Workers AI by default (`llama-3.3-70b`, `bge-m3`); OpenAI optional (ADR-0008) | Answer generation, vectors | `apps/api/src/lib/llm.ts` |
| CLI tools | Node + tsx | Bulk ingest, eval dataset, eval runs | `tools/src` |

## 3. Ingestion flow
```
Browser                                   Worker                       Storage
───────                                   ──────                       ───────
pdf.js: page.getTextContent()
  → items {str, transform, width}
  → normalized boxes (0..1, top-left)
chunkDocument(): ~400 tokens, 60 overlap,
  sentence-aligned, never crosses pages
POST /api/documents (multipart PDF) ───►  validate %PDF-, size ──────► KV put
                                          INSERT documents(uploading) ► D1
for each batch of 32 chunks:
POST /api/documents/:id/chunks ────────►  embed("title (page N)\n\n" + text) → bge-m3 / OpenAI
                                          D1 batch: chunks + chunks_fts ► D1
                                          VECTORIZE.upsert(id, vector,
                                            {docId, page}) ──────────────► Vectorize
POST /api/documents/:id/complete ──────►  status = ready
```
- **Chunk id = vector id = `<docId>:<chunkIndex>`.** This shared id is how a vector hit is joined back to its text and boxes.
- **Every batch is idempotent** (`INSERT OR REPLACE` / `upsert`), so the client simply retries on failure.
- If ingestion fails, the client deletes the half-built document.

## 4. Query flow (`POST /api/chat`)
```
question
  ├─► embed (bge-m3) ─► Vectorize.query(topK 20, filter docId ∈ selection) ─┐
  └─► buildFtsQuery ─► D1 FTS5 MATCH ... ORDER BY bm25() LIMIT 20 ────────┤   (in parallel)
                                                                           ▼
                                                  Reciprocal Rank Fusion (k = 60)
                                                                           ▼
                                                  hydrate top 30 from D1 (text, page, boxes)
                                                                           ▼
                                                  Workers AI cross-encoder rerank → top 5
                                                                           ▼
                                                  relevance gate: drop rerank < 0.01
                                                                           ▼
          SSE "sources" event  ◄───────────────────────────────────────────┘
          LLM chat (stream) with numbered sources → SSE "delta" events
          SSE "done" (timings, token usage)
```
The UI turns `[n]` into a button. Clicking it calls `setViewer({docId, page, boxes})`. The viewer then renders the page to a canvas and positions `<div class="highlight">` elements using CSS percentages.

Retrieval modes (`vector`, `bm25`, `hybrid`, `hybrid_rerank`) stop at different stages of the pipeline above. This lets the eval harness measure what each stage contributes.

## 5. Data model (D1)
```sql
documents(id PK, title, filename, page_count, chunk_count, status, size_bytes, created_at)
chunks(id PK "<docId>:<idx>", doc_id FK, page_number, chunk_index, text, boxes JSON, token_estimate)
chunks_fts USING fts5(text, chunk_id UNINDEXED, doc_id UNINDEXED, tokenize='porter unicode61')
```
Vectorize stores `{id, values[1024], metadata: {docId, page}}`. It has a metadata index on `docId` so searches can be limited to the selected documents.

## 6. API reference
Every route except `/api/health` requires the `x-app-passcode` header when `APP_PASSCODE` is set.

| Method | Path | Body / query | Response |
|---|---|---|---|
| GET | `/api/health` | | `{ok, passcodeRequired, models}` |
| GET | `/api/documents` | | `{documents: DocumentInfo[]}` |
| POST | `/api/documents` | multipart: `file`, `pageCount`, `title?` | `{id}` |
| POST | `/api/documents/:id/chunks` | `{chunks: ChunkInput[]}` (≤ 64) | `{stored}` |
| POST | `/api/documents/:id/complete` | | `{id, chunkCount}` |
| GET | `/api/documents/:id/file` | | the PDF bytes |
| DELETE | `/api/documents/:id` | | `{deleted, chunks}` |
| POST | `/api/retrieve` | `{query, mode?, topK?, docIds?}` | `{mode, results: RetrievedChunk[], timingsMs}` |
| POST | `/api/chat` | `{question, history?, docIds?, mode?, topK?}` | SSE: `sources` → `delta`* → `done` \| `error` |
| GET | `/api/chunks/sample` | `?n=20&minTokens=80` | random chunks (for eval dataset generation) |

The wire types are defined in `packages/core/src/types.ts`.

## 7. Environments
| | Local dev (`wrangler dev`) | Production (`--env production`) |
|---|---|---|
| Worker | runs on your machine (:8789) | `docrag-api`: https://docrag-api.deepanshu1999.workers.dev |
| D1 / KV | local SQLite and files in `.wrangler/` | `docrag-db` / KV namespace `docrag-files` |
| Vectorize | **remote** `docrag-chunks-dev` | `docrag-chunks` |
| Workers AI | remote (billed, but has a free allowance) | remote |
| Secrets | `apps/api/.dev.vars` | `wrangler secret put` |
| Frontend | Vite on :5173 | Cloudflare Pages (`docrag.pages.dev`) |

## 8. Security
- Model credentials: Workers AI uses the binding (no key at all). An OpenAI key, if used, exists only as a Worker secret. The browser never sees it.
- An optional `APP_PASSCODE` gate protects your bill, compared in constant time.
- CORS: `ALLOWED_ORIGINS` limits which sites can call the API from a browser. This is not authentication, and the passcode covers that.
- Uploads are checked for the `%PDF-` signature and capped at 25 MB, and chunk payloads are validated.
- SQL is always parameterized. FTS queries are reduced to quoted word tokens, which prevents FTS syntax injection.
- The answer renderer is a tiny markdown subset built from React elements (no `dangerouslySetInnerHTML`).

## 9. Known limitations and roadmap
- **Scanned PDFs:** they have no text layer, so ingestion will need OCR (for example Workers AI vision or Tesseract in the browser).
- **Tables and multi-column layouts:** text order follows pdf.js, which is usually fine but not always.
- **Citation marker clash:** academic PDFs contain their own `[13]`-style references, and the model might echo one. The UI disables citation buttons that don't match a source. If this shows up in evals, switch to a distinct marker such as `[S1]`.
- **Follow-up questions:** retrieval uses only the latest question. Query rewriting with chat history is planned.
- **Ingestion latency:** Vectorize is eventually consistent, so new vectors become searchable a few seconds after upsert.
- **Multi-user isolation:** all documents are shared in this single-user design. Per-user scoping would add a `user_id` to rows and to the vector metadata filter.
- **Observability:** Workers logs are enabled. Langfuse or AI Gateway could add tracing and cost tracking.
