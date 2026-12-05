/**
 * Browser-side ingestion: parse -> chunk -> upload in batches.
 * (Why in the browser? See docs/adr/0003-client-side-parsing.md.)
 */
import { chunkDocument, extractPages } from "@docrag/core";
import { api } from "./api.ts";
import { closePdf, openPdf } from "./pdf.ts";

export type IngestStage = "parsing" | "uploading" | "embedding" | "finalizing" | "done";
export type IngestProgress = (stage: IngestStage, done: number, total: number) => void;

const BATCH_SIZE = 32;

export async function ingestFile(file: File, onProgress: IngestProgress): Promise<string> {
  const buffer = await file.arrayBuffer();
  const pdf = await openPdf(buffer);
  try {
    // 1) Extract text + positions page by page.
    const pages = await extractPages(pdf, (d, t) => onProgress("parsing", d, t));
    const chunks = chunkDocument(pages);
    if (chunks.length === 0) {
      throw new Error("No extractable text found. Scanned PDFs need OCR, which is not supported yet.");
    }

    // 2) Upload the original file (stored in R2, used by the viewer).
    onProgress("uploading", 0, 1);
    const docId = await api.createDocument(file, pdf.numPages, file.name.replace(/\.pdf$/i, ""));

    // 3) Send chunks in batches; the Worker embeds and indexes each batch.
    try {
      for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
        onProgress("embedding", i, chunks.length);
        await withRetry(() => api.uploadChunks(docId, chunks.slice(i, i + BATCH_SIZE)));
      }
      onProgress("finalizing", chunks.length, chunks.length);
      await api.completeDocument(docId);
    } catch (err) {
      await api.deleteDocument(docId).catch(() => {}); // don't leave half-ingested docs behind
      throw err;
    }
    onProgress("done", 1, 1);
    return docId;
  } finally {
    await closePdf(pdf);
  }
}

async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= attempts) throw err;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (i - 1)));
    }
  }
}
