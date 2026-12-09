import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkpointsOf, completionText, inPlaceRequest, insertHead, markHeadEnd, pickHead, rulesBlock } from "../src/compaction.ts";
import { chunkText, search } from "../src/corpus.ts";
import { htmlToMarkdown, selectSections } from "../src/fetch.ts";
import { modeOfModelId, type Profile, providerModels, rereadSeconds, supportsCheckpoints } from "../src/inkwell.ts";
import { decodeAt, decodeLine, tokensForSpeed } from "../src/speed.ts";

// measures from inkwell-profile.json on TELETRAN-1 (2 Dec 2026), KV "mix"
const profile: Profile = {
	kv: "mix",
	current_mode: "precise",
	contexts: { precise: 131072, fast: 262144, ultra_fast: null },
	measured: {
		precise: { runs: [
			{ ctx: 32768, kv: "q8", prefill: 256, decode: 39.3 },
			{ ctx: 32768, kv: "mix", prefill: 256, decode: 39.5 },
			{ ctx: 131072, kv: "mix", prefill: 192, decode: 26.8 },
		] },
		fast: { runs: [
			{ ctx: 32768, kv: "mix", prefill: 465, decode: 55.3 },
			{ ctx: 131072, kv: "mix", prefill: 387, decode: 37.8 },
			{ ctx: 262144, kv: "mix", prefill: 314, decode: 26.7 },
		] },
	},
};

const msg = (role: string, text: string, extra: object = {}) => ({ role, content: [{ type: "text", text }], timestamp: 0, ...extra });
const est = (m: any) => Math.ceil(JSON.stringify(m.content).length / 4);

test("head: whole first exchange, cut before an assistant or user message", () => {
	const entries = [
		{ id: "m0", type: "model_change" },
		{ id: "u1", type: "message", message: msg("user", "write chapter 1 from the book") },
		{ id: "a1", type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "read", arguments: {} }] } },
		{ id: "r1", type: "message", message: msg("toolResult", "B".repeat(4000)) },
		{ id: "a2", type: "message", message: msg("assistant", "done reading") },
		{ id: "u2", type: "message", message: msg("user", "now chapter 2") },
		{ id: "a3", type: "message", message: msg("assistant", "x".repeat(400)) },
	] as any;
	const all = pickHead(entries, "a3", 100000, est);
	assert.deepEqual(all.ids, ["u1", "a1", "r1", "a2"]); // u2 is answered by the kept a3: it is not part of the head
	// a budget that ends inside the tool call/result pair falls back to a valid cut
	const small = pickHead(entries, "a3", 900, est);
	assert.deepEqual(small.ids, ["u1"]);
	// never reaches the first kept entry
	assert.deepEqual(pickHead(entries, "a2", 100000, est).ids, ["u1", "a1", "r1"]);
});

test("head goes back right before the compaction summary", () => {
	const head = [msg("user", "task")] as any;
	const msgs = [{ role: "compactionSummary", summary: "s" }, msg("user", "recent")] as any;
	const out = insertHead(msgs, head) as any[];
	assert.equal(out.length, 3);
	assert.equal(out[0].content[0].text, "task");
	assert.equal(insertHead([msg("user", "x")] as any, head), undefined);
});

test("in-place request keeps the cached prefix byte for byte", () => {
	const last = { model: "inkling-2-mini-precise", messages: [{ role: "system", content: "S" }, { role: "user", content: "U" }], tools: [{ type: "function" }], reasoning_effort: "low", stream: true, stream_options: { include_usage: true }, max_tokens: 16384 };
	const body = inPlaceRequest(last, "summarize") as any;
	assert.deepEqual(body.messages.slice(0, 2), last.messages);
	assert.deepEqual(body.messages[2], { role: "user", content: "summarize" });
	assert.deepEqual(body.tools, last.tools);
	assert.equal(body.reasoning_effort, "low");
	assert.equal(body.stream, false);
	assert.equal(body.stream_options, undefined);
	assert.equal(last.messages.length, 2, "the captured payload is not modified");
	assert.equal(completionText({ choices: [{ message: { content: "  ## Goal\nx " } }] }), "## Goal\nx");
	assert.match(rulesBlock([{ text: "Tono informale", at: 0 }]), /1\. Tono informale/);
});

test("generation speed against context, from the profile", () => {
	const p = decodeLine(profile, "precise")!;
	assert.ok(Math.abs(decodeAt(p, 32768) - 39.5) < 0.6);
	assert.ok(Math.abs(decodeAt(p, 131072) - 26.8) < 0.3);
	const at1m = decodeAt(p, 1_000_000);
	assert.ok(at1m > 5 && at1m < 8, `precise at 1M: ${at1m}`);
	const f = decodeLine(profile, "fast")!;
	assert.ok(Math.abs(decodeAt(f, 262144) - 26.7) < 1);
	const budget = tokensForSpeed(p, 25);
	assert.ok(budget > 140000 && budget < 165000, `precise budget at 25 tok/s: ${budget}`);
	assert.ok(Math.abs(rereadSeconds(profile, "precise", 131072)! - 131072 / 192) < 1);
});

test("provider models follow the server's contexts", () => {
	const ms = providerModels(profile);
	assert.deepEqual(ms.map((m) => [m.id, m.contextWindow]), [
		["inkling-2-mini-precise", 131072],
		["inkling-2-mini-fast", 262144],
		["inkling-2-mini", 262144],
	]);
	assert.equal(modeOfModelId("inkling-2-mini-ultra-fast"), "ultra_fast");
	assert.equal(modeOfModelId("inkling-2-mini"), "auto");
	assert.ok(providerModels(undefined).length >= 3);
});

