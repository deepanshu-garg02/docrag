/**
 * Retrieval evaluation metrics (see docs/learn/08-evaluation.md).
 *
 * We evaluate at PAGE level: an item is relevant if it comes from one of the
 * expected (document, page) pairs. That matches what the user sees: "did the
 * system highlight the right page?"
 *
 * `retrieved` is the ranked list of keys (e.g. "manual.pdf#12"), best first.
 * Duplicates are allowed (two chunks from the same page); each relevant key is
 * only credited the first time it appears.
 */

/** 1 if any relevant item is in the top k, else 0. */
export function hitAtK(retrieved: string[], relevant: Set<string>, k: number): number {
  return retrieved.slice(0, k).some((r) => relevant.has(r)) ? 1 : 0;
}

/** Fraction of relevant items found in the top k. */
export function recallAtK(retrieved: string[], relevant: Set<string>, k: number): number {
  if (relevant.size === 0) return 0;
  const found = new Set(retrieved.slice(0, k).filter((r) => relevant.has(r)));
  return found.size / relevant.size;
}

/** Fraction of the top k results that are relevant (unique relevant keys / k). */
export function precisionAtK(retrieved: string[], relevant: Set<string>, k: number): number {
  const top = retrieved.slice(0, k);
  if (top.length === 0) return 0;
  return top.filter((r) => relevant.has(r)).length / top.length;
}

/** Reciprocal rank of the first relevant item (1, 1/2, 1/3 ... or 0). */
export function reciprocalRank(retrieved: string[], relevant: Set<string>, k = Infinity): number {
  const idx = retrieved.slice(0, k).findIndex((r) => relevant.has(r));
  return idx === -1 ? 0 : 1 / (idx + 1);
}

/** Normalized Discounted Cumulative Gain with binary relevance. */
export function ndcgAtK(retrieved: string[], relevant: Set<string>, k: number): number {
  const seen = new Set<string>();
  let dcg = 0;
  retrieved.slice(0, k).forEach((r, i) => {
    if (relevant.has(r) && !seen.has(r)) {
      seen.add(r);
      dcg += 1 / Math.log2(i + 2);
    }
  });
  let idcg = 0;
  for (let i = 0; i < Math.min(relevant.size, k); i++) idcg += 1 / Math.log2(i + 2);
  return idcg === 0 ? 0 : dcg / idcg;
}

export interface MetricSummary {
  [metric: string]: number;
}

export function evaluateRanking(retrieved: string[], relevant: Set<string>, ks: number[] = [1, 3, 5, 10]): MetricSummary {
  const out: MetricSummary = { mrr: reciprocalRank(retrieved, relevant) };
  for (const k of ks) {
    out[`hit@${k}`] = hitAtK(retrieved, relevant, k);
    out[`recall@${k}`] = recallAtK(retrieved, relevant, k);
    out[`ndcg@${k}`] = ndcgAtK(retrieved, relevant, k);
  }
  return out;
}

/** Average a list of per-question summaries. */
export function meanSummary(rows: MetricSummary[]): MetricSummary {
  const out: MetricSummary = {};
  if (rows.length === 0) return out;
  for (const key of Object.keys(rows[0]!)) {
    out[key] = rows.reduce((s, r) => s + (r[key] ?? 0), 0) / rows.length;
  }
  return out;
}
