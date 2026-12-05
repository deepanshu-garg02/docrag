# 0008 – Pluggable model providers; Workers AI by default
Date: 2026-12-05 · Status: Accepted (amends [0002](0002-openai-models.md))

## Context
The OpenAI key was valid, but the account had no prepaid credits, so every embedding call returned `429 insufficient_quota`. OpenAI API usage is prepaid ($5 minimum) and separate from a ChatGPT subscription. Workers AI has a free daily allowance (10,000 neurons/day) and is reachable through the `AI` binding with no key.

## Decision
- `apps/api/src/lib/llm.ts` exposes `embed()` and `chatStream()` behind two config switches: `EMBEDDING_PROVIDER` and `CHAT_PROVIDER` (`"workers-ai"` | `"openai"`).
- Defaults: embeddings `@cf/baai/bge-m3` (1024 dims natively, so it matches the index), chat `@cf/meta/llama-3.3-70b-instruct-fp8-fast`.
- The SSE parser accepts both stream formats (`choices[0].delta.content` and `response`).
- Workers AI calls retry transient errors (for example `3046: Request timeout`) with exponential backoff.
- Eval tools use Cloudflare's **OpenAI-compatible endpoint** (`/accounts/<id>/ai/v1`), authenticated with `CLOUDFLARE_API_TOKEN` or the `wrangler login` session. The same code works with OpenAI by changing `JUDGE_PROVIDER`.

## Why these models
| Model | Free-tier cost | Note |
|---|---|---|
| bge-m3 | ~1 neuron per 1k tokens | Effectively unlimited ingestion |
| bge-large-en-v1.5 | ~19 neurons per 1k tokens | 17× pricier, so rejected |
| llama-3.3-70b fp8-fast | ~140 neurons per question | Good instruction following, ~70 questions/day free |
| gpt-oss / qwen3 | cheaper per token | Reasoning/thinking output complicates streaming; a candidate for later evaluation |

## Consequences
- ➕ Fully free to run. No API key is required at all.
- ➖ The judge (Llama) grades answers from the same model family, so expect leniency (self-preference bias).
- ⚠ Switching the **embedding** provider or model requires an empty Vectorize index and re-ingesting everything.
