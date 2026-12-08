// A scripted stand-in for Inkwell's chat endpoint, for the supervisor dry run (no GPU, no model).
// User message "ASK" -> the model calls ask_supervisor (blocked) and stops.
// "REPLY H1 ..."     -> the model calls deliver.
// "LOOP"             -> the model calls read on the same file three times, then answers.
// "FAIL"             -> the model reads a missing file (a tool error), then answers.
import { createServer } from "node:http";
const port = Number(process.env.MOCK_PORT ?? 18185);
const profile = { policy: "auto", current_mode: "precise", cached_tokens: 0, kv: "mix", contexts: { precise: 32768, fast: 65536, ultra_fast: null },
	models: { auto: "inkling-2-mini", fast: "inkling-2-mini-fast", precise: "inkling-2-mini-precise", ultra_fast: "inkling-2-mini-ultra-fast" },
	measured: { precise: { runs: [{ ctx: 32768, kv: "mix", prefill: 811, decode: 44.8 }] } } };
const text = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p.text ?? "").join("") : "");
createServer((req, res) => {
	let data = "";
	req.on("data", (d) => (data += d));
	req.on("end", () => {
		if (req.url === "/v1/inkwell/profile") return res.end(JSON.stringify(profile));
		if (req.url === "/v1/models") return res.end(JSON.stringify({ object: "list", data: [] }));
		if (req.url !== "/v1/chat/completions") { res.statusCode = 404; return res.end("{}"); }
		const body = JSON.parse(data);
		const msgs = body.messages;
		const lastUserIdx = msgs.map((m) => m.role).lastIndexOf("user");
		const u = text(msgs[lastUserIdx]?.content);
		const toolsSince = msgs.slice(lastUserIdx + 1).filter((m) => m.role === "tool").length;
		const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, prompt_tokens_details: { cached_tokens: 50 } };
		if (!body.stream) return res.end(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage }));
		res.setHeader("content-type", "text/event-stream");
		const send = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
		const tool = (name, args) => { send({ role: "assistant", tool_calls: [{ index: 0, id: `call_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }); send({}, "tool_calls"); };
		const say = (t) => { send({ role: "assistant", content: t }); send({}, "stop"); };
		if (u.includes("REPLY H1") && toolsSince === 0) tool("deliver", { status: "done", summary: "Scheda scritta.", files: ["scheda.jsonl"], checks: "node verify-citations.mjs scheda.jsonl libri", doubts: "" });
		else if (u.includes("ASK") && toolsSince === 0) tool("ask_supervisor", { step: "lettura capitolo 1", question: "Quale capitolo?", tried: "nessun capitolo indicato nel compito", blocked: true });
		else if (u.includes("LOOP") && toolsSince < 3) tool("read", { path: "libri/kpi.md" });
		else if (u.includes("FAIL") && toolsSince === 0) tool("read", { path: "non-esiste.md" });
		else say("fatto");
		res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [], usage })}\n\n`);
		res.end("data: [DONE]\n\n");
	});
}).listen(port, "127.0.0.1");
