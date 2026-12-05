/**
 * Everything the Worker can reach at runtime. Bindings are configured in
 * wrangler.jsonc; secrets are set with `wrangler secret put` (prod) or
 * `.dev.vars` (local). They are NEVER sent to the browser.
 */
export type Provider = "openai" | "workers-ai";

export interface Env {
  // --- Cloudflare bindings ---
  DB: D1Database; // chunks, documents, full-text index
  FILES: KVNamespace; // original PDF files (Workers KV; R2 needs a paid-plan signup)
  VECTORIZE: VectorizeIndex; // embeddings
  AI: Ai; // Workers AI (reranker, and optionally embeddings + chat)

  // --- secrets ---
  /** only needed when a provider is "openai" */
  OPENAI_API_KEY?: string;
  /** optional: if set, every request must send header `x-app-passcode` */
  APP_PASSCODE?: string;

  // --- plain config vars (wrangler.jsonc "vars") ---
  EMBEDDING_PROVIDER: Provider;
  EMBEDDING_MODEL: string;
  EMBEDDING_DIMENSIONS: string; // must match the Vectorize index dimensions
  CHAT_PROVIDER: Provider;
  CHAT_MODEL: string;
  RERANK_MODEL: string;
  OPENAI_BASE_URL?: string; // default https://api.openai.com/v1
  ALLOWED_ORIGINS: string; // comma separated, or "*"
}
