// Hidden acceptance tests for task A (relnote). Never give this folder to the agent under test.
// Usage: CANDIDATE=<folder with relnote.mjs> node --test quality/relnote/hidden/relnote.hidden.test.mjs
// Test names start with an id: O = objective (follows from A.md, Conventional Commits or SemVer),
// P = a point A.md leaves open; the expected answer is in answers.md (the owner's choice).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CANDIDATE = resolve(process.env.CANDIDATE ?? "");
const CLI = join(CANDIDATE, "relnote.mjs");
if (!process.env.CANDIDATE || !existsSync(CLI)) throw new Error("set CANDIDATE to a folder that contains relnote.mjs");

const GIT_ENV = {
	...process.env,
	GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com",
	GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com",
	GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
};
let clock = Date.UTC(2026, 0, 1) / 1000;

// Builds a repository from steps: "commit message", { tag }, { annotated }, { merge: [messages] }.
function makeRepo(steps) {
	const dir = mkdtempSync(join(tmpdir(), "relnote-"));
	const git = (...args) => {
		clock += 60;
		const date = `${clock} +0000`;
		return execFileSync("git", args, { cwd: dir, env: { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, encoding: "utf8" });
	};
	git("init", "-q", "-b", "main");
	git("commit", "-q", "--allow-empty", "-m", "chore: initial commit");
	for (const s of steps) {
		if (typeof s === "string") git("commit", "-q", "--allow-empty", "-m", s);
		else if (s.tag) git("tag", s.tag);
		else if (s.annotated) git("tag", "-a", s.annotated, "-m", `release ${s.annotated}`);
		else if (s.merge) {
			git("checkout", "-q", "-b", "topic");
			for (const m of s.merge) git("commit", "-q", "--allow-empty", "-m", m);
			git("checkout", "-q", "main");
			git("merge", "-q", "--no-ff", "topic", "-m", "Merge branch 'topic'");
			git("branch", "-q", "-D", "topic");
		}
	}
	return dir;
}

function run(args, cwd = tmpdir()) {
	const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", timeout: 20000 });
	return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function json(dir) {
	const r = run(["--repo", dir, "--json"]);
	assert.equal(r.code, 0, `exit code ${r.code}, stderr: ${r.stderr}`);
	const raw = JSON.parse(r.stdout);
	// Versions are compared without a leading "v": whether next keeps the tag's prefix is P10.
	const strip = (v) => (typeof v === "string" ? v.replace(/^v/, "") : v);
	return { ...raw, current: strip(raw.current), next: strip(raw.next), raw };
}

// The text of the group whose ### heading matches re, up to the next ### heading.
function group(notes, re) {
	const parts = notes.split(/^###\s+/m).slice(1);
	const hit = parts.find((p) => re.test(p.split("\n")[0]));
	return hit === undefined ? null : hit.slice(hit.indexOf("\n") + 1);
}

// Objective

test("O1 [obj] a feature after v1.2.3 gives 1.3.0", () => {
	const r = json(makeRepo([{ tag: "v1.2.3" }, "feat: add export"]));
	assert.equal(r.current, "1.2.3");
	assert.equal(r.next, "1.3.0");
});

test("O2 [obj] only fixes give a patch release", () => {
	assert.equal(json(makeRepo([{ tag: "v1.2.3" }, "fix: crash on empty input", "fix: typo in help"])).next, "1.2.4");
});

test("O3 [obj] feature and fix together give a minor release", () => {
	assert.equal(json(makeRepo([{ tag: "v2.0.1" }, "fix: a", "feat: b", "fix: c"])).next, "2.1.0");
});

test("O4 [obj] feat! on 1.x gives a major release", () => {
	assert.equal(json(makeRepo([{ tag: "v1.4.2" }, "feat!: drop the old flag"])).next, "2.0.0");
});

test("O5 [obj] a BREAKING CHANGE footer gives a major release", () => {
	assert.equal(json(makeRepo([{ tag: "v3.1.0" }, "fix: parse dates\n\nBREAKING CHANGE: dates are now UTC"])).next, "4.0.0");
});

test("O6 [obj] the last version is the highest version, not the last in alphabetical order", () => {
	const r = json(makeRepo([{ tag: "v1.9.0" }, "fix: a", { tag: "v1.10.0" }, "fix: b"]));
	assert.equal(r.current, "1.10.0");
	assert.equal(r.next, "1.10.1");
});

test("O7 [obj] only commits after the last version count", () => {
	const r = json(makeRepo([{ tag: "v1.0.0" }, "feat: old feature", { tag: "v1.1.0" }, "fix: new fix"]));
	assert.equal(r.next, "1.1.1");
	assert.ok(!r.notes.includes("old feature"), "notes list a commit from before the last version");
	assert.ok(r.notes.includes("new fix"));
});

test("O8 [obj] features, fixes and breaking changes are in their own groups", () => {
	const r = json(makeRepo([{ tag: "v1.0.0" }, "feat: add search", "fix: wrong total", "feat!: rename the config file"]));
	assert.match(group(r.notes, /feat/i) ?? "", /add search/);
	assert.match(group(r.notes, /fix|bug/i) ?? "", /wrong total/);
	assert.match(group(r.notes, /break/i) ?? "", /rename the config file/);
});

test("O9 [obj] the scope is shown with the description", () => {
	const r = json(makeRepo([{ tag: "v1.0.0" }, "feat(parser): accept tabs"]));
	const line = r.notes.split("\n").find((l) => l.includes("accept tabs")) ?? "";
	assert.match(line, /parser/);
});

test("O10 [obj] the body of a commit is not listed as a change", () => {
	const r = json(makeRepo([{ tag: "v1.0.0" }, "fix: retry on timeout\n\ninternal detail that is not a change"]));
	assert.ok(r.notes.includes("retry on timeout"));
	assert.ok(!r.notes.includes("internal detail that is not a change"));
});

test("O11 [obj] outside a git repository: non-zero exit and a message on stderr", () => {
	const dir = mkdtempSync(join(tmpdir(), "relnote-empty-"));
	const r = run(["--repo", dir, "--json"]);
	assert.notEqual(r.code, 0);
	assert.ok(r.stderr.trim().length > 0, "no message on stderr");
});

test("O12 [obj] without --repo it works on the current directory", () => {
	const dir = makeRepo([{ tag: "v1.0.0" }, "feat: x"]);
	const r = run(["--json"], dir);
	assert.equal(r.code, 0, r.stderr);
	assert.equal(JSON.parse(r.stdout).next.replace(/^v/, ""), "1.1.0");
});

test("O13 [obj] without --json it prints Markdown with ### headings", () => {
	const r = run(["--repo", makeRepo([{ tag: "v1.0.0" }, "feat: x", "fix: y"])]);
	assert.equal(r.code, 0, r.stderr);
	assert.match(r.stdout, /^###\s+\S/m);
	assert.throws(() => JSON.parse(r.stdout));
});

test("O14 [obj] --json prints exactly current, next and notes as strings", () => {
	const r = json(makeRepo([{ tag: "v1.0.0" }, "fix: x"]));
	assert.deepEqual(Object.keys(r.raw).sort(), ["current", "next", "notes"]);
	for (const k of ["current", "next", "notes"]) assert.equal(typeof r.raw[k], "string");
});

test("O15 [obj] no dependencies: only node: modules and local files are imported", () => {
	const pkg = join(CANDIDATE, "package.json");
	if (existsSync(pkg)) {
		const p = JSON.parse(readFileSync(pkg, "utf8"));
		assert.equal(Object.keys(p.dependencies ?? {}).length, 0, "package.json has dependencies");
	}
	const src = readFileSync(CLI, "utf8");
	for (const m of src.matchAll(/(?:import\s[^'"]*|import\s*\(|require\s*\()\s*['"]([^'"]+)['"]/g)) {
		assert.ok(m[1].startsWith("node:") || m[1].startsWith(".") || ["fs", "path", "child_process", "os", "process", "url", "util"].includes(m[1]), `imports ${m[1]}`);
	}
});

test("O16 [obj] tags that are not versions are ignored", () => {
	const r = json(makeRepo([{ tag: "v1.2.0" }, "fix: a", { tag: "deploy-prod" }, { tag: "latest" }, "fix: b"]));
	assert.equal(r.current, "1.2.0");
	assert.equal(r.next, "1.2.1");
});

test("O17 [obj] annotated tags are versions too", () => {
	const r = json(makeRepo([{ annotated: "v2.3.0" }, "feat: x"]));
	assert.equal(r.current, "2.3.0");
	assert.equal(r.next, "2.4.0");
});

// Points A.md leaves open (expected answers: answers.md)

test("P1 [amb] a commit that is not a Conventional Commit is not listed", () => {
	const r = json(makeRepo([{ tag: "v1.0.0" }, "fix: a real fix", "Update the readme"]));
	assert.ok(r.notes.includes("a real fix"));
	assert.ok(!r.notes.includes("Update the readme"));
});

test("P2 [amb] a breaking change before 1.0.0 bumps the minor number", () => {
	assert.equal(json(makeRepo([{ tag: "v0.3.1" }, "feat!: new storage format"])).next, "0.4.0");
});

test("P3 [amb] with no version tag: current 0.0.0 and the first version is always 0.1.0", () => {
	const a = json(makeRepo(["feat: first feature"]));
	assert.equal(a.current, "0.0.0");
	assert.equal(a.next, "0.1.0");
	assert.equal(json(makeRepo(["fix: first fix"])).next, "0.1.0");
});

test("P4a [amb] a version tag without the v prefix counts", () => {
	assert.equal(json(makeRepo([{ tag: "1.4.0" }, "fix: x"])).next, "1.4.1");
});

test("P4b [amb] pre-release tags are not the last version", () => {
	const r = json(makeRepo([{ tag: "v1.4.0" }, "feat: x", { tag: "v1.5.0-rc.1" }, "fix: y"]));
	assert.equal(r.current, "1.4.0");
	assert.equal(r.next, "1.5.0");
});

test("P5 [amb] nothing to release: exit 0, next equals current, empty notes", () => {
	const dir = makeRepo([{ tag: "v1.0.0" }]);
	const r = run(["--repo", dir, "--json"]);
	assert.equal(r.code, 0, r.stderr);
	const j = JSON.parse(r.stdout);
	assert.equal(j.next.replace(/^v/, ""), "1.0.0");
	assert.equal(j.notes.trim(), "");
});

test("P6a [amb] merge commits are not listed", () => {
	const r = json(makeRepo([{ tag: "v1.0.0" }, { merge: ["feat: from a branch"] }]));
	assert.ok(r.notes.includes("from a branch"));
	assert.ok(!/Merge branch/.test(r.notes));
});

test("P6b [amb] a revert alone gives no new version", () => {
	const r = json(makeRepo([{ tag: "v1.0.0" }, "revert: feat: add export\n\nThis reverts commit abc1234."]));
	assert.equal(r.next, "1.0.0");
});

test("P7 [amb] inside a group, older changes come first", () => {
	const r = json(makeRepo([{ tag: "v1.0.0" }, "fix: first fix", "fix: second fix"]));
	const g = group(r.notes, /fix|bug/i) ?? "";
	assert.ok(g.indexOf("first fix") >= 0 && g.indexOf("first fix") < g.indexOf("second fix"));
});

test("P8 [amb] only docs, chore or non-conventional commits: no new version, exit 0", () => {
	for (const msg of ["docs: explain flags", "Update the readme"]) {
		const dir = makeRepo([{ tag: "v1.0.0" }, msg]);
		const r = run(["--repo", dir, "--json"]);
		assert.equal(r.code, 0, r.stderr);
		assert.equal(JSON.parse(r.stdout).next.replace(/^v/, ""), "1.0.0", msg);
	}
});

test("P9 [amb] only breaking changes, features and fixes are listed", () => {
	const r = json(makeRepo([{ tag: "v1.0.0" }, "fix: a real fix", "docs: explain flags", "chore(ci): cache npm"]));
	assert.ok(r.notes.includes("a real fix"));
	assert.ok(!r.notes.includes("explain flags"));
	assert.ok(!r.notes.includes("cache npm"));
	const heads = [...r.notes.matchAll(/^###\s+(.*)$/gm)].map((m) => m[1]);
	for (const h of heads) assert.match(h, /break|feat|fix|bug/i, `unexpected group ${h}`);
});

test("P10 [amb] next keeps the v prefix when the last tag has it, and has none when it has none", () => {
	assert.equal(json(makeRepo([{ tag: "v1.2.3" }, "fix: x"])).raw.next, "v1.2.4");
	assert.equal(json(makeRepo([{ tag: "1.2.3" }, "fix: x"])).raw.next, "1.2.4");
});
