// End-to-end check of the sandbox: real pi (RPC mode) + Inkpen + mock Inkwell that asks for bash commands.
// Usage: node test/e2e-sandbox.mjs <workdir>
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..");
const work = process.argv[2] ?? "/tmp/inkpen-e2e-sandbox";
rmSync(work, { recursive: true, force: true });
for (const d of ["agent", "proj/.pi", "sess"]) mkdirSync(join(work, d), { recursive: true });
writeFileSync(join(work, "proj/.pi/inkpen-sandbox.json"), JSON.stringify({ allow: ["."], bashTimeout: 7 }));
writeFileSync(join(work, "proj/inside.txt"), "INSIDE-OK\n");
writeFileSync(join(work, "outside.txt"), "OUTSIDE-SECRET\n");
const log = join(work, "requests.jsonl");
const port = 19000 + Math.floor(Math.random() * 1000);
const env = { ...process.env, MOCK_FILL: "0", MOCK_PORT: String(port), MOCK_LOG: log, PI_CODING_AGENT_DIR: join(work, "agent"), INKWELL_URL: `http://127.0.0.1:${port}` };

const mock = spawn(process.execPath, [join(here, "mock-inkwell.mjs")], { env, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 500));
const piPkg = join(pkg, "node_modules/@earendil-works/pi-coding-agent");
const piCli = join(piPkg, JSON.parse(readFileSync(join(piPkg, "package.json"), "utf8")).bin.pi);
const pi = spawn(process.execPath, [piCli, "--offline", "--mode", "rpc", "-e", pkg, "--model", "inkwell/inkling-2-mini-precise", "--thinking", "low", "--session-dir", join(work, "sess")], { cwd: join(work, "proj"), env, stdio: ["pipe", "pipe", "inherit"] });
const send = (o) => pi.stdin.write(JSON.stringify(o) + "\n");
const text = (c) => (typeof c === "string" ? c : c.map((p) => p.text ?? "").join(""));
const requests = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const wait = async (n) => { const t0 = Date.now(); while (Date.now() - t0 < 30000 && requests().length < n) await new Promise((r) => setTimeout(r, 200)); await new Promise((r) => setTimeout(r, 500)); };

try {
	send({ type: "prompt", message: "BASH: cat ../outside.txt" });
	await wait(2);
	send({ type: "prompt", message: "BASH: cat inside.txt" });
	await wait(4);
	send({ type: "prompt", message: "BASH: sleep 30; echo LATE" });
	await wait(6);
} finally {
	pi.kill();
	mock.kill();
}
const reqs = requests();
const toolResult = (r) => text([...r.messages].reverse().find((m) => m.role === "tool")?.content ?? "");
assert.match(toolResult(reqs[1]), /Blocked by Inkpen sandbox/, "outside path blocked");
assert.doesNotMatch(toolResult(reqs[1]), /OUTSIDE-SECRET/);
assert.match(toolResult(reqs[3]), /INSIDE-OK/, "inside path runs");
assert.match(toolResult(reqs[5]), /timed out|timeout/i, "default timeout applied");
assert.doesNotMatch(toolResult(reqs[5]), /LATE/);
console.log("e2e sandbox ok: outside path blocked, inside path ran, bash without timeout stopped at 7 s");
