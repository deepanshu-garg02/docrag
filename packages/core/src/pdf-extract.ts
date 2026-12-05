/**
 * Extract text + positions from a PDF using pdf.js.
 *
 * This file deliberately does NOT import pdf.js. The caller (browser or Node)
 * loads pdf.js and passes in the opened document. That keeps this package free
 * of runtime dependencies and lets the same code run in both places.
 *
 * Coordinate systems (the trickiest part of PDF highlighting):
 *  - PDF "user space": origin bottom-left, y grows UP, units = points.
 *  - Each text item has a `transform` matrix [a, b, c, d, e, f] that places the
 *    glyph run in user space. (e, f) is the start of the BASELINE.
 *  - The page "viewport" has its own transform that flips y and applies the
 *    page rotation, producing screen-like coordinates (origin top-left).
 *  - We multiply the two matrices to get screen coordinates, then divide by the
 *    viewport size to normalize into 0..1.
 */
import type { Box, PageText, TextItem } from "./types.ts";

// ---- Minimal structural types for the parts of pdf.js we use ----------------
interface PdfJsTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL?: boolean;
}
interface PdfJsViewport {
  width: number;
  height: number;
  transform: number[];
}
export interface PdfJsPageLike {
  getViewport(opts: { scale: number }): PdfJsViewport;
  getTextContent(): Promise<{ items: unknown[] }>;
  cleanup?(): unknown;
}
export interface PdfJsDocumentLike {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfJsPageLike>;
}

/** Multiply two 2D affine matrices in pdf.js [a,b,c,d,e,f] form (same as pdf.js Util.transform). */
export function multiplyTransform(m1: number[], m2: number[]): number[] {
  const [a1 = 0, b1 = 0, c1 = 0, d1 = 0, e1 = 0, f1 = 0] = m1;
  const [a2 = 0, b2 = 0, c2 = 0, d2 = 0, e2 = 0, f2 = 0] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

function isTextItem(x: unknown): x is PdfJsTextItem {
  return typeof x === "object" && x !== null && "str" in x && "transform" in x;
}

/** Convert one pdf.js text item into a normalized, top-left-origin box. */
export function itemToBox(item: PdfJsTextItem, viewport: PdfJsViewport): Box {
  const tx = multiplyTransform(viewport.transform, item.transform);
  // Font height in viewport units = length of the (c, d) column vector.
  const fontHeight = Math.hypot(tx[2] ?? 0, tx[3] ?? 0) || item.height;
  const x = tx[4] ?? 0;
  const baselineY = tx[5] ?? 0;
  // The baseline sits at the bottom of the glyphs; the box top is one font-height above it.
  const top = baselineY - fontHeight;
  return clampBox({
    x: x / viewport.width,
    y: top / viewport.height,
    w: item.width / viewport.width,
    h: fontHeight / viewport.height,
  });
}

/**
 * Keep a box fully inside the page: 0 <= x, x + w <= 1 (same for y/h).
 * Some PDFs report text runs wider than the page (odd fonts, off-page text),
 * so clamping each number separately is not enough.
 */
export function clampBox(b: Box): Box {
  const x = clamp01(Number.isFinite(b.x) ? b.x : 0);
  const y = clamp01(Number.isFinite(b.y) ? b.y : 0);
  const w = Math.min(clamp01(Number.isFinite(b.w) ? b.w : 0), 1 - x);
  const h = Math.min(clamp01(Number.isFinite(b.h) ? b.h : 0), 1 - y);
  return { x, y, w, h };
}

/** Extract every page's text items with boxes. */
export async function extractPages(
  doc: PdfJsDocumentLike,
  onProgress?: (done: number, total: number) => void,
): Promise<PageText[]> {
  const pages: PageText[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const items: TextItem[] = [];
    for (const raw of content.items) {
      if (!isTextItem(raw)) continue; // skip "marked content" entries
      if (raw.str === "") {
        // Empty items often only carry a line break. Attach it to the previous item.
        const prev = items[items.length - 1];
        if (raw.hasEOL && prev) prev.eol = true;
        continue;
      }
      items.push({ str: raw.str, box: itemToBox(raw, viewport), eol: !!raw.hasEOL });
    }
    pages.push({ pageNumber: p, width: viewport.width, height: viewport.height, items });
    page.cleanup?.();
    onProgress?.(p, doc.numPages);
  }
  return pages;
}
