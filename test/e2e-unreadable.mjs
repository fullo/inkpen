// End-to-end check of the unreadable-tool-call feedback: real pi (RPC mode) + Inkpen + mock Inkwell whose first answer
// is a tool call it cannot read. Without Inkpen, pi would retry blindly (the raw text holds "timeout") and the model
// would never see the error. Usage: node test/e2e-unreadable.mjs <workdir>
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..");
const work = process.argv[2] ?? "/tmp/inkpen-e2e-unreadable";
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
	send({ type: "prompt", message: "BADCALL: esegui i test" });
	const t0 = Date.now();
	while (Date.now() - t0 < 30000 && !events.some((e) => e.type === "agent_settled")) await new Promise((r) => setTimeout(r, 200));
	await new Promise((r) => setTimeout(r, 500));
} finally {
	pi.kill();
	mock.kill();
}

const reqs = requests();
assert.equal(reqs.length, 2, `requests: ${reqs.length} (a blind retry would repeat the first one)`);
const note = reqs[1].messages[reqs[1].messages.length - 1];
assert.equal(note.role, "user");
assert.match(text(note.content), /could not be read, so it did not run/);
assert.match(text(note.content), /"timeout":120\}\}/, "the model sees the raw text it wrote");
assert.ok(!events.some((e) => e.type === "auto_retry_start"), "no blind retry");
const loops = existsSync(loopLog) ? readFileSync(loopLog, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
assert.deepEqual(loops.map((l) => l.kind), ["unreadable-call"]);
const lastAssistant = [...events].reverse().find((e) => e.type === "message_end" && e.message.role === "assistant");
assert.equal(text(lastAssistant.message.content), "corretto");
console.log("e2e unreadable: ok (2 requests, the note reached the model, no retry)");
