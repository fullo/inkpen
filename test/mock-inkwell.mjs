// A stand-in for Inkwell, for end-to-end tests: same endpoints and response shapes (server.rs), scripted answers.
// It logs every chat request body to $MOCK_LOG (one JSON per line) and reports cached_tokens as the common
// prefix (in characters / 4) with the previous request, like Inkwell's prefix cache.
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

const port = Number(process.env.MOCK_PORT ?? 18085);
const log = process.env.MOCK_LOG ?? "/tmp/mock-inkwell.jsonl";
const precise = Number(process.env.MOCK_CTX_PRECISE ?? 6000);
let prev = "";

const profile = {
	policy: "auto", current_mode: "precise", cached_tokens: 0, kv: "mix",
	contexts: { precise, fast: precise * 2, ultra_fast: null },
	models: { auto: "inkling-2-mini", fast: "inkling-2-mini-fast", precise: "inkling-2-mini-precise", ultra_fast: "inkling-2-mini-ultra-fast" },
	// Inkwell 0.4 checkpoints (MOCK_CHECKPOINTS=0: an older server)
	...(process.env.MOCK_CHECKPOINTS === "0" ? {} : { side_branches: true, checkpoints: { max_marks: 4, ram_states: 4 } }),
	measured: { precise: { runs: [ { ctx: 32768, kv: "mix", prefill: 256, decode: 39.5 }, { ctx: 131072, kv: "mix", prefill: 192, decode: 26.8 } ] } },
};

const text = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p.text ?? "").join("") : "");

createServer((req, res) => {
	let data = "";
	req.on("data", (d) => (data += d));
	req.on("end", () => {
		if (req.url === "/v1/inkwell/profile") return res.end(JSON.stringify(profile));
		if (req.url === "/v1/models") return res.end(JSON.stringify({ object: "list", data: [] }));
		if (req.url === "/page") {
			res.setHeader("content-type", "text/html");
			return res.end(`<html><head><title>Pagina</title><script>tracking()</script></head><body><nav>menu menu</nav><article><h1>Titolo</h1><p>${"Contenuto utile della pagina. ".repeat(20)}</p></article></body></html>`);
		}
		if (req.url !== "/v1/chat/completions") { res.statusCode = 404; return res.end("{}"); }
		const body = JSON.parse(data);
		appendFileSync(log, JSON.stringify(body) + "\n");
		const rendered = JSON.stringify([body.tools, body.reasoning_effort, body.messages]);
		// the prefix shared with the previous request, ignoring the closing brackets of the arrays
		let i = 0;
		while (i < rendered.length && i < prev.length && rendered[i] === prev[i]) i++;
		const cached = Math.floor(i / 4);
		const promptTokens = Math.floor(rendered.length / 4);
		prev = rendered;
		const msgs = body.messages;
		const last = msgs[msgs.length - 1];
		const lastUser = [...msgs].reverse().find((m) => m.role === "user");
		const usage = { prompt_tokens: promptTokens, completion_tokens: 20, total_tokens: promptTokens + 20, prompt_tokens_details: { cached_tokens: cached } };
		if (profile.side_branches) {
			// one restorable state per mark, at a fake token position
			usage.inkwell_checkpoints = msgs.flatMap((m, k) => (m.cache_control ? [Math.floor(JSON.stringify(msgs.slice(0, k + 1)).length / 4)] : []));
		}

		if (!body.stream) {
			const q = text(last.content);
			const content = q.includes("conversation is about to be compacted")
				? "## Goal\nScrivere il corso (riassunto del finto Inkwell)\n## Next Steps\n1. continuare"
				: q.includes("A side question from the user")
					? "risposta btw dal finto Inkwell"
					: "risposta";
			return res.end(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage }));
		}
		res.setHeader("content-type", "text/event-stream");
		const send = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
		const u = text(lastUser?.content);
		const tool = (name, args) => {
			send({ role: "assistant", tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
			send({}, "tool_calls");
		};
		// BADCALL: Inkwell (with fullo/inkwell#37) cannot read the tool call ("timeout" outside "args", one brace too many: seen on the
		// PC on 8/12) and ends the stream with an error that carries the raw text; once the model has been told,
		// it answers normally
		if (u.startsWith("BADCALL:")) {
			if (last.role === "user" && !u.includes("could not be read")) {
				send({ role: "assistant", reasoning_content: "I will run the tests." });
				res.write(`data: ${JSON.stringify({ error: { message: 'tool call JSON is not valid (trailing characters at line 1 column 60); raw text of the tool call: {"name":"bash","args":{"command":"npm test"},"timeout":120}}' } })}\n\ndata: [DONE]\n\n`);
				return res.end();
			}
		}
		const lastText = text(last.content);
		if (last.role === "user" && lastText.includes("could not be read")) {
			send({ role: "assistant", content: "corretto" });
			send({}, "stop");
			res.write("data: [DONE]\n\n");
			return res.end();
		}
		// STALE: a script of bash calls, one per line after the mark, whatever the results say
		const script = u.startsWith("STALE:") ? u.slice(6).trim().split("\n") : [];
		const done = msgs.slice(msgs.lastIndexOf(lastUser) + 1).filter((m) => m.role === "tool").length;
		if (done < script.length) tool("bash", { command: script[done] });
		else if (last.role === "user" && u.startsWith("RULE:")) tool("save_rule", { rule: u.slice(5).trim() });
		else if (last.role === "user" && u.startsWith("FETCH:")) tool("web_fetch", { url: u.slice(6).trim() });
		else if (last.role === "user" && u.startsWith("DELEGATE:")) tool("delegate", { task: u.slice(9).trim() });
		else if (last.role === "user" && u.startsWith("SEARCH:")) tool("corpus_search", { query: u.slice(7).trim() });
		else if (last.role === "user" && u.startsWith("BASH:")) tool("bash", { command: u.slice(5).trim() });
		else if (last.role === "user" && (u.startsWith("LOOP:") || u.startsWith("REPEAT:"))) {
			// LOOP: a thinking loop; REPEAT: an answer that repeats itself (seen with the real model on 4/12)
			const field = u.startsWith("LOOP:") ? "reasoning_content" : "content";
			// streamed slowly like a model: Inkpen should warn, then stop it
			const piece = "Wait, let me re-check the parser: the token after the header switches the mode, so the test should pass. ";
			let k = 0;
			const timer = setInterval(() => {
				if (res.destroyed || k >= 200) {
					clearInterval(timer);
					if (!res.destroyed) {
						send({ content: "fine del loop" });
						send({}, "length");
						res.end("data: [DONE]\n\n");
					}
					return;
				}
				if (k === 0) send({ role: "assistant", [field]: piece });
				else send({ [field]: piece });
				k++;
			}, 10);
			res.on("close", () => clearInterval(timer));
			return;
		}
		else {
			// filler of distinct 10-letter words: as long as before, but not a repetition for Inkpen's loop watch
			send({ role: "assistant", content: `ok. ${Array.from({ length: Number(process.env.MOCK_FILL ?? 150) }, (_, i) => `${((i + 1) * 7919).toString(36).padStart(10, "r")} `).join("")}` });
			send({}, "stop");
		}
		res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [], usage })}\n\n`);
		res.end("data: [DONE]\n\n");
	});
}).listen(port, "127.0.0.1", () => console.log(`mock inkwell on ${port}`));
