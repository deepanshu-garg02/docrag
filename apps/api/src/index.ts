/**
 * API Worker entry point.
 *
 * Request flow: CORS -> passcode check -> route -> JSON / SSE response.
 * Hono is a tiny router designed for edge runtimes like Workers.
 */
import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import type { Env } from "./env.ts";
import { LLMError } from "./lib/llm.ts";
import { documents } from "./routes/documents.ts";
import { query } from "./routes/query.ts";

const app = new Hono<{ Bindings: Env }>();

// CORS: the frontend (Cloudflare Pages) lives on a different origin than this
// Worker, so the browser needs explicit permission to call it.
app.use("/api/*", async (c, next) => {
  const allowed = (c.env.ALLOWED_ORIGINS || "*").split(",").map((s) => s.trim());
  return cors({
    origin: (origin) => (allowed.some((pattern) => originMatches(origin, pattern)) ? origin : null),
    allowHeaders: ["content-type", "x-app-passcode"],
    allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
    maxAge: 86400,
  })(c, next);
});

// Optional passcode: protects your OpenAI bill when the site is public.
app.use("/api/*", async (c, next) => {
  if (c.req.method === "OPTIONS" || c.req.path === "/api/health") return next();
  const expected = c.env.APP_PASSCODE;
  if (expected && !timingSafeEqual(c.req.header("x-app-passcode") ?? "", expected)) {
    return c.json({ error: "invalid or missing passcode" }, 401);
  }
  return next();
});

app.get("/api/health", (c) =>
  c.json({
    ok: true,
    passcodeRequired: !!c.env.APP_PASSCODE,
    models: {
      chat: `${c.env.CHAT_PROVIDER}:${c.env.CHAT_MODEL}`,
      embedding: `${c.env.EMBEDDING_PROVIDER}:${c.env.EMBEDDING_MODEL}`,
      rerank: `workers-ai:${c.env.RERANK_MODEL}`,
    },
  }),
);
app.route("/api/documents", documents);
app.route("/api", query);

app.notFound((c) => c.json({ error: "not found" }, 404));
app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  if (err instanceof LLMError) {
    console.error(err.message);
    return c.json({ error: err.message }, 502);
  }
  console.error(err);
  return c.json({ error: "internal error" }, 500);
});

/**
 * "*" matches anything; "https://*.docrag.pages.dev" matches Pages preview
 * deployments (e.g. https://abc123.docrag.pages.dev); otherwise exact match.
 */
export function originMatches(origin: string, pattern: string): boolean {
  if (pattern === "*") return true;
  if (!pattern.includes("*")) return origin === pattern;
  const re = new RegExp("^" + pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[a-z0-9-]+") + "$");
  return re.test(origin);
}

function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  if (ea.length !== eb.length) return false;
  let diff = 0;
  for (let i = 0; i < ea.length; i++) diff |= ea[i]! ^ eb[i]!;
  return diff === 0;
}

export default app;
