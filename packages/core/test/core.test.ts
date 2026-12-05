import { describe, expect, it } from "vitest";
import {
  buildFtsQuery,
  buildPageString,
  chunkDocument,
  evaluateRanking,
  extractCitations,
  itemToBox,
  mergeLineBoxes,
  ndcgAtK,
  parseSSE,
  encodeSSE,
  reciprocalRankFusion,
  splitSegments,
  type PageText,
} from "../src/index.ts";

/** Build a fake page: each line is one text item at a given y. */
function fakePage(lines: string[], pageNumber = 1): PageText {
  return {
    pageNumber,
    width: 600,
    height: 800,
    items: lines.map((str, i) => ({
      str,
      eol: true,
      box: { x: 0.1, y: 0.05 + i * 0.02, w: 0.8, h: 0.015 },
    })),
  };
}

describe("itemToBox", () => {
  it("converts PDF baseline coordinates to normalized top-left boxes", () => {
    // Page 600x800, viewport flips y: [1,0,0,-1,0,800]
    const viewport = { width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] };
    // 12pt text whose baseline starts at x=60, y=700 (PDF space, from bottom)
    const box = itemToBox({ str: "Hi", transform: [12, 0, 0, 12, 60, 700], width: 120, height: 12 }, viewport);
    expect(box.x).toBeCloseTo(0.1);
    // baseline at 800-700=100 from top; top of glyphs = 100-12 = 88
    expect(box.y).toBeCloseTo(88 / 800);
    expect(box.w).toBeCloseTo(0.2);
    expect(box.h).toBeCloseTo(12 / 800);
  });
});

describe("buildPageString", () => {
  it("joins items with newlines and tracks spans", () => {
    const { text, spans } = buildPageString(fakePage(["Hello world.", "Second line."]));
    expect(text).toBe("Hello world.\nSecond line.");
    expect(text.slice(spans[1]!.start, spans[1]!.end)).toBe("Second line.");
  });

  it("does not insert a space between touching items on the same line", () => {
    const page: PageText = {
      pageNumber: 1,
      width: 600,
      height: 800,
      items: [
        { str: "Hel", eol: false, box: { x: 0.1, y: 0.1, w: 0.05, h: 0.015 } },
        { str: "lo", eol: false, box: { x: 0.15, y: 0.1, w: 0.03, h: 0.015 } },
        { str: "there", eol: false, box: { x: 0.25, y: 0.1, w: 0.08, h: 0.015 } },
      ],
    };
    expect(buildPageString(page).text).toBe("Hello there");
  });
});

describe("splitSegments", () => {
  it("covers the whole string without gaps", () => {
    const text = "One. Two! Three?\nFour " + "x".repeat(50);
    const segs = splitSegments(text, 20);
    expect(segs[0]!.start).toBe(0);
    expect(segs[segs.length - 1]!.end).toBe(text.length);
    for (let i = 1; i < segs.length; i++) expect(segs[i]!.start).toBe(segs[i - 1]!.end);
    expect(segs.every((s) => s.end - s.start <= 20)).toBe(true);
  });
});

