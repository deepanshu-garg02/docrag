# 0002 – OpenAI models: text-embedding-3-small @ 1024 dims, gpt-4.1-mini
Date: 2026-12-05 · Status: Amended by [0008](0008-model-providers.md). OpenAI is now an optional provider.

## Context
The user provides an OpenAI key. We need an embedding model and a chat model. Vectorize's free tier stores 5M dimensions in total.

## Decision
- Embeddings: `text-embedding-3-small` with `dimensions: 1024`. The model natively produces 1536 dimensions. Because it was trained Matryoshka-style, shortened vectors keep most of the quality. 1024 dims ≈ 4,880 chunks on the free tier, versus ≈ 3,250 at 1536.
- Chat: `gpt-4.1-mini`. It's cheap and fast, follows citation instructions well, and isn't a reasoning model, so time-to-first-token is low.
- Both are **configuration** (`wrangler.jsonc` vars), not code.

## Consequences
- Changing the embedding model or dimensions means creating a new Vectorize index and re-ingesting everything.
- The chat model can be swapped freely. Re-run `eval:answers` to compare.
- The reranker is *not* OpenAI (OpenAI has no rerank API), see [0006](0006-cross-encoder-reranking.md).
