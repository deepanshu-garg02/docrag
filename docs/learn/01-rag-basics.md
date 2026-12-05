# 01 — RAG basics

## The problem

A large language model (LLM) like GPT only knows what was in its training
data. It does not know *your* PDFs, and when asked about them it will happily
invent a plausible answer (a "hallucination").

## The idea: Retrieval-Augmented Generation

Instead of hoping the model knows, we **look the answer up first** and hand
the relevant text to the model inside the prompt:

```
question ──► RETRIEVE relevant passages ──► AUGMENT the prompt ──► GENERATE answer
             (search your documents)        ("Sources: [1] ...")    (LLM writes, cites)
```

The model becomes a *reader and writer*, not a *memory*. That gives us:

- **Fresh/private knowledge** — upload a new PDF and it's searchable in seconds.
- **Grounding** — the answer can only use the sources we gave it.
- **Citations** — we know exactly which passages were used, so we can
  highlight them on the page (the core feature of this project).

## Why not fine-tuning?

Fine-tuning = training the model further on your documents.

| | RAG | Fine-tuning |
|---|---|---|
| Add a new document | seconds (index it) | retrain |
| Cite the exact source page | yes | no — knowledge is blurred into weights |
| Hallucination control | strong (answer only from sources) | weak |
| Cost | cheap per query | training cost + hosting |
| Good for | facts, documents, Q&A | style, format, specialized behaviour |

For "answer questions about these PDFs and show where", RAG is the right tool.

## The two pipelines

### 1. Ingestion (offline, once per document)

```
PDF ─► extract text + positions ─► split into chunks ─► embed each chunk ─► store
       (02, browser pdf.js)          (03, chunker.ts)    (04, OpenAI)        D1 + Vectorize + KV
```

Code path: `apps/web/src/ingest.ts` → `packages/core/src/pdf-extract.ts` →
`packages/core/src/chunker.ts` → `POST /api/documents/:id/chunks` in
`apps/api/src/routes/documents.ts`.

### 2. Query (online, every question)

```
question ─► vector search ─┐
         └► keyword search ─┴► fuse (RRF) ─► rerank ─► top 5 ─► prompt ─► stream answer
```

Code path: `apps/api/src/routes/query.ts` (`/api/chat`) →
`apps/api/src/lib/retrieval.ts` (`retrieve()`) → `apps/api/src/lib/prompt.ts`
→ `apps/api/src/lib/llm.ts` (`chatStream()`).

## Vocabulary

- **Chunk** — a passage (~400 tokens) of one page. The unit we search and cite.
- **Embedding** — a list of numbers (a vector) representing a text's meaning.
- **Vector DB** — a database that finds the vectors closest to a query vector (Vectorize).
- **BM25** — a classic keyword-ranking formula (SQLite FTS5 in D1).
- **Reranker** — a slower, more precise model that re-orders the top candidates.
- **Top-K** — how many results we keep (5 sources go to the LLM by default).
- **Grounding / faithfulness** — the answer only states what the sources support.

## How RAG fails (and which note covers the fix)

Most bad answers are **retrieval** failures, not LLM failures. If the right
passage never reaches the prompt, no model can answer correctly.

| Failure | Symptom | Where to look |
|---|---|---|
| Text not extracted | scanned PDF, empty answers | 02 (OCR limitation) |
| Bad chunk boundaries | answer split across two chunks | 03 (overlap, size) |
| Semantic miss | exact terms/codes/names not found by vectors | 05 (BM25 hybrid) |
| Right chunk ranked 12th | "almost" answers | 06 (reranking) |
| Model ignores sources / invents | unsupported claims | 07 (prompt), 08 (faithfulness) |
| Wrong citation number | highlight on the wrong page | 07, 08 (citation precision) |
| You can't tell which one happened | guessing | 08 (evaluation!) |

This is why the project has **retrieval modes** (`vector`, `bm25`, `hybrid`,
`hybrid_rerank`) and an evaluation harness: you can measure each stage instead
of guessing.

## Try it yourself

1. Upload a PDF, ask a question, and turn on **"show scores & timings"** in the
   chat. Which stage takes longest: `vector`, `bm25`, `rerank`, or `llmFirstToken`?
2. Ask a question the document definitely does *not* answer. Does the model
   refuse? Find the rule in `apps/api/src/lib/prompt.ts` that makes it do so.
3. Ask the same question with the retrieval dropdown set to each of the four
   modes. Do the cited pages change?
4. Sketch the query pipeline from memory, then compare with
   `apps/api/src/lib/retrieval.ts`'s header comment.
