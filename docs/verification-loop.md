# Verification loop: a master guides pi on Inkwell

How a master agent (for example Claude Code) gets work done by pi with Inkpen on Inkwell, and checks it, so that the
result is close to what the owner wants. Inkwell is not involved: the loop lives in the master's instructions and in
pi's supervisor link. Status: protocol written on 12/12/2026 from the trials below; not yet implemented as a tool.

## Why

A short request leaves choices open. An agent that does not ask fills them with its own guesses, and a check written
by the same agent only confirms those guesses. In the trials, the loop did not make the code more correct on rules
fixed by standards; it made the result follow the owner's choices, at a small cost.

## The loop

```
request A + sources ──► pilot questions to the owner ──► brief A' ──► pi builds C
                                                                        │
       owner ◄── new choice with a real difference ◄── check of C ◄─────┘
                                                          │
                                       correction A'' ◄───┤ criterion not met (max 2 rounds per part)
                                                          │
                                       delivery ◄─────────┘ all criteria met, or round limit reached
```

### 1. Pilot questions (A → A')

The master reads the request and the sources, and asks the owner before any work starts.

- A question exists only if two plausible readings lead to different results, or a needed fact is missing and not in
  the sources. If a source or a standard settles it, the master writes the decision and cites the passage.
- 0 to 5 questions, the one that changes the result most first.
- Two questions are always checked, because both trials missed them: **what already exists and must stay**, and
  **what documentation the result needs** (README, `--help`, messages).
- Each question has: the knot (quoted), the readings, **what each reading changes for whoever uses the result**
  (what it adds, what it removes), and the master's choice if the owner does not answer.

### 2. Brief (A')

A file in the task folder with: the task in plain words; the decisions, each with who took it (owner, source, master);
numbered acceptance criteria, each with its type (executable test, quote checked by a script, support, judgement).
Each rule of behaviour gets at least one test case with its expected result. Features that already exist are criteria
too. The brief is both pi's prompt and the measure of the check. Large tasks are split into parts of 1-3 files.

### 3. Check (C → A'')

After each delivery: first the executable checks, then each support or judgement criterion on its own, reading only
that item and the part of C it concerns. What fails becomes a short correction: criterion number, what is seen, the
action, the command pi can use to check itself. At most 2 rounds per part; then the master delivers with the list of
criteria that do not hold.

### 4. Interrupting the owner during the work

A choice the brief does not cover goes to the owner only if all of these hold:

- the master can state, for each option, what changes in concrete terms for whoever uses the result;
- the options lead to different results;
- the choice is hard to change later (data format, interface, version numbering), is visible in the result, or
  contradicts something that already exists.

Otherwise the master decides, and lists the choice in the delivery so the owner can change it. A question that does
not say what each option brings cannot be answered: in the second trial the owner could not judge 8 choices listed
without their consequences.

### 5. Interface check

Rule 4 alone is not enough: in the third trial the master asked once and decided alone on the exit code and on the
`v` prefix, which change the interface and the format. So the master does this check twice: when it writes the brief,
and again before the delivery, on the code it is about to deliver.

1. List every choice of these kinds, covered or not: exit codes, and when a case is an error or an empty result;
   what is printed or written (fields, order, prefixes, names, text that other programs may read); how versions,
   identifiers or files are numbered and named; options and arguments.
2. For each choice, write who settled it: a source (with the passage), the owner, or nobody. A source settles a
   choice only if the passage says what to do in that case: in trial 4 the SemVer FAQ says that `v1.2.3` is not a
   semantic version, but not whether the tool prints the `v`, so that choice was nobody's.
3. A choice that nobody settled is hard to change later by definition, so it meets condition c of rule 4: ask the
   owner, all such choices in one message, each with what every option changes for whoever uses the result.
4. Before the delivery, read the code for choices of these kinds that are missing from the list, and treat them the
   same way.

## What the trials showed

One run per variant: these are checks that the method works, not statistical measures.

| Trial | Task | R: reference (no questions, no item-by-item check) | F: this loop |
| --- | --- | --- | --- |
| 1, 12/12 | Anne Pro 2 configurator, show and edit the original key functions (private repository) | 29 min; 10/15 objective items of a hidden list; 5 defects found by a blind reviewer | 49 min; 11/15; 5 defects; the only one showing inherited functions, but it lost a panel the brief did not ask for |
| 2, 12/12, Inkwell 0.7.4 | [relnote](../quality/README.md) | 11 min; 17/17 objective tests, 3/12 open points; 7 defects | 13 min; 17/17, 11/12; 4 defects; 36 tests against 21 |
| 3, 13/12, Inkwell 0.7.4 | relnote, F2: no pilot questions, only rule 4 | (same R as trial 2) | 29 min; 17/17, 7/12; 1 interruption (on P2 and P3); the 5 failed points are choices the master took alone (exit code when nothing is to be released, order in a group, `v` prefix) |
| 4, 13/12, Inkwell 0.7.4 | relnote, F3: rule 4 + interface check | (same R) | 33 min; 17/17, 11/12; 2 messages to the owner (8 questions on the brief, 4 more found in the code before delivery); failed only P10 (`v` prefix), wrongly taken as settled by a source; 31 tests |

Lessons:

1. On rules fixed by standards, R and F were equal. The gain is on the points the request leaves open.
2. The brief is a ceiling: what nobody asks for is not built (trial 1: the description panel; trial 2: no README or
   `--help` in either variant).
3. The owner's answers changed between the morning and the evening on 3 points of relnote: preferences often form
   only when the question comes up in the work. An answer key written in advance is a fragile measure.
4. The master took 8 open choices on its own in trial 2; one went against what the hidden tests expected (order
   inside a group). Hence rule 4.
5. With rule 4 and no pilot questions (trial 3), the master asked once and lost 4 open points compared with F, on
   choices about the interface and the format. Hence the interface check (section 5).
6. With the interface check (trial 4) the score came back to F's level, 11/12, with questions asked during the
   work instead of before it. It took 33 minutes against 13: the questions themselves cost little, the extra time
   was pi's (149 turns against 42). A choice marked as settled by a source must quote a passage that decides it.

Sources: `quality/relnote/` in this repository (task, hidden tests, expected answers), scores from
`node quality/score.mjs`; trial reports on the owner's machine (`F:\claude\ap2-prova19\`, `F:\claude\relnote\`).
