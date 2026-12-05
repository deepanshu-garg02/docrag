-- Documents: one row per uploaded PDF. The file itself lives in R2.
CREATE TABLE IF NOT EXISTS documents (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  filename    TEXT NOT NULL,
  page_count  INTEGER NOT NULL,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'uploading', -- uploading | ready | failed
  size_bytes  INTEGER,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Chunks: the unit of retrieval. id = "<docId>:<chunkIndex>", identical to the
-- Vectorize vector id, which is how a vector search hit is joined back to text.
CREATE TABLE IF NOT EXISTS chunks (
  id             TEXT PRIMARY KEY,
  doc_id         TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_number    INTEGER NOT NULL,
  chunk_index    INTEGER NOT NULL,
  text           TEXT NOT NULL,
  boxes          TEXT NOT NULL,          -- JSON array of normalized {x,y,w,h} for highlighting
  token_estimate INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chunks_doc_page ON chunks(doc_id, page_number);

-- Full-text index (SQLite FTS5) for BM25 keyword search.
-- 'porter' stemming makes "running" match "run"; unicode61 handles accents/case.
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  text,
  chunk_id UNINDEXED,
  doc_id UNINDEXED,
  tokenize = 'porter unicode61'
);
