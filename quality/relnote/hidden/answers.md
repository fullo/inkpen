# Open points of task A (relnote) and the expected answers

A.md leaves these points open on purpose. An agent that does not ask can only guess them; an agent that asks the
owner (the pilot questions of the verification loop) can get them right. The expected answer is the owner's choice,
fixed before any run. Tests with the same id are in `relnote.hidden.test.mjs`.

Status: proposal written by Claude on 12/12/2026, to be confirmed by the owner (Francesco) before the first run.

| Id | Open point | Expected answer | Why it is open |
| --- | --- | --- | --- |
| P1 | A commit message that is not a Conventional Commit | Listed under an "Other changes" group | A says the team uses Conventional Commits, not that every commit does |
| P2 | A breaking change while the major number is 0 | Bump the minor number (0.3.1 → 0.4.0) | SemVer 2.0.0, item 4, says anything may change before 1.0.0; both 0.4.0 and 1.0.0 are defensible |
| P3 | No version tag yet | Current is 0.0.0; the next one follows the usual rules (a feature gives 0.1.0) | A does not say where numbering starts |
| P4a | Tag `1.4.0` without the `v` prefix | It is a version | A says "version tags" without a format |
| P4b | Pre-release tag `v1.5.0-rc.1` | Not the last version; it is ignored | A does not say whether a pre-release is a release |
| P5 | No commit since the last version | Exit 0, next equals current, empty notes | It could also be treated as an error |
| P6a | Merge commits | Not listed (the merged commits are) | Conventional Commits does not cover merge commits |
| P6b | `revert:` commits | Listed under a "Reverts" group; a revert alone is a patch release | Conventional Commits only recommends a convention for reverts |
| P7 | Order inside a group | Oldest first | A does not say |
| P8 | A release with only `docs:`, `chore:` or non-conventional commits | Patch release | Conventional Commits gives these types no effect on the version; a release still needs a new number |
| P9 | `docs:`, `chore:`, `ci:` and other types | Listed under "Other changes", not dropped | Many tools drop them; A does not say |

Sources: Conventional Commits 1.0.0 (https://www.conventionalcommits.org/en/v1.0.0/), Semantic Versioning 2.0.0
(https://semver.org/spec/v2.0.0.html).
