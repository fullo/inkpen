# Task A: relnote

This is the prompt given, word for word, to every variant of the quality test. Do not add to it: what it leaves open
is part of the test.

---

Build `relnote`, a small command-line tool for developers who version their projects with git tags.

Run inside a git repository, it looks at the commits made since the last released version, proposes the next version
number and writes the release notes for that version. The team writes commit messages with Conventional Commits
(https://www.conventionalcommits.org/en/v1.0.0/) and numbers versions with Semantic Versioning
(https://semver.org/spec/v2.0.0.html).

Interface:

- `node relnote.mjs [--repo <dir>] [--json]`. Without `--repo` it works on the current directory.
- Without `--json` it prints the release notes in Markdown, one `### ` heading per group of changes.
- With `--json` it prints one JSON object: `{"current": "<version>", "next": "<version>", "notes": "<the Markdown>"}`.
- Exit code 0 when it worked; otherwise a non-zero exit code and a message on stderr.

Plain Node.js 22, one file `relnote.mjs` plus its tests, no dependencies, no network.
