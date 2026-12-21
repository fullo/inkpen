import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { classify, type CallKind } from "../src/progress.ts";
import { RepoFiles, StaleReads, lineKey } from "../src/stale.ts";

interface Call { tool: string; command: string; lines?: string; kind: string; count: number; verdict: string }
// Real sequences of 9-21/12, with the text of the lines replaced by numbers (same number = same line).
const cases = JSON.parse(readFileSync(new URL("./data/reread-cases.json", import.meta.url), "utf8")) as { title: string; run: string; calls: Call[] }[];
const KIND: Record<string, CallKind> = { read: "read", "no-op": "idle", change: "change", run: "run" };
const output = (ids = "") => ids.split(",").filter(Boolean).flatMap((r) => {
	const [a, b = a] = r.split("-").map(Number);
	return Array.from({ length: b - a + 1 }, (_, i) => `line-${a + i}`);
}).join("\n");

for (const c of cases) test(`recorded sequence: ${c.run} (${c.title})`, () => {
	const w = new StaleReads(15, 25);
	c.calls.forEach((k, i) => {
		const kind = KIND[k.kind];
		if (k.tool === "bash" && !k.command.endsWith("…")) assert.equal(classify("bash", { command: k.command }, "/home/me/proj"), kind, k.command);
		const before = w.count;
		const v = w.result(kind, output(k.lines), kind === "change");
		assert.equal(w.count > before ? w.count : 0, k.count, `call ${i + 1}: ${k.command}`);
		// the simulation says "block" on the read that reaches the limit; here that read is only counted and the next is blocked
		assert.equal(v, k.verdict === "warn" ? "warn" : "none", `call ${i + 1}: ${k.command}`);
		assert.equal(w.blocks("read"), w.count >= 25);
	});
});

test("the block is on the next read, and only on reads", () => {
	const w = new StaleReads(2, 3);
	w.result("read", "alpha\nbeta", false);
	const v = [1, 2, 3].map(() => w.result("read", "alpha\nbeta", false));
	assert.deepEqual(v, ["none", "warn", "none"]);
	assert.equal(w.blocks("read"), true);
	for (const k of ["idle", "change", "run"] as const) assert.equal(w.blocks(k), false);
	w.result("idle", "", false);
	assert.equal(w.blocks("read"), true, "an empty write does not free the reads");
	w.result("change", "", false);
	assert.equal(w.blocks("read"), true, "a write that changed no file does not free the reads");
	w.result("change", "", true);
	assert.equal(w.blocks("read"), false);
});

test("new lines do not count and do not reset; 80% is the limit; a run and a compaction reset", () => {
	const w = new StaleReads(15, 25);
	w.result("read", "aaa\nbbb\nccc\nddd", false);
	w.result("read", "aaa\nbbb\nccc\nddd\nnew1", false); // 4 of 5
	assert.equal(w.count, 1);
	w.result("read", "aaa\nbbb\nccc\nnew2", false); // 3 of 4
	assert.equal(w.count, 1);
	w.result("read", "", false);
	assert.equal(w.count, 1);
	w.result("run", "aaa", false);
	assert.equal(w.count, 0);
	w.result("read", "aaa", false);
	assert.equal(w.count, 1);
	w.forget();
	assert.equal(w.count, 0);
	w.result("read", "aaa", false);
	assert.equal(w.count, 0, "after a compaction the lines are new again");
});

test("0 turns the warning and the block off", () => {
	const w = new StaleReads(0, 0);
	const v = new Set(Array.from({ length: 60 }, () => w.result("read", "aaa", false)));
	assert.deepEqual([...v], ["none"]);
	assert.equal(w.blocks("read"), false);
});

test("lineKey: line numbers and the marks of cat -A", () => {
	assert.equal(lineKey("  12\tconst a = 1;"), "const a = 1;");
	assert.equal(lineKey("12:\tconst a = 1;"), "const a = 1;");
	assert.equal(lineKey("^Iconst a = 1;$"), "const a = 1;");
});

test("RepoFiles: looks at the files, not at the command", () => {
	const dir = mkdtempSync(join(tmpdir(), "inkpen-stale-"));
	try {
		mkdirSync(join(dir, "src"));
		writeFileSync(join(dir, "src/a.mjs"), "one\n");
		const f = new RepoFiles();
		f.track("bash", { command: "sed -n 1,5p src/a.mjs" }, dir);
		assert.equal(f.changed(), false);
		f.track("bash", { command: "cat >> src/a.mjs <<'EOF'\nEOF" }, dir);
		assert.equal(f.changed(), false, "an empty append");
		utimesSync(join(dir, "src/a.mjs"), new Date(1e12), new Date(1e12));
		assert.equal(f.changed(), false, "a new date on the same text");
		writeFileSync(join(dir, "src/a.mjs"), "two\n");
		assert.equal(f.changed(), true, "same size, other text");
		assert.equal(f.changed(), false);
		f.track("write", { path: "src/b.mjs" }, dir);
		writeFileSync(join(dir, "src/b.mjs"), "new\n");
		assert.equal(f.changed(), true, "a new file");
		f.track("bash", { command: "cd src && cat > c.mjs <<'EOF'\nx\nEOF" }, dir);
		writeFileSync(join(dir, "src/c.mjs"), "x\n");
		assert.equal(f.changed(), true, "a path after cd");
		rmSync(join(dir, "src/b.mjs"));
		assert.equal(f.changed(), true, "a deleted file");
		f.track("bash", { command: "cat > ../outside.txt" }, join(dir, "src"));
		writeFileSync(join(dir, "outside.txt"), "x");
		assert.equal(f.changed(), false, "a file outside the project");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
