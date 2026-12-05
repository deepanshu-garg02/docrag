/**
 * Retrieval evaluation: compare vector / bm25 / hybrid / hybrid_rerank on the
 * same questions using page-level metrics (hit@k, recall@k, MRR, nDCG@k).
 *
 *   npm run eval:retrieval -w @docrag/tools -- --dataset datasets/synthetic.jsonl
 *   npm run eval:retrieval -w @docrag/tools -- --dataset datasets/manual.jsonl --modes hybrid,hybrid_rerank
 *
 * Results (including every miss) are saved to tools/results/ so you can compare
 * runs over time, e.g. before/after changing chunk size.
 */
import { evaluateRanking, meanSummary, pageKey, type MetricSummary, type RetrievalMode } from "@docrag/core";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { TOOLS_DIR, arg, mapLimit, pct, readJsonl, retrieve, type EvalItem } from "../lib.ts";

const datasetPath = resolve(TOOLS_DIR, arg("dataset", "datasets/synthetic.jsonl")!);
const modes = arg("modes", "vector,bm25,hybrid,hybrid_rerank")!.split(",") as RetrievalMode[];
const K = 10;
const KS = [1, 3, 5, 10];

// Unanswerable questions (expected: []) can't be scored by retrieval metrics;
// they are covered by eval:answers (the model should refuse).
const all = readJsonl<EvalItem>(datasetPath);
const dataset = all.filter((d) => d.expected.length > 0);
if (all.length !== dataset.length) console.log(`(skipping ${all.length - dataset.length} unanswerable questions)`);
console.log(`Dataset: ${datasetPath} (${dataset.length} questions)\n`);

const report: Record<string, { summary: MetricSummary; avgLatencyMs: number; misses: unknown[] }> = {};

for (const mode of modes) {
  const latencies: number[] = [];
  const misses: unknown[] = [];
  const rows = await mapLimit(dataset, 4, async (item) => {
    const t0 = Date.now();
    const { results } = await retrieve({ query: item.question, mode, topK: K });
    latencies.push(Date.now() - t0);
    const relevant = new Set(item.expected.map((e) => pageKey(e.doc, e.page)));
    const retrieved = results.map((r) => pageKey(r.docFilename, r.pageNumber));
    const m = evaluateRanking(retrieved, relevant, KS);
    if (m["hit@5"] === 0) misses.push({ id: item.id, question: item.question, expected: [...relevant], got: retrieved.slice(0, 5) });
    return m;
  });
  const summary = meanSummary(rows);
  const avgLatencyMs = Math.round(latencies.reduce((a, b) => a + b, 0) / Math.max(1, latencies.length));
  report[mode] = { summary, avgLatencyMs, misses };
  process.stdout.write(`✓ ${mode}\n`);
}

// ---- print a comparison table ---------------------------------------------
const cols = ["hit@1", "hit@3", "hit@5", "recall@5", "mrr", "ndcg@5", "ndcg@10"];
const pad = (s: string, n: number) => s.padEnd(n);
console.log("\n" + pad("mode", 15) + cols.map((c) => pad(c, 10)).join("") + "latency");
console.log("-".repeat(15 + cols.length * 10 + 8));
for (const mode of modes) {
  const { summary, avgLatencyMs } = report[mode]!;
  console.log(pad(mode, 15) + cols.map((c) => pad(pct(summary[c] ?? 0), 10)).join("") + `${avgLatencyMs}ms`);
}

mkdirSync(resolve(TOOLS_DIR, "results"), { recursive: true });
const outPath = resolve(TOOLS_DIR, "results", `retrieval-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
writeFileSync(outPath, JSON.stringify({ dataset: datasetPath, k: K, report }, null, 2));
console.log(`\nSaved details (incl. misses) to ${outPath}`);
