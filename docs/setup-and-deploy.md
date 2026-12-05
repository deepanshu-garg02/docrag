# Setup and deploy

Every command runs from the repo root unless a `cd` is shown.

## 0. Prerequisites
> By default the app runs entirely on Workers AI (free daily allowance of 10,000 "neurons", roughly 70 questions/day with Llama 3.3 70B plus effectively unlimited embeddings). An OpenAI key is optional.

- Node.js **22.13 or newer** (`node -v`)
- A Cloudflare account. Log in once with `npx wrangler login`, and check with `npx wrangler whoami`.
- Optional: an OpenAI API key **with prepaid credits** (platform.openai.com → Billing), only if you switch a provider to `openai`.

```bash
npm install
```

## 1. Local development

### 1.1 Secrets
```bash
cp apps/api/.dev.vars.example apps/api/.dev.vars
# edit apps/api/.dev.vars → APP_PASSCODE (and OPENAI_API_KEY only if using OpenAI)
```
`.dev.vars` is git-ignored. Never commit it.

### 1.2 Dev vector index (one time)
Vectorize has no local emulator, so dev uses a real but separate index. **Its dimensions must match `EMBEDDING_DIMENSIONS` (1024).**
```bash
cd apps/api
npx wrangler vectorize create docrag-chunks-dev --dimensions=1024 --metric=cosine
# Metadata index, needed to filter by selected documents. Create it BEFORE inserting vectors.
npx wrangler vectorize create-metadata-index docrag-chunks-dev --property-name=docId --type=string
```

### 1.3 Local database
```bash
npm run db:migrate:local      # still in apps/api
```

### 1.4 Run
```bash
npm run dev:api   # terminal 1 → http://localhost:8789  (try /api/health)
npm run dev:web   # terminal 2 → http://localhost:5173
```
Upload a PDF and ask a question. Turn on **"show scores & timings"** to see what every stage of the pipeline did.

> Local D1 and KV data lives in `apps/api/.wrangler/`. If you delete that folder, the dev Vectorize index will still hold the old vectors. They do no harm (missing chunks are skipped), but you can recreate the index for a clean slate.

## 2. Production deploy

### 2.1 Create the resources (one time)
```bash
cd apps/api
npx wrangler d1 create docrag-db
#   → copy the printed database_id into wrangler.jsonc → env.production.d1_databases[0].database_id
npx wrangler kv namespace create docrag-files
#   → copy the printed id into wrangler.jsonc → env.production.kv_namespaces[0].id
npx wrangler vectorize create docrag-chunks --dimensions=1024 --metric=cosine
npx wrangler vectorize create-metadata-index docrag-chunks --property-name=docId --type=string
```

### 2.2 Migrate and set secrets
```bash
npm run db:migrate:prod
npx wrangler secret put OPENAI_API_KEY --env production   # only if a provider is "openai"
npx wrangler secret put APP_PASSCODE --env production     # recommended for a public URL (changing it later: operations.md §3)
```

### 2.3 Deploy the API Worker
```bash
npm run deploy               # = wrangler deploy --env production
# → https://docrag-api.<your-subdomain>.workers.dev
curl https://docrag-api.<your-subdomain>.workers.dev/api/health
```

### 2.4 Deploy the frontend to Cloudflare Pages (connected to Git)
> ⚠ Create the Pages project **from the dashboard with "Connect to Git"**. A project created with `wrangler pages deploy` (direct upload) can never be switched to Git later.

1. Push this repo to GitHub.
2. Cloudflare dashboard → **Workers & Pages → Create → Pages → Connect to Git** → choose the repo.
3. Build settings:

   | Setting | Value |
   |---|---|
   | Project name | `docrag` (gives `https://docrag.pages.dev`) |
   | Production branch | `main` |
   | Framework preset | None |
   | Build command | `npm run build:web` |
   | Build output directory | `apps/web/dist` |
   | Root directory | *(leave empty: repo root, needed for the npm workspaces)* |
   | Environment variables | `VITE_API_URL` = `https://docrag-api.deepanshu1999.workers.dev` and `NODE_VERSION` = `22` |

