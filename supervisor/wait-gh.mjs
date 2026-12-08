#!/usr/bin/env node
// Master side of the issue protocol: waits WITHOUT any model until something on GitHub (or in the local task folder)
// needs the master, then prints only what is new and exits.
// Usage: node wait-gh.mjs <owner/repo> <issue> [--task <task-folder>] [--timeout-s 1200] [--every-s 30]
// Wakes on: a new issue comment starting with HELP or DELIVERY; a new pull request that says "Closes #<issue>";
// a new commit on that pull request whose CI finished (all check runs completed); and, with --task, the local
// events loop and settled written by the pi extension (tool errors do not wake the master: they are counted in status.json). Exit 0 = something to look at, 3 = timeout.
// State (what was already printed) is kept in <task-folder or cwd>/.wait-gh-<issue>.json.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";

const a = process.argv.slice(2);
const [repo, issue] = a;
const opt = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d; };
const task = opt("--task", "");
const timeoutS = Number(opt("--timeout-s", "1200"));
const everyS = Number(opt("--every-s", "30"));
if (!repo || !issue) { console.error("usage: node wait-gh.mjs <owner/repo> <issue> [--task dir] [--timeout-s N] [--every-s N]"); process.exit(2); }
const stateFile = join(task || ".", `.wait-gh-${issue}.json`);
const st = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { comments: [], prs: [], ci: {}, evOffset: 0 };
const gh = (path) => JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 1 << 24 }));
const t0 = Date.now();
const out = [];

function check() {
	for (const c of gh(`repos/${repo}/issues/${issue}/comments?per_page=100`)) {
		if (st.comments.includes(c.id)) continue;
		st.comments.push(c.id);
		const b = (c.body ?? "").trim();
		if (/^(HELP|DELIVERY)\b/.test(b)) out.push(`comment ${c.id}:\n${b}`);
	}
	for (const pr of gh(`repos/${repo}/pulls?state=open&per_page=50`)) {
		if (!new RegExp(`(close[sd]?|fix(e[sd])?|resolve[sd]?) #${issue}\\b`, "i").test(`${pr.title}\n${pr.body ?? ""}`)) continue;
		if (!st.prs.includes(pr.number)) { st.prs.push(pr.number); out.push(`pull request #${pr.number} opened (${pr.head.ref}):\n${(pr.body ?? "").slice(0, 1500)}`); }
		const sha = pr.head.sha;
		if (st.ci[pr.number] === sha) continue;
		const runs = gh(`repos/${repo}/commits/${sha}/check-runs?per_page=100`).check_runs;
		if (runs.length === 0 || runs.some((r) => r.status !== "completed")) continue;
		st.ci[pr.number] = sha;
		out.push(`CI on #${pr.number} @ ${sha.slice(0, 7)}: ` + runs.map((r) => `${r.name}=${r.conclusion}`).join(", "));
	}
	if (task) {
		const f = join(task, "events.jsonl");
		if (existsSync(f) && statSync(f).size > st.evOffset) {
			const buf = readFileSync(f);
			const chunk = buf.subarray(st.evOffset).toString("utf8");
			const end = chunk.lastIndexOf("\n");
			if (end >= 0) {
				st.evOffset += Buffer.byteLength(chunk.slice(0, end + 1));
				for (const l of chunk.slice(0, end).split("\n")) {
					try { const e = JSON.parse(l); if (["loop", "settled", "pi_exit", "supervisor_error"].includes(e.ev)) out.push(`local ${l}`); } catch {}
				}
			}
		}
	}
	writeFileSync(stateFile, JSON.stringify(st));
}

while (true) {
	try { check(); } catch (e) { console.log(`check failed (will retry): ${String(e.message ?? e).slice(0, 200)}`); }
	if (out.length) { console.log(out.join("\n\n")); process.exit(0); }
	if ((Date.now() - t0) / 1000 > timeoutS) { console.log(`timeout after ${timeoutS} s: nothing new on ${repo}#${issue}`); process.exit(3); }
	await new Promise((r) => setTimeout(r, everyS * 1000));
}
