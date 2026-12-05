/**
 * pdf.js setup + a small cache of opened documents.
 * pdf.js does its heavy parsing in a Web Worker so the UI stays responsive.
 */
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { api } from "./api.ts";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type PdfDoc = pdfjs.PDFDocumentProxy;

const tasks = new WeakMap<PdfDoc, pdfjs.PDFDocumentLoadingTask>();

export async function openPdf(data: ArrayBuffer): Promise<PdfDoc> {
  // pdf.js transfers (detaches) the buffer it receives, so give it a copy.
  const task = pdfjs.getDocument({ data: new Uint8Array(data.slice(0)) });
  const doc = await task.promise;
  tasks.set(doc, task);
  return doc;
}

/** Release a document's memory and worker resources (pdf.js v6: destroy lives on the loading task). */
export function closePdf(doc: PdfDoc): Promise<void> {
  return tasks.get(doc)?.destroy() ?? Promise.resolve();
}

const cache = new Map<string, Promise<PdfDoc>>();

/** Load a stored document's PDF from the API (once) and keep it open. */
export function getStoredPdf(docId: string): Promise<PdfDoc> {
  let p = cache.get(docId);
  if (!p) {
    p = api.fetchPdf(docId).then(openPdf);
    p.catch(() => cache.delete(docId));
    cache.set(docId, p);
  }
  return p;
}

export function forgetPdf(docId: string) {
  cache.get(docId)?.then(closePdf).catch(() => {});
  cache.delete(docId);
}

export { pdfjs };
