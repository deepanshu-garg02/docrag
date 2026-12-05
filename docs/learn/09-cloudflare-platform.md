# 09 — The Cloudflare platform

Config: `apps/api/wrangler.jsonc`, bindings typed in `apps/api/src/env.ts`,
setup commands in `docs/setup-and-deploy.md`.

## The pieces

```
                         ┌──────────── Cloudflare ────────────────────────────┐
 browser ──HTTPS──► Pages (static React build: HTML/JS/CSS, pdf.js worker)    │
    │                                                                          │
    └──fetch /api/*──► Worker "docrag-api" (Hono router, TypeScript)          │
                          ├─ env.DB        D1        SQLite: documents, chunks, FTS5
                          ├─ env.FILES     KV        original PDF files
                          ├─ env.VECTORIZE Vectorize embeddings (1024-d)
                          ├─ env.AI        Workers AI reranker
                          └─ fetch() ──────────────────────────► OpenAI API (outside)
                         └────────────────────────────────────────────────────┘
```

| Product | What it is | Our use |
|---|---|---|
| **Pages** | Static site hosting on the global CDN | the React app (`apps/web/dist`) |
| **Workers** | Serverless JS/TS functions running at the edge (V8 isolates, not containers) | the API (`apps/api`) |
| **D1** | Managed SQLite | metadata, chunk text + boxes, FTS5 keyword index |
| **Workers KV** | Global key-value store (values ≤ 25 MiB) | the PDFs (`docs/<id>.pdf`). R2 would be the natural choice, but enabling it requires a payment method (see ADR-0009) |
| **Vectorize** | Vector database | chunk embeddings |
| **Workers AI** | Hosted open models | `bge-reranker-base` |

**Pages vs Workers:** Pages serves files; a Worker runs code. We keep them separate
(frontend on Pages, API on a Worker) so each deploys independently and the
API stays a clean, testable service. Because they're on different origins, the
API needs CORS (below).

## Bindings

A **binding** is how a Worker gets access to a resource — no URLs, no
credentials in code. Declared in `wrangler.jsonc`, they appear as `env.DB`,
`env.BUCKET`, etc. Cloudflare injects them at runtime, so the Worker can only
reach the resources you bound. Secrets (`OPENAI_API_KEY`, `APP_PASSCODE`) are
injected the same way but stored encrypted.

## Environments: dev vs production

`wrangler.jsonc` has two configurations:

| | top level (local dev) | `env.production` |
|---|---|---|
| Worker name | `docrag-api-dev` | `docrag-api` |
| D1 | **local** SQLite file in `.wrangler/` | `docrag-db` (remote) |
| KV | **local** folder | KV namespace `docrag-files` |
| Vectorize | `docrag-chunks-dev` — **remote** (no simulator) | `docrag-chunks` |
| Workers AI | remote (always) | remote |

`npm run dev:api` runs the Worker on your machine; only Vectorize/AI calls go to
Cloudflare. Writes through remote bindings are real (and billed), which is why
dev uses a **separate index**. Bindings aren't inherited between environments,
so every binding is repeated under `env.production`.

## CPU limits — why PDF parsing happens in the browser

Workers measure **CPU time**, not wall time. Waiting on OpenAI, D1 or Vectorize
costs ~0 CPU. But parsing a PDF is pure CPU.

- Free plan: **~10 ms CPU per request** — not enough to parse a PDF.
- Paid plan ($5/mo): 30 s default, configurable up to minutes.

So (ADR 0003) the **browser** runs pdf.js and the chunker, then sends small
batches (32 chunks) of plain JSON. Each Worker request just does validation,
one embedding call, one D1 batch, one Vectorize upsert — mostly waiting. Bonus:
a real progress bar and retryable batches. The CLI (`tools/src/ingest.ts`)
reuses the same core code in Node.

## Free tier & rough costs (verify current numbers on Cloudflare's pricing pages)

| Resource | Free plan | Our usage (personal) |
|---|---|---|
| Workers | 100k requests/day | a chat = 1 request; a 100-page PDF ≈ 10 requests |
| D1 | 5 GB, millions of row reads/day | tiny |
| KV | 1 GB storage, 100k reads/day, 1,000 writes/day | PDFs (1 upload = 1 write) |
| Vectorize | 5 M stored dims, 30 M queried dims/mo | ≈ 4,880 chunks at 1024 dims (note 04) |
| Workers AI | daily free "neurons" allocation | reranking 30 chunks/question |

OpenAI (approximate list prices — check the pricing page):

```
Embedding a 100-page PDF ≈ 250 chunks × ~420 tokens ≈ 105k tokens
  × $0.02 / 1M tokens (text-embedding-3-small)      ≈ $0.002
One chat ≈ 5 sources × 420 + prompt ≈ 2.5k input tokens + 300 output
  with a "mini" model                                ≈ $0.001–0.002
1,000 questions/month                                ≈ $1–2
```

## Security

- **Secrets never reach the browser.** The OpenAI key lives in `.dev.vars`
  (local, git-ignored) or `wrangler secret put` (prod). The browser only talks
  to our Worker. Never put keys in `VITE_*` variables — those are compiled into
  the public JS bundle.
- **Passcode** (`APP_PASSCODE`, optional): checked by middleware in
  `apps/api/src/index.ts` on every `/api/*` request except health and CORS
  preflight, using a constant-time comparison. The web app asks for it once and
  sends it as `x-app-passcode`. It protects your OpenAI bill from strangers. For
  stronger protection use **Cloudflare Access** (login wall, free for small teams)
  or add Turnstile + rate limiting.
- **CORS**: `ALLOWED_ORIGINS` lists which websites may call the API from a
  browser (`*` in dev, your Pages URL in prod). CORS is a *browser* protection,
  not authentication — scripts can still call the API, which is why the
  passcode exists.
- **Input validation**: `apps/api/src/lib/http.ts` and `validateChunks()` cap
  sizes (PDF ≤ 25 MB, ≤ 64 chunks/batch, ≤ 8,000 chars/chunk, boxes within 0..1)
  and all SQL uses bound parameters (no SQL injection; FTS input is sanitized).

## Observability

`"observability": { "enabled": true }` turns on Workers Logs: `console.error`
output from the Worker appears in the Cloudflare dashboard. Locally, logs print
in the `wrangler dev` terminal. `npx wrangler tail --env production` streams live
production logs.

## Try it yourself

1. Run `npx wrangler d1 execute docrag-db-dev --local --command "SELECT COUNT(*) FROM chunks"`.
2. Look inside `.wrangler/state/` after uploading a PDF locally: find the KV file
   and the SQLite database.
3. Set `APP_PASSCODE` in `.dev.vars`, restart, and watch the app ask for it.
   Then `curl` `/api/documents` without the header — what status do you get?
4. Use `wrangler tail` on production while asking a question; find the log
   lines for a failing request (e.g. temporarily set a wrong `OPENAI_API_KEY`
   in dev — OpenAI errors are logged via `console.error`; 400 validation errors
   like `topK: 99` are returned to the client but not logged).
