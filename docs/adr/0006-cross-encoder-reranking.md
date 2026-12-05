# 0006 – Rerank with Workers AI @cf/baai/bge-reranker-base
Date: 2026-12-05 · Status: Accepted

## Context
First-stage retrievers are fast but approximate. A cross-encoder scores (question, passage) pairs jointly and is much more accurate, but too slow to run over the whole corpus. OpenAI has no rerank endpoint.

## Options
- Workers AI `bge-reranker-base`: built in, no extra key, cheap ($0.003 per M input tokens), and has a free allowance.
- Cohere Rerank / Jina / Voyage: stronger multilingual models, but another key and another bill.
- LLM-as-reranker (ask GPT to rank): flexible, but slower and pricier.

## Decision
Workers AI `bge-reranker-base` over the top **30** fused candidates, keeping the top **5**. Workers AI returns 0..1 relevance probabilities directly (verified empirically). No extra sigmoid is applied. Candidates scoring < 0.01 are dropped before generation (relevance gate).

## Consequences
- Adds about 100–300 ms per query (shown in the debug timings).
- The model is English-centric and truncates long passages (~512 tokens), which is consistent with our ~400-token chunks.
- The model name is config (`RERANK_MODEL`), so it can be swapped if Cloudflare adds better rerankers.
