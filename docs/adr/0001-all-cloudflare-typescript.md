# 0001 – Run everything on Cloudflare, in TypeScript
Date: 2026-12-05 · Status: Accepted

## Context
The frontend must be live on Cloudflare Pages. Pages only serves static files, so the backend (API + database + vector store) needs somewhere to run. The project is personal, so cost should be about $0, and it should be simple to operate.

## Options
1. **All Cloudflare:** Workers (API), D1 (SQL), R2 (files; replaced by KV in ADR-0009), Vectorize (vectors), Workers AI (reranker). TypeScript only.
2. **Pages + external Python:** FastAPI on Render or Hugging Face Spaces, with Supabase/Neon pgvector or Qdrant Cloud. Free tiers sleep, causing 30–50 s cold starts, and you manage three platforms.
3. **Pages + paid VM / container:** most flexible, but costs money and needs ops work.

## Decision
Option 1.

## Consequences
- ➕ One platform, one CLI (`wrangler`), one bill (≈ $0). No sleeping servers. The API runs at the edge.
- ➕ Bindings give the Worker direct, authenticated access to D1, KV, Vectorize and AI without connection strings.
- ➖ The Python RAG ecosystem (LangChain, PyMuPDF, RAGAS) isn't usable inside the Worker. We implement the pieces ourselves, which is also better for learning.
- ➖ Worker CPU limits (10 ms on the free plan) → see [0003](0003-client-side-parsing.md).
- ➖ Vectorize has no local emulator, so dev uses a remote dev index.
