# Operations guide

How to run, update and manage DocRAG day to day. For first-time setup see [setup-and-deploy.md](setup-and-deploy.md).

## 1. Where everything lives

| Part | Live (production) | Local (development) |
|---|---|---|
| Web app (frontend) | https://docrag.pages.dev, the Cloudflare Pages project `docrag` | http://localhost:5173 (`npm run dev:web`) |
| API (backend Worker) | https://docrag-api.deepanshu1999.workers.dev, the Worker `docrag-api` | http://localhost:8789 (`npm run dev:api`) |
| Database (chunks, keyword index) | D1 `docrag-db` | SQLite file in `apps/api/.wrangler/` |
| PDF files | Workers KV namespace `docrag-files` | Files in `apps/api/.wrangler/` |
| Vectors | Vectorize `docrag-chunks` | Vectorize `docrag-chunks-dev` (cloud, no local emulator) |
| Models | Workers AI (cloud) | Workers AI (cloud, same free allowance) |
| Passcode | Worker secret `APP_PASSCODE` | `apps/api/.dev.vars` |
| Code | https://github.com/deepanshu-garg02/docrag (private) | this folder |

**Local and live data are separate.** A PDF uploaded locally is not on the live site, and vice versa. The two share only the Workers AI daily allowance.

## 2. Deploying changes

| You changed… | What to do | What happens |
|---|---|---|
| Frontend (`apps/web`, `packages/core`) | `git push` to `main` | Pages builds and deploys automatically (~30 s). Other branches get preview URLs `https://<hash>.docrag.pages.dev`. |
| API (`apps/api`, `packages/core`) | `npm run deploy -w @docrag/api` | **Not** deployed by a push. You must run this yourself. |
| DB schema (`apps/api/migrations/*.sql`) | `npm run db:migrate:prod -w @docrag/api` **before** deploying the API | Applies new migrations to the live D1 database |
| Passcode | see §3 | Takes effect within seconds, no deploy needed |

`packages/core` is used by both sides. If you change it, push **and** deploy the API.

Pages build settings (dashboard → Workers & Pages → `docrag` → Settings → Build):
build command `npm run build:web`, output `apps/web/dist`, root directory empty, env vars `VITE_API_URL=https://docrag-api.deepanshu1999.workers.dev` and `NODE_VERSION=22`. `VITE_API_URL` is baked in **at build time**, so if you change it, trigger a new deployment.

## 3. Passcode

### How it works
- The passcode is checked **only by the API**: the middleware in `apps/api/src/index.ts` compares the `x-app-passcode` request header with `APP_PASSCODE`, in constant time.
- The web app just asks for it once and sends it with every request. The browser remembers it in `localStorage` (key `docrag.passcode`), separately per browser and device.
- Every route requires it except `GET /api/health`, which the app uses to discover whether a passcode is needed at all.
- **Local and live have separate passcodes.** They don't need to match.

### Change the live passcode
```bash
cd apps/api
npx wrangler secret put APP_PASSCODE --env production   # prompts for the new value (hidden)
```
Or use the dashboard: **Workers & Pages → `docrag-api` → Settings → Variables and Secrets → `APP_PASSCODE` → Edit**.

It takes effect in seconds, with no redeploy. If you run the eval/ingest tools against production, also update `APP_PASSCODE` in `tools/.env`.

### Change the local passcode
Edit `apps/api/.dev.vars` (and `tools/.env` for the CLI tools), then restart `npm run dev:api`:
```
APP_PASSCODE=your-new-passcode
```

### After changing it
Browsers that remember the old passcode get a `401`, and the app shows the **"Passcode required"** screen again, where you enter the new one. To clear a remembered passcode by hand: devtools → Application → Local Storage → delete `docrag.passcode`.

### Turn it off (not recommended for the live site)
- Local: leave it empty: `APP_PASSCODE=`
- Live: `npx wrangler secret delete APP_PASSCODE --env production`

Without a passcode, anyone with the URL can upload files and use your daily Workers AI allowance (and your OpenAI credits, if you switch to OpenAI).

## 4. Daily limits (free plan)

| Resource | Limit | What uses it |
|---|---|---|
| Workers AI | 10,000 neurons/day, reset 00:00 UTC | ~140 per question (Llama 3.3 70B), ~1 per 1k tokens of upload (bge-m3) |
| Workers KV | 1,000 writes/day, 1 GB total, ≤ 24 MB per PDF | 1 write per uploaded PDF |
| Vectorize | 5M stored dimensions (≈ 4,800 chunks at 1024d) | 1 vector per chunk |
| Workers | 100k requests/day | every API call |
| D1 | 5 GB, 5M rows read/day | chunks + keyword index |

When the Workers AI allowance runs out, answers fail with a Workers AI error until 00:00 UTC. Check usage in the dashboard under **AI → Workers AI**.

## 5. Common tasks

| Task | Command / place |
|---|---|
| Bulk upload PDFs to **live** | `API_URL=https://docrag-api.deepanshu1999.workers.dev npm run ingest -w @docrag/tools -- ./pdfs` |
| Bulk upload PDFs to **local** | `npm run ingest -w @docrag/tools -- ./pdfs` (with `npm run dev:api` running) |
| See live API logs | dashboard → `docrag-api` → Logs, or `npx wrangler tail docrag-api` |
| See a build log | dashboard → Workers & Pages → `docrag` → Deployments → a deployment |
| Roll back the frontend | dashboard → `docrag` → Deployments → an older one → "Rollback" |
| Roll back the API | `npx wrangler rollback --env production` (in `apps/api`) |
| Run evals | see [learn/08-evaluation.md](learn/08-evaluation.md) and [eval-results.md](eval-results.md) |
| Switch to OpenAI models | [ADR-0008](adr/0008-model-providers.md) + [setup-and-deploy.md §4](setup-and-deploy.md) |

## 6. Accounts
- **GitHub:** personal account `deepanshu-garg02` only. The repo has local git config with the 02 identity (no-reply email), and pushes go through `gh` as 02 (`credential.helper = !gh auth git-credential`). Your global git config is unchanged.
- **Cloudflare:** the account `docrag-api`, Pages `docrag`, D1, KV and Vectorize all live in. Its GitHub connection is to `deepanshu-garg02`.
