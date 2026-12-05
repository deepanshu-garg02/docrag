/**
 * Chunking: split each page's text into overlapping, sentence-aligned pieces
 * and remember WHERE on the page each piece came from.
 *
 * Design decisions (see docs/adr/0004-chunking-strategy.md):
 *  - Chunks never cross a page boundary. A citation therefore maps to exactly
 *    one page, which is what we want to highlight.
 *  - Size is measured in estimated tokens (~4 characters per token for English).
 *    Good enough for chunking, and it avoids shipping a tokenizer to the browser.
 *  - Boundaries snap to sentence ends so a chunk doesn't start mid-sentence.
 *  - Overlap: the tail of chunk N is repeated at the start of chunk N+1, so a
 *    fact that straddles a boundary is still fully contained in one chunk.
 */
import { clampBox } from "./pdf-extract.ts";
import type { Box, ChunkInput, PageText } from "./types.ts";

export interface ChunkOptions {
  /** desired chunk size in estimated tokens */
  targetTokens: number;
  /** how many tokens of the previous chunk to repeat */
  overlapTokens: number;
  /** pages/chunks with less text than this (characters) are dropped */
  minChars: number;
}

export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = {
  targetTokens: 400,
  overlapTokens: 60,
  minChars: 20,
};

const CHARS_PER_TOKEN = 4;
export const estimateTokens = (s: string) => Math.ceil(s.length / CHARS_PER_TOKEN);

interface Span {
  start: number;
  end: number;
  box: Box;
}

/**
 * Join a page's text items into one string, and record for every item which
 * character range [start, end) it occupies. That map is how we later go from
 * "chunk = characters 1200..2900" back to "these rectangles on the page".
 */
export function buildPageString(page: PageText): { text: string; spans: Span[] } {
  let text = "";
  const spans: Span[] = [];
  let prev: PageText["items"][number] | undefined;

  for (const item of page.items) {
    if (prev) {
      if (prev.eol) {
        text += "\n";
      } else if (!/\s$/.test(text) && !/^\s/.test(item.str) && needsSpace(prev.box, item.box, page)) {
        text += " ";
      }
    }
    const start = text.length;
    text += item.str;
    spans.push({ start, end: text.length, box: item.box });
    prev = item;
  }
  return { text, spans };
}

/**
 * pdf.js sometimes splits one word into several items (kerning, font changes).
 * Insert a space only if there is a visible horizontal gap, or a new line starts.
 */
function needsSpace(a: Box, b: Box, page: PageText): boolean {
  const lineHeightPts = Math.max(a.h, b.h) * page.height;
  const sameLine = Math.abs(a.y - b.y) * page.height < lineHeightPts * 0.5;
  if (!sameLine) return true;
  const gapPts = (b.x - (a.x + a.w)) * page.width;
  return gapPts > lineHeightPts * 0.15;
}

interface Segment {
  start: number;
  end: number;
}

/**
 * Split text into sentence-like segments that together cover the whole string.
 * Boundaries: after . ! ? (followed by whitespace), or at a newline.
 * Segments longer than maxChars are hard-split at the last space before the limit.
 */
export function splitSegments(text: string, maxChars: number): Segment[] {
  const segments: Segment[] = [];
  const boundary = /([.!?]["')\]]*\s+|\n+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  const push = (start: number, end: number) => {
    let s = start;
    while (end - s > maxChars) {
      const window = text.slice(s, s + maxChars);
      const cut = window.lastIndexOf(" ");
      const len = cut > maxChars * 0.5 ? cut + 1 : maxChars;
      segments.push({ start: s, end: s + len });
      s += len;
    }
    if (end > s) segments.push({ start: s, end });
  };
  while ((m = boundary.exec(text)) !== null) {
    const end = m.index + m[0].length;
    push(last, end);
    last = end;
  }
  if (last < text.length) push(last, text.length);
  return segments;
}

/** Merge word-level boxes into line-level boxes (fewer rectangles to store & draw). */
export function mergeLineBoxes(boxes: Box[]): Box[] {
  if (boxes.length === 0) return [];
  const sorted = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: Box[] = [];
  for (const b of sorted) {
    const cur = lines[lines.length - 1];
    if (cur) {
      const curMid = cur.y + cur.h / 2;
      const bMid = b.y + b.h / 2;
      const sameLine = Math.abs(curMid - bMid) < Math.max(cur.h, b.h) * 0.5;
      // only join if horizontally close (avoids joining two text columns)
      const gap = b.x - (cur.x + cur.w);
      if (sameLine && gap < 0.05) {
        const x1 = Math.min(cur.x, b.x);
        const y1 = Math.min(cur.y, b.y);
        const x2 = Math.max(cur.x + cur.w, b.x + b.w);
        const y2 = Math.max(cur.y + cur.h, b.y + b.h);
        lines[lines.length - 1] = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
        continue;
      }
    }
    lines.push({ ...b });
  }
  // Round to 4 decimals (~0.08pt on a letter page) to keep the JSON small.
  // Round DOWN the size so x + w can never exceed 1 after rounding.
  const r = (n: number) => Math.round(n * 10000) / 10000;
  const rDown = (n: number) => Math.floor(n * 10000) / 10000;
  return lines.map((raw) => {
    const b = clampBox(raw);
    const x = r(b.x);
    const y = r(b.y);
    return { x, y, w: Math.max(0, rDown(Math.min(b.w, 1 - x))), h: Math.max(0, rDown(Math.min(b.h, 1 - y))) };
  });
}

/** Chunk a single page. */
export function chunkPage(page: PageText, opts: ChunkOptions = DEFAULT_CHUNK_OPTIONS) {
  const { text, spans } = buildPageString(page);
  const targetChars = opts.targetTokens * CHARS_PER_TOKEN;
  const overlapChars = opts.overlapTokens * CHARS_PER_TOKEN;
  const segments = splitSegments(text, targetChars);
  const out: { text: string; boxes: Box[] }[] = [];

  let i = 0;
  while (i < segments.length) {
    // 1) greedily add segments until the target size is reached
    let j = i;
    let len = 0;
    while (j < segments.length) {
      const seg = segments[j]!;
      const segLen = seg.end - seg.start;
      if (len > 0 && len + segLen > targetChars) break;
      len += segLen;
      j++;
    }
    const start = segments[i]!.start;
    const end = segments[j - 1]!.end;
    const chunkText = text.slice(start, end).trim();

    if (chunkText.length >= opts.minChars) {
      const boxes = spans.filter((s) => s.start < end && s.end > start).map((s) => s.box);
      out.push({ text: chunkText, boxes: mergeLineBoxes(boxes) });
    }
    if (j >= segments.length) break;

    // 2) step back over whole segments to create the overlap
    let k = j;
    let ov = 0;
    while (k - 1 > i) {
      const seg = segments[k - 1]!;
      const segLen = seg.end - seg.start;
      if (ov + segLen > overlapChars) break;
      ov += segLen;
      k--;
    }
    i = k > i ? k : j; // always make progress
  }
  return out;
}

/** Chunk a whole document. chunkIndex is global across pages. */
export function chunkDocument(pages: PageText[], opts: ChunkOptions = DEFAULT_CHUNK_OPTIONS): ChunkInput[] {
  const chunks: ChunkInput[] = [];
  for (const page of pages) {
    for (const c of chunkPage(page, opts)) {
      chunks.push({
        chunkIndex: chunks.length,
        pageNumber: page.pageNumber,
        text: c.text,
        boxes: c.boxes,
        tokenEstimate: estimateTokens(c.text),
      });
    }
  }
  return chunks;
}
