/**
 * Generate a SYNTHETIC evaluation dataset from your indexed documents.
 *
 * For N random chunks we ask an LLM to write a question that the chunk answers.
 * The chunk's page becomes the "expected" page. This gives you a labeled test
 * set in minutes instead of hours of manual labeling.
 *
 * Caveat (important!): synthetic questions tend to reuse the chunk's exact
 * wording, which flatters keyword search (BM25). Always add some hand-written
 * questions to datasets/manual.jsonl that paraphrase, combine facts, or ask
 * about things that are NOT in the docs. See docs/learn/08-evaluation.md.
 *
 *   npm run eval:dataset -w @docrag/tools -- --n 40 --out datasets/synthetic.jsonl
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { TOOLS_DIR, apiFetch, arg, mapLimit, openaiJson, type EvalItem } from "../lib.ts";

const n = Number(arg("n", "30"));
const out = resolve(TOOLS_DIR, arg("out", "datasets/synthetic.jsonl")!);

interface SampleChunk {
  id: string;
  docFilename: string;
  docTitle: string;
  pageNumber: number;
  text: string;
}

const SYSTEM = `You create evaluation questions for a document question-answering system.
Given a passage from a document, write ONE question a real user might ask that this passage answers.
Rules:
- The question must be answerable from the passage alone, and be specific (not "what is this about?").
- Prefer paraphrasing: avoid copying long phrases from the passage verbatim.
- Do not mention "the passage" or "the text" in the question.
- If the passage is boilerplate (table of contents, references, headers only, legal notice), set "usable": false.
Return JSON: {"usable": boolean, "question": string, "answer": string}`;

const { chunks } = (await (await apiFetch(`/api/chunks/sample?n=${n}&minTokens=80`)).json()) as { chunks: SampleChunk[] };
console.log(`Sampled ${chunks.length} chunks. Generating questions…`);

const items = await mapLimit(chunks, 4, async (c, i) => {
  const r = await openaiJson<{ usable: boolean; question: string; answer: string }>(
    SYSTEM,
    `Document: ${c.docTitle}\nPage: ${c.pageNumber}\n\nPassage:\n${c.text}`,
  );
  process.stdout.write(".");
  if (!r.usable || !r.question) return null;
  const item: EvalItem = {
    id: `syn-${i + 1}`,
    question: r.question,
    expected: [{ doc: c.docFilename, page: c.pageNumber }],
    referenceAnswer: r.answer,
    source: "synthetic",
  };
  return item;
});

const usable = items.filter((x): x is EvalItem => x !== null);
writeFileSync(out, usable.map((x) => JSON.stringify(x)).join("\n") + "\n");
console.log(`\nWrote ${usable.length} questions to ${out}`);
console.log("Tip: open the file and delete questions that are vague or wrong. A small clean set beats a big noisy one.");
