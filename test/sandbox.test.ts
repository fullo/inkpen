import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bashPaths, checkCall, isInside, loadSandbox, normalizePath, type Sandbox } from "../src/sandbox.ts";

const WCWD = "F:\\claude\\ap2r4\\proj";
const WHOME = "C:\\Users\\fullo";
const wsb: Sandbox = { allow: [normalizePath(".", WCWD, WHOME), normalizePath("C:/Users/fullo/AppData/Local/Temp", WCWD, WHOME)], bashTimeout: 120, bashTimeoutMax: 600, source: "test" };

test("normalizePath: Windows, Git Bash, home, relative", () => {
	assert.equal(normalizePath(".", WCWD, WHOME), "f:/claude/ap2r4/proj");
	assert.equal(normalizePath("src\\a.mjs", WCWD, WHOME), "f:/claude/ap2r4/proj/src/a.mjs");
	assert.equal(normalizePath("/c/Users/fullo/x", WCWD, WHOME), "c:/users/fullo/x");
	assert.equal(normalizePath("~/.pi/agent/auth.json", WCWD, WHOME), "c:/users/fullo/.pi/agent/auth.json");
	assert.equal(normalizePath("$HOME/x", WCWD, WHOME), "c:/users/fullo/x");
	assert.equal(normalizePath("..", WCWD, WHOME), "f:/claude/ap2r4");
	assert.equal(normalizePath("/", WCWD, WHOME), "f:/");
	assert.equal(normalizePath("/tmp/x", "/home/u/p", "/home/u"), "/tmp/x");
	assert.equal(normalizePath("a/../b", "/home/u/p", "/home/u"), "/home/u/p/b");
});

test("isInside", () => {
	assert.ok(isInside("f:/claude/ap2r4/proj", ["f:/claude/ap2r4/proj"]));
	assert.ok(isInside("f:/claude/ap2r4/proj/src/x", ["f:/claude/ap2r4/proj"]));
	assert.ok(!isInside("f:/claude/ap2r4/project2", ["f:/claude/ap2r4/proj"]));
	assert.ok(!isInside("f:/claude/ap2r4", ["f:/claude/ap2r4/proj"]));
});

test("file tools: inside allowed, outside blocked", () => {
	assert.deepEqual(checkCall("read", { path: "src/keycodes.mjs" }, wsb, WCWD, WHOME), {});
	assert.deepEqual(checkCall("ls", {}, wsb, WCWD, WHOME), {});
	assert.ok(checkCall("read", { path: "C:\\Users\\fullo\\.pi\\agent\\auth.json" }, wsb, WCWD, WHOME).block);
	assert.ok(checkCall("find", { pattern: "*.h", path: "/" }, wsb, WCWD, WHOME).block);
	assert.ok(checkCall("grep", { pattern: "x", path: ".." }, wsb, WCWD, WHOME).block);
	assert.ok(checkCall("write", { path: ".pi/inkpen-sandbox.json", content: "{}" }, wsb, WCWD, WHOME).block, "config is the user's");
	assert.deepEqual(checkCall("write", { path: "C:/Users/fullo/AppData/Local/Temp/a.txt", content: "" }, wsb, WCWD, WHOME), {});
});

test("bash: the find of 9/12 is blocked, project commands pass", () => {
	assert.ok(checkCall("bash", { command: "find / -name action_tap_dance.h 2>/dev/null" }, wsb, WCWD, WHOME).block);
	assert.ok(checkCall("bash", { command: "cd .. && ls" }, wsb, WCWD, WHOME).block);
	assert.ok(checkCall("bash", { command: "cat ~/.config/gh/hosts.yml" }, wsb, WCWD, WHOME).block);
	assert.ok(checkCall("bash", { command: "type C:\\Windows\\win.ini" }, wsb, WCWD, WHOME).block);
	assert.ok(checkCall("bash", { command: "echo x > .pi/inkpen-sandbox.json" }, wsb, WCWD, WHOME).block);
	for (const command of ["npm test", "node --test test/tap-dance.test.mjs 2>&1 | tail -20", "git diff src/../src/model.mjs", "curl -s https://raw.githubusercontent.com/qmk/qmk_firmware/master/docs/features/tap_dance.md > /c/Users/fullo/AppData/Local/Temp/td.md"]) {
		const input: Record<string, unknown> = { command };
		const v = checkCall("bash", input, wsb, WCWD, WHOME);
		assert.equal(v.block, undefined, command);
	}
});

