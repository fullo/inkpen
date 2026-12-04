// End-to-end check of the thinking-loop watch: real pi (RPC mode) + Inkpen + mock Inkwell that loops.
// Usage: node test/e2e-loop.mjs <workdir>
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..");
const work = process.argv[2] ?? "/tmp/inkpen-e2e-loop";
rmSync(work, { recursive: true, force: true });
for (const d of ["agent", "proj", "sess"]) mkdirSync(join(work, d), { recursive: true });
const log = join(work, "requests.jsonl");
const loopLog = join(work, "loops.jsonl");
const port = 19000 + Math.floor(Math.random() * 1000);
const env = { ...process.env, MOCK_FILL: "0", MOCK_PORT: String(port), MOCK_LOG: log, INKPEN_LOOP_LOG: loopLog, PI_CODING_AGENT_DIR: join(work, "agent"), INKWELL_URL: `http://127.0.0.1:${port}` };

const mock = spawn(process.execPath, [join(here, "mock-inkwell.mjs")], { env, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 500));
const piPkg = join(pkg, "node_modules/@earendil-works/pi-coding-agent");
const piCli = join(piPkg, JSON.parse(readFileSync(join(piPkg, "package.json"), "utf8")).bin.pi);
const pi = spawn(process.execPath, [piCli, "--offline", "--mode", "rpc", "-e", pkg, "--model", "inkwell/inkling-2-mini-precise", "--thinking", "low", "--session-dir", join(work, "sess")], { cwd: join(work, "proj"), env, stdio: ["pipe", "pipe", "inherit"] });

const events = [];
let buf = "";
pi.stdout.on("data", (d) => {
	buf += d;
	let i;
	while ((i = buf.indexOf("\n")) >= 0) {
		const line = buf.slice(0, i);
		buf = buf.slice(i + 1);
		try { events.push(JSON.parse(line)); } catch {}
	}
});
const send = (o) => pi.stdin.write(JSON.stringify(o) + "\n");
const text = (c) => (typeof c === "string" ? c : c.map((p) => p.text ?? "").join(""));
const requests = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

try {
	send({ type: "prompt", message: "LOOP: perché il test del parser fallisce?" });
	// the loop, the stop, then the follow-up request with the nudge
	let t0 = Date.now();
	while (Date.now() - t0 < 30000 && requests().length < 2) await new Promise((r) => setTimeout(r, 200));
	await new Promise((r) => setTimeout(r, 1000));
	// an answer that repeats itself: same policy, twice the repeats
	send({ type: "prompt", message: "REPEAT: scrivi la frase cento volte" });
	t0 = Date.now();
	while (Date.now() - t0 < 30000 && requests().length < 4) await new Promise((r) => setTimeout(r, 200));
	await new Promise((r) => setTimeout(r, 1000));
} finally {
	pi.kill();
	mock.kill();
}

const reqs = requests();
const loops = existsSync(loopLog) ? readFileSync(loopLog, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
assert.deepEqual(loops.map((l) => `${l.kind} ${l.part}`), ["warn thinking", "stop thinking", "warn answer", "stop answer"], `loop events: ${JSON.stringify(loops)}`);
assert.equal(reqs.length, 4, `requests: ${reqs.length}`);
const lastUserOf = (r) => [...r.messages].reverse().find((m) => m.role === "user");
assert.match(text(lastUserOf(reqs[1]).content), /going round in circles/, "the second request asks for the answer");
assert.equal(reqs[1].reasoning_effort, reqs[0].reasoning_effort, "thinking level unchanged (no full re-read)");
assert.match(text(lastUserOf(reqs[3]).content), /kept repeating the same text/, "after an answer loop the model is asked to finish");
console.log(`e2e loop ok: thinking warned at ${loops[0].count} repeats and stopped at ${loops[1].count}; answer warned at ${loops[2].count} and stopped at ${loops[3].count}; nudges sent`);
