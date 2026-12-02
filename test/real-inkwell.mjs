// Real test: pi (RPC mode) + Inkpen + the real Inkwell, through a logging proxy.
// Usage: node test/real-inkwell.mjs <corpus folder> [workdir]
// Measures, for every request: prompt tokens, cached tokens, time, and checks the cache behaviour of
// /btw and of the in-place compaction. Read-only on the corpus (no bash/edit/write tools).
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..");
const corpus = process.argv[2];
if (!corpus) throw new Error("usage: node test/real-inkwell.mjs <corpus folder> [workdir]");
const work = process.argv[3] ?? join(tmpdir(), "inkpen-real");
const upstream = process.env.INKWELL_URL ?? "http://127.0.0.1:8085";
const model = process.env.INKPEN_TEST_MODEL ?? "inkwell/inkling-2-mini-precise";
rmSync(work, { recursive: true, force: true });
for (const d of ["agent", "sess"]) mkdirSync(join(work, d), { recursive: true });
writeFileSync(join(work, "agent/settings.json"), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: Number(process.env.INKPEN_TEST_KEEP ?? 1500) } }));

// logging proxy
const log = [];
const proxy = createServer(async (req, res) => {
	const chunks = [];
	for await (const c of req) chunks.push(c);
	const body = Buffer.concat(chunks);
	const t0 = Date.now();
	let ttft = 0;
	const r = await fetch(upstream + req.url, { method: req.method, headers: { "content-type": "application/json" }, body: req.method === "GET" ? undefined : body });
	const headers = Object.fromEntries([...r.headers].filter(([k]) => !["content-length", "content-encoding", "transfer-encoding"].includes(k)));
	res.writeHead(r.status, headers);
	let text = "";
	for await (const c of r.body) {
		if (!ttft) ttft = Date.now() - t0;
		text += Buffer.from(c).toString();
		res.write(c);
	}
	res.end();
	if (!req.url.includes("chat/completions")) return;
	const j = JSON.parse(body.toString());
	const usages = [...text.matchAll(/"usage"\s*:\s*(\{[^{}]*(\{[^{}]*\}[^{}]*)*\})/g)].map((m) => { try { return JSON.parse(m[1]); } catch { return null; } }).filter(Boolean);
	const u = usages.at(-1) ?? {};
	const last = j.messages.at(-1);
	const lastText = typeof last.content === "string" ? last.content : (last.content ?? []).map((p) => p.text ?? "").join("");
	const entry = { i: log.length, stream: j.stream !== false, messages: j.messages.length, prompt: u.prompt_tokens, cached: u.prompt_tokens_details?.cached_tokens, out: u.completion_tokens, ckpt: u.inkwell_checkpoints, marks: j.messages.flatMap((m, k) => (m.cache_control ? [k] : [])), ttft_ms: ttft, total_ms: Date.now() - t0, last: lastText.slice(0, 60).replace(/\s+/g, " ") };
	log.push(entry);
	console.error(`[req ${entry.i}] msgs=${entry.messages} prompt=${entry.prompt} cached=${entry.cached} out=${entry.out} ttft=${entry.ttft_ms}ms total=${entry.total_ms}ms stream=${entry.stream} marks=${JSON.stringify(entry.marks)} ckpt=${JSON.stringify(entry.ckpt)} | ${entry.last}`);
});
await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
const port = proxy.address().port;
const env = { ...process.env, PI_CODING_AGENT_DIR: join(work, "agent"), INKWELL_URL: `http://127.0.0.1:${port}` };

const piPkg = join(pkg, "node_modules/@earendil-works/pi-coding-agent");
const piCli = join(piPkg, JSON.parse(readFileSync(join(piPkg, "package.json"), "utf8")).bin.pi);
const pi = spawn(process.execPath, [piCli, "--offline", "--mode", "rpc", "-e", pkg, "--model", model, "--thinking", "low", "--tools", "read,grep,find,ls,corpus_search,web_fetch,save_rule,delegate", "--session-dir", join(work, "sess")], { cwd: corpus, env, stdio: ["pipe", "pipe", "inherit"] });