test("bash timeout: default when missing, capped when too long, kept otherwise", () => {
	const a: Record<string, unknown> = { command: "npm test" };
	assert.deepEqual(checkCall("bash", a, wsb, WCWD, WHOME), { changed: true });
	assert.equal(a.timeout, 120);
	const b: Record<string, unknown> = { command: "npm test", timeout: 5000 };
	checkCall("bash", b, wsb, WCWD, WHOME);
	assert.equal(b.timeout, 600);
	const c: Record<string, unknown> = { command: "npm test", timeout: 30 };
	assert.deepEqual(checkCall("bash", c, wsb, WCWD, WHOME), {});
	assert.equal(c.timeout, 30);
});

test("bash: Windows options with / are not paths (taskkill /PID 1234 /F), but a path after them still is", () => {
	assert.equal(checkCall("bash", { command: "taskkill /PID 1234 /F" }, wsb, WCWD, WHOME).block, undefined);
	assert.equal(checkCall("bash", { command: "netstat -ano | findstr :4173" }, wsb, WCWD, WHOME).block, undefined);
	assert.ok(checkCall("bash", { command: "taskkill /PID 1 /F && cat /c/Users/fullo/.pi/agent/auth.json" }, wsb, WCWD, WHOME).block);
	assert.ok(checkCall("bash", { command: "ls /F" }, wsb, WCWD, WHOME).block, "for other programs /F is drive F:");
});

test("bash: quoted code and patterns are not paths (false positives of 9/12)", () => {
	for (const command of [
		'grep -n "layers / special keys" src/keycodes.mjs',
		'grep -n "// special" src/keycodes.mjs',
		`node -e "const s = '// Plain keycode'; console.log(s)"`,
		`node -e "console.log('TD(LSFT_PAREN)/MO(FN1)'.split('/'))"`,
		'grep -n "/" src/model.mjs',
	]) assert.equal(checkCall("bash", { command }, wsb, WCWD, WHOME).block, undefined, command);
	const heredoc = "cat > scripts/export.mjs <<'EOF'\n// Build a keymap.c from /some/where\nconst x = '../y';\nEOF\nnode scripts/export.mjs";
	assert.equal(checkCall("bash", { command: heredoc }, wsb, WCWD, WHOME).block, undefined, "heredoc body is file content");
	assert.ok(checkCall("bash", { command: "cat > a.txt <<EOF\nx\nEOF\ncat /c/Windows/win.ini" }, wsb, WCWD, WHOME).block, "commands after the heredoc are still checked");
	assert.ok(checkCall("bash", { command: "cat > /c/Users/fullo/x.txt <<'EOF'\nx\nEOF" }, wsb, WCWD, WHOME).block, "the target of the heredoc is checked");
	// a quoted single path is still a path
	assert.ok(checkCall("bash", { command: 'cat "/c/Users/fullo/.pi/agent/auth.json"' }, wsb, WCWD, WHOME).block);
	assert.ok(checkCall("bash", { command: "find '/' -name x" }, wsb, WCWD, WHOME).block, "quoted / for find, ls, cd... is the root");
	assert.ok(checkCall("bash", { command: "find / -name x" }, wsb, WCWD, WHOME).block);
});

test("bashPaths ignores URLs and /dev/null", () => {
	assert.deepEqual(bashPaths("curl https://x.y/a/b 2>/dev/null"), []);
	assert.deepEqual(bashPaths("ls /etc"), ["/etc"]);
	assert.deepEqual(bashPaths("cp a --target=../x"), ["../x"]);
});

test("loadSandbox: off, env, file, none", () => {
	const dir = mkdtempSync(join(tmpdir(), "inkpen-sb-"));
	assert.equal(loadSandbox(dir, "/home/u", {}), undefined, "no config: no limits");
	assert.equal(loadSandbox(dir, "/home/u", { INKPEN_SANDBOX: "off", INKPEN_SANDBOX_ALLOW: "." }), undefined);
	const e = loadSandbox(dir, "/home/u", { INKPEN_SANDBOX_ALLOW: ".;/tmp", INKPEN_BASH_TIMEOUT: "60" });
	assert.deepEqual(e?.allow, [normalizePath(dir, dir, "/home/u"), normalizePath("/tmp", dir, "/home/u")]);
	assert.equal(e?.bashTimeout, 60);
	mkdirSync(join(dir, ".pi"));
	writeFileSync(join(dir, ".pi", "inkpen-sandbox.json"), JSON.stringify({ allow: ["."], bashTimeout: 90 }));
	const f = loadSandbox(dir, "/home/u", {});
	assert.deepEqual(f?.allow, [normalizePath(dir, dir, "/home/u")]);
	assert.equal(f?.bashTimeout, 90);
	assert.equal(f?.source, ".pi/inkpen-sandbox.json");
	writeFileSync(join(dir, ".pi", "inkpen-sandbox.json"), JSON.stringify({ allow: [] }));
	assert.throws(() => loadSandbox(dir, "/home/u", {}));
});
