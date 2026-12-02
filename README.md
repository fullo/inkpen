# Inkpen

*[Italiano](README.it.md)*

A [pi](https://github.com/badlogic/pi-mono) extension that makes pi work well with
[Inkwell](https://github.com/fullo/inkwell), a local inference engine with a prefix cache.

The goal: work on material far larger than what fits comfortably in the context (a million tokens of books, notes
and transcripts) while keeping generation fast. Every generated token reads the KV cache of the whole context, so
on an RTX 5060 Ti 16 GB generation slows down like this (measured at 32K, 128K and 256K, extrapolated beyond):

| context | precise (NVFP4) | fast (IQ3) |
|---|---|---|
| 32K | 39.5 tok/s | 55.2 tok/s |
| 128K | 26.8 | 37.9 |
| 256K | 18.8 | 26.7 |
| 512K | 11.7 | 16.8 |
| 1M | 7.0 | 10.0 |

Reading a million tokens into the context also costs more than an hour of prefill (estimate: 837 s already at 256K). So Inkpen keeps the material *reachable*
rather than *loaded*: a small, stable context that the server keeps cached, the sources searched on demand, and
compaction that does not throw the cache away.

## What it does

| | |
|---|---|
| **Inkwell provider** | Registers `inkwell/…` models at startup from `GET /v1/inkwell/profile`, each with the context the server really has for that mode. No `models.json` entry needed. |
| **In-place compaction** | pi's own compaction re-sends the old conversation as a new prompt (a full re-read: minutes at 100K tokens) and drops the opening of the conversation. Inkpen asks for the summary as one more turn of the cached conversation (the exact last request plus one message, so Inkwell reads only the instruction), and keeps the opening (the task and what was read first) verbatim: after compaction the prompt still starts with the same `[system][opening]`. |
| **Speed budget** | Compacts once the context would make generation slower than `INKPEN_MIN_DECODE` tokens/s (default 25: about 150K tokens on the precise weights, 290K on the fast ones), using the measures in Inkwell's profile. |
| **`save_rule`** | A tool for lasting decisions (tone, terminology, sources, structure). Rules are appended to the conversation (no cache loss) and kept in a fixed block at the top of every summary. `/rules` lists them. |
| **`corpus_search`** | BM25 search over a folder of Markdown, text and subtitle files: returns passages with `file:line`, so the model reads twenty passages instead of whole books. |
| **`web_fetch`** | A web page as Markdown (main content only, via Firefox's Readability), optionally cut to the sections matching a query. No model call. |
| **Meter** | Footer: mode, context used, cache hits of the last request, generation speed at this context, cost of a full re-read. `/inkpen` shows the details. Warns before changes that make Inkwell read everything again (thinking level, mode). |

## Install

```bash
pi install git:github.com/fullo/inkpen
pi --model inkwell/inkling-2-mini-precise --thinking low
```

or, from a local copy: `pi install /path/to/inkpen` (then `npm install` in that folder).
Remove the `inkwell` entry from `~/.pi/agent/models.json` if you added one: Inkpen registers the provider itself.

| variable | default | |
|---|---|---|
| `INKWELL_URL` | `http://127.0.0.1:8085` | Inkwell server |
| `INKPEN_MIN_DECODE` | `25` | generation speed to defend, tokens/s (`0`: compact only near the context window) |
| `INKPEN_HEAD_SHARE` | `0.25` | share of the context window the verbatim opening may take |

## How to build the context

Inkwell reuses the KV of any prompt that starts like an earlier one, and anything that changes the start of the
prompt makes it read everything again. In practice:

1. **Stable first, new last.** System prompt and memory files (`AGENTS.md`, `CLAUDE.md`) first, then the book or
   documents of the session, then the conversation. Do not edit the memory files that pi loads into the system
   prompt in the middle of a session: pi reloads them only on `/reload` or a new session, and that is a full re-read.
2. **Do not change the thinking level or the mode mid-session.** Inkwell writes the thinking effort before the
   first message, so a change re-reads everything; changing mode also reloads the weights (15-30 s).
3. **Search, then read.** `corpus_search` to find passages, `read` with `offset`/`limit` for the lines needed.
   A whole book in the context costs speed on every token for the rest of the session.
4. **One unit of work per session.** A chapter or a workshop day: the opening (task + key sources) stays verbatim
   across compactions, the rest is summarized when the speed budget is reached.
5. **Decisions in `save_rule`.** Anything that must hold for the whole work survives every compaction word for word.

## Limits

- The opening stays cached after a compaction only if Inkwell has a checkpoint at that point. Inkwell saves
  checkpoints at message boundaries of long prompts (at least 4,096 tokens apart, the last eight of each prompt),
  so the reuse is usually up to the last checkpoint inside the opening, not always all of it.
- The in-place summary works on Inkwell (and on any OpenAI-compatible server). With other providers Inkpen uses
  pi's summary, still keeping the opening and the rules.
- The speed budget needs at least two measured context lengths in the profile for the mode in use.
- Tool names and messages are in English, like pi's.

## Development

```bash
npm install
npm test          # unit tests
npm run e2e       # real pi in RPC mode against a mock Inkwell (test/mock-inkwell.mjs)
npm run typecheck
```

## License

MIT
