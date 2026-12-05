# 0007 – Evaluation: page-level retrieval metrics + LLM-as-judge
Date: 2026-12-05 · Status: Accepted

## Context
Without measurement, chunking and retrieval changes are guesswork. The user-visible promise is "the right page gets highlighted", so retrieval should be judged at page level.

## Decision
- **Datasets** are JSONL: `{question, expected: [{doc, page}], referenceAnswer?}`.
  - Synthetic: an LLM writes one question per random chunk (`eval:dataset`). This is cheap but biased toward lexical overlap.
  - Manual: hand-written paraphrased, multi-fact and unanswerable questions (`datasets/manual.jsonl`).
- **Retrieval metrics** (`eval:retrieval`): hit@k, recall@k, MRR, nDCG@k, computed on `filename#page` keys. All four modes run on the same questions, so the table shows what each stage adds. Misses are saved for inspection.
- **Answer metrics** (`eval:answers`): deterministic citation checks (did the answer cite an expected page, and citation precision), plus an LLM judge scoring faithfulness, relevance and correctness from 1 to 5.

## Consequences
- Eval runs are cheap (cents) and fast, so run them after every retrieval or chunking change.
- LLM judges are noisy and biased. Use them to compare runs, not as absolute truth, and read the failures.
- Results are written to `tools/results/` (git-ignored) with timestamps for before/after comparisons.