4. Save and deploy. Every push to `main` redeploys production, and other branches get preview URLs (`https://<hash>.docrag.pages.dev`). Those are already allowed by CORS.
5. If the project name is taken and you get a different URL, add it to `ALLOWED_ORIGINS` in `apps/api/wrangler.jsonc` (`env.production.vars`) and run `npm run deploy -w @docrag/api`.

The API Worker is **not** deployed by Pages. After changing anything in `apps/api`, run `npm run deploy -w @docrag/api`.

## 3. Bulk ingest and evaluation
```bash
cp tools/.env.example tools/.env      # API_URL, APP_PASSCODE, CLOUDFLARE_ACCOUNT_ID (judge LLM)
npm run ingest -w @docrag/tools -- ./pdfs
npm run eval:dataset -w @docrag/tools -- --n 40
npm run eval:retrieval -w @docrag/tools
npm run eval:answers -w @docrag/tools -- --limit 20
```
To point the tools at production: `API_URL=https://docrag-api.deepanshu1999.workers.dev npm run ingest -w @docrag/tools -- ./pdfs`

## 4. Changing models
- **Providers:** `EMBEDDING_PROVIDER` and `CHAT_PROVIDER` are `"workers-ai"` (default, free daily allowance, no key) or `"openai"` (needs `OPENAI_API_KEY` and **prepaid credits**). See [ADR-0008](adr/0008-model-providers.md).
- **Chat model:** edit `CHAT_MODEL` in `wrangler.jsonc`. It can be switched any time. Compare with `eval:answers`.
- **Embedding model or dimensions:** you must **create a new Vectorize index** with the new dimensions and **re-ingest** everything. Vectors from different models are not comparable.

## 5. Costs (rough, for personal use)
| Item | Free tier | Typical personal usage |
|---|---|---|
| Workers | 100k requests/day | $0 |
| D1 | 5 GB, 5M rows read/day | $0 |
| Workers KV | 1 GB, 1,000 writes/day | $0 |
| Vectorize | 5M stored + 30M queried dims/month (≈ 4,800 chunks at 1024 dims) | $0 |
| Workers AI reranker | daily free allowance | $0 |
| Pages | unlimited static requests | $0 |
| Workers AI embeddings (bge-m3) | in the 10k neurons/day | 100-page PDF ≈ 60k tokens ≈ 65 neurons |
| Workers AI chat (Llama 3.3 70B) | in the 10k neurons/day | ≈ 140 neurons per question (~70/day free) |
| OpenAI (optional) | prepaid credits | embeddings ≈ $0.001 per 100 pages, chat ≈ $0.001–0.002 per question |

If you outgrow the free tier, the Workers Paid plan is $5/month and raises every limit.

## 6. Troubleshooting
| Symptom | Fix |
|---|---|
| `429 insufficient_quota` from OpenAI | Your OpenAI account has no credits. Add credits, or use `workers-ai` providers. |
| `Workers AI ... 3046: Request timeout` | Transient. The API retries automatically. Re-run if it persists. |
| UI says "Can't reach the API" | Is `npm run dev:api` running? Is `VITE_API_URL` correct? Check CORS `ALLOWED_ORIGINS`. |
| `vectorize ... dimension mismatch` | The index dimensions don't equal `EMBEDDING_DIMENSIONS`. |
| Filtering by document returns nothing | The metadata index on `docId` was created after the vectors were inserted. Re-ingest those docs. |
| A just-uploaded doc isn't found | Vectorize is eventually consistent. Wait a few seconds. |
| "No extractable text found" | Scanned PDF. OCR isn't supported yet. |
| 401 errors / passcode screen keeps coming back | The passcode is wrong or was changed. See [operations.md §3](operations.md#3-passcode). |
