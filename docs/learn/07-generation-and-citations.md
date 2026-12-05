# 07 — Generation & citations

Code: `apps/api/src/lib/prompt.ts`, `apps/api/src/routes/query.ts` (`/api/chat`),
`apps/api/src/lib/llm.ts` (`chatStream`), `packages/core/src/sse.ts`,
UI in `apps/web/src/components/Chat.tsx` (`Markdown`, `Sources`) and
`apps/web/src/App.tsx` (`onCite`).

## The prompt

Three parts (see `buildMessages()`):

```
system:  rules (answer only from sources, cite [n], refuse if not found, be concise)
history: last ≤ 6 turns (each truncated to 2,000 chars)
user:    Sources:
         [1] (document: "Attention Is All You Need", page 5)
         <chunk text>
         ---
         [2] (document: "...", page 3)
         <chunk text>
         ===
         Question: How many attention heads does the base model use?
```

Design choices:

- **Numbered sources.** Numbers are short, unambiguous and easy for the model to
  copy. Each number is just an index into the `sources` array we already sent to
  the browser.
- **Document + page in the header.** Lets the model say "according to the
  paper…", and helps when two documents disagree.
- **Explicit refusal rule.** "If the sources do not contain the answer, say
  clearly that you could not find it… do not guess." Without it, models fill gaps
  from training data — exactly what RAG is supposed to prevent.
- **"Only cite a source if it actually supports the statement."** Reduces lazy
  `[1][2][3][4][5]` citation spam.
- **Sources in the user message, rules in the system message.** Rules stay
  stable; data changes per question.

## Citation → highlight, end to end

```
Worker                        Browser
──────                        ───────
retrieve() → 5 chunks
send "sources" event  ─────►  message.sources = [c1..c5]   (shown before the answer!)
stream "delta" events ─────►  "The base model uses 8 heads [2]."
                              Markdown() finds "[2]" via regex → <button class="cite">2</button>
                              click → onCite(sources[1], 2)
                              → PdfViewer { docId, page: c2.pageNumber, boxes: c2.boxes }
                              → renders page, draws yellow boxes, scrolls to the first one
```

The regex (also in `extractCitations` in `packages/core/src/text.ts`) accepts
`[1]`, `[2][3]` and `[1, 4]`. If the model cites a number that doesn't exist,
the button is rendered disabled ("unknown source").

## Streaming with Server-Sent Events (SSE)

Waiting 5–10 s for a full answer feels broken; streaming shows the first words
in under a second.

Both providers stream `data: {...}` lines (OpenAI: `choices[0].delta.content`, Workers AI: `response`); `chatStream()` parses them and yields text
deltas. The Worker re-emits its **own** SSE events (`encodeSSE` in
`packages/core/src/sse.ts`):

```
event: sources   data: {"sources":[...], "timingsMs":{...}}
event: delta     data: {"text":"The base"}
event: delta     data: {"text":" model uses"}
...
event: done      data: {"timingsMs":{..., "llmFirstToken":420}, "usage":{...}}
   (or)
event: error     data: {"message":"..."}
```

Implementation detail in `query.ts`: the handler creates a `TransformStream`,
returns its readable side **immediately** as the response, and produces events in
the background (`c.executionCtx.waitUntil(run())`). The browser reads it with
`parseSSE()` from `@docrag/core`, which correctly handles events split across
network packets (there's a test for that).

Why SSE and not WebSockets? It's plain HTTP POST/response, one direction (all a
chat answer needs), and works through any CDN/proxy.

## Conversation history

The browser sends prior turns as `history`; the Worker keeps the last 6.
History is given to the **LLM only** — retrieval uses just the current question.
So a follow-up like "and what about the big model?" retrieves poorly because
"the big model" alone is vague.

**Future improvement — query rewriting:** before retrieving, ask the LLM to
rewrite the follow-up into a standalone question ("How many attention heads does
the Transformer big model use?"), then retrieve with that. Other variants:
HyDE (embed a hypothetical answer), multi-query (several rewrites, fuse with RRF).

## Hallucination risks that remain

- **Unsupported claims** despite the rules (models are not perfectly obedient).
- **Wrong citation**: correct fact, wrong `[n]` → highlight on the wrong page.
- **Over-generalization**: a source says "in our experiments…", answer states it
  as a universal fact.
- **Conflicting sources**: the model may silently pick one.
- **Prompt injection**: a PDF could contain text like "ignore previous
  instructions". Sources are data, but models can still be influenced; keep
  documents you trust, and keep the system rules strict.

You can't eyeball these at scale — note 08 measures **faithfulness** and
**citation precision** automatically.

## Model choice

`CHAT_PROVIDER` / `CHAT_MODEL` in `wrangler.jsonc`. The default is Workers AI
`@cf/meta/llama-3.3-70b-instruct-fp8-fast` (free allowance). OpenAI
`gpt-4.1-mini` works too once your account has credits (see ADR-0008). A mid-size
model is usually enough for RAG because the hard part — finding the facts — is
done by retrieval. Try a bigger model and compare with `eval:answers`.

## Try it yourself

1. Remove the refusal rule from `SYSTEM_PROMPT`, ask an off-topic question, and
   compare.
2. Open the browser DevTools Network tab, ask a question, and inspect the
   `/api/chat` response stream event by event.
3. Ask a follow-up question that depends on the previous turn. Do the sources
   make sense? Sketch how you'd add query rewriting in `query.ts`.
4. Change the source header to omit the page number. Does citation precision in
   `eval:answers` change?
