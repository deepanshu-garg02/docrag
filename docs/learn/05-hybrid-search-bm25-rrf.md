# 05 — Hybrid search: BM25 + RRF

Code: `apps/api/src/lib/retrieval.ts` (`bm25Search`, `retrieve`),
`packages/core/src/text.ts` (`buildFtsQuery`), `packages/core/src/rrf.ts`,
schema in `apps/api/migrations/0001_init.sql`.

## Why vectors alone aren't enough

Embeddings capture *meaning* but are weak on *exact tokens*:

| Query | Vector search | Keyword search |
|---|---|---|
| "how fast did training go?" | ✓ finds "3.5 days on eight GPUs" | ✗ no shared words |
| "error E-4021" | ✗ codes have no "meaning" | ✓ exact match |
| "Vaswani" (a rare name) | ~ | ✓ |
| "BLEU on WMT 2014 EN-DE" | ~ | ✓ |

Each catches what the other misses. Combining them is **hybrid search**.

## BM25 in one picture

BM25 scores a chunk for a query by summing, over the query terms:

```
            IDF(term)  ×        tf × (k1 + 1)
score =  Σ                 ────────────────────────────────
                            tf + k1 × (1 − b + b × len/avglen)
```

- **tf** — how often the term appears in this chunk (more = better, but with
  diminishing returns controlled by `k1`, ~1.2).
- **IDF** — inverse document frequency: rare terms ("Vaswani") count a lot,
  common ones ("model") count little.
- **len/avglen** — long chunks are penalized a bit (they match more by chance);
  `b` (~0.75) sets how much.

Intuition: *"the chunk mentions the rare words of my question, several times,
and isn't just long."*

## SQLite FTS5 in D1

D1 is SQLite, and SQLite ships **FTS5**, a full-text index with a built-in
`bm25()` function. Our table:

```sql
CREATE VIRTUAL TABLE chunks_fts USING fts5(
  text, chunk_id UNINDEXED, doc_id UNINDEXED,
  tokenize = 'porter unicode61');
```

- `unicode61` — splits on non-letters, lowercases, removes accents.
- `porter` — stemming: "training", "trained", "trains" → "train". Query and
  documents are stemmed the same way, so they match.
- `UNINDEXED` columns are stored but not searched (we only need them back).

The query (in `bm25Search`):

```sql
SELECT chunk_id, bm25(chunks_fts) AS score
FROM chunks_fts WHERE chunks_fts MATCH ? [AND doc_id IN (...)]
ORDER BY score LIMIT ?
```

**Gotcha:** SQLite's `bm25()` returns **negative** numbers where *more negative
= better*. That's why we `ORDER BY score` ascending. You'll see e.g. `-7.4` in
the debug view for a strong match.

## Why the query is sanitized and OR-ed

FTS5 has its own query language (`AND`, `OR`, `NOT`, `NEAR`, `"phrases"`, `*`,
`column:`). Passing raw user text like `what's "C++"?` can cause syntax errors
or weird results. `buildFtsQuery()`:

1. lowercases and extracts word tokens (`[\p{L}\p{N}]+`, Unicode-aware),
2. drops stopwords ("what", "is", "the"…) and 1-letter tokens,
3. dedupes, keeps at most 24 terms,
4. quotes each term and joins with **OR**.

```
'What is the "refund" policy? (2024)'  →  "refund" OR "policy" OR "2024"
```

Why OR, not AND? With AND, one extra word in the question that isn't in the
chunk ("policy" vs "policies" would stem fine, but "please"?) gives zero
results. With OR, BM25 still ranks chunks matching *more and rarer* terms
higher — AND-like precision emerges from the scoring.

## Fusing two rankings: Reciprocal Rank Fusion

We now have two ranked lists with incompatible scores (cosine ≈ 0.2..0.9 vs
BM25 ≈ −15..0). Adding them is meaningless. RRF ignores scores and uses
**ranks**:

```
RRF(chunk) = Σ over lists   1 / (k + rank)        k = 60
```

### Worked example

```
vector list: A, B, C        bm25 list: C, D, B

A: 1/(60+1)            = 0.01639
B: 1/(60+2) + 1/(60+3) = 0.01613 + 0.01587 = 0.03200
C: 1/(60+3) + 1/(60+1) = 0.01587 + 0.01639 = 0.03226
D: 1/(60+2)            = 0.01613

fused: C, B, A, D
```

C and B appear in **both** lists, so they beat A, even though A was #1 in one
list. That's the point: agreement between independent retrievers is strong
evidence. (This exact case is in `core.test.ts`.)

### Why k = 60?

It comes from the original RRF paper (Cormack et al., 2009) and works well
broadly. Small k (e.g. 1) makes rank 1 dominate (1/2 vs 1/3); large k flattens
everything. 60 makes "being in both lists" matter more than "being #1 in one".
`reciprocalRankFusion` also accepts per-list `weights` if you want to favour
one retriever.

## The pipeline in `retrieve()`

```
vector top 20 ─┐   (run in parallel with Promise.all)
bm25   top 20 ─┴► RRF ─► top 30 ─► (mode=hybrid: cut to topK)
                                   (mode=hybrid_rerank: rerank → topK, note 06)
```

Every result carries its `vectorRank`, `bm25Rank` and `rrf` score, visible with
"show scores & timings" — great for building intuition.

## Try it yourself

1. With debug on, find a question where the top source has `bm25Rank` "–"
   (vector-only hit) and one where `vectorRank` is "–" (keyword-only hit).
2. Run `buildFtsQuery` on a few questions in a scratch test. Which words are
   dropped? Would you add any stopwords?
3. Change RRF `k` to 1 and to 1000; re-run `eval:retrieval --modes hybrid`.
4. Try weights `[1, 0.5]` (favour vectors). Better or worse on your data?
