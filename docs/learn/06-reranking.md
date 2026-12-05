# 06 — Reranking

Code: `apps/api/src/lib/retrieval.ts` (`rerank`, and the `hybrid_rerank`
branch in `retrieve`), model name in `apps/api/wrangler.jsonc` (`RERANK_MODEL`).

## Two kinds of models

### Bi-encoder (what embeddings are)

```
question ──► [encoder] ──► vector q ─┐
                                      ├─ cosine(q, c)
chunk    ──► [encoder] ──► vector c ─┘
```

Question and chunk are encoded **separately**. Chunk vectors can be computed
once at ingestion, so search over millions of chunks is fast. But the model
never sees the question and the chunk *together* — it can't reason about
whether this passage actually **answers** this question.

### Cross-encoder (what a reranker is)

```
[question] [SEP] [chunk] ──► [transformer] ──► relevance score
```

The pair is read **jointly**: every question word can attend to every chunk
word. It can tell that "The model uses h = 8 parallel attention layers" answers
"How many heads?", while a chunk that merely *mentions* attention heads a lot
does not. Much more accurate — but nothing can be precomputed: one model run
per (question, chunk) pair, at query time.

## Why rerank only the top 30?

```
all chunks (thousands) ──fast, rough──► 30 candidates ──slow, precise──► 5 sources
                        bi-encoder + BM25            cross-encoder
```

Retrieval is tuned for **recall** (make sure the answer is somewhere in the
30); reranking is tuned for **precision** (put the best 5 on top). Running the
cross-encoder over the whole corpus would be far too slow; over 30 short chunks
it's typically a few hundred milliseconds.

Constants in `retrieval.ts`: `CANDIDATES_PER_RETRIEVER = 20`, `RERANK_POOL = 30`,
final `topK = 5` for chat.

Trade-off: if the right chunk isn't in the pool of 30, the reranker can't save
it. That's why hybrid retrieval (note 05) comes first.

## Our reranker: `@cf/baai/bge-reranker-base` on Workers AI

- Open model from BAAI, hosted by Cloudflare — no extra API key, called through
  the `AI` binding: `env.AI.run(model, { query, contexts: [{text}], top_k })`.
- Returns `{ response: [{ id, score }] }` where `id` is the **index** into
  `contexts`. That's why `rerank()` maps `chunks[r.id]`.
- Scores already come back as **0..1 relevance probabilities**. (The model card
  suggests applying a sigmoid to raw logits, but Workers AI has already done it.
  We tested this: a relevant passage scored 0.056 and unrelated ones 0.00004.
  An early version applied a second sigmoid, which squashed every score to about
  0.73. That was a lesson in checking outputs instead of trusting the docs.)
- The chat route uses these probabilities as a **relevance gate**: if every
  candidate scores below `MIN_RERANK_SCORE` (0.01, in `routes/query.ts`), the
  model receives no sources and refuses cleanly.
- **Measured failure case:** for "Which optimizer and learning-rate schedule
  were used?", hybrid ranked the right chunk (attention p.7, "5.3 Optimizer …
  Adam") **#1**, and the reranker pushed it to **#10** (0.05) because the chunk is
  full of formula text. Overall the reranker still won on our eval set
  (see `docs/eval-results.md`), but it's not infallible.
- The model has a limited input length (~512 tokens for question + passage);
  longer chunks are truncated. Our 400-token chunks fit comfortably — another
  reason not to make chunks huge.
- Cost: priced per input token at a fraction of a cent per million; well within
  the Workers AI free daily allocation for personal use.

## Reading the scores

In the chat debug view each source shows `rerank`, `vector` (+rank), `bm25`
(+rank), `rrf`. Interesting cases:

- High rerank, low vector rank → the reranker rescued a chunk retrieval
  under-rated.
- Top-5 rerank scores all < 0.1 → probably nothing in the docs answers the
  question; the LLM should refuse. (A possible improvement: skip the LLM call
  below a threshold and answer "not found" directly.)

## Alternatives

| Option | Pros | Cons |
|---|---|---|
| **bge-reranker-base (Workers AI)** — ours | free tier, no extra key, same platform | base-size model, English-centric |
| Cohere Rerank | very strong, multilingual | another account/key, paid |
| Jina Reranker | strong, multilingual | another key |
| LLM as reranker (ask GPT to score/sort) | flexible, can use instructions | slow, more expensive, less stable |
| No reranker (`hybrid` mode) | fastest | lower precision |

Because `RERANK_MODEL` is a config var and `rerank()` is one function, swapping
is a small change. Measure before/after with `eval:retrieval` (note 08) —
reranking should mainly raise **hit@1, MRR and nDCG**, not recall@10.

## Try it yourself

1. Run `npm run eval:retrieval -w @docrag/tools -- --modes hybrid,hybrid_rerank`.
   How much does MRR improve? How much latency does it add?
2. Find a question in the UI where the top source changes between `hybrid` and
   `hybrid_rerank`. Which one is right?
3. Change `RERANK_POOL` to 10 and 50. Plot quality vs latency.
4. Implement an "LLM reranker" variant using `chatStream` (or a non-streaming
   call) and compare with the eval harness.
