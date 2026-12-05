# 08 — Evaluation

Code: `packages/core/src/metrics.ts`, `tools/src/eval/generate-dataset.ts`,
`tools/src/eval/retrieval.ts`, `tools/src/eval/answers.ts`, datasets in
`tools/datasets/`, results saved to `tools/results/`.

## Why evaluate?

Every RAG knob — chunk size, overlap, embedding dims, hybrid weights, rerank
pool, prompt, model — changes quality in ways you **can't see by trying three
questions**. A change that fixes your favourite question often breaks five others.
Evaluation turns "feels better" into numbers you can compare.

Evaluate the two halves separately:

```
                ┌──────────────┐         ┌──────────────┐
question ──────►│  RETRIEVAL   │──top K─►│  GENERATION  │──► answer
                └──────────────┘         └──────────────┘
          eval:retrieval (cheap,          eval:answers (LLM judge,
          deterministic, fast)            slower, costs tokens)
```

If retrieval is bad, fix it first — generation can't recover missing facts.

## Golden datasets

A JSONL file, one question per line (`EvalItem` in `tools/src/lib.ts`):

```json
{"id":"m-1","question":"How many attention heads does the base model use?",
 "expected":[{"doc":"attention.pdf","page":5}],
 "referenceAnswer":"8","source":"manual"}
```

Labels are **pages** (filename + page), not chunk ids — they survive re-chunking
and re-ingestion, and match what the user sees (the highlighted page).

### Synthetic (`npm run eval:dataset -w @docrag/tools -- --n 40`)

Samples random chunks (`GET /api/chunks/sample`), asks an LLM to write one
question each chunk answers, and labels it with that chunk's page.
Fast and cheap — but **biased**:

- Questions often reuse the chunk's wording → flatters BM25.
- One question = one chunk; real questions often need two passages.
- No "unanswerable" questions, so refusals are never tested.

The prompt asks the LLM to paraphrase and to mark boilerplate as `usable:false`,
which helps but doesn't remove the bias. **Read the file and delete bad
questions.**

### Manual (`tools/datasets/manual.jsonl`)

20–50 hand-written questions are worth more than 500 synthetic ones. Include:
paraphrases, multi-fact questions, questions with the answer on two pages
(list both in `expected`), and unanswerable ones (`"expected": []`).

## Retrieval metrics (page level)

`retrieved` = pages of the top results in rank order; `relevant` = expected pages.

| Metric | Question it answers |
|---|---|
| **hit@k** | Is *any* expected page in the top k? (1/0) |
| **recall@k** | What fraction of expected pages are in the top k? |
| **MRR** | How high is the *first* correct page? 1/rank |
| **nDCG@k** | Are correct pages near the top, with a log discount for lower ranks? |

### Worked example

Expected = {p5}. Retrieved pages: `[p3, p5, p5, p9, p1]`

```
hit@1 = 0       hit@3 = 1          recall@5 = 1/1 = 1
MRR   = 1/2 = 0.5   (first p5 at rank 2)
nDCG@5: DCG  = 1/log2(2+1) = 0.631  (p5 credited once; duplicate ignored)
        IDCG = 1/log2(1+1) = 1      (ideal: p5 at rank 1)
        nDCG = 0.631
```

Duplicates matter: two chunks of the same page are common, and `metrics.ts`
credits each relevant page only the first time.

Which to watch? For chat we send **5** sources, so **hit@5 / recall@5** = "did
the LLM even get the answer?"; **MRR / nDCG** = "was it near the top?" (rerank
should improve these).

## Reading the comparison table

`npm run eval:retrieval -w @docrag/tools` prints something like (illustrative numbers):

```
mode           hit@1     hit@3     hit@5     recall@5  mrr       ndcg@5    ndcg@10   latency
vector         52.0%     74.0%     82.0%     82.0%     64.9%     68.8%     70.6%     410ms
bm25           48.0%     70.0%     78.0%     78.0%     61.2%     65.0%     67.1%     95ms
hybrid         58.0%     82.0%     90.0%     90.0%     71.3%     75.9%     77.0%     430ms
hybrid_rerank  72.0%     88.0%     92.0%     92.0%     80.6%     83.4%     84.1%     780ms
```

Typical story: hybrid raises **recall** (finds more), reranking raises
**hit@1/MRR** (orders better) and costs latency. With < 50 questions, a
difference of a few points can be noise — look for consistent gaps.
The JSON in `tools/results/` lists every **miss** (question, expected, got):
reading misses teaches you more than the averages.

## Answer metrics (`eval:answers`)

Deterministic:
- **cited an expected page** — did any `[n]` point to an expected page?
- **citation precision** — of all cited sources, the fraction on expected pages.
  Low precision = highlights on wrong pages.

LLM-as-judge (scores 1–5, in `answers.ts`):
- **faithfulness** — every claim supported by the retrieved sources?
- **relevance** — does it answer the question?
- **correctness** — agrees with the reference answer?

### LLM-judge pitfalls

- Judges are lenient and prefer long, confident answers. Use a strict rubric
  (ours is) and spot-check by hand.
- Use the same judge model across runs; changing judges changes the scale.
- Judges are noisy: run twice, or use more questions before trusting a 0.1 delta.
- Faithfulness ≠ correctness: an answer can faithfully repeat a wrong source.

## The experiment loop

```
1. baseline:  npm run eval:retrieval -w @docrag/tools   (results saved with a timestamp)
2. change ONE thing (chunk size, RRF k, rerank pool, prompt, model…)
3. re-ingest if the change affects ingestion (chunking, embeddings)
4. re-run the same dataset
5. compare the two JSON files in tools/results/; read the new misses
6. keep or revert; write down what you learned (an ADR if it's a decision)
```

All commands (from `tools/package.json`, config in `tools/.env`):

```
npm run ingest         -w @docrag/tools -- <pdfs|folder>
npm run eval:dataset   -w @docrag/tools -- --n 40 --out datasets/synthetic.jsonl
npm run eval:retrieval -w @docrag/tools -- --dataset datasets/manual.jsonl --modes hybrid,hybrid_rerank
npm run eval:answers   -w @docrag/tools -- --dataset datasets/synthetic.jsonl --limit 20
```

## Try it yourself

1. Compute hit@3, MRR and nDCG@3 by hand for expected {p2, p7} and retrieved
   `[p7, p1, p2]`. Check with a unit test in `core.test.ts`.
2. Generate 40 synthetic questions; delete the bad ones; note how many you deleted.
3. Write 10 manual questions (2 unanswerable). Compare BM25's score on manual vs
   synthetic — do you see the wording bias?
4. Run one full experiment loop on chunk size (note 03) and record the result.
