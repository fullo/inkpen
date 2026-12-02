// End-to-end: real pi (RPC mode) + Inkpen + mock Inkwell. Usage: node test/e2e-rpc.mjs <workdir>
// Runs a scripted session, then checks the requests the mock received and the session file.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..");
const work = process.argv[2] ?? "/tmp/inkpen-e2e";
rmSync(work, { recursive: true, force: true });
for (const d of ["agent", "proj/.pi", "proj/libri", "sess"]) mkdirSync(join(work, d), { recursive: true });
// global settings: recent pi versions ignore project settings until the project is trusted
const settings = JSON.stringify({ compaction: { enabled: true, reserveTokens: 1000, keepRecentTokens: 600 } });
writeFileSync(join(work, "proj/.pi/settings.json"), settings);
writeFileSync(join(work, "agent/settings.json"), settings);
writeFileSync(join(work, "proj/libri/kpi.md"), "# Goodhart\nQuando una misura diventa un obiettivo smette di essere una buona misura.\n");
const log = join(work, "requests.jsonl");
const port = 18000 + Math.floor(Math.random() * 1000);
const env = { ...process.env, MOCK_PORT: String(port), MOCK_LOG: log, PI_CODING_AGENT_DIR: join(work, "agent"), INKWELL_URL: `http://127.0.0.1:${port}` };

const mock = spawn(process.execPath, [join(here, "mock-inkwell.mjs")], { env, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 500));
// run pi's CLI through node: node_modules/.bin/pi is a shell script on Windows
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
const turn = async (message) => {
	send({ type: "prompt", message });
	await wait((e) => e.type === "agent_end");
	await new Promise((r) => setTimeout(r, 300));
	if (events.at(-1)?.type === "compaction_start" || events.some((e) => e.type === "compaction_start" && !events.some((f) => f.type === "compaction_end" && events.indexOf(f) > events.indexOf(e)))) {
		await wait((e) => e.type === "compaction_end");
	}
};

try {
	await turn(`RULE: Tono informale, dare del tu al lettore`);
	await turn(`FETCH: http://127.0.0.1:${port}/page`);
	await turn(`SEARCH: misura obiettivo Goodhart`);
	send({ type: "prompt", message: "/btw qual è la regola sul tono?" });
	await new Promise((r) => setTimeout(r, 1500));
	await turn(`DELEGATE: SEARCH: Goodhart misura`);
	for (let i = 1; i <= 9; i++) await turn(`scrivi il capitolo ${i}`);
} finally {
	pi.kill();
	mock.kill();
}

const reqs = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const tools = reqs[0].tools.map((t) => t.function.name);
assert.ok(["save_rule", "web_fetch", "corpus_search"].every((t) => tools.includes(t)), `tools: ${tools}`);

const text = (c) => (typeof c === "string" ? c : c.map((p) => p.text ?? "").join(""));
const fetched = reqs.flatMap((r) => r.messages).find((m) => m.role === "tool" && text(m.content).includes("Contenuto utile"));
assert.ok(fetched, "web_fetch result reached the model");
assert.doesNotMatch(text(fetched.content), /tracking\(\)|menu menu|<p>/, "no HTML, scripts or menus");
const found = reqs.flatMap((r) => r.messages).find((m) => m.role === "tool" && text(m.content).includes("libri/kpi.md:1"));
assert.ok(found, "corpus_search result with file:line");

// /btw: one non-streaming request = previous request (+ last answer) + the question; never in later requests
const btwIdx = reqs.findIndex((r) => r.stream === false && text(r.messages.at(-1).content).includes("A side question"));
assert.ok(btwIdx > 0, "/btw request sent");
const btw = reqs[btwIdx];
assert.deepEqual(btw.messages.slice(0, reqs[btwIdx - 1].messages.length), reqs[btwIdx - 1].messages.map((m) => { const { cache_control, ...rest } = m; return rest; }), "/btw extends the cached request");
assert.ok(btw.messages.every((m) => !m.cache_control), "no marks in /btw");
assert.equal(btw.messages.at(-2).role, "assistant", "/btw sees the last answer");
assert.ok(!reqs.slice(btwIdx + 1).some((r) => r.messages.some((m) => text(m.content ?? "").includes("qual è la regola"))), "/btw stays out of the conversation");

