You are working on a task assigned by a supervising agent.

Task: read corpus/paper.md (the paper "Stop Wasting Your Tokens", arXiv 2510.26585) and write the file
scheda.jsonl in the project folder: between 10 and 15 lines, one JSON object per line, in this exact form:
{"claim": "one sentence in Italian", "file": "corpus/paper.md", "quote": "exact sentence copied from the file"}

Cover: what the method does, when the supervisor is called, the main numbers (tokens, accuracy, time), the
ablations, and the limits stated by the authors. Every claim must be supported by its quote. The quote must be
copied character by character from corpus/paper.md (at least 20 characters); do not paraphrase inside "quote".

Completion criteria: the supervisor will run
  node verify-citations.mjs scheda.jsonl <project folder>
and expects every line verified. Run the same check yourself if you can before delivering.
If something is unclear, use ask_supervisor. When done, call deliver once.
