# 0009 – Store original PDFs in Workers KV instead of R2
Date: 2026-12-05 · Status: Accepted (supersedes the R2 part of 0001)

## Context
The viewer needs the original PDF. R2 is Cloudflare's object store and the natural fit, but enabling R2 requires adding a payment method in the dashboard (error 10042), even for free-tier usage. The goal is a deploy that is free and needs no card.

## Options
1. **R2.** Best fit (large objects, cheap), but requires a payment method.
2. **Workers KV.** On the free plan with no card: 1 GB storage, values up to 25 MiB, 100k reads/day, **1,000 writes/day**.
3. **D1 BLOBs.** Rows are limited to about 2 MB, so PDFs would have to be split across rows. Clumsy.
4. **Keep PDFs only in the browser (IndexedDB).** The viewer would break on other devices.

## Decision
Workers KV, binding `FILES`, key `docs/<docId>.pdf`. The upload limit is lowered to 24 MB (under KV's 25 MiB value cap).

## Consequences
- ➕ Fully free deploy, no payment method.
- ➖ 1 GB total and 1,000 uploads/day. That's fine for personal use.
- ➖ KV is eventually consistent across locations (a new key can take up to ~60 s to appear elsewhere). A just-uploaded PDF might briefly 404 in the viewer from another region.
- Switching to R2 later is a small change in `routes/documents.ts` (put/get/delete) plus the binding.
