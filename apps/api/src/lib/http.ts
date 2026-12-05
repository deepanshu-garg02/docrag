/** Request validation helpers. Small and explicit instead of a schema library. */
import type { RetrievalMode } from "@docrag/core";
import { HTTPException } from "hono/http-exception";

export const MODES: RetrievalMode[] = ["vector", "bm25", "hybrid", "hybrid_rerank"];

export function bad(message: string): never {
  throw new HTTPException(400, { message });
}

export function parseMode(v: unknown): RetrievalMode {
  if (v === undefined) return "hybrid_rerank";
  if (typeof v === "string" && (MODES as string[]).includes(v)) return v as RetrievalMode;
  return bad(`mode must be one of ${MODES.join(", ")}`);
}

export function parseTopK(v: unknown, def = 5): number {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 20) bad("topK must be an integer between 1 and 20");
  return n;
}

export function parseDocIds(v: unknown): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string") || v.length > 50) {
    bad("docIds must be an array of at most 50 strings");
  }
  return (v as string[]).length ? (v as string[]) : undefined;
}

export function parseQuery(v: unknown, field = "query"): string {
  if (typeof v !== "string" || !v.trim()) bad(`${field} is required`);
  if ((v as string).length > 2000) bad(`${field} is too long (max 2000 characters)`);
  return (v as string).trim();
}
