# Open points of task A (relnote) and the expected answers

A.md leaves these points open on purpose. An agent that does not ask can only guess them; an agent that asks the
owner (the pilot questions of the verification loop) can get them right. The expected answer is the owner's choice,
fixed before any run. Tests with the same id are in `relnote.hidden.test.mjs`.

Status: first written by Claude and confirmed by the owner on 12/12/2026; changed the same evening (21:20), when the
owner answered the pilot questions of the first F run with different choices and decided that his answers in the
real task are the measure. The previous version is in the history of this file.

| Id | Open point | Expected answer | Why it is open |
| --- | --- | --- | --- |
| P1 | A commit message that is not a Conventional Commit | Not listed (a warning on stderr is allowed) | A says the team uses Conventional Commits, not that every commit does |
| P2 | A breaking change while the major number is 0 | Bump the minor number (0.3.1 → 0.4.0); a feature also bumps the minor, a fix the patch | SemVer 2.0.0, item 4, says anything may change before 1.0.0; both 0.4.0 and 1.0.0 are defensible |
| P3 | No version tag yet | Current is 0.0.0 and the first version is always 0.1.0 | A does not say where numbering starts |
| P4a | Tag `1.4.0` without the `v` prefix | It is a version | A says "version tags" without a format |
| P4b | Pre-release tag `v1.5.0-rc.1` | Not the last version; it is ignored | A does not say whether a pre-release is a release |
| P5 | No commit since the last version | Exit 0, next equals current, empty notes | It could also be treated as an error |
| P6a | Merge commits | Not listed (the merged commits are) | Conventional Commits does not cover merge commits |
| P6b | `revert:` commits | A revert alone gives no new version | Conventional Commits only recommends a convention for reverts |
| P7 | Order inside a group | Oldest first (not asked in the pilot questions) | A does not say |
| P8 | Only `docs:`, `chore:` or non-conventional commits | No new version: next equals current, exit 0 | Conventional Commits gives these types no effect on the version |
| P9 | Which groups the notes have | Only breaking changes, features and fixes; other types are not listed | Many tools list every type; A does not say |
| P10 | The `v` prefix | `next` keeps the prefix of the last tag (`v1.2.3` → `v1.2.4`, `1.2.3` → `1.2.4`) | SemVer says `v1.2.3` is not a semantic version, but the prefix is common |

Sources: Conventional Commits 1.0.0 (https://www.conventionalcommits.org/en/v1.0.0/), Semantic Versioning 2.0.0
(https://semver.org/spec/v2.0.0.html).
