# DocRAG: chat with your PDFs, with highlighted sources

A retrieval-augmented generation (RAG) chatbot. You upload PDFs and ask questions. Every answer cites its sources, and when you click a citation the PDF opens **at the exact page with the passage highlighted**.

The app runs entirely on Cloudflare: Pages, Workers, D1, Workers KV, Vectorize and Workers AI, all on the free plan with no payment method. By default the models also run on Workers AI (free daily allowance). OpenAI can be switched on in config.

```
 ┌──────────── Browser (Cloudflare Pages) ─────────────┐
 │  React UI · pdf.js: parse PDF → text + positions    │
 │  chunk (in browser) · render pages + highlights     │
 └───────────────┬─────────────────────────────────────┘
                 │ HTTPS (JSON / Server-Sent Events)
 ┌───────────────▼──────────── API Worker ─────────────┐
 │  /documents  ingest batches → embed → store         │
 │  /chat       hybrid retrieve → rerank → LLM stream  │
 │  /retrieve   retrieval only (debug + evaluation)    │
 └──┬──────────┬───────────┬────────────┬──────────┬───┘
    │          │           │            │          │
   KV         D1       Vectorize    Workers AI       OpenAI
  (PDFs)  (chunks,     (vectors)   (reranker,      (optional
          boxes, FTS5)             embeddings,      provider)
                                   chat LLM)
```

## Features
- **Page-level highlighting.** Each chunk stores its page number and the line boxes where it sits on that page.
- **Hybrid retrieval.** Semantic search (Vectorize) is combined with keyword search (BM25 via SQLite FTS5), and the two result lists are fused with Reciprocal Rank Fusion.
- **Reranking.** A cross-encoder (`@cf/baai/bge-reranker-base`) reorders the top 30 candidates and keeps the best 5.
- **Streaming answers** with clickable `[n]` citations.
- **Evaluation toolkit.** It generates synthetic datasets, compares the four retrieval modes using hit@k, recall@k, MRR and nDCG, and grades answers with an LLM judge.
- **A debug view in the UI** shows the vector, BM25, RRF and rerank scores plus per-stage timings for every answer.

## Repository layout
```
packages/core/   Shared TypeScript: PDF extraction, chunking, RRF, metrics, SSE (unit tested)
apps/api/        Cloudflare Worker (Hono): ingestion, retrieval, chat
apps/web/        React + Vite frontend (deployed to Cloudflare Pages)
tools/           CLI: bulk ingestion + evaluation scripts, datasets, results
docs/            Architecture, setup/deploy guide, ADRs, learning notes
```

## Quick start (local)
Prerequisites: Node 22.13 or newer, and a Cloudflare account (`npx wrangler login`). An OpenAI key is optional.

```bash
npm install
cp apps/api/.dev.vars.example apps/api/.dev.vars   # set APP_PASSCODE (OPENAI_API_KEY only if using OpenAI)
cp tools/.env.example tools/.env                    # for the eval scripts

# one-time: create the dev vector index (Vectorize has no local emulator)
cd apps/api
npx wrangler vectorize create docrag-chunks-dev --dimensions=1024 --metric=cosine
npx wrangler vectorize create-metadata-index docrag-chunks-dev --property-name=docId --type=string
npm run db:migrate:local
cd ../..

npm run dev:api     # http://localhost:8789
npm run dev:web     # http://localhost:5173
```

Full setup, including the production deploy to Cloudflare, is in **[docs/setup-and-deploy.md](docs/setup-and-deploy.md)**.

## Common commands
| What | Command |
|---|---|
| Unit tests | `npm test` |
| Typecheck everything | `npm run typecheck` |
| Bulk ingest PDFs | `npm run ingest -w @docrag/tools -- ./my-pdfs` |
| Preview chunks without uploading | `npm run ingest -w @docrag/tools -- --dry-run file.pdf` |
| Generate an eval dataset | `npm run eval:dataset -w @docrag/tools -- --n 40` |
| Compare retrieval modes | `npm run eval:retrieval -w @docrag/tools` |
| Judge answer quality | `npm run eval:answers -w @docrag/tools -- --limit 20` |

## Measured results
On 27 synthetic questions over two papers, hybrid + rerank found the right page first 77.8% of the time and within the top 5 96.3% of the time. Full numbers and findings are in [docs/eval-results.md](docs/eval-results.md).

## Live
- App: **https://docrag.pages.dev** (passcode protected)
- API: https://docrag-api.deepanshu1999.workers.dev

## Documentation
- [Operations](docs/operations.md): where everything lives, deploying changes, **changing the passcode**, daily limits
- [Architecture](docs/architecture.md): components, data flow, data model and the API reference
- [Setup and deploy](docs/setup-and-deploy.md): Cloudflare resources, secrets, deploying
- [Architecture Decision Records](docs/adr/): why each major choice was made
- [Learning notes](docs/learn/00-index.md): every concept explained against this codebase