test("web page to Markdown: main text, no scripts or menus", () => {
	const html = `<!doctype html><html><head><title>KPI e OKR</title><style>.x{}</style><script>var a=1</script></head>
	<body><nav><a href="/">Home</a> <a href="/blog">Blog</a></nav><main><article><h1>KPI e OKR</h1>
	<p>${"I KPI misurano la salute di un processo, gli OKR orientano il cambiamento. ".repeat(8)}</p>
	<h2>Differenze</h2><p>${"Un KPI resta stabile nel tempo; un OKR dura un trimestre. ".repeat(6)}</p>
	<p><a href="/fonti">fonti</a> <img src="x.png" alt="schema"></p></article></main><footer>© 2026</footer></body></html>`;
	const { title, markdown } = htmlToMarkdown(html, "https://example.org/post");
	assert.equal(title, "KPI e OKR");
	assert.match(markdown, /## Differenze/);
	assert.doesNotMatch(markdown, /var a=1|\.x\{\}/);
	assert.match(markdown, /https:\/\/example\.org\/fonti/);
	assert.ok(markdown.length < html.length);
});

test("query keeps the matching sections", () => {
	const md = `intro breve\n\n# Storia\n${"anni ottanta ".repeat(50)}\n\n# Trimestre\nGli OKR durano un trimestre.\n\n# Altro\n${"varie ".repeat(50)}`;
	const out = selectSections(md, "OKR trimestre", 400);
	assert.match(out, /Gli OKR durano un trimestre/);
	assert.doesNotMatch(out, /anni ottanta/);
});

test("corpus search finds passages with file and line", () => {
	const root = mkdtempSync(join(tmpdir(), "inkpen-"));
	mkdirSync(join(root, "kpi", "capitoli"), { recursive: true });
	writeFileSync(join(root, "kpi", "capitoli", "1.md"), `# La cultura del KPI\nTesto introduttivo.\n\n## Goodhart\nQuando una misura diventa un obiettivo, cessa di essere una buona misura.\n`);
	writeFileSync(join(root, "kpi", "capitoli", "2.md"), `# Bias e rumore\nIl rumore è variabilità indesiderata nei giudizi.\n`);
	writeFileSync(join(root, "lezione.vtt"), `WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\nParliamo della legge di Goodhart e delle metriche.\n`);
	const r = search(root, "legge di Goodhart", 5);
	assert.equal(r.files, 3);
	assert.ok(r.hits.length >= 2);
	const files = r.hits.map((h) => `${h.file}:${h.line}`);
	assert.ok(files.some((f) => f.endsWith("1.md:4")), files.join(", "));
	assert.ok(files.includes("lezione.vtt:1"));
	assert.equal(chunkText("a.vtt", "WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nciao")[0].text, "ciao");
});

test("checkpoint mark at the end of the head (Inkwell 0.4)", () => {
	const payload = {
		model: "inkling-2-mini-precise",
		messages: [
			{ role: "system", content: "s" },
			{ role: "user", content: "task" },
			{ role: "assistant", content: "", tool_calls: [{ id: "c", type: "function", function: { name: "read", arguments: "{}" } }] },
			{ role: "tool", tool_call_id: "c", content: "book" },
			{ role: "user", content: "next" },
		],
	};
	const head = [{ role: "user" }, { role: "assistant" }, { role: "toolResult" }];
	const marked = markHeadEnd(payload, head) as { messages: Record<string, unknown>[] };
	assert.deepEqual(marked.messages[3].cache_control, { type: "ephemeral" });
	assert.equal(marked.messages.filter((m) => m.cache_control).length, 1);
	assert.equal((payload.messages[3] as Record<string, unknown>).cache_control, undefined, "input untouched");
	// nothing after the head, or roles that do not line up: no mark
	assert.equal(markHeadEnd({ messages: payload.messages.slice(0, 4) }, head), undefined);
	assert.equal(markHeadEnd(payload, [{ role: "user" }, { role: "user" }]), undefined);
	assert.deepEqual(checkpointsOf({ inkwell_checkpoints: [2393] }), [2393]);
	assert.equal(checkpointsOf({ prompt_tokens: 3 }), undefined);
	assert.equal(supportsCheckpoints({ side_branches: true }), true);
	assert.equal(supportsCheckpoints(profile), false);
});

test("headBudget: leaves room for summary and recent messages (9/12: 64K window)", async () => {
	const { headBudget } = await import("../src/compaction.ts");
	// 64K: room = 65536 - 16384 - keepRecent - 8192; the smaller of that and the share wins
	assert.equal(headBudget(65536, 0.25, 16384, 20000), 16384);
	assert.equal(headBudget(65536, 0.5, 16384, 20000), 20960);
	assert.equal(headBudget(65536, 0.25, 16384, 40000), 960);
	assert.equal(headBudget(32768, 0.25, 16384, 20000), 0);
	assert.equal(headBudget(262144, 0.25, 16384, 20000), 65536);
	assert.equal(headBudget(20000, 0.25, 1000, 600), 5000, "small test windows: the summary room follows reserveTokens");
});

test("tokenRatio: real / estimated, clamped to [1, 3]", async () => {
	const { tokenRatio } = await import("../src/compaction.ts");
	assert.equal(tokenRatio(28221, 14000), 28221 / 14000);
	assert.equal(tokenRatio(undefined, 100), 1);
	assert.equal(tokenRatio(50, 100), 1);
	assert.equal(tokenRatio(1000, 100), 3);
});
