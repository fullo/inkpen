// End-to-end check of the watch on reads that show nothing new: real pi (RPC mode) + Inkpen + mock Inkwell that keeps
// reading the same lines with different commands. Usage: node test/e2e-stale.mjs <workdir>
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..");
const work = process.argv[2] ?? "/tmp/inkpen-e2e-stale";
rmSync(work, { recursive: true, force: true });
for (const d of ["agent", "proj", "sess"]) mkdirSync(join(work, d), { recursive: true });
writeFileSync(join(work, "proj/a.txt"), "alpha one\nbeta two\ngamma three\ndelta four\n");
const log = join(work, "requests.jsonl");
const loopLog = join(work, "loops.jsonl");
const port = 19000 + Math.floor(Math.random() * 1000);
const env = { ...process.env, MOCK_FILL: "0", MOCK_PORT: String(port), MOCK_LOG: log, INKPEN_LOOP_LOG: loopLog, INKPEN_STALE_WARN: "3", INKPEN_STALE_BLOCK: "5", PI_CODING_AGENT_DIR: join(work, "agent"), INKWELL_URL: `http://127.0.0.1:${port}` };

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

const script = [
	"cat a.txt", // new
	"sed -n '1,2p' a.txt",
	"grep -n '' a.txt | sed -n '1p;3,4p'",
	"sed -n '2,3p' a.txt | cat -A", // 3: warning
	"cat >> a.txt < /dev/null", // writes nothing: does not count, does not reset
	"grep -n 'alpha\\|beta' a.txt",
	"sed -n '1,4p' a.txt", // 5
	"sed -n '3,4p' a.txt", // blocked
	"echo 'epsilon five' >> a.txt", // a real change
	"sed -n '1,3p' a.txt", // allowed again
];
try {
	send({ type: "prompt", message: `STALE:\n${script.join("\n")}` });
	const t0 = Date.now();
	while (Date.now() - t0 < 60000 && requests().length < script.length + 1) await new Promise((r) => setTimeout(r, 200));
	await new Promise((r) => setTimeout(r, 500));
} finally {
	pi.kill();
	mock.kill();
}

const reqs = requests();
assert.equal(reqs.length, script.length + 1, `requests: ${reqs.length}`);
const results = reqs.at(-1).messages.filter((m) => m.role === "tool").map((m) => text(m.content));
const loops = existsSync(loopLog) ? readFileSync(loopLog, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
assert.deepEqual(loops.map((l) => `${l.kind} ${l.reads}`), ["warn-stale 3", "block-stale 5"], JSON.stringify(loops));
assert.deepEqual(results.map((r) => (/Blocked by Inkpen/.test(r) ? "block" : /Inkpen: 3 reads/.test(r) ? "warn" : "ok")), ["ok", "ok", "ok", "warn", "ok", "ok", "ok", "block", "ok", "ok"], "what the model sees");
assert.match(results[3], /beta two[\s\S]*Inkpen: 3 reads/, "the warning comes after what the read printed");
assert.match(results[9], /alpha one/, "a change of the file frees the reads");
console.log("e2e stale ok: warned at 3, empty write ignored, read blocked after 5, freed by a real change");