let compacting = false;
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
		if (ev.type === "compaction_start") compacting = true;
		if (ev.type === "compaction_end") compacting = false;
		for (const w of [...waiters]) if (w.pred(ev)) { waiters.splice(waiters.indexOf(w), 1); w.res(ev); }
	}
});
const TURN_MS = 15 * 60_000;
const wait = (pred, ms = TURN_MS) => new Promise((res, rej) => { waiters.push({ pred, res }); setTimeout(() => rej(new Error("timeout")), ms); });
const send = (o) => pi.stdin.write(JSON.stringify(o) + "\n");
const lastAnswer = () => {
	const end = [...events].reverse().find((e) => e.type === "agent_end");
	const msgs = end?.messages ?? [];
	const a = [...msgs].reverse().find((m) => m.role === "assistant");
	return (a?.content ?? []).filter((p) => p.type === "text").map((p) => p.text).join("").slice(0, 400);
};
const step = async (name, fn) => {
	const from = log.length;
	const t0 = Date.now();
	console.error(`\n== ${name}`);
	await fn();
	console.error(`== ${name}: ${((Date.now() - t0) / 1000).toFixed(1)} s, requests ${from}..${log.length - 1}`);
	return log.slice(from);
};
const settle = async () => {
	await new Promise((r) => setTimeout(r, 500));
	if (compacting) {
		console.error("(compattazione automatica in corso)");
		await wait((e) => e.type === "compaction_end");
	}
};
const turn = async (message) => {
	await settle();
	send({ type: "prompt", message });
	await wait((e) => e.type === "agent_end");
	await settle();
	console.error(`answer: ${lastAnswer()}`);
};

const results = {};
try {
	results.search = await step("corpus_search", () => turn("Usa corpus_search per trovare in questa cartella cosa si dice della North Star metric. Rispondi in 5 righe citando file:riga."));
	results.rule = await step("save_rule", () => turn("Salva come regola duratura: nel corso si dà del tu al lettore."));
	results.btw = await step("/btw", async () => {
		send({ type: "prompt", message: "/btw quale regola abbiamo salvato finora?" });
		await wait(() => log.length > 0 && log.at(-1).stream === false, TURN_MS);
		await new Promise((r) => setTimeout(r, 2000));
	});
	results.afterBtw = await step("turno dopo /btw", () => turn("In una riga: quale file hai citato per primo?"));
	results.compact = await step("compattazione", async () => {
		send({ type: "compact", id: "c1" });
		const r = await wait((e) => e.type === "response" && e.command === "compact", TURN_MS);
		console.error(`compact: ${JSON.stringify(r).slice(0, 300)}`);
	});
	results.afterCompact = await step("turno dopo la compattazione", () => turn("In una riga: qual è la regola sul tono?"));
} finally {
	pi.kill();
	proxy.close();
}

// checks
const ok = [];
const bad = [];
const check = (cond, msg) => (cond ? ok : bad).push(msg);
check(results.search.length >= 2, "corpus_search: almeno una chiamata di strumento e una risposta");
const isSummary = (r) => !r.stream && /about to be compacted/.test(r.last + "") || (!r.stream && r.last.startsWith("Stop the current task"));
const isBtw = (r) => !r.stream && r.last.startsWith("A side question");
const pct = (r) => (r?.prompt ? `${r.cached ?? 0}/${r.prompt} token in cache (${Math.round((100 * (r.cached ?? 0)) / r.prompt)}%)` : "nessun dato");
for (const r of log.filter((r) => isBtw(r) || isSummary(r))) {
	const prev = log[r.i - 1];
	check((r.cached ?? 0) >= prev.prompt * 0.9, `${isBtw(r) ? "/btw" : "riassunto in loco"} (req ${r.i}): ${pct(r)}, richiesta precedente ${prev.prompt} token`);
	const next = log[r.i + 1];
	if (next) check((next.cached ?? 0) >= next.prompt * 0.3, `richiesta dopo (req ${next.i}): ${pct(next)}`);
}
check(log.some(isBtw), "/btw inviato");
check(log.some(isSummary), "almeno un riassunto in loco");
writeFileSync(join(work, "requests.json"), JSON.stringify(log, null, 1));
console.log(`\nOK:\n- ${ok.join("\n- ")}\n${bad.length ? `NON OK:\n- ${bad.join("\n- ")}` : "tutto ok"}\nlog: ${join(work, "requests.json")}`);
process.exit(bad.length ? 1 : 0);