describe("chunkDocument", () => {
  it("keeps chunks within a page, overlaps, and attaches boxes", () => {
    const sentences = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} talks about topic ${i}.`);
    const pages = [fakePage(sentences, 1), fakePage(["Short page two with some text."], 2)];
    const chunks = chunkDocument(pages, { targetTokens: 60, overlapTokens: 15, minChars: 10 });

    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.map((c) => c.chunkIndex)).toEqual(chunks.map((_, i) => i));
    expect(chunks[chunks.length - 1]!.pageNumber).toBe(2);
    // overlap: the last sentence of chunk 0 also appears in chunk 1
    const lastSentence0 = chunks[0]!.text.split("\n").pop()!;
    expect(chunks[1]!.text).toContain(lastSentence0);
    // every chunk has at least one highlight box, all within the page
    for (const c of chunks) {
      expect(c.boxes.length).toBeGreaterThan(0);
      for (const b of c.boxes) expect(b.y + b.h).toBeLessThanOrEqual(1);
      expect(c.tokenEstimate).toBeLessThanOrEqual(60 + 20);
    }
  });

  it("drops pages with almost no text", () => {
    expect(chunkDocument([fakePage(["7"])])).toHaveLength(0);
  });
});

describe("mergeLineBoxes", () => {
  it("merges boxes on the same line but not across columns", () => {
    const merged = mergeLineBoxes([
      { x: 0.1, y: 0.1, w: 0.1, h: 0.02 },
      { x: 0.21, y: 0.1, w: 0.1, h: 0.02 },
      { x: 0.7, y: 0.1, w: 0.1, h: 0.02 }, // other column
      { x: 0.1, y: 0.2, w: 0.1, h: 0.02 }, // next line
    ]);
    expect(merged).toHaveLength(3);
    expect(merged[0]).toEqual({ x: 0.1, y: 0.1, w: 0.21, h: 0.02 });
  });

  it("never produces boxes that extend past the page edge (regression: BERT paper p.3)", () => {
    const merged = mergeLineBoxes([
      { x: 0.2339, y: 0.2705, w: 1.0284, h: 0.0132 },
      { x: 0.33333, y: 0.99, w: 0.66667, h: 0.05 },
    ]);
    for (const b of merged) {
      expect(b.x + b.w).toBeLessThanOrEqual(1);
      expect(b.y + b.h).toBeLessThanOrEqual(1);
    }
  });
});

describe("reciprocalRankFusion", () => {
  it("rewards items that appear in both lists", () => {
    const fused = reciprocalRankFusion([
      ["a", "b", "c"],
      ["c", "d", "b"],
    ]);
    const ids = fused.map((f) => f.id);
    // b and c appear in both lists and beat a (only #1 in one list)
    expect(ids.slice(0, 2).sort()).toEqual(["b", "c"]);
    expect(ids).toContain("a");
  });
});

describe("metrics", () => {
  const relevant = new Set(["doc#3"]);
  it("computes MRR / hit / recall", () => {
    const m = evaluateRanking(["doc#1", "doc#3", "doc#3"], relevant, [1, 3]);
    expect(m.mrr).toBe(0.5);
    expect(m["hit@1"]).toBe(0);
    expect(m["hit@3"]).toBe(1);
    expect(m["recall@3"]).toBe(1);
  });
  it("ndcg is 1 for a perfect ranking and credits duplicates once", () => {
    expect(ndcgAtK(["doc#3", "doc#3"], relevant, 5)).toBe(1);
    expect(ndcgAtK(["x", "doc#3"], relevant, 5)).toBeCloseTo(1 / Math.log2(3));
  });
});

describe("text helpers", () => {
  it("builds a safe FTS query", () => {
    expect(buildFtsQuery('What is the "refund" policy? (2024)')).toBe('"refund" OR "policy" OR "2024"');
    expect(buildFtsQuery("what is it?")).toBeNull();
  });
  it("extracts citations", () => {
    expect(extractCitations("A [1]. B [2][3]. C [1, 4].")).toEqual([1, 2, 3, 4]);
  });
});

describe("SSE", () => {
  it("round-trips events split across network chunks", async () => {
    const payload = encodeSSE("delta", { text: "Hel" }) + encodeSSE("delta", { text: "lo" }) + encodeSSE("done", {});
    const bytes = new TextEncoder().encode(payload);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        // split at awkward places
        c.enqueue(bytes.slice(0, 7));
        c.enqueue(bytes.slice(7, 40));
        c.enqueue(bytes.slice(40));
        c.close();
      },
    });
    const events = [];
    for await (const m of parseSSE(stream)) events.push(m);
    expect(events.map((e) => e.event)).toEqual(["delta", "delta", "done"]);
    expect(JSON.parse(events[1]!.data)).toEqual({ text: "lo" });
  });
});
