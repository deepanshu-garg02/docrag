# 03 — Chunking

Code: `packages/core/src/chunker.ts` (`chunkDocument`, `chunkPage`,
`splitSegments`), tests in `packages/core/test/core.test.ts`.
Decision record: `docs/adr/0004-chunking-strategy.md`.

## Why chunk at all?

We can't embed or send a whole 300-page PDF per question:

- An embedding of a huge text is a blurry "average" of many topics — it
  matches nothing well.
- The LLM prompt would be enormous (slow, expensive, and models get worse at
  finding a fact buried in a long context).
- We want to cite a **specific page and lines**, not "somewhere in the PDF".

So we cut documents into **chunks** — small passages that each carry one or a
few ideas — and search over those.

## The size trade-off

```
 too small (50 tokens)            sweet spot (300–600)          too large (2000 tokens)
 ─────────────────────            ────────────────────          ───────────────────────
 + precise matching               + enough context              + full context
 - loses context ("it", "they")   + still focused               - fuzzy embeddings
 - answer split across chunks     + cheap prompts               - expensive prompts
 - many vectors (storage)                                       - vague highlights
```

Our default (`DEFAULT_CHUNK_OPTIONS`):

| option | value | meaning |
|---|---|---|
| `targetTokens` | 400 | ≈ 1,600 characters |
| `overlapTokens` | 60 | ≈ 240 characters repeated from the previous chunk |
| `minChars` | 20 | drop near-empty chunks (page numbers, stray headers) |

Tokens are **estimated** as `characters / 4` (`estimateTokens`). That's close
enough for English and avoids shipping a tokenizer to the browser.

## Step by step

```
page items ──buildPageString──► one string + span map (see note 02)
          ──splitSegments─────► sentence-like segments covering the whole string
          ──greedy packing────► chunks of ≤ targetChars, built from whole segments
          ──step back─────────► next chunk starts `overlap` worth of segments earlier
          ──span lookup───────► line boxes for each chunk
```

### 1. Sentence-like segments

`splitSegments` breaks after `.`, `!`, `?` (plus closing quotes/brackets) followed
by whitespace, or at a newline. Segments longer than the target are hard-split at
the last space. The segments **cover the string without gaps** (the test checks
this), so no text is lost.

### 2. Greedy packing

Add segments while the total stays under `targetChars` (always at least one).
That's a chunk. Because chunks end on segment boundaries, they don't stop
mid-sentence.

### 3. Overlap

```
segments:  [s1][s2][s3][s4][s5][s6][s7]
chunk 0:   [s1][s2][s3][s4]
chunk 1:           [s3][s4][s5][s6]      ← s3, s4 repeated (≤ 60 tokens)
chunk 2:                   [s5][s6][s7]
```

If a fact straddles the boundary between chunks 0 and 1 ("…the model uses 8
heads. | Each head has dimension 64…"), the overlap means one chunk still
contains both halves. The loop always makes progress (`i = k > i ? k : j`), so it
can't get stuck.

### 4. Chunks never cross pages

`chunkDocument` chunks **each page separately**. Every chunk therefore has exactly
one `pageNumber`, so a citation opens one page and the highlight is on that page.
Cost: a paragraph that continues onto the next page is split in two. That's an
accepted trade-off for clean citations.

`chunkIndex` is global across the document; the chunk id is
`"<docId>:<chunkIndex>"` — the same string is the D1 primary key *and* the
Vectorize vector id (`vectorId()` in `routes/documents.ts`). That's how a vector
hit is joined back to its text.

## Contextual prefix when embedding

In `routes/documents.ts`, the text sent to the embedding model is not just the
chunk:

```ts
`${doc.title} (page ${ch.pageNumber})\n\n${ch.text}`
```

A chunk like "It achieves 28.4 BLEU" says nothing about *what* "it" is. Adding
the document title nudges the vector toward the document's topic, which helps
questions that name the document ("What does the attention paper report…").
Only the **embedding** gets the prefix; D1 stores the raw text for BM25 and display.

(A stronger version is "contextual retrieval": ask an LLM to write a one-line
summary of where each chunk sits in the document and prepend that. More cost, often
a big recall gain — a good experiment.)

## What can go wrong

- Headers/footers repeated on every page end up in every chunk → noise for BM25.
- Tables become long token soups and may be hard-split mid-row.
- A 400-token chunk on a sparse slide deck may be the *whole* slide — fine.

## How to experiment

Chunking is the single biggest lever you control. To test a change:

1. Edit `DEFAULT_CHUNK_OPTIONS` (or pass options to `chunkDocument`).
2. Run the unit tests: `npm test`.
3. Delete and re-ingest your docs (chunks are produced at ingestion time).
4. Run `npm run eval:retrieval -w @docrag/tools` and compare with the previous
   saved result in `tools/results/` (note 08).

Note: re-generating a synthetic dataset after re-chunking is fine — labels are
pages, not chunk ids, so old datasets remain valid.

## Try it yourself

1. `npm run ingest -w @docrag/tools -- --dry-run file.pdf` with `targetTokens`
   200, 400, 800. How does the chunk count change?
2. Write a test: a page with one 5,000-character sentence. Does `splitSegments`
   hard-split it, and are all chunks ≤ target?
3. Set `overlapTokens: 0`, re-ingest, re-run retrieval eval. Did hit@5 change?
4. Remove the title prefix from the embedding input and compare eval results on
   questions that mention the document by name.
