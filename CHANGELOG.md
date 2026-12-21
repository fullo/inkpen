# Changelog

The notes of 0.6.0 and earlier are in the [GitHub releases](https://github.com/fullo/inkpen/releases).

## v0.7.0 (2026-12-22)

- **Reads that show nothing new (#18):** a read counts when at least 80% of the lines it prints were already shown in
  the session. At 15 Inkpen warns, and the model sees the warning after the text it read; from 25 it blocks the next
  reads. The count starts again when a project file really changes, when a command runs something, after a compaction
  and at a new message from the user. `INKPEN_STALE_WARN` / `INKPEN_STALE_BLOCK` change the limits, 0 turns each off.
  In a replay of 65 recorded sessions the three read cycles are blocked at calls 44-46 (they had gone on for 194-384
  calls), and none of the 59 delivered sessions is blocked.
- **Fix, reads taken for changes (#18):** `isReadOnly` split bash commands inside quotes (`grep "a\|b"`,
  `sed -n '1,12p;55,100p'`) and took `grep -i`, `od` and empty writes in `/tmp` for changes, so the count of reads in
  a row kept starting again. Commands are now read with their quotes.
- **Inkwell sessions (#17):** every request carries `X-Inkwell-Session` with a name taken from the project folder
  (Inkwell 0.8 or later), and the footer shows when Inkwell is saving a project or waiting for another request.
  `INKWELL_SESSION` sets the name, `off` sends no header.
- **API key (#16):** `INKWELL_API_KEY` is sent with every request, for an Inkwell that listens on the network.
- **Docs and tests:** generation speeds of Inkwell 0.7.4 (#12), the verification loop protocol for a master guiding pi
  (#14, #15), a quality test with hidden acceptance tests (#11, #13).
