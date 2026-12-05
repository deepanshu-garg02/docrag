# Architecture Decision Records

An ADR records one significant decision: the context, the options considered, what was chosen and what it costs. When a decision changes, write a new ADR that supersedes the old one instead of editing history.

| # | Decision | Status |
|---|---|---|
| [0001](0001-all-cloudflare-typescript.md) | Run everything on Cloudflare, in TypeScript | Accepted |
| [0002](0002-openai-models.md) | OpenAI `text-embedding-3-small` (1024 dims) + `gpt-4.1-mini` | Amended by 0008 |
| [0003](0003-client-side-parsing.md) | Parse and chunk PDFs in the browser; batched ingestion | Accepted |
| [0004](0004-chunking-strategy.md) | Page-bounded, sentence-aligned ~400-token chunks with overlap | Accepted |
| [0005](0005-hybrid-retrieval-rrf.md) | Hybrid retrieval (Vectorize + FTS5 BM25) fused with RRF | Accepted |
| [0006](0006-cross-encoder-reranking.md) | Rerank with Workers AI `bge-reranker-base` | Accepted |
| [0007](0007-evaluation-approach.md) | Page-level retrieval metrics + LLM-as-judge | Accepted |
| [0008](0008-model-providers.md) | Pluggable model providers; Workers AI by default | Accepted (amends 0002) |
| [0009](0009-pdf-storage-kv.md) | Store PDFs in Workers KV instead of R2 | Accepted |

Template: Context → Options → Decision → Consequences.
