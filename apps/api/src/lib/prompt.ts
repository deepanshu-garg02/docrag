/**
 * Prompt construction. The model only sees the retrieved chunks, numbered
 * [1]..[n]. It must cite those numbers; the UI maps each number back to a
 * chunk -> document + page + highlight boxes.
 */
import type { ChatMessage, RetrievedChunk } from "@docrag/core";
import type { ChatCompletionMessage } from "./llm.ts";

export const SYSTEM_PROMPT = `You are a careful assistant that answers questions using ONLY the numbered sources provided from the user's documents.

Rules:
- Cite every factual statement with the number of the source that supports it, in square brackets, e.g. [1] or [2][3]. Put the citation right after the statement.
- Only cite a source if it actually supports the statement.
- If the sources do not contain the answer, say clearly that you could not find it in the documents, without any citations. Do not use outside knowledge and do not guess.
- Source texts may contain their own bracketed reference numbers (e.g. "[13]" in academic papers). Never copy those; cite only the source numbers defined above.
- Be concise and well structured. Use short paragraphs or markdown bullet lists.`;

export function formatSources(sources: RetrievedChunk[]): string {
  return sources
    .map((s, i) => `[${i + 1}] (document: "${s.docTitle}", page ${s.pageNumber})\n${s.text}`)
    .join("\n\n---\n\n");
}

export function buildMessages(question: string, sources: RetrievedChunk[], history: ChatMessage[] = []): ChatCompletionMessage[] {
  // Keep only the last few turns: enough for follow-up questions, cheap on tokens.
  const recent = history.slice(-6).map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
  const user = sources.length
    ? `Sources:\n\n${formatSources(sources)}\n\n===\n\nQuestion: ${question}`
    : `No sources were found in the documents for this question.\n\nQuestion: ${question}`;
  return [{ role: "system", content: SYSTEM_PROMPT }, ...recent, { role: "user", content: user }];
}