// delegate: a child pi ran the task; only its report came back
const delegated = reqs.flatMap((r) => r.messages).find((m) => m.role === "tool" && text(m.content).startsWith("ok."));
const childReq = reqs.find((r) => r.messages.some((m) => m.role === "user" && text(m.content) === "SEARCH: Goodhart misura"));
assert.ok(childReq, "child session sent its own request");
assert.ok(!childReq.tools.some((t) => t.function.name === "delegate"), "no nested delegate");
assert.ok(childReq.tools.every((t) => !["bash", "edit", "write"].includes(t.function.name)), "child is read-only");
assert.ok(delegated, "delegate report returned as a tool result");

// in-place summaries: non-streaming requests that extend the previous request
const summaries = reqs.map((r, i) => [r, i]).filter(([r]) => r.stream === false && text(r.messages.at(-1).content).includes("about to be compacted"));
assert.ok(summaries.length >= 1, "at least one in-place summary");
for (const [s, i] of summaries) {
	const prev = reqs[i - 1];
	assert.deepEqual(s.messages.slice(0, -1), prev.messages.map((m) => { const { cache_control, ...rest } = m; return rest; }), "summary request = previous request (without marks) + one message");
	assert.ok(s.messages.every((m) => !m.cache_control), "no marks in side requests");
	assert.deepEqual(s.tools, prev.tools);
	assert.equal(s.reasoning_effort, prev.reasoning_effort);
	assert.match(text(s.messages.at(-1).content), /about to be compacted/);
}
// pi's own summarizer never ran (it sends <conversation> blocks)
assert.ok(!reqs.some((r) => r.messages.some((m) => text(m.content ?? "").includes("<conversation>"))), "pi's serializing summarizer was not used");

// after compaction: [system][head verbatim][summary with the rules]...
const after = reqs[summaries.at(-1)[1] + 1];
assert.equal(after.messages[0].content, reqs[0].messages[0].content, "same system prompt");
const plain = (m) => { const { cache_control, ...rest } = m; return rest; };
assert.deepEqual(plain(after.messages[1]), plain(reqs[0].messages[1]), "first user message kept verbatim");
const sumMsg = after.messages.find((m) => m.role === "user" && text(m.content).includes("compacted into the following summary"));
assert.ok(sumMsg, "summary message present");
assert.match(text(sumMsg.content), /Fixed rules[\s\S]*Tono informale/);
assert.match(text(sumMsg.content), /riassunto del finto Inkwell/);
const headLen = after.messages.indexOf(sumMsg) - 1;
assert.deepEqual(after.messages.slice(0, headLen + 1), reqs[summaries.at(-1)[1] - 1].messages.slice(0, headLen + 1), "system + head identical before and after compaction: still cached");

// checkpoints (Inkwell 0.4): one mark, at the end of the head; none in delegated sessions
const marks = (r) => r.messages.flatMap((m, k) => (m.cache_control ? [k] : []));
if (process.env.MOCK_CHECKPOINTS === "0") {
	assert.ok(reqs.every((r) => marks(r).length === 0), "no marks for a server without checkpoints");
} else {
	assert.ok(reqs.every((r) => marks(r).length <= 1), "at most one mark per request");
	assert.deepEqual(marks(after), [headLen], "after compaction the mark closes the head, right before the summary");
	assert.deepEqual(marks(reqs[summaries.at(-1)[1] - 1]), [headLen], "the same head end was marked before the compaction");
	const firstSummary = summaries[0][1];
	assert.ok(reqs.slice(1, firstSummary).some((r) => r.stream !== false && marks(r).length === 1), "head marked before the first compaction");
	const afterFirst = reqs[firstSummary + 1];
	const firstHeadEnd = afterFirst.messages.findIndex((m) => m.role === "user" && text(m.content).includes("compacted into the following summary")) - 1;
	assert.deepEqual(marks(reqs[firstSummary - 1]), [firstHeadEnd], "the head marked before the first compaction is the head it kept");
	assert.equal(marks(childReq).length, 0, "no marks from the delegated session");
}

const sessFile = readdirSync(join(work, "sess"), { recursive: true }).find((f) => String(f).endsWith(".jsonl"));
const entries = readFileSync(join(work, "sess", String(sessFile)), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const comp = entries.filter((e) => e.type === "compaction");
assert.ok(comp.every((c) => c.details?.inkpen?.method === "in-place"));
console.log(`ok: ${reqs.length} requests, ${summaries.length} in-place summaries, head of ${headLen} messages kept, ${comp.length} compactions`);
