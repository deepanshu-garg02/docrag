import type { DocumentInfo } from "@docrag/core";
import { useRef, useState } from "react";
import { api } from "../api.ts";
import { ingestFile, type IngestStage } from "../ingest.ts";
import { forgetPdf } from "../pdf.ts";

const STAGE_LABEL: Record<IngestStage, string> = {
  parsing: "Reading pages",
  uploading: "Uploading file",
  embedding: "Embedding chunks",
  finalizing: "Finalizing",
  done: "Done",
};

interface Props {
  documents: DocumentInfo[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  onChanged: () => void;
  onOpen: (doc: DocumentInfo) => void;
}

export function Sidebar({ documents, selected, onToggle, onChanged, onOpen }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<{ name: string; stage: IngestStage; done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    for (const file of Array.from(files)) {
      try {
        await ingestFile(file, (stage, done, total) => setProgress({ name: file.name, stage, done, total }));
        onChanged();
      } catch (e) {
        setError(`${file.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setProgress(null);
    if (inputRef.current) inputRef.current.value = "";
  }

  async function remove(doc: DocumentInfo) {
    if (!confirm(`Delete "${doc.title}" and all its chunks?`)) return;
    try {
      await api.deleteDocument(doc.id);
      forgetPdf(doc.id);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <h1>📄 DocRAG</h1>
        <button className="primary" onClick={() => inputRef.current?.click()} disabled={!!progress}>
          + Upload PDF
        </button>
        <input ref={inputRef} type="file" accept="application/pdf" multiple hidden onChange={(e) => upload(e.target.files)} />
      </div>

      {progress && (
        <div className="progress">
          <div className="muted small">{progress.name}</div>
          <div>
            {STAGE_LABEL[progress.stage]} {progress.total > 1 && `${progress.done}/${progress.total}`}
          </div>
          <div className="bar">
            <div style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
          </div>
        </div>
      )}
      {error && <div className="error small">{error}</div>}

      <div className="muted small pad-x">
        {selected.size === 0 ? "Searching all documents" : `Searching ${selected.size} selected`}
      </div>
      <ul className="doc-list">
        {documents.map((d) => (
          <li key={d.id} className={d.status !== "ready" ? "dim" : ""}>
            <input
              type="checkbox"
              checked={selected.has(d.id)}
              onChange={() => onToggle(d.id)}
              disabled={d.status !== "ready"}
              title="Limit search to selected documents"
            />
            <button className="doc-name" onClick={() => onOpen(d)} title={d.filename}>
              {d.title}
              <span className="muted small">
                {d.pageCount} pages · {d.chunkCount} chunks {d.status !== "ready" && `· ${d.status}`}
              </span>
            </button>
            <button className="icon" onClick={() => remove(d)} aria-label={`Delete ${d.title}`}>
              🗑
            </button>
          </li>
        ))}
        {documents.length === 0 && <li className="muted small">No documents yet. Upload a PDF to start.</li>}
      </ul>
    </aside>
  );
}
