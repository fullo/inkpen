import assert from "node:assert/strict";
import { test } from "node:test";
import { isReadOnly, NoProgressWatch } from "../src/progress.ts";

test("isReadOnly: reads and changes", () => {
	assert.equal(isReadOnly("read", { path: "a" }), true);
	assert.equal(isReadOnly("bash", { command: "sed -n '120,160p' src/ui.mjs" }), true);
	assert.equal(isReadOnly("bash", { command: 'grep -n "" src/ui.mjs | sed -n 100,140p' }), true);
	assert.equal(isReadOnly("bash", { command: "git diff src/ui.mjs 2>&1 | head -50" }), true);
	assert.equal(isReadOnly("edit", { path: "a" }), false);
	assert.equal(isReadOnly("bash", { command: "npm test 2>&1 | tail -20" }), false, "running tests is progress");
	assert.equal(isReadOnly("bash", { command: "sed -i 's/a/b/' x" }), false);
	assert.equal(isReadOnly("bash", { command: "cat > x <<'EOF'\na\nEOF" }), false);
	assert.equal(isReadOnly("bash", { command: "node scripts/export.mjs a b" }), false);
});

test("the 9/12 pattern: warn at 30 reads, block from 45, reset on a change", () => {
	const w = new NoProgressWatch(30, 45);
	const v: string[] = [];
	for (let i = 0; i < 50; i++) v.push(w.push("bash", { command: `sed -n '${100 + (i % 7)},${140 + (i % 5)}p' src/ui.mjs` }));
	assert.equal(v.indexOf("warn"), 29);
	assert.equal(v.indexOf("block"), 44);
	assert.equal(v.filter((x) => x === "warn").length, 1);
	assert.equal(w.push("edit", { path: "src/ui.mjs" }), "none");
	assert.equal(w.reads, 0);
	assert.equal(w.push("read", { path: "src/ui.mjs" }), "none");
});

test("normal work: a few reads between edits never warns", () => {
	const w = new NoProgressWatch(30, 45);
	for (let k = 0; k < 20; k++) {
		for (let i = 0; i < 8; i++) assert.equal(w.push("read", { path: `f${i}` }), "none");
		assert.equal(w.push("bash", { command: "npm test" }), "none");
	}
	assert.equal(w.warnings, 0);
});
