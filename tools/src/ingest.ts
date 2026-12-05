/**
 * Bulk-ingest PDFs from the command line, using exactly the same extraction +
 * chunking code as the browser (@docrag/core).
 *
 *   npm run ingest -w @docrag/tools -- path/to/file.pdf path/to/folder
 *   npm run ingest -w @docrag/tools -- --dry-run file.pdf   # just show the chunks
 */
import { chunkDocument, extractPages, type ChunkInput } from "@docrag/core";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { apiFetch, postJson } from "./lib.ts";

const BATCH = 32;
const dryRun = process.argv.includes("--dry-run");
const inputs = process.argv.slice(2).filter((a) => !a.startsWith("--"));

function collectPdfs(paths: string[]): string[] {
  return paths.flatMap((p) =>
    statSync(p).isDirectory()
      ? readdirSync(p).filter((f) => extname(f).toLowerCase() === ".pdf").map((f) => join(p, f))
      : [p],
  );
}

async function ingest(path: string) {
  const bytes = readFileSync(path);
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  const pdf = await task.promise;
  const pages = await extractPages(pdf);
  const chunks: ChunkInput[] = chunkDocument(pages);
  await task.destroy();
  const filename = basename(path);
  console.log(`${filename}: ${pdf.numPages} pages -> ${chunks.length} chunks`);

  if (dryRun) {
    for (const c of chunks.slice(0, 3)) {
      console.log(`\n--- chunk ${c.chunkIndex} (page ${c.pageNumber}, ~${c.tokenEstimate} tokens, ${c.boxes.length} boxes)`);
      console.log(c.text.slice(0, 500));
    }
    return;
  }

  const form = new FormData();
  form.set("file", new File([bytes], filename, { type: "application/pdf" }));
  form.set("pageCount", String(pdf.numPages));
  form.set("title", filename.replace(/\.pdf$/i, ""));
  const { id } = (await (await apiFetch("/api/documents", { method: "POST", body: form })).json()) as { id: string };

  try {
    for (let i = 0; i < chunks.length; i += BATCH) {
      await postJson(`/api/documents/${id}/chunks`, { chunks: chunks.slice(i, i + BATCH) });
      process.stdout.write(`\r  embedded ${Math.min(i + BATCH, chunks.length)}/${chunks.length}`);
    }
    await postJson(`/api/documents/${id}/complete`, {});
  } catch (err) {
    // Same policy as the web app: never leave a half-ingested document behind.
    await apiFetch(`/api/documents/${id}`, { method: "DELETE" }).catch(() => {});
    throw err;
  }
  console.log(`\n  ✓ ready (id ${id})`);
}

const files = collectPdfs(inputs);
if (files.length === 0) {
  console.error("usage: npm run ingest -w @docrag/tools -- [--dry-run] <file.pdf|folder> ...");
  process.exit(1);
}
for (const f of files) {
  try {
    await ingest(f);
  } catch (e) {
    console.error(`✗ ${f}:`, e instanceof Error ? e.message : e);
    process.exitCode = 1;
  }
}
