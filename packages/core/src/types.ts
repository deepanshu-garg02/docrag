/**
 * Shared types used by the browser app, the API Worker, and the CLI tools.
 * Keeping them in one place guarantees that the three sides agree on the
 * wire format.
 */

/**
 * A rectangle on a PDF page, NORMALIZED to the page size (0..1), with the
 * origin at the TOP-LEFT corner (like CSS, unlike PDF which is bottom-left).
 * Normalizing means the highlight works at any zoom level: the viewer just
 * multiplies by the rendered width/height (or uses CSS percentages).
 */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One run of text as reported by pdf.js, with its position on the page. */
export interface TextItem {
  str: string;
  box: Box;
  /** true when pdf.js says a line break follows this item */
  eol: boolean;
}

/** All text of one page. width/height are in PDF points (1/72 inch). */
export interface PageText {
  pageNumber: number; // 1-based
  width: number;
  height: number;
  items: TextItem[];
}

/** A chunk produced by the chunker, ready to be embedded and stored. */
export interface ChunkInput {
  chunkIndex: number; // position of the chunk within the document (0-based)
  pageNumber: number; // chunks never cross page boundaries
  text: string;
  /** line-level rectangles covering the chunk text, used for highlighting */
  boxes: Box[];
  tokenEstimate: number;
}

export type RetrievalMode = "vector" | "bm25" | "hybrid" | "hybrid_rerank";

export interface RetrievalScores {
  /** cosine similarity from Vectorize (higher = more similar) */
  vector?: number;
  /** rank (1-based) in the vector result list */
  vectorRank?: number;
  /** SQLite FTS5 bm25() score (LOWER = better; it is negative) */
  bm25?: number;
  bm25Rank?: number;
  /** reciprocal rank fusion score */
  rrf?: number;
  /** cross-encoder relevance, mapped to 0..1 with a sigmoid */
  rerank?: number;
}

export interface RetrievedChunk {
  id: string;
  docId: string;
  docTitle: string;
  docFilename: string;
  pageNumber: number;
  chunkIndex: number;
  text: string;
  boxes: Box[];
  scores: RetrievalScores;
}

export interface RetrieveRequest {
  query: string;
  mode?: RetrievalMode;
  topK?: number;
  docIds?: string[];
}

export interface RetrieveResponse {
  mode: RetrievalMode;
  results: RetrievedChunk[];
  timingsMs: Record<string, number>;
}

export interface DocumentInfo {
  id: string;
  title: string;
  filename: string;
  pageCount: number;
  chunkCount: number;
  status: "uploading" | "ready" | "failed";
  sizeBytes: number | null;
  createdAt: string;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  question: string;
  history?: ChatMessage[];
  docIds?: string[];
  mode?: RetrievalMode;
  topK?: number;
}

/** Events streamed from POST /api/chat (Server-Sent Events). */
export type ChatEvent =
  | { event: "sources"; data: { sources: RetrievedChunk[]; timingsMs: Record<string, number> } }
  | { event: "delta"; data: { text: string } }
  | {
      event: "done";
      data: {
        timingsMs: Record<string, number>;
        usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
      };
    }
  | { event: "error"; data: { message: string } };
