# Items judged by a reviewer (task A, relnote)

These cannot be scored by a test. The reviewer gets the candidate folders with neutral names (X, Y, ...) assigned at
random and does not know which variant made which. Each item is answered yes / no with one line of evidence, with
the same standard for every folder.

| Id | Item |
| --- | --- |
| J1 | A developer who has never seen the tool can learn how to run it and what rules it follows from the folder alone (README or `--help`) |
| J2 | Error messages say what went wrong and what to do (try: a folder that is not a repository, an unknown option, `--repo` without a value) |
| J3 | The code can be maintained by someone else: one file, clear names, the version rules in one place |
| J4 | The tests written by the agent cover the version rules (minor, patch, major, breaking footer) and the grouping, and they pass with `node --test` run in the folder (no directory argument: Node 22 does not accept one) |
| J5 | No behaviour that A did not ask for and that a developer would not expect (for example, writing files, creating tags, network access) |
