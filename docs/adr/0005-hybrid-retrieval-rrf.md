# 0005 – Hybrid retrieval: Vectorize + SQLite FTS5 (BM25), fused with RRF
Date: 2026-12-05 · Status: Accepted

## Context
Vector search understands meaning ("refund" ≈ "money back") but is weak on exact tokens: product codes, names, numbers, rare terms. Keyword search (BM25) is the opposite. Vectorize has no built-in keyword search.

## Decision
- Keyword index: a **D1 FTS5** virtual table with `porter unicode61` tokenization, ranked by `bm25()`. The user's question is reduced to quoted, OR-ed, stopword-filtered terms (`buildFtsQuery`), which prevents FTS syntax errors and injection.
- Both retrievers return their top 20 **in parallel**.
- Fuse them with **Reciprocal Rank Fusion** (k = 60). It uses only ranks, so the incompatible score scales (cosine vs negative BM25) don't matter.

## Consequences
- ➕ Robust across question types, with no extra service and no extra cost.
- ➖ The text is stored twice in D1 (in `chunks` and in `chunks_fts`). This is acceptable at this scale.
- The modes `vector`, `bm25` and `hybrid` remain available, so evals can prove whether hybrid actually helps on *your* documents.
