# Inkpen

*[Italiano](README.it.md)*

A [pi](https://github.com/badlogic/pi-mono) extension that makes pi work well with
[Inkwell](https://github.com/fullo/inkwell), a local inference engine with a prefix cache.

**Made for Inkwell 0.7 and later** (checked with 0.9); the numbers on this page come from Inkwell 0.7.4. Older servers still work: Inkpen reads the speeds
from each server's own profile, and `/inkpen` shows what the loaded engine got only with Inkwell 0.7 or later.

The goal: work on material far larger than what fits comfortably in the context (a million tokens of books, notes
and transcripts) while keeping generation fast. Every generated token reads the KV cache of the whole context, so
on an RTX 5060 Ti 16 GB with Inkwell 0.7.4 and the default mixed KV generation slows down like this (the line
1/speed = a + b·n fitted to the measures at 32K and 128K for the precise weights and at 32K, 128K and 256K for the fast
ones; the other rows are extrapolated; measures in the [release measurements](https://github.com/fullo/inkwell/blob/v0.7.4/docs/measurements/2026-12-12_v0.7.4-release/results.md)):

| context | precise (NVFP4) | fast (IQ3) |
|---|---|---|
| 32K | 62.2 tok/s | 70.1 tok/s |
| 128K | 49.3 | 59.0 |
| 256K | 38.6 | 48.7 |
| 512K | 26.9 | 36.1 |
| 1M | 16.8 | 23.8 |

Reading a large text into the context also takes time: 280 s already for 256K tokens on the fast weights (measured
929 tokens/s). So Inkpen keeps the material *reachable*
rather than *loaded*: a small, stable context that the server keeps cached, the sources searched on demand, and
compaction that does not throw the cache away.

## What it does

| | |
|---|---|
| **Inkwell provider** | Registers `inkwell/…` models at startup from `GET /v1/inkwell/profile`, each with the context the server really has for that mode. No `models.json` entry needed. |
| **In-place compaction** | pi's own compaction re-sends the old conversation as a new prompt (a full re-read: minutes at 100K tokens) and drops the opening of the conversation. Inkpen asks for the summary as one more turn of the cached conversation (the exact last request plus one message, so Inkwell reads only the instruction), and keeps the opening (the task and what was read first) verbatim: after compaction the prompt still starts with the same `[system][opening]`. |
| **Compaction point that adapts** | Inkwell reserves its context once and a reserved context costs no speed, so the window stays as it is and Inkpen only moves the point where pi compacts. A session starts compacting at 80% of Inkwell's context (`INKPEN_COMPACT_AT`). After every compaction the first answer says how many tokens the context really restarts from (system prompt, opening, summary, recent messages); if less than the room the conversation needs is left before the next compaction (`INKPEN_MIN_ROOM`, or twice the largest growth of the prompt between two answers, such as a large file read), the point moves up, at most to `window - reserveTokens`. If that is not enough, the next compaction keeps a shorter opening and fewer recent messages, and Inkpen says so. The recent messages a compaction keeps are counted in real tokens: pi counts about 4 characters per token, which on code is about half the real count. `/inkpen` shows the point, the room and what the next compaction keeps. |
| **Speed budget** | Compacts once the context would make generation slower than `INKPEN_MIN_DECODE` tokens/s (default 25: about 320K tokens on the precise weights and, extrapolated, 970K on the fast ones), using the measures in Inkwell's profile. |
| **`save_rule`** | A tool for lasting decisions (tone, terminology, sources, structure). Rules are appended to the conversation (no cache loss) and kept in a fixed block at the top of every summary. `/rules` lists them. |
| **`corpus_search`** | BM25 search over a folder of Markdown, text and subtitle files: returns passages with `file:line`, so the model reads twenty passages instead of whole books. |
| **`web_fetch`** | A web page as Markdown (main content only, via Firefox's Readability), optionally cut to the sections matching a query. No model call. |
| **`/btw`** | A side question about the conversation. The request is the cached conversation plus the question, so Inkwell reads only the question; the answer is shown but never added to the history. |
| **`delegate`** | A tool that runs a reading task in a separate, short-lived pi session (read-only tools) and returns only a compact report with `file:line` sources. |
| **Loop watch** | Inkling-2-Mini sometimes keeps repeating the same reasoning, especially while debugging code (its model card says so). Inkpen reads the thinking while it streams and looks for a phrase of 12 words that keeps coming back, or for recent thinking that compresses far too well (a loop that rewords itself a little). The answer is watched too, with twice the repeats, because a table or a list may repeat on purpose. The first time, it only warns. If the same repetition comes back after the warning, it stops the answer and asks the model to answer with what it already knows. The thinking level does not change, so Inkwell keeps its cache. The same rule applies to tool calls: the third identical call in a row (same tool, same arguments) gets a warning, the next one is blocked. Reads with no change are watched too: after 30 reads in a row (read, grep, `sed -n`, `cat`...) without an edit, a write or a command that runs something, Inkpen warns; from 45 it blocks further reads (on 9/12 a session made 382 slightly different `sed -n` calls on one file in 20 minutes). `INKPEN_READS_WARN` / `INKPEN_READS_BLOCK` change the limits, 0 turns each off; warnings and blocks go to `INKPEN_LOOP_LOG`. `/inkpen loops` shows the counters. |
| **Reads that show nothing new** | A read counts when at least 80% of the lines it prints were already shown in the session. At 15 Inkpen warns, and the model sees the warning after the text it read; from 25 it blocks the next reads. The count starts again when a project file really changes (Inkpen looks at the file, not at the command), when a command runs something (tests, node), after a compaction and at a new message from the user. Reads with new lines and writes in the temporary folder neither count nor reset. The limits come from a replay of 65 recorded sessions of 8-21/12: the three read cycles are warned at calls 28-34 and blocked at 44-46 (they had gone on for 194-384 calls), and none of the 59 delivered sessions is blocked; one is warned, and it was stalled. Only three cycles have been seen, all on the same file and with the same model, and the limits were chosen on these same sessions. `INKPEN_STALE_WARN` / `INKPEN_STALE_BLOCK` change them, 0 turns each off. |
| **Unreadable tool calls** | From the next Inkwell release (fullo/inkwell#37), a tool call whose JSON Inkwell cannot read ends the request with an error that carries the raw text. pi leaves error messages out of the model's context, and retries them only when the error text happens to match its network-error words (in the second Anne Pro 2 test run, 13 of 14 such errors were retried only because the raw text held `"timeout"`). Either way the model never sees its mistake. Inkpen ends that message normally and adds a short note before the next turn: what was wrong, the raw text (first 1000 and last 500 characters) and the expected shape, `{"name": ..., "arguments": {...}}`. After 3 unreadable calls in a row the error is left to pi. |
| **Projects (Inkwell sessions)** | With Inkwell 0.8, every request carries the header `X-Inkwell-Session` with a name taken from the project folder (its last part plus 6 hex digits of the whole path), with no step for the user. Inkwell keeps one project in VRAM, saves it on disk when another project takes the GPU and keeps on disk the projects used last, so going back to a project rereads it from disk instead of from scratch. While Inkwell saves a project or waits for another request, the footer says so with the seconds waited; when pi closes, Inkpen asks Inkwell to save the project. `INKWELL_SESSION` sets the name by hand, `INKWELL_SESSION=off` sends no header. Older Inkwell versions ignore the header. |
| **Meter** | Footer: mode, context used, cache hits of the last request, generation speed at this context, cost of a full re-read. `/inkpen` shows the details. Warns before changes that make Inkwell read everything again (thinking level, mode). |

## `/btw` and `delegate`: when to use them

Both keep the main conversation small, in opposite ways. `/btw` *sees* the whole conversation and adds nothing to it;
`delegate` sees *none* of it, reads a lot, and adds only a short report.

### `/btw`

You are revising chapter 6 of *KPI the Right Way* in a session that is already at 120K tokens, and you no longer
remember whether the 3-5-10 rule was settled before or after the North Star discussion.
`/btw where did we settle the 3-5-10 rule, and why?` answers in a few seconds, because Inkwell reuses the whole
cached conversation and reads only the question. Asked as a normal message, the question and its answer would stay
in the context for the rest of the session and end up in every summary.

Halfway through a long rewrite you want to check the state of things without steering the model:
`/btw how many Karma Inc. examples have we used so far, and in which chapters?` The model keeps working on its task
afterwards exactly as before.

Use it for questions about what is *already* in the conversation: orientation, reminders, quick checks. It calls no
tools, so it cannot read new material. Inkwell serves one request at a time, so a `/btw` asked while the model is
generating waits for the end of the turn.

### `delegate`

For chapter 12 the model needs the key points of the two workshop recordings in `fonti/` (two transcripts, tens of
thousands of tokens). Read in the main session, they would slow down every following token and stay there until the
next compaction. With `delegate("Read fonti/*.vtt and list the 10 points the participants found hardest, with
file:line")` a separate session reads them and returns a page of findings; the main session reads only that page and
the lines it decides to quote.

After a round of fixes logged in `stato-libro.md`, you want to know whether the glossary still matches the chapters.
`delegate("Compare appendice-a-glossario-completo.md with chapters 1-12: list every term defined differently, with
file:line for both")` goes through all the chapters; the main session gets the list of mismatches and makes the edits
itself.

Use it when a task means reading a lot *once* and only the conclusions matter. Do not use it for small lookups
(`corpus_search` is cheaper) or for edits (the delegated session is read-only). It has a cost on Inkwell: the
delegated session replaces the main conversation in the GPU cache, and the next main turn reloads it from the disk
cache (about a second when a checkpoint exists, a full re-read otherwise). Inkwell 0.4 keeps up to four states in
memory, so a short delegated task usually leaves the main one in place; a long one can still push it out.

## Install

Requires pi 0.85 or later (package `@earendil-works/pi-coding-agent`); tested with 0.85.0 and 1.7.0.

```bash
pi install git:github.com/fullo/inkpen
pi --model inkwell/inkling-2-mini-precise --thinking low
```

or, from a local copy: `pi install /path/to/inkpen` (then `npm install` in that folder).
Remove the `inkwell` entry from `~/.pi/agent/models.json` if you added one: Inkpen registers the provider itself.
pi 1.x ignores a project's `.pi/settings.json` until you trust the project: put compaction settings in
`~/.pi/agent/settings.json`. Inkpen turns off pi's cache warming for Inkwell (its cache does not expire, and the
warming requests would only keep the GPU busy).

| variable | default | |
|---|---|---|
| `INKWELL_URL` | `http://127.0.0.1:8085` | Inkwell server |
| `INKWELL_API_KEY` | none | the key of an Inkwell that listens on the network (`inkwell serve --host 0.0.0.0 --api-key KEY`, Inkwell 0.8); sent as `Authorization: Bearer` with every request. Not needed for an Inkwell on the same machine |
| `INKWELL_SESSION` | from the project folder | name of the Inkwell session (1-64 letters, digits, `.`, `_`, `-`); `off` sends no header |
| `INKPEN_MIN_DECODE` | `25` | generation speed to defend, tokens/s (`0`: compact only near the context window) |
| `INKPEN_HEAD_SHARE` | `0.25` | share of the context window the verbatim opening may take |
| `INKPEN_COMPACT_AT` | `0.8` | where a session starts compacting, as a share of Inkwell's context (`1`: pi's own point, `window - reserveTokens`) |
| `INKPEN_MIN_ROOM` | `32768` | tokens of room wanted between the context after a compaction and the next compaction; a default, not yet tuned on measures |
| `INKPEN_RECENT_MIN` | `8192` | recent messages a compaction always keeps, in real tokens, even when the room is short |
| `INKPEN_LOOP_WATCH` | on | `off` turns the loop watch and the two watches on reads off |
| `INKPEN_STALE_WARN` / `INKPEN_STALE_BLOCK` | `15` / `25` | reads that show nothing new before the warning / before the block (0 = off) |
| `INKPEN_LOOP_WORDS`, `INKPEN_LOOP_REPEATS` | `12`, `5` | a phrase of this many words, seen this many times, is a repetition |
| `INKPEN_LOOP_LOG` | none | JSONL file with one line per warning, stop, blocked call and answer cut at `max_tokens` |
| `INKPEN_UNREADABLE_LIMIT` | `3` | unreadable tool calls in a row that get a note; `0` leaves them to pi |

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

## Sandbox per project (allowed folders and bash timeout)

pi has no sandbox of its own. Its security page says: "The working folder controls resource discovery and the
default location for tools, but it does not prevent commands from accessing other paths available to the Pi
process" (pi `docs/security.md`), and its bash tool has "no default timeout". On 9/12 a pi session searched the
whole disk with `find /` for 49 minutes while it was supposed to work in one project folder.

Inkpen can limit pi's tools to the folders a project allows. Put this file in the project, as the user:

```json
// .pi/inkpen-sandbox.json
{ "allow": [".", "C:/Users/me/AppData/Local/Temp"], "bashTimeout": 120, "bashTimeoutMax": 600 }
```

or set `INKPEN_SANDBOX_ALLOW=".;C:/Users/me/AppData/Local/Temp"` (and `INKPEN_BASH_TIMEOUT`,
`INKPEN_BASH_TIMEOUT_MAX`). `INKPEN_SANDBOX=off` turns it off. With neither, nothing changes.

- `read`, `write`, `edit`, `ls`, `grep`, `find`: a path outside the allowed folders is blocked, and the model is
  told why. Paths can be written as `C:\x`, `C:/x`, Git Bash `/c/x`, `~` or `$HOME`.
- `bash`: a command that names a path outside the allowed folders (absolute, `~`, `$HOME`, or with `..`) is
  blocked. A command without a timeout gets `bashTimeout` seconds; a longer one is cut to `bashTimeoutMax`.
- The model cannot change `.pi/inkpen-sandbox.json`.

It is a guard rail for an agent that is trying to do its job, not a security boundary: a script, a variable or a
program started by bash can still reach other files. For a real boundary run pi in a container or a VM (pi
`docs/containerization.md`). Tested with real pi 1.7 and a mock model: `npm run e2e:sandbox`.

## Working under a master

Inkpen can run pi as a helper of a master agent (for example Claude Code) that asks the owner the open questions,
writes a brief and checks the result criterion by criterion. The protocol and what two trials showed are in
[docs/verification-loop.md](docs/verification-loop.md); the quality tests used to measure it are in [quality/](quality/README.md).

## Limits

- With Inkwell 0.4 or later, Inkpen marks the end of the opening with `cache_control`, so Inkwell keeps a
  restorable state there and the prompt after a compaction is read from the opening on; `/btw`, the in-place
  summary and `delegate` no longer evict the main conversation (`side_branches`). `/inkpen` shows whether
  Inkwell confirmed the checkpoint.
- With older Inkwell versions there are no marks: the opening stays cached after a compaction only if Inkwell
  happens to have a checkpoint at that point, and the main turn after a `/btw` or a summary reads the whole
  prompt again (measured: about 25 s at 5-6K tokens).
- The in-place summary works on Inkwell (and on any OpenAI-compatible server). With other providers Inkpen uses
  pi's summary, still keeping the opening and the rules.
- The speed budget needs at least two measured context lengths in the profile for the mode in use.
- The compaction point moves by telling pi a context window smaller than the real one (pi compacts beyond
  `contextWindow - reserveTokens`), so pi's own footer shows that smaller window; Inkpen's status line and
  `/inkpen` show Inkwell's real context and the compaction point. The point never moves down within a session.
- `/btw` needs at least one answer from Inkwell in the current pi process (it reuses that exact request).
- `delegate` runs one task at a time and its session is read-only.
- Tool names and messages are in English, like pi's.

## Development

```bash
npm install
npm test          # unit tests
npm run e2e       # real pi in RPC mode against a mock Inkwell (test/mock-inkwell.mjs)
npm run e2e:loop  # the same, with a mock Inkwell whose thinking loops: warning, stop, request for the answer
npm run e2e:unreadable  # the same, with a mock Inkwell that cannot read the first tool call: one note, no blind retry
npm run typecheck
```

## License

MIT
