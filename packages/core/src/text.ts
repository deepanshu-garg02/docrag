/** Small text helpers shared by API, web, and tools. */

const STOPWORDS = new Set(
  (
    "a an and are as at be but by for from has have how i if in into is it its of on or " +
    "that the their then there these they this to was were what when where which who why " +
    "will with you your does do did can could should would about me my we our"
  ).split(" "),
);

/**
 * Turn a natural-language question into a safe SQLite FTS5 MATCH expression.
 *  - FTS5 has its own query syntax (AND, OR, NEAR, quotes, *, ^ ...). Passing
 *    user text directly can cause syntax errors or unexpected behavior, so we
 *    extract plain word tokens and quote each one.
 *  - Terms are OR-ed: BM25 ranks documents that match more (and rarer) terms higher.
 *  - Stopwords are removed because they match almost everything.
 * Returns null if nothing searchable is left.
 */
export function buildFtsQuery(question: string, maxTerms = 24): string | null {
  const tokens = question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const terms = [...new Set(tokens.filter((t) => t.length > 1 && !STOPWORDS.has(t)))].slice(0, maxTerms);
  if (terms.length === 0) return null;
  return terms.map((t) => `"${t}"`).join(" OR ");
}

/** Find citation markers like [1], [2][3] or [1, 4] in an answer. Returns unique numbers in order. */
export function extractCitations(answer: string): number[] {
  const nums: number[] = [];
  for (const m of answer.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)) {
    for (const n of m[1]!.split(",")) {
      const v = Number(n.trim());
      if (!nums.includes(v)) nums.push(v);
    }
  }
  return nums;
}

/** Key used for page-level evaluation. */
export const pageKey = (docFilename: string, pageNumber: number) => `${docFilename}#${pageNumber}`;
