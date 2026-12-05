# 0004 – Page-bounded, sentence-aligned ~400-token chunks with 60-token overlap
Date: 2026-12-05 · Status: Accepted (tune with evals)

## Context
Chunk size trades **precision** (small chunks match a question tightly, and the highlight is focused) against **context** (large chunks keep enough surrounding text to answer). Citations must map to a page.

## Decision
- Chunks **never cross a page boundary**, so one citation means one page and one set of highlight boxes.
- Target **~400 estimated tokens** (characters ÷ 4) with **~60 tokens of overlap**, snapped to sentence or line boundaries.
- Pages with fewer than 20 characters are skipped (blank pages, page numbers).
- At embedding time, the text is prefixed with `"<doc title> (page N)"` (contextual embedding).
- Word boxes are merged into **line boxes** before storage (fewer rectangles, cleaner highlight).

## Consequences
- A sentence that continues onto the next page is split. The overlap does not help across pages. This is accepted for citation clarity.
- The token estimate is approximate. Real token counts vary ±20%, which is fine for chunking.
- These numbers are starting points. Change `DEFAULT_CHUNK_OPTIONS` in `packages/core/src/chunker.ts`, re-ingest, and compare with `eval:retrieval`.
