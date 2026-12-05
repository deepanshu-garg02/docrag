/**
 * End-to-end answer evaluation (retrieval + generation), using an LLM as judge.
 *
 * Per question we measure:
 *  - citedExpectedPage : did the answer cite (at least one) expected page?      (deterministic)
 *  - citationPrecision : fraction of cited sources that are expected pages       (deterministic)
 *  - faithfulness 1-5  : is every claim supported by the retrieved sources?     (LLM judge)
 *  - relevance 1-5     : does the answer address the question?                  (LLM judge)
 *  - correctness 1-5   : does it agree with the reference answer (if present)?  (LLM judge)
 *
 *   npm run eval:answers -w @docrag/tools -- --dataset datasets/synthetic.jsonl --limit 20
 */
import { extractCitations, pageKey } from "@docrag/core";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { TOOLS_DIR, arg, chat, mapLimit, openaiJson, pct as formatPct, readJsonl, type EvalItem } from "../lib.ts";

const datasetPath = resolve(TOOLS_DIR, arg("dataset", "datasets/synthetic.jsonl")!);
const limit = Number(arg("limit", "20"));
const dataset = readJsonl<EvalItem>(datasetPath).slice(0, limit);

const JUDGE = `You are a strict grader for a retrieval-augmented QA system.
You get: a question, the SOURCES the system retrieved, the system's ANSWER, and optionally a REFERENCE answer.
Score each from 1 (bad) to 5 (excellent):
- faithfulness: every claim in the answer is supported by the sources (penalize anything not in the sources). If the answer says it could not find the information, score 5 if the sources indeed lack it, otherwise 2.
- relevance: the answer directly addresses the question.
- correctness: the answer agrees with the reference answer (use null if no reference is given).
Return JSON: {"faithfulness": n, "relevance": n, "correctness": n|null, "reason": "one short sentence"}`;

interface Judged {
  faithfulness: number;
  relevance: number;
  correctness: number | null;
  reason: string;
}

console.log(`Evaluating ${dataset.length} questions end-to-end…`);
const rows = await mapLimit(dataset, 3, async (item) => {
  const { answer, sources, timingsMs } = await chat({ question: item.question });
  const expected = new Set(item.expected.map((e) => pageKey(e.doc, e.page)));
  const cited = extractCitations(answer)
    .map((n) => sources[n - 1])
    .filter((s) => !!s)
    .map((s) => pageKey(s.docFilename, s.pageNumber));
  const citedExpectedPage = cited.some((k) => expected.has(k)) ? 1 : 0;
  const citationPrecision = cited.length ? cited.filter((k) => expected.has(k)).length / cited.length : 0;

  const judged = await openaiJson<Judged>(
    JUDGE,
    [
      `QUESTION:\n${item.question}`,
      `SOURCES:\n${sources.map((s, i) => `[${i + 1}] (${s.docTitle}, p.${s.pageNumber})\n${s.text}`).join("\n\n")}`,
      `ANSWER:\n${answer}`,
      item.referenceAnswer ? `REFERENCE:\n${item.referenceAnswer}` : "REFERENCE: (none)",
    ].join("\n\n====\n\n"),
  );
  process.stdout.write(".");
  return { id: item.id, question: item.question, answer, cited, citedExpectedPage, citationPrecision, ...judged, latencyMs: timingsMs.total };
});

const avg = (f: (r: (typeof rows)[number]) => number | null) => {
  const vals = rows.map(f).filter((v): v is number => typeof v === "number");
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : NaN;
};
console.log("\n");
console.log(`cited an expected page : ${formatPct(avg((r) => r.citedExpectedPage))}`);
console.log(`citation precision     : ${formatPct(avg((r) => r.citationPrecision))}`);
console.log(`faithfulness (1-5)     : ${avg((r) => r.faithfulness).toFixed(2)}`);
console.log(`relevance (1-5)        : ${avg((r) => r.relevance).toFixed(2)}`);
console.log(`correctness (1-5)      : ${avg((r) => r.correctness).toFixed(2)}`);
console.log(`avg latency            : ${Math.round(avg((r) => r.latencyMs ?? null))}ms`);

mkdirSync(resolve(TOOLS_DIR, "results"), { recursive: true });
const outPath = resolve(TOOLS_DIR, "results", `answers-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
writeFileSync(outPath, JSON.stringify({ dataset: datasetPath, rows }, null, 2));
console.log(`\nSaved per-question details to ${outPath}`);
