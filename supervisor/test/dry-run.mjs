// Dry run of the supervision loop with a scripted model (no GPU): node test/dry-run.mjs <inkpen-dir> <workdir>
// Checks: help question written and seen by wait.mjs; reply injected; delivery written; loop and tool error logged;
// verify-citations passes on a correct delivery and fails on an invented quote.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const sup = resolve(here, "..");
const inkpen = resolve(process.argv[2]);
const work = resolve(process.argv[3] ?? "/tmp/sup-dry");
rmSync(work, { recursive: true, force: true });
const task = join(work, "task"), proj = join(work, "proj"), agent = join(work, "agent");
for (const d of [task, join(proj, "libri"), agent]) mkdirSync(d, { recursive: true });
writeFileSync(join(proj, "libri", "kpi.md"), "# Goodhart\nQuando una misura diventa un obiettivo smette di essere una buona misura.\n");
writeFileSync(join(task, "task.md"), "ASK");
const port = 18185 + Math.floor(Math.random() * 500);
const env = { ...process.env, MOCK_PORT: String(port), INKWELL_URL: `http://127.0.0.1:${port}`, PI_CODING_AGENT_DIR: agent };
const mock = spawn(process.execPath, [join(here, "mock-model.mjs")], { env, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 500));
const piPkg = join(inkpen, "node_modules/@earendil-works/pi-coding-agent");
const piCli = join(piPkg, JSON.parse(readFileSync(join(piPkg, "package.json"), "utf8")).bin.pi);
const run = spawn(process.execPath, [join(sup, "run-pi.mjs"), task, proj, "--pi", piCli, "--inkpen", inkpen, "--model", "inkwell/inkling-2-mini-precise", "--thinking", "low"], { env: { ...env }, stdio: "inherit" });
const wait = (s = 60) => spawnSync(process.execPath, [join(sup, "wait.mjs"), task, "--timeout-s", String(s)], { encoding: "utf8" });
const node = (...a) => spawnSync(process.execPath, a, { encoding: "utf8" });
try {
	let w = wait();
	console.log("--- wait 1\n" + w.stdout);
	assert.equal(w.status, 0);
	assert.match(w.stdout, /"ev":"help","id":"H1"/);
	assert.match(w.stdout, /Specific question: Quale capitolo\?/);
	if (!/"ev":"settled"/.test(w.stdout)) { w = wait(); console.log("--- wait 1b\n" + w.stdout); }
	node(join(sup, "reply.mjs"), task, "H1", "Capitolo 1, file libri/kpi.md");
	w = wait();
	console.log("--- wait 2\n" + w.stdout);
	assert.match(w.stdout, /"ev":"delivered"/);
	const delivery = JSON.parse(readFileSync(join(task, "delivery.json"), "utf8"));
	assert.equal(delivery.status, "done");
	if (!/"ev":"settled"/.test(w.stdout)) { w = wait(); console.log("--- wait 2b\n" + w.stdout); }
	node(join(sup, "reply.mjs"), task, "msg", "LOOP");
	w = wait();
	console.log("--- wait 3\n" + w.stdout);
	assert.match(w.stdout, /"ev":"loop","tool":"read"/);
	if (!/"ev":"settled"/.test(w.stdout)) { w = wait(); console.log("--- wait 3b\n" + w.stdout); }
	node(join(sup, "reply.mjs"), task, "msg", "FAIL");
	w = wait();
	console.log("--- wait 4\n" + w.stdout);
	assert.match(w.stdout, /"ev":"tool_error","tool":"read"/);
	const ev = readFileSync(join(task, "events.jsonl"), "utf8");
	assert.match(ev, /"ev":"injected","file":"R1.md"/);
	// citation checker
	writeFileSync(join(work, "good.jsonl"), JSON.stringify({ claim: "Goodhart", file: "libri/kpi.md", quote: "quando una misura diventa un *obiettivo* smette di essere" }) + "\n");
	writeFileSync(join(work, "bad.jsonl"), JSON.stringify({ claim: "inventata", file: "libri/kpi.md", quote: "le misure diventano sempre obiettivi migliori" }) + "\n" + JSON.stringify({ claim: "fuori", file: "../task/task.md", quote: "xxxxxxxxxxxxxxxxxxxxxxxxxxx" }) + "\n");
	assert.equal(node(join(sup, "verify-citations.mjs"), join(work, "good.jsonl"), join(proj, "libri", "..")).status, 0);
	const bad = node(join(sup, "verify-citations.mjs"), join(work, "bad.jsonl"), proj);
	console.log(bad.stdout);
	assert.equal(bad.status, 1);
	assert.match(bad.stdout, /0\/2/);
	assert.match(bad.stdout, /outside the corpus root/);
	console.log("ok: help, reply, delivery, loop, tool error, citation checks");
} finally {
	writeFileSync(join(task, "stop"), "");
	setTimeout(() => { run.kill(); mock.kill(); process.exit(process.exitCode ?? 0); }, 4000);
}
