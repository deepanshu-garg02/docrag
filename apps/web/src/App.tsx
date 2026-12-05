import type { DocumentInfo, RetrievedChunk } from "@docrag/core";
import { useCallback, useEffect, useState } from "react";
import { API_URL, ApiError, api, getPasscode, setPasscode } from "./api.ts";
import { Chat } from "./components/Chat.tsx";
import { PdfViewer, type ViewerTarget } from "./components/PdfViewer.tsx";
import { Sidebar } from "./components/Sidebar.tsx";

export function App() {
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [viewer, setViewer] = useState<ViewerTarget | null>(null);
  const [status, setStatus] = useState<"loading" | "ok" | "needs-passcode" | "offline">("loading");
  const [passInput, setPassInput] = useState(getPasscode());

  const refresh = useCallback(async () => {
    try {
      const health = await api.health();
      if (health.passcodeRequired && !getPasscode()) return setStatus("needs-passcode");
      const docs = await api.listDocuments();
      setDocuments(docs);
      setSelected((s) => new Set([...s].filter((id) => docs.some((d) => d.id === id))));
      setStatus("ok");
    } catch (e) {
      setStatus(e instanceof ApiError && e.status === 401 ? "needs-passcode" : "offline");
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const onCite = (s: RetrievedChunk, n: number) =>
    setViewer({ docId: s.docId, docTitle: s.docTitle, page: s.pageNumber, boxes: s.boxes, label: `[${n}]` });

  if (status === "needs-passcode") {
    return (
      <div className="center-screen">
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            setPasscode(passInput);
            void refresh();
          }}
        >
          <h2>🔒 Passcode required</h2>
          <input type="password" value={passInput} onChange={(e) => setPassInput(e.target.value)} autoFocus />
          <button className="primary" type="submit">
            Continue
          </button>
        </form>
      </div>
    );
  }
  if (status === "offline") {
    return (
      <div className="center-screen">
        <div className="card">
          <h2>Can't reach the API</h2>
          <p className="muted">
            Tried <code>{API_URL}</code>. Is <code>npm run dev:api</code> running?
          </p>
          <button className="primary" onClick={() => void refresh()}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  const readyDocs = documents.filter((d) => d.status === "ready");
  return (
    <div className={`layout ${viewer ? "with-viewer" : ""}`}>
      <Sidebar
        documents={documents}
        selected={selected}
        onToggle={(id) =>
          setSelected((s) => {
            const n = new Set(s);
            if (n.has(id)) n.delete(id);
            else n.add(id);
            return n;
          })
        }
        onChanged={() => void refresh()}
        onOpen={(d) => setViewer({ docId: d.id, docTitle: d.title, page: 1, boxes: [] })}
      />
      <Chat docIds={[...selected]} onCite={onCite} hasDocuments={readyDocs.length > 0} />
      {viewer && <PdfViewer target={viewer} onClose={() => setViewer(null)} />}
    </div>
  );
}
