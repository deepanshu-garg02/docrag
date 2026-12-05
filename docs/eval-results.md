# Evaluation results log

Record every eval run you care about here: what changed, the numbers, and what you learned. Raw per-question output lives in `tools/results/` (git-ignored).

---

## Run 1: baseline (2026-12-05)

**Setup**
- Corpus: `attention.pdf` ("Attention Is All You Need", 15 pages, 36 chunks) and `bert.pdf` (BERT, 16 pages, 53 chunks)
- Embeddings `@cf/baai/bge-m3` (1024d), reranker `@cf/baai/bge-reranker-base`, chat and judge `@cf/meta/llama-3.3-70b-instruct-fp8-fast`
- Chunking: 400 tokens with 60 overlap. Retrieval: 20 + 20 candidates, then RRF (k=60), then rerank the top 30 down to 5.

### Retrieval: synthetic set (27 questions, page-level)
| mode | hit@1 | hit@3 | hit@5 | MRR | nDCG@10 | latency* |
|---|---|---|---|---|---|---|
| vector | 66.7% | 81.5% | 92.6% | 77.3% | 82.0% | 852 ms |
| bm25 | 70.4% | 81.5% | 88.9% | 77.3% | 81.8% | 13 ms |
| hybrid | 70.4% | 92.6% | 92.6% | 80.2% | 84.2% | 675 ms |
| **hybrid_rerank** | **77.8%** | 88.9% | **96.3%** | **85.6%** | **89.1%** | 1146 ms |

\*Measured from local `wrangler dev` with remote Vectorize and Workers AI. Deployed latency should be lower.

### Retrieval: hand-written set (3 paraphrased questions)
| mode | hit@1 | hit@5 | MRR |
|---|---|---|---|
| vector | 0% | 100% | 33.3% |
| bm25 | **66.7%** | 100% | **83.3%** |
| hybrid | 33.3% | 100% | 61.1% |
| hybrid_rerank | 0% | 66.7% | 36.7% |

### End-to-end answers (15 synthetic questions, LLM judge)
| cited an expected page | citation precision | faithfulness | relevance | correctness | avg latency |
|---|---|---|---|---|---|
| 100% | 80% | 5.00 / 5 | 5.00 / 5 | 5.00 / 5 | 3.7 s |

### Findings
1. **On synthetic questions every stage helps**, and reranking gives the biggest gain in hit@1 (70% → 78%).
2. **On hand-written paraphrases the reranker hurt.** Example: for "Which optimizer and learning-rate schedule…", hybrid ranked the right chunk (attention p.7) **#1**, and the reranker dropped it to **#10** (score 0.05), so the model answered "not found". The chunk is mostly formula text, which seems to confuse `bge-reranker-base`.
3. **Synthetic sets flatter the system.** The generator reuses the passage's wording, which favors BM25 and the reranker. Three hand-written questions isn't enough to conclude anything, but the disagreement is a signal to collect more.
4. **The judge is lenient.** Llama judging Llama answers scored a perfect 5.0 everywhere. Use the deterministic citation metrics as the more trustworthy signal, and spot-check answers manually.
5. **The relevance gate works.** Off-topic questions ("capital of France") get rerank scores of about 0.0000, so no sources are sent and the model refuses without fake citations.

### Next experiments (change one thing at a time, then re-run both datasets)
- [ ] Write 20+ hand-written questions (paraphrases, multi-hop, unanswerable)
- [ ] Blend scores instead of trusting the reranker blindly, e.g. `final = 0.7·rerank + 0.3·normalized RRF`, or always keep hybrid's #1 in the final 5
- [ ] Try another reranker model, or an LLM-based reranker for the top 10
- [ ] Chunk size 250 vs 400 vs 600 tokens
- [ ] Query rewriting (expand the question into 2–3 phrasings before retrieval)
