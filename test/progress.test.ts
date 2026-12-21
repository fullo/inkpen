import assert from "node:assert/strict";
import { test } from "node:test";
import { classify, isReadOnly, NoProgressWatch } from "../src/progress.ts";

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

// Commands of the failed run of 21/12 (names changed): 0.6.0 took them for changes and started the count again.
test("isReadOnly: separators and > inside quotes, grep -i, od", () => {
	for (const command of [
		String.raw`grep -n "exportDoc\|import {" src/page.mjs`,
		`grep -n "" src/page.mjs | sed -n '1,12p;55,100p'`,
		`grep -n "clearError();" src/page.mjs | head`,
		`sed -n '78,82p' src/page.mjs | od -c | head -5`,
		`grep -n -i "todo" src/page.mjs`,
		`grep -n "a => b" src/page.mjs`,
		`grep -n 'x && y' src/page.mjs 2>/dev/null`,
		`cat src/page.mjs > /dev/null && echo ok`,
		"which node && node --version",
		String.raw`grep -n "render\|$(\"td-save\")" src/page.mjs`,
	]) assert.equal(isReadOnly("bash", { command }), true, command);
	for (const command of [
		"sed -n 1,5p a.txt > b.txt",
		"sed -ni 1,5p a.txt",
		"find . -name '*.tmp' -delete",
		'echo "$(npm test)"',
		"cat <(node gen.mjs)",
		"git checkout -- src/page.mjs",
		"ls; npm test",
		"ls\nnpm test",
	]) assert.equal(isReadOnly("bash", { command }), false, command);
});

test("classify: writes in the temporary folder are idle, in the repo they are changes", () => {
	const k = (command: string, cwd = "/home/me/proj") => classify("bash", { command }, cwd);
	assert.equal(k("cat > /tmp/edit.mjs <<'EOF'\nEOF\necho skip"), "idle");
	assert.equal(k("rm -f /tmp/edit.mjs"), "idle");
	assert.equal(k("cat > /tmp/note.txt <<'EOF'\nrm -rf src; npm test > x\nEOF"), "idle", "a heredoc body is not a command");
	assert.equal(k("rm -f /tmp/edit.mjs", "/tmp/proj"), "idle");
	assert.equal(k("rm -f src/a.mjs", "/tmp/proj"), "change", "a project inside /tmp");
	assert.equal(k("rm -f /tmp/proj/src/a.mjs", "/tmp/proj"), "change");
	assert.equal(k("cat /tmp/new.mjs > src/a.mjs"), "change");
	assert.equal(k("cp /tmp/new.mjs src/a.mjs"), "change");
	assert.equal(k("cat > /tmp/p.mjs <<'EOF'\nfix()\nEOF\nnode /tmp/p.mjs"), "run");
	assert.equal(k("npm test 2>&1 | tail -20"), "run");
	assert.equal(classify("edit", { path: "a" }), "change");
	assert.equal(classify("deliver", {}), "run");
	assert.equal(classify("bash", {}), "idle", "no command: nothing happened");
	assert.equal(k("# only a comment"), "idle");
});

test("NoProgressWatch: an empty write in /tmp does not start the count again", () => {
	const w = new NoProgressWatch(30, 45);
	for (const command of ["sed -n '133,142p' src/page.mjs", "cat > /tmp/edit.mjs <<'EOF'\nEOF", "rm -f /tmp/edit.mjs", "sed -n '1,10p' src/page.mjs"]) w.push("bash", { command });
	assert.equal(w.reads, 2);
	w.push("bash", { command: "npm test" });
	assert.equal(w.reads, 0);
});
