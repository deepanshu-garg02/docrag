# 02 — PDF parsing & highlighting

Goal: for every chunk, remember **which page** it came from and **which
rectangles** on that page contain its text, so a citation can open the page
and draw yellow boxes over the exact lines.

Code: `packages/core/src/pdf-extract.ts`, `packages/core/src/chunker.ts`
(`buildPageString`, `mergeLineBoxes`), `apps/web/src/components/PdfViewer.tsx`.

## What a PDF actually contains

A PDF is not a text document. It's a list of drawing instructions:
"use font F at size 12, move to (60, 700), draw the glyphs `Hello`". There are
no paragraphs or sentences — just positioned runs of glyphs.

**pdf.js** (Mozilla's PDF engine, the one in Firefox) interprets these and,
via `page.getTextContent()`, gives us a list of **text items**:

```ts
{ str: "Attention Is All You Need",   // the text run
  transform: [a, b, c, d, e, f],       // where/how it's drawn
  width: 188.4,                        // run width in page units
  height: 17.2,
  hasEOL: true }                       // a line break follows
```

One item is usually a word, a few words, or a whole line — it depends on how
the PDF was produced. Sometimes one word is split into several items (kerning
or font changes), which is why `buildPageString` checks the gap before adding
a space (`needsSpace` in `chunker.ts`).

## Coordinate systems (the tricky part)

```
 PDF "user space"                     Screen / CSS space
 y ▲                                  (0,0) ───────► x
   │   "Hello" baseline at (60,700)       │
   │                                      │   top of glyphs at y = 88
   │                                      ▼ y
 (0,0) ───────► x
 origin bottom-left, y UP             origin top-left, y DOWN
```

- `transform = [a, b, c, d, e, f]` is a 2-D affine matrix. `(e, f)` is where
  the text **baseline** starts; `(a, b)` and `(c, d)` encode scale/rotation —
  for normal horizontal text, `a = d = font size`, `b = c = 0`.
- The **viewport** (`page.getViewport({ scale: 1 })`) has its own transform
  that flips the y-axis (and applies page rotation). For a 600×800 page that is
  `[1, 0, 0, -1, 0, 800]`, i.e. `y_screen = 800 − y_pdf`.
- Multiplying the two (`multiplyTransform(viewport.transform, item.transform)`)
  gives the item in screen coordinates.

### Worked example (same numbers as `packages/core/test/core.test.ts`)

Page 600 × 800 pt. A 12 pt item `"Hi"` with `transform = [12, 0, 0, 12, 60, 700]`, `width = 120`.

```
tx = viewport × item = [12, 0, 0, -12, 60, 100]
fontHeight = hypot(tx[2], tx[3]) = hypot(0, -12) = 12
x          = tx[4]               = 60
baselineY  = tx[5]               = 100      (800 - 700)
top        = baselineY - 12      = 88       (glyphs sit ABOVE the baseline)

normalize by page size:
box = { x: 60/600 = 0.10,  y: 88/800 = 0.11,
        w: 120/600 = 0.20, h: 12/800 = 0.015 }
```

That's exactly what `itemToBox()` returns, and the unit test asserts it.

A real check on the "Attention Is All You Need" PDF (612 × 792): the title
came out at `x≈0.35, y≈0.18, w≈0.31` — centered near the top, as expected.

## Why normalize to 0..1?

The viewer renders the page at whatever width the panel has (and multiplies by
`devicePixelRatio` for sharp text). If boxes were stored in pixels they'd only
match one zoom level. Normalized boxes become CSS percentages:

```tsx
// PdfViewer.tsx
style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`,
         width: `${b.w * 100}%`, height: `${b.h * 100}%` }}
```

The overlay `<div>`s sit in a `position: relative` container exactly the size
of the canvas, so they line up at any size — no math in the viewer.

## From characters to boxes

The chunker works on *text*, but highlights need *rectangles*. The bridge is the
**span map** built by `buildPageString(page)`:

```
items:  ["Hello world."]  ["Second line."]
text:   "Hello world.\nSecond line."
spans:  [0..12) → box A    [13..25) → box B
```

A chunk is a character range `[start, end)`; every span overlapping it
contributes its box. Many word-boxes on one line are then merged into one
**line box** by `mergeLineBoxes()` — fewer rectangles to store (JSON in
`chunks.boxes` in D1) and a cleaner highlight. Two boxes merge only if their
vertical centers are close *and* the horizontal gap is < 5% of the page width,
so the two columns of a two-column paper don't merge into one giant bar.

## Where the highlight comes from at query time

```
LLM answer "... 8 heads [2]"  →  sources[1]  →  { docId, pageNumber: 5, boxes: [...] }
→ App.onCite → <PdfViewer target={{docId, page: 5, boxes}}> → canvas + yellow divs
```

## Limitations (know them!)

- **Scanned PDFs** are images; there is no text layer, so `getTextContent()`
  returns nothing. `ingest.ts` throws "No extractable text found". Fix: OCR
  (e.g. Tesseract, a vision model) producing text + boxes — a future phase.
- **Multi-column layouts**: pdf.js returns items in content-stream order,
  which is *usually* reading order but not always. A chunk can then mix columns.
- **Tables**: cells become separate items; the text loses its row/column
  structure ("Revenue 2023 2024 100 120"). Retrieval still works for keywords,
  but the LLM may misread numbers.
- **Rotated pages**: the viewport transform handles `/Rotate`, but our width
  calculation (`item.width / viewport.width`) assumes horizontal text, so boxes
  of vertical/rotated text can be off.
- **Highlights are chunk-level**: we highlight the whole ~400-token chunk, not
  the exact sentence the model used. Sentence-level highlighting is a nice
  future improvement.

## Try it yourself

1. Run `npm run ingest -w @docrag/tools -- --dry-run some.pdf` and look at the
   first chunks and their box counts.
2. Change the test in `core.test.ts`: rotate the item 90°
   (`transform = [0, 12, -12, 0, 60, 700]`). What does `itemToBox` return? Why
   is `w` now wrong?
3. In `mergeLineBoxes`, change the `gap < 0.05` threshold to `0.5` and upload a
   two-column paper. What happens to the highlights?
4. Open a scanned PDF in the app and confirm the error message.
