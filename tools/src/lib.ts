/**
 * Shared helpers for the CLI tools (ingestion + evaluation).
 * Config comes from tools/.env (see tools/.env.example).
 */
import { parseSSE, type ChatEvent, type ChatRequest, type RetrieveRequest, type RetrieveResponse } from "@docrag/core";
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const TOOLS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const envFile = resolve(TOOLS_DIR, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const judgeProvider = (process.env.JUDGE_PROVIDER ?? "workers-ai") as "openai" | "workers-ai";

export const config = {
  apiUrl: (process.env.API_URL ?? "http://localhost:8789").replace(/\/$/, ""),
  passcode: process.env.APP_PASSCODE ?? "",
  /** LLM used by the eval scripts (dataset generation + judge) */
  judgeProvider,
  judgeModel:
    process.env.JUDGE_MODEL ?? (judgeProvider === "openai" ? "gpt-4.1-mini" : "@cf/meta/llama-3.3-70b-instruct-fp8-fast"),
};

/**
 * Both providers speak the OpenAI chat-completions protocol:
 *  - openai     -> api.openai.com with OPENAI_API_KEY
 *  - workers-ai -> Cloudflare's OpenAI-compatible endpoint
 *                  https://api.cloudflare.com/client/v4/accounts/<id>/ai/v1
 *                  authenticated with CLOUDFLARE_API_TOKEN, or (if unset) the
 *                  token of your `wrangler login` session.
 */
let cachedAuth: { baseUrl: string; key: string } | undefined;
function llmAuth() {
  if (cachedAuth) return cachedAuth;
  if (config.judgeProvider === "openai") {
    const key = process.env.OPENAI_API_KEY;
    if (!key) throw new Error("OPENAI_API_KEY missing in tools/.env");
    cachedAuth = { baseUrl: (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, ""), key };
  } else {
    const account = process.env.CLOUDFLARE_ACCOUNT_ID;
    if (!account) throw new Error("CLOUDFLARE_ACCOUNT_ID missing in tools/.env (see `npx wrangler whoami`)");
    let key = process.env.CLOUDFLARE_API_TOKEN;
    if (!key) {
      // `wrangler auth token` prints a banner, then the token on the last line.
      const out = execFileSync("npx", ["wrangler", "auth", "token"], {
        cwd: resolve(TOOLS_DIR, "../apps/api"),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      key = out.trim().split("\n").pop()!.trim();
    }
    cachedAuth = { baseUrl: `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1`, key };
  }
  return cachedAuth;
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (config.passcode) headers.set("x-app-passcode", config.passcode);
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${config.apiUrl}${path}`, { ...init, headers });
    if (res.ok) return res;
    // 502/503 = upstream model hiccup: retry a few times (bodies here are strings/JSON, safe to resend)
    if ((res.status === 502 || res.status === 503) && attempt < 3 && !(init.body instanceof FormData)) {
      await new Promise((r) => setTimeout(r, 1500 * attempt));
      continue;
    }
    throw new Error(`${init.method ?? "GET"} ${path} -> ${res.status}: ${await res.text()}`);
  }
}

export const postJson = (path: string, body: unknown) =>
  apiFetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export async function retrieve(req: RetrieveRequest): Promise<RetrieveResponse> {
  return (await (await postJson("/api/retrieve", req)).json()) as RetrieveResponse;
}

/** Run a full chat request and collect the streamed answer. */
export async function chat(req: ChatRequest) {
  const res = await postJson("/api/chat", req);
  let answer = "";
  let sources: Extract<ChatEvent, { event: "sources" }>["data"]["sources"] = [];
  let timingsMs: Record<string, number> = {};
  for await (const m of parseSSE(res.body!)) {
    const e = { event: m.event, data: JSON.parse(m.data) } as ChatEvent;
    if (e.event === "sources") sources = e.data.sources;
    else if (e.event === "delta") answer += e.data.text;
    else if (e.event === "done") timingsMs = e.data.timingsMs;
    else if (e.event === "error") throw new Error(e.data.message);
  }
  return { answer, sources, timingsMs };
}

/** Call OpenAI and parse a JSON object response (used for dataset generation + LLM-as-judge). */
/** Call the judge LLM and parse a JSON object from its reply (dataset generation + LLM-as-judge). */
export async function openaiJson<T>(system: string, user: string): Promise<T> {
  const { baseUrl, key } = llmAuth();
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: config.judgeModel,
        response_format: { type: "json_object" },
        max_tokens: 800,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });
    if (res.ok) {
      const json = (await res.json()) as { choices: { message: { content: string } }[] };
      const text = json.choices[0]?.message.content ?? "";
      // Some models wrap JSON in prose or code fences; take the outermost {...}.
      const m = text.match(/\{[\s\S]*\}/);
      if (m) return JSON.parse(m[0]) as T;
      if (attempt >= 3) throw new Error(`Judge did not return JSON: ${text.slice(0, 200)}`);
    } else if (attempt >= 3 || ![429, 500, 502, 503].includes(res.status)) {
      throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }
    await new Promise((r) => setTimeout(r, 1500 * attempt));
  }
}

// ---- dataset format ---------------------------------------------------------
export interface EvalItem {
  id: string;
  question: string;
  /** pages that contain the answer, identified by PDF filename + 1-based page */
  expected: { doc: string; page: number }[];
  /** optional reference answer (used by the answer-quality judge) */
  referenceAnswer?: string;
  source?: "synthetic" | "manual";
}

export function readJsonl<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.trim().startsWith("//"))
    .map((l) => JSON.parse(l) as T);
}

export function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : def;
}

/** Run async tasks with limited concurrency. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!, i);
      }
    }),
  );
  return out;
}

export const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
