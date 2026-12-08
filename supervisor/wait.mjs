#!/usr/bin/env node
// Waits, without any model, until the supervised pi session needs the master, then prints only what changed.
// Usage: node wait.mjs <task-folder> [--timeout-s 600]
// Returns when events.jsonl gets a line of type help, loop, tool_error, settled or delivered, or at the timeout.
// It remembers what it already printed in <task-folder>/.wait-offset, so each call shows only new lines.
// Exit codes: 0 something to look at, 3 timeout with nothing new (the run is still going: wait again).
import { existsSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const ti = process.argv.indexOf("--timeout-s");
const timeoutS = ti > 0 ? Number(process.argv[ti + 1]) : 600;
if (!dir) { console.error("usage: node wait.mjs <task-folder> [--timeout-s N]"); process.exit(2); }
const evFile = join(dir, "events.jsonl");
const offFile = join(dir, ".wait-offset");
const NOTABLE = new Set(["help", "loop", "tool_error", "settled", "delivered"]);
let offset = existsSync(offFile) ? Number(readFileSync(offFile, "utf8")) || 0 : 0;
const t0 = Date.now();

while (true) {
	if (existsSync(evFile) && statSync(evFile).size > offset) {
		const all = readFileSync(evFile);
		const chunk = all.subarray(offset).toString("utf8");
		const end = chunk.lastIndexOf("\n");
		if (end >= 0) {
			const lines = chunk.slice(0, end).split("\n").filter(Boolean);
			offset += Buffer.byteLength(chunk.slice(0, end + 1));
			writeFileSync(offFile, String(offset));
			const notable = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((e) => e && NOTABLE.has(e.ev));
			if (notable.length) {
				for (const e of notable) console.log(JSON.stringify(e));
				for (const e of notable.filter((x) => x.ev === "help")) {
					const f = join(dir, "help", `${e.id}.md`);
					if (existsSync(f)) console.log(readFileSync(f, "utf8"));
				}
				if (existsSync(join(dir, "status.json"))) console.log("status " + readFileSync(join(dir, "status.json"), "utf8").replace(/\s+/g, " "));
				process.exit(0);
			}
		}
	}
	if ((Date.now() - t0) / 1000 > timeoutS) {
		const s = existsSync(join(dir, "status.json")) ? readFileSync(join(dir, "status.json"), "utf8").replace(/\s+/g, " ") : "{}";
		console.log(`timeout after ${timeoutS} s, nothing notable; status ${s}`);
		process.exit(3);
	}
	await new Promise((r) => setTimeout(r, 1000));
}
