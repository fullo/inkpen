# Quality tests for agents guided by a master

These tasks measure how good the result is when a local agent (pi with Inkpen on Inkwell) builds something from a
short request, and how much a verification loop run by a master agent (for example Claude Code) improves it.
They measure quality, not speed. No GPU is needed to score a result; only to produce one.

Each task has:

- `A.md`: the request, word for word as the agent receives it. It is short and leaves some points open on purpose.
- `hidden/`: what the agent must never see.
  - `*.hidden.test.mjs`: acceptance tests run against the agent's result. `O` tests follow from the request and the
    standards it names; `P` tests check the points the request leaves open.
  - `answers.md`: the owner's answer to each open point, fixed before any run.
  - `judge.md`: items a reviewer judges without knowing which variant made which folder.
- `score.mjs` (shared): runs the hidden tests on a result and prints the score.

## Tasks

| Task | What the agent builds | Objective tests | Open points |
| --- | --- | --- | --- |
| [relnote](relnote/A.md) | A CLI that proposes the next version and writes the release notes from Conventional Commits | 17 | 12 |

## Variants to compare

| Variant | What the master does |
| --- | --- |
| R (reference) | Splits the request into pieces of 1-3 files, writes the tests, follows pi, delivers when the tests pass. Asks the owner nothing. |
| F (verification loop) | Before starting, asks the owner at most 5 pilot questions on the points the request leaves open, then writes a brief with numbered criteria. After each delivery, checks the criteria one by one and sends pi a precise correction, at most 2 rounds. A choice the brief does not cover goes back to the owner. |
| F-ask / F-check | Only the questions, or only the check: they show which half of F gives the gain. |

The owner answers the pilot questions as he would in real work, without looking at `answers.md`.

## How to run one variant

1. Make an empty working folder outside this repository and copy only `A.md` into it. Never copy `hidden/`, and do
   not let the agent read this repository: with the Inkpen sandbox, allow only the working folder.
2. Run the variant (master + pi). Record the measures below.
3. Score it: `node quality/score.mjs relnote <working folder>`. The result is
   `objective passed/total, open points passed/total` and the failed tests (`--json` for a file).
4. When all variants of a round are done, give the folders neutral names and have the reviewer judge `judge.md`.

Measures to record for each run: start and end time; pilot questions and answers; pi turns and tool calls; master
corrections; master tokens (from the session usage); tests written by the agent; the score; the reviewer's answers.

## Limits

- One run per variant is a check that the method works, not a statistical measure. To compare variants, repeat each
  one at least 3 times and report every run.
- This repository is public, so the hidden tests are public too. They stay hidden only if the agent under test
  cannot read this repository or the web while it works. A model trained after the publication may have seen them.
- The tests check behaviour through the interface written in `A.md`. A result that changes the interface fails
  them all: that is a failure of the result, not of the test.
- The hidden tests were checked against a reference solution that is not published (so it cannot leak) and against
  versions with deliberate mistakes, which failed exactly the expected tests (alphabetical tag order: O6; `v` prefix dropped: P10).
