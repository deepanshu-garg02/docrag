/**
 * Typed client for the API Worker. All network calls from the UI go through here.
 */
import {
  parseSSE,
  type ChatEvent,
  type ChatRequest,
  type ChunkInput,
  type DocumentInfo,
  type RetrieveRequest,
  type RetrieveResponse,
} from "@docrag/core";

export const API_URL = (import.meta.env.VITE_API_URL ?? "http://localhost:8789").replace(/\/$/, "");

// --- passcode (stored per browser for convenience; storage may be unavailable) ---
const PASSCODE_KEY = "docrag.passcode";
export function getPasscode(): string {
  try {
    return localStorage.getItem(PASSCODE_KEY) ?? "";
  } catch {
    return "";
  }
}
export function setPasscode(v: string) {
  try {
    localStorage.setItem(PASSCODE_KEY, v);
  } catch {
    /* ignore */
  }
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const pass = getPasscode();
  if (pass) headers.set("x-app-passcode", pass);
  const res = await fetch(`${API_URL}${path}`, { ...init, headers });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      msg = ((await res.json()) as { error?: string }).error ?? msg;
    } catch {
      /* not json */
    }
    throw new ApiError(res.status, msg);
  }
  return res;
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  health: async () =>
    (await (await request("/api/health")).json()) as { ok: boolean; passcodeRequired: boolean; models: Record<string, string> },

  listDocuments: async () => ((await (await request("/api/documents")).json()) as { documents: DocumentInfo[] }).documents,

  createDocument: async (file: File, pageCount: number, title: string) => {
    const form = new FormData();
    form.set("file", file);
    form.set("pageCount", String(pageCount));
    form.set("title", title);
    return ((await (await request("/api/documents", { method: "POST", body: form })).json()) as { id: string }).id;
  },

  uploadChunks: async (docId: string, chunks: ChunkInput[]) => {
    await request(`/api/documents/${docId}/chunks`, json({ chunks }));
  },

  completeDocument: async (docId: string) => {
    await request(`/api/documents/${docId}/complete`, json({}));
  },

  deleteDocument: async (docId: string) => {
    await request(`/api/documents/${docId}`, { method: "DELETE" });
  },

  fetchPdf: async (docId: string) => (await request(`/api/documents/${docId}/file`)).arrayBuffer(),

  retrieve: async (req: RetrieveRequest) => (await (await request("/api/retrieve", json(req))).json()) as RetrieveResponse,

  /** Stream a chat answer; calls onEvent for every server-sent event. */
  chat: async (req: ChatRequest, onEvent: (e: ChatEvent) => void, signal?: AbortSignal) => {
    const res = await request("/api/chat", { ...json(req), signal });
    for await (const msg of parseSSE(res.body!)) {
      onEvent({ event: msg.event, data: JSON.parse(msg.data) } as ChatEvent);
    }
  },
};
