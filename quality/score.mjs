#!/usr/bin/env node
// Scores a candidate of a quality task with its hidden tests. No model involved.
// Usage: node quality/score.mjs <task> <candidate folder> [--json]
//   e.g. node quality/score.mjs relnote /work/variant-F
// Prints passed/total for objective tests (O) and for open points (P), and the failed tests.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [task, candidate, ...flags] = process.argv.slice(2);
if (!task || !candidate) {
	console.error("usage: node quality/score.mjs <task> <candidate folder> [--json]");
	process.exit(2);
}
const hidden = join(dirname(fileURLToPath(import.meta.url)), task, "hidden");
const files = readdirSync(hidden).filter((f) => f.endsWith(".test.mjs")).map((f) => join(hidden, f));
const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...files], {
	env: { ...process.env, CANDIDATE: resolve(candidate) },
	encoding: "utf8",
	timeout: 300000,
});
const results = [];
for (const line of (r.stdout ?? "").split("\n")) {
	const m = /^(ok|not ok) \d+ - ([OP]\w*) \[(obj|amb)\] (.*)$/.exec(line);
	if (m) results.push({ id: m[2], kind: m[3], ok: m[1] === "ok", name: m[4] });
}
if (!results.length) {
	console.error("no test results: is the candidate folder right?\n" + (r.stderr ?? "") + (r.stdout ?? "").slice(-2000));
	process.exit(2);
}
const count = (k) => ({ passed: results.filter((x) => x.kind === k && x.ok).length, total: results.filter((x) => x.kind === k).length });
const summary = { task, candidate: resolve(candidate), objective: count("obj"), open_points: count("amb"), failed: results.filter((x) => !x.ok) };
if (flags.includes("--json")) console.log(JSON.stringify(summary, null, 1));
else {
	console.log(`${task}: objective ${summary.objective.passed}/${summary.objective.total}, open points ${summary.open_points.passed}/${summary.open_points.total}`);
	for (const f of summary.failed) console.log(`  failed ${f.id} [${f.kind}] ${f.name}`);
}
process.exit(summary.failed.length ? 1 : 0);
