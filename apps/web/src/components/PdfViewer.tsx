/**
 * Renders one PDF page to a <canvas> and draws highlight rectangles on top.
 *
 * Highlights use CSS percentages (box.x * 100%), because boxes are normalized
 * to the page size. The overlay therefore lines up at any zoom level without
 * any extra math.
 */
import type { Box } from "@docrag/core";
import { useEffect, useRef, useState } from "react";
import { getStoredPdf, type PdfDoc } from "../pdf.ts";

export interface ViewerTarget {
  docId: string;
  docTitle: string;
  page: number;
  boxes: Box[];
  label?: string;
}

export function PdfViewer({ target, onClose }: { target: ViewerTarget; onClose: () => void }) {
  const [doc, setDoc] = useState<PdfDoc | null>(null);
  const [page, setPage] = useState(target.page);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const [aspect, setAspect] = useState(1.294); // height / width, updated per page
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);

  // Jump to the cited page whenever a new citation is clicked.
  useEffect(() => {
    setPage(target.page);
  }, [target]);

  // Load (or reuse) the PDF.
  useEffect(() => {
    let cancelled = false;
    setDoc(null);
    setError(null);
    getStoredPdf(target.docId)
      .then((d) => !cancelled && setDoc(d))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [target.docId]);

  // Track available width so the page fits the panel.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Render the page.
  useEffect(() => {
    if (!doc || !width || !canvasRef.current) return;
    let cancelled = false;
    let task: ReturnType<Awaited<ReturnType<PdfDoc["getPage"]>>["render"]> | undefined;
    (async () => {
      const p = await doc.getPage(page);
      if (cancelled) return;
      const base = p.getViewport({ scale: 1 });
      const dpr = window.devicePixelRatio || 1;
      const viewport = p.getViewport({ scale: (width / base.width) * dpr });
      const canvas = canvasRef.current!;
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      setAspect(base.height / base.width);
      task = p.render({ canvas, viewport });
      await task.promise.catch(() => {}); // RenderingCancelledException is expected on fast clicks
      if (!cancelled && page === target.page) {
        highlightRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    })().catch((e: unknown) => !cancelled && setError(String(e)));
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, page, width, target]);

  const boxes = page === target.page ? target.boxes : [];
  const numPages = doc?.numPages ?? 0;

  return (
    <div className="viewer">
      <div className="viewer-toolbar">
        <div className="viewer-title" title={target.docTitle}>
          {target.label && <span className="badge">{target.label}</span>} {target.docTitle}
        </div>
        <div className="viewer-nav">
          <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1} aria-label="Previous page">
            ‹
          </button>
          <span>
            {page} / {numPages || "…"}
          </span>
          <button onClick={() => setPage((p) => Math.min(numPages, p + 1))} disabled={!numPages || page >= numPages} aria-label="Next page">
            ›
          </button>
          {page !== target.page && (
            <button className="link" onClick={() => setPage(target.page)}>
              back to p.{target.page}
            </button>
          )}
          <button onClick={onClose} aria-label="Close viewer">
            ✕
          </button>
        </div>
      </div>
      <div className="viewer-scroll" ref={containerRef}>
        {error && <div className="error">Could not load PDF: {error}</div>}
        {!doc && !error && <div className="muted pad">Loading PDF…</div>}
        <div className="page" style={{ width, height: width * aspect, display: doc ? "block" : "none" }}>
          <canvas ref={canvasRef} style={{ width: "100%", height: "100%" }} />
          {boxes.map((b, i) => (
            <div
              key={i}
              ref={i === 0 ? highlightRef : undefined}
              className="highlight"
              style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
