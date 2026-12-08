#!/usr/bin/env node
// Checks a code change made by the local agent, without any model.
// Usage: node verify-change.mjs <repo> --allow <glob>[,<glob>...] [--test "<command>"] [--base <git ref>] [--json]
// Passes when (1) every changed or new file matches one of the allowed globs and (2) the test command exits 0.
// Globs: * matches inside one path segment, ** across segments. Default test command: npm test. Default base: HEAD.
import { execFileSync, spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const repo = args[0];
const opt = (name, dflt) => { const i = args.indexOf(name); return i > 0 ? args[i + 1] : dflt; };
const allow = (opt("--allow", "") || "").split(",").map((s) => s.trim()).filter(Boolean);
const test = opt("--test", "npm test");
const base = opt("--base", "HEAD");
if (!repo || allow.length === 0) {
	console.error('usage: node verify-change.mjs <repo> --allow "src/a.ts,test/**" [--test "npm test"] [--base HEAD] [--json]');
	process.exit(2);
}
export function globToRe(g) {
	let re = "";
	for (let i = 0; i < g.length; i++) {
		const c = g[i];
		if (c === "*" && g[i + 1] === "*") { re += ".*"; i++; if (g[i + 1] === "/") i++; }
		else if (c === "*") re += "[^/]*";
		else if (c === "?") re += "[^/]";
		else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`^${re}$`);
}
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
const changed = [
	...git("diff", "--name-only", base).split("\n"),
	...git("ls-files", "--others", "--exclude-standard").split("\n"),
].map((s) => s.trim()).filter(Boolean);
const files = [...new Set(changed)];
const res = allow.map(globToRe);
const outside = files.filter((f) => !res.some((r) => r.test(f)));
const t0 = Date.now();
const run = spawnSync(test, { cwd: repo, shell: true, encoding: "utf8" });
const summary = {
	files,
	outside,
	testCommand: test,
	testExit: run.status,
	testSeconds: (Date.now() - t0) / 1000,
	testTail: ((run.stdout ?? "") + (run.stderr ?? "")).split("\n").slice(-15).join("\n"),
};
const ok = outside.length === 0 && run.status === 0 && files.length > 0;
if (args.includes("--json")) console.log(JSON.stringify({ ok, ...summary }));
else {
	console.log(`changed files: ${files.length}${outside.length ? `, OUTSIDE the allowed list: ${outside.join(", ")}` : ", all allowed"}`);
	console.log(`tests (${test}): ${run.status === 0 ? "passed" : `FAILED (exit ${run.status})`} in ${summary.testSeconds.toFixed(1)} s`);
	if (run.status !== 0) console.log(summary.testTail);
	if (files.length === 0) console.log("no change found");
}
process.exit(ok ? 0 : 1);
