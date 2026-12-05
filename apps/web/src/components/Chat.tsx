import type { ChatMessage, RetrievalMode, RetrievedChunk } from "@docrag/core";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api.ts";

export interface UiMessage {
  role: "user" | "assistant";
  content: string;
  sources?: RetrievedChunk[];
  timingsMs?: Record<string, number>;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  error?: string;
  pending?: boolean;
}

interface Props {
  docIds: string[];
  onCite: (source: RetrievedChunk, n: number) => void;
  hasDocuments: boolean;
}

const MODES: { value: RetrievalMode; label: string }[] = [
  { value: "hybrid_rerank", label: "Hybrid + rerank (best)" },
  { value: "hybrid", label: "Hybrid (vector + BM25)" },
  { value: "vector", label: "Vector only" },
  { value: "bm25", label: "Keyword (BM25) only" },
];

export function Chat({ docIds, onCite, hasDocuments }: Props) {
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<RetrievalMode>("hybrid_rerank");
  const [debug, setDebug] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  // Block body on purpose: scrollIntoView() returns a Promise in newer browsers,
  // and an effect must return nothing (or a cleanup function).
  useEffect(() => {
    void endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const update = (fn: (m: UiMessage) => UiMessage) =>
    setMessages((ms) => [...ms.slice(0, -1), fn(ms[ms.length - 1]!)]);

  async function send() {
    const question = input.trim();
    if (!question || busy) return;
    const history: ChatMessage[] = messages
      .filter((m) => !m.error && m.content)
      .map((m) => ({ role: m.role, content: m.content }));
    setInput("");
    setBusy(true);
    setMessages((ms) => [...ms, { role: "user", content: question }, { role: "assistant", content: "", pending: true }]);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      await api.chat(
        { question, history, docIds: docIds.length ? docIds : undefined, mode },
        (e) => {
          if (e.event === "sources") update((m) => ({ ...m, sources: e.data.sources, timingsMs: e.data.timingsMs }));
          else if (e.event === "delta") update((m) => ({ ...m, content: m.content + e.data.text }));
          else if (e.event === "done") update((m) => ({ ...m, pending: false, timingsMs: e.data.timingsMs, usage: e.data.usage }));
          else if (e.event === "error") update((m) => ({ ...m, pending: false, error: e.data.message }));
        },
        ctrl.signal,
      );
    } catch (err) {
      if (!ctrl.signal.aborted) update((m) => ({ ...m, error: err instanceof Error ? err.message : String(err) }));
    } finally {
      update((m) => ({ ...m, pending: false }));
      setBusy(false);
      abortRef.current = null;
    }
  }

  return (
    <section className="chat">
      <div className="messages">
        {messages.length === 0 && (
          <div className="empty">
            <h2>Ask anything about your documents</h2>
            <p className="muted">
              {hasDocuments
                ? "Answers cite their sources like [1]. Click a citation to see the exact passage highlighted in the PDF."
                : "Upload a PDF on the left to get started."}
            </p>
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            {m.role === "user" ? (
              <div className="bubble">{m.content}</div>
            ) : (
              <div className="bubble">
                {m.pending && !m.content && <span className="muted">{m.sources ? "Writing answer…" : "Searching documents…"}</span>}
                <Markdown text={m.content} sources={m.sources} onCite={onCite} />
                {m.error && <div className="error">⚠ {m.error}</div>}
                {m.sources && m.sources.length > 0 && <Sources sources={m.sources} onCite={onCite} debug={debug} />}
                {debug && m.timingsMs && (
                  <div className="debug small">
                    ⏱ {Object.entries(m.timingsMs).map(([k, v]) => `${k}: ${v}ms`).join(" · ")}
                    {m.usage && ` · tokens: ${m.usage.prompt_tokens} in / ${m.usage.completion_tokens} out`}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      <div className="composer">
        <div className="composer-options small">
          <label>
            Retrieval:{" "}
            <select value={mode} onChange={(e) => setMode(e.target.value as RetrievalMode)}>
              {MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input type="checkbox" checked={debug} onChange={(e) => setDebug(e.target.checked)} /> show scores & timings
          </label>
          {messages.length > 0 && !busy && (
            <button className="link" onClick={() => setMessages([])}>
              new chat
            </button>
          )}
        </div>
        <div className="composer-row">
          <textarea
            value={input}
            placeholder={hasDocuments ? "Ask a question…" : "Upload a document first"}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
            disabled={!hasDocuments}
          />
          {busy ? (
            <button onClick={() => abortRef.current?.abort()}>Stop</button>
          ) : (
            <button className="primary" onClick={() => void send()} disabled={!input.trim() || !hasDocuments}>
              Send
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function Sources({ sources, onCite, debug }: { sources: RetrievedChunk[]; onCite: Props["onCite"]; debug: boolean }) {
  const fmt = (n: number | undefined, d = 3) => (n === undefined ? "–" : n.toFixed(d));
  return (
    <details className="sources" open={debug}>
      <summary className="small muted">{sources.length} sources</summary>
      <ol>
        {sources.map((s, i) => (
          <li key={s.id}>
            <button className="link" onClick={() => onCite(s, i + 1)}>
              [{i + 1}] {s.docTitle} — p.{s.pageNumber}
            </button>
            {debug && (
              <div className="debug small">
                rerank {fmt(s.scores.rerank)} · vector {fmt(s.scores.vector)} (#{s.scores.vectorRank ?? "–"}) · bm25{" "}
                {fmt(s.scores.bm25, 2)} (#{s.scores.bm25Rank ?? "–"}) · rrf {fmt(s.scores.rrf, 4)}
              </div>
            )}
            <div className="snippet small muted">{s.text.slice(0, 220)}…</div>
          </li>
        ))}
      </ol>
    </details>
  );
}

/**
 * Tiny markdown renderer: paragraphs, bullet/numbered lists, headings, **bold**, `code`,
 * and citation markers [n] -> clickable buttons. Deliberately minimal (no HTML injection).
 */
function Markdown({ text, sources, onCite }: { text: string; sources?: RetrievedChunk[]; onCite: Props["onCite"] }) {
  const inline = (s: string, keyBase: string): ReactNode[] =>
    s.split(/(\[\d+(?:\s*,\s*\d+)*\]|\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
      const key = `${keyBase}-${i}`;
      const cite = part.match(/^\[(\d+(?:\s*,\s*\d+)*)\]$/);
      if (cite) {
        return (
          <Fragment key={key}>
            {cite[1]!.split(",").map((n) => {
              const num = Number(n.trim());
              const src = sources?.[num - 1];
              return (
                <button
                  key={num}
                  className="cite"
                  disabled={!src}
                  title={src ? `${src.docTitle}, page ${src.pageNumber}` : "unknown source"}
                  onClick={() => src && onCite(src, num)}
                >
                  {num}
                </button>
              );
            })}
          </Fragment>
        );
      }
      if (part.startsWith("**") && part.endsWith("**")) return <strong key={key}>{part.slice(2, -2)}</strong>;
      if (part.startsWith("`") && part.endsWith("`")) return <code key={key}>{part.slice(1, -1)}</code>;
      return <Fragment key={key}>{part}</Fragment>;
    });

  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (!list) return;
    const items = list.items.map((it, i) => <li key={i}>{inline(it, `li${blocks.length}-${i}`)}</li>);
    blocks.push(list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
    list = null;
  };
  for (const line of text.split("\n")) {
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (bullet || numbered) {
      const ordered = !!numbered;
      if (list && list.ordered !== ordered) flush();
      list ??= { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]!);
    } else {
      flush();
      if (heading) blocks.push(<h4 key={blocks.length}>{inline(heading[1]!, `h${blocks.length}`)}</h4>);
      else if (line.trim()) blocks.push(<p key={blocks.length}>{inline(line, `p${blocks.length}`)}</p>);
    }
  }
  flush();
  return <div className="md">{blocks}</div>;
}
