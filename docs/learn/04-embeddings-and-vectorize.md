# 04 — Embeddings & Vectorize

Code: `apps/api/src/lib/llm.ts` (`embed`), `apps/api/src/lib/retrieval.ts`
(`vectorSearch`), `apps/api/src/routes/documents.ts` (upsert/delete),
config in `apps/api/wrangler.jsonc` (`EMBEDDING_DIMENSIONS`).

## What is an embedding?

An embedding model turns text into a fixed-length list of numbers — a
**vector** — such that texts with similar *meaning* get vectors that point in
similar directions.

```
"How many attention heads?"        → [0.012, -0.044, 0.091, ... 1024 numbers]
"The model uses h = 8 heads."      → [0.010, -0.051, 0.087, ...]   ← close
"Training took 3.5 days on GPUs."  → [-0.07,  0.023, 0.004, ...]   ← far
```

Note that the question and the answer share almost no words ("how many" vs
"uses h = 8") — the vectors are still close. That's **semantic search**, and it's
what keyword search can't do.

## Cosine similarity

"Close" is measured by the angle between vectors:

```
cos(A, B) = (A · B) / (|A| · |B|)        1 = same direction, 0 = unrelated
```

Tiny 2-D example: A = (1, 1), B = (1, 0)
A·B = 1, |A| = √2, |B| = 1 → cos = 1/√2 ≈ 0.71.

OpenAI embeddings are **normalized** (length 1), so cosine = dot product.
Typical scores you'll see in the debug view: 0.3–0.7. They're only meaningful
**relative to each other** — don't treat 0.5 as a universal threshold.

## Which model is active?
The embedding model is configured by `EMBEDDING_PROVIDER` / `EMBEDDING_MODEL` in
`apps/api/wrangler.jsonc`. The **current default is Workers AI `@cf/baai/bge-m3`**,
which outputs 1024 dims natively and is free within the daily allowance. OpenAI
`text-embedding-3-small` at 1024 dims is the alternative (ADR-0008). Both
produce 1024-dim vectors, so they fit the same *index shape*. But vectors from
different models live in different "spaces" and must **never be mixed**:
switching models means an empty index and re-ingesting everything.

Measured with bge-m3 on our two papers: searching with a chunk's own text returns
it at 0.992 similarity, but real questions score only ~0.57, and the top 3
results were within 0.001 of each other. Short questions and long passages look
different to a bi-encoder, and that gap is exactly what reranking fixes (note 06).

## The OpenAI option: `text-embedding-3-small`

- Cheap (~$0.02 per million tokens — embedding a 300-page book costs about a cent).
- Native size: 1536 dimensions.
- We ask for **1024** with the `dimensions` parameter (see `embed()`).

### Matryoshka embeddings: why 1024 works

The text-embedding-3 models were trained so that the **first N numbers** of the
vector are themselves a good embedding (like Russian nesting dolls). OpenAI
truncates and re-normalizes server-side. Quality drops only slightly, storage
drops by a third.

**Important:** the query and the stored chunks must use the *same* model and
dimensions, and the Vectorize index is created with a fixed dimension. Changing
`EMBEDDING_DIMENSIONS` means creating a new index and re-ingesting everything.

## Vectorize: Cloudflare's vector database

A vector DB stores vectors with ids (and optional metadata) and answers: "give me
the K vectors closest to this query vector".

What we store per chunk (in `routes/documents.ts`):

```ts
{ id: "<docId>:<chunkIndex>",          // same id as the D1 row
  values: [...1024 floats],
  metadata: { docId, page } }
```

We query with `returnMetadata: "none"` (allows topK up to 100) and then load text
and boxes from D1 by id (`hydrate()`). Vectorize = *find*, D1 = *store*.

### Approximate nearest neighbour (ANN)

Comparing the query to every vector (brute force) is exact but O(N). Vector DBs
build an index (clustering / graph structures) that checks only promising
regions — much faster, very slightly approximate. You don't configure this in
Vectorize; just know the top-K is "almost certainly" the true top-K.

### Metadata filtering (search only selected documents)

When the user ticks documents in the sidebar, we pass
`filter: { docId: { $in: [...] } }`. Vectorize only filters on properties that
have a **metadata index**, which must be created *before* inserting vectors:

```
npx wrangler vectorize create-metadata-index docrag-chunks --property-name=docId --type=string
```

Vectors inserted before the index existed are not filterable (re-ingest them).

### Eventual consistency

Upserts are accepted immediately but become **queryable a few seconds later**.
If you ask a question the instant ingestion finishes, vector search may miss the
new doc while BM25 (D1, immediately consistent) already finds it. Hybrid search
hides this nicely.

## Free-tier math (worth doing once)

Workers Free plan: **5 M stored dimensions**, **30 M queried dimensions / month**.

```
Stored:   5,000,000 / 1024 dims ≈ 4,880 chunks   (≈ 1536 dims → only 3,255)
          at ~2.5 chunks/page    ≈ 1,900 PDF pages

Queried:  (stored vectors + queries) × dims, per month
          e.g. 3,000 vectors, 1,000 queries: (3,000 + 1,000) × 1024 ≈ 4.1 M  ✓
```

The Workers Paid plan ($5/mo) includes 10 M stored / 50 M queried, then
very cheap overage. For a personal project the free tier is plenty.

Other limits that shaped the code: ids ≤ 64 bytes (our UUID + index ≈ 40),
max 1536 dims, topK ≤ 100 without metadata (≤ 50 with), upsert ≤ 1000 per call.

## No local mode

Vectorize has no local simulator. `wrangler.jsonc` marks it `"remote": true`
and points local dev at a separate `docrag-chunks-dev` index so experiments never
touch production. (See note 09.)

## Try it yourself

1. Call `/api/retrieve` with `"mode": "vector"` for a question and for a
   paraphrase of it. Compare the top scores.
2. Search for an exact product code or a rare name with `vector` vs `bm25`.
   Which wins? (Note 05 explains why.)
3. Compute: how many 20-page PDFs fit in the free tier at 1024 dims? At 512?
4. Read `vectorSearch()` and explain why `returnMetadata` is `"none"`.
