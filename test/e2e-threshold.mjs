// End-to-end: the compaction point moves up after a compaction that leaves too little room.
// Real pi (RPC mode) + Inkpen + mock Inkwell. Usage: node test/e2e-threshold.mjs <workdir>
//
// Mock context 12000 tokens, pi reserveTokens 1000: the highest compaction point is 11000. Inkpen starts at half
// the context (INKPEN_COMPACT_AT=0.5: 6000) and wants 4000 tokens of room after a compaction (INKPEN_MIN_ROOM).
// The first compaction leaves less than that, so the point must move to floor + 4000, pi must follow it (the
// second compaction happens later than the first), and the move must be in the session file.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..");
const work = process.argv[2] ?? "/tmp/inkpen-e2e-threshold";
rmSync(work, { recursive: true, force: true });
for (const d of ["agent", "proj/.pi", "sess"]) mkdirSync(join(work, d), { recursive: true });
const CTX = 12000, RESERVE = 1000, SHARE = 0.5, ROOM = 4000;
const settings = JSON.stringify({ compaction: { enabled: true, reserveTokens: RESERVE, keepRecentTokens: 600 } });
writeFileSync(join(work, "proj/.pi/settings.json"), settings);
writeFileSync(join(work, "agent/settings.json"), settings);
const log = join(work, "requests.jsonl");
const port = 18000 + Math.floor(Math.random() * 1000);
const env = {
	...process.env,
	MOCK_PORT: String(port), MOCK_LOG: log, MOCK_CTX_PRECISE: String(CTX), MOCK_FILL: "120",
	PI_CODING_AGENT_DIR: join(work, "agent"), INKWELL_URL: `http://127.0.0.1:${port}`,
	INKPEN_COMPACT_AT: String(SHARE), INKPEN_MIN_ROOM: String(ROOM), INKPEN_RECENT_MIN: "300", INKPEN_MIN_DECODE: "0",
};

const mock = spawn(process.execPath, [join(here, "mock-inkwell.mjs")], { env, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 500));
const piPkg = join(pkg, "node_modules/@earendil-works/pi-coding-agent");
const piCli = join(piPkg, JSON.parse(readFileSync(join(piPkg, "package.json"), "utf8")).bin.pi);
const pi = spawn(process.execPath, [piCli, "--offline", "--mode", "rpc", "-e", pkg, "--model", "inkwell/inkling-2-mini-precise", "--thinking", "low", "--session-dir", join(work, "sess")], { cwd: join(work, "proj"), env, stdio: ["pipe", "pipe", "inherit"] });

const waiters = [];
const events = [];
let buf = "";
pi.stdout.on("data", (d) => {
	buf += d;
	let i;
	while ((i = buf.indexOf("\n")) >= 0) {
		const line = buf.slice(0, i);
		buf = buf.slice(i + 1);
		let ev;
		try { ev = JSON.parse(line); } catch { continue; }
		events.push(ev);
		for (const w of [...waiters]) if (w.pred(ev)) { waiters.splice(waiters.indexOf(w), 1); w.res(ev); }
	}
});
const wait = (pred, ms = 30000) => new Promise((res, rej) => { waiters.push({ pred, res }); setTimeout(() => rej(new Error("timeout")), ms); });
const send = (o) => pi.stdin.write(JSON.stringify(o) + "\n");
const compactions = () => events.filter((e) => e.type === "compaction_end").length;
const turn = async (message) => {
	send({ type: "prompt", message });
	await wait((e) => e.type === "agent_end");
	await new Promise((r) => setTimeout(r, 300));
	if (events.some((e) => e.type === "compaction_start" && !events.some((f) => f.type === "compaction_end" && events.indexOf(f) > events.indexOf(e)))) {
		await wait((e) => e.type === "compaction_end");
	}
};

try {
	// until the second compaction is done and one more answer has measured its floor (at most 60 turns)
	let after = 0;
	for (let i = 1; i <= 60 && after < 2; i++) {
		await turn(`scrivi il capitolo ${i}`);
		if (compactions() >= 2) after++;
	}
} finally {
	pi.kill();
	mock.kill();
}

const reqs = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const text = (c) => (typeof c === "string" ? c : c.map((p) => p.text ?? "").join(""));
// the mock counts tokens like this (mock-inkwell.mjs)
const tokens = (r) => Math.floor(JSON.stringify([r.tools, r.reasoning_effort, r.messages]).length / 4);
const summaries = reqs.map((r, i) => [r, i]).filter(([r]) => r.stream === false && text(r.messages.at(-1).content).includes("about to be compacted")).map(([, i]) => i);
assert.ok(summaries.length >= 2, `two compactions wanted, got ${summaries.length}`);

const sessFile = readdirSync(join(work, "sess"), { recursive: true }).find((f) => String(f).endsWith(".jsonl"));
const entries = readFileSync(join(work, "sess", String(sessFile)), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const moves = entries.filter((e) => e.type === "custom" && e.customType === "inkpen-threshold").map((e) => e.data);
assert.ok(moves.length >= 1, "the move of the compaction point is saved in the session");

const base = Math.min(Math.floor(CTX * SHARE), CTX - RESERVE);
const ceil = CTX - RESERVE;
const first = moves[0];
// the floor is what Inkwell counted for the first request after the first compaction
const floor = tokens(reqs[summaries[0] + 1]);
assert.equal(first.floor, floor, "floor = real prompt tokens of the first answer after the compaction");
assert.ok(base - floor < ROOM, `the test needs a compaction that leaves less than ${ROOM} tokens (left ${base - floor})`);
assert.equal(first.threshold, Math.min(ceil, floor + ROOM), "compaction point = floor + room, at most window - reserve");
assert.equal(first.window, CTX, "the real context of Inkwell, not the window given to pi");
assert.equal(first.model, "inkling-2-mini-precise");

// pi followed: the first compaction came right past the base point, the second only past the moved one
const before1 = tokens(reqs[summaries[0] - 1]);
const before2 = tokens(reqs[summaries[1] - 1]);
assert.ok(before1 <= base + 1200, `first compaction near the starting point ${base} (prompt ${before1})`);
assert.ok(before2 > first.threshold - 1200 && before2 > before1 + 500, `second compaction near the moved point ${first.threshold} (prompt ${before2}, first ${before1})`);
// and no request ever exceeded the real context
assert.ok(reqs.every((r) => tokens(r) < CTX), "never beyond Inkwell's context");

// the recent messages kept by a compaction are counted in real tokens: system + opening + summary + recent
// restart well below the starting point
assert.ok(floor < base, `floor ${floor} below the starting point ${base}`);
const comp = entries.filter((e) => e.type === "compaction");
assert.ok(comp.every((c) => c.details?.inkpen?.method === "in-place"));
console.log(`ok: ${reqs.length} requests, ${comp.length} compactions; point ${base} -> ${first.threshold} (floor ${floor}, room ${ROOM}); compactions at ${before1} and ${before2} tokens`);
