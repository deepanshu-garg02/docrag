# 0003 – Parse and chunk PDFs in the browser; batched ingestion
Date: 2026-12-05 · Status: Accepted

## Context
To highlight passages we need each text run's **position** on the page, not just the text. pdf.js provides this (`getTextContent()` → `transform`, `width`). Parsing is CPU heavy. A Worker on the free plan has ~10 ms of CPU per request (paid: up to minutes), a 128 MB memory limit, and a 100 MB request body limit.

## Options
1. Parse in the Worker: needs the paid plan, and pdf.js in Workers is awkward (no DOM, memory limits on big PDFs).
2. Parse in a separate service (for example Python + PyMuPDF): another platform to run, see [0001](0001-all-cloudflare-typescript.md).
3. **Parse in the browser** with pdf.js, which the viewer already needs anyway. Send ready-made chunks to the Worker in small batches.

## Decision
Option 3. The extraction and chunking code lives in `packages/core`, so the CLI (`tools/src/ingest.ts`) runs the exact same logic in Node.

Ingestion protocol: `POST /documents` (file → KV) → `POST /documents/:id/chunks` ×N (≤ 64 per batch; the UI sends 32) → `POST /documents/:id/complete`.

## Consequences
- ➕ Works on the free plan. The Worker only does I/O (OpenAI, D1, Vectorize), which doesn't count as CPU time.
- ➕ A real progress bar, and retry-safe batches (idempotent ids + upsert).
- ➖ The server trusts client-provided text and boxes. That's fine for a single-user app. A multi-tenant app would validate more strictly or parse server-side.
- ➖ Large PDFs take browser memory and time (fine up to hundreds of pages).
