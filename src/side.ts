/**
 * Side work that does not grow the main conversation.
 *
 * /btw: a question about the conversation, answered from Inkwell's cache and never added to the history.
 * delegate: a task run in a fresh pi process with a short context; only its summary enters the conversation.
 */

import { spawn } from "node:child_process";

type Msg = { role: string; content?: unknown; stopReason?: string };

/**
 * The last assistant message in the OpenAI shape pi sends it in, so that the question follows the answer the
 * user just read (and, when the rendering matches what was generated, Inkwell reuses those tokens too).
 */
export function assistantAsOpenAI(m: Msg | undefined): Record<string, unknown> | undefined {
	if (!m || m.role !== "assistant" || !Array.isArray(m.content)) return undefined;
	const blocks = m.content as Array<Record<string, any>>;
	if (blocks.some((b) => b.type === "toolCall")) return undefined; // the turn is not finished
	const text = blocks
		.filter((b) => b.type === "text" && typeof b.text === "string" && b.text.trim())
		.map((b) => b.text)
		.join("");
	const thinking = blocks.filter((b) => b.type === "thinking" && b.thinking?.trim());
	const out: Record<string, unknown> = { role: "assistant" };
	if (text) out.content = text;
	if (thinking.length) out[thinking[0].thinkingSignature || "reasoning_content"] = thinking.map((b) => b.thinking).join("\n");
	return text || thinking.length ? out : undefined;
}

export const BTW_INSTRUCTION = (q: string) =>
	`A side question from the user. Answer it briefly from what is already in this conversation; do not call tools. The answer is shown to the user and then discarded: it is not part of the conversation and changes nothing in the current task.\n\nQuestion: ${q}`;

export const DELEGATE_PROMPT = `You are a reader working for another agent that has a long conversation and little room left in its context. Do the task below using the tools you have (corpus_search first, then read only the lines you need). Then answer with a compact report, at most about 800 words:
- the findings, each with its source as file:line (or URL);
- what you could not find or verify.
Do not include long quotations: the other agent can read the lines you cite. Write in the language of the task.`;

export interface DelegateResult {
	text: string;
	turns: number;
	inputTokens: number;
	exitCode: number | null;
	stderr: string;
}

/** Split a JSONL stream on LF only (pi's JSON mode; Unicode separators may appear inside strings). */
function lines(onLine: (l: string) => void) {
	let buf = "";
	return (chunk: Buffer) => {
		buf += chunk.toString("utf8");
		let i: number;
		while ((i = buf.indexOf("\n")) >= 0) {
			const l = buf.slice(0, i).replace(/\r$/, "");
			buf = buf.slice(i + 1);
			if (l) onLine(l);
		}
	};
}

/**
 * Run `task` in a separate pi process (JSON mode, no session file), same model and thinking level, read-only tools.
 * The child loads Inkpen too (for corpus_search and web_fetch) with INKPEN_CHILD=1, which turns off delegate,
 * the speed budget and the in-place compaction there.
 */
export function runDelegate(opts: {
	task: string;
	cwd: string;
	model: string;
	thinking: string;
	extensionPath: string;
	tools: string[];
	signal?: AbortSignal;
	onProgress?: (s: string) => void;
}): Promise<DelegateResult> {
	const cli = process.argv[1];
	const args = [
		cli,
		"--mode",
		"json",
		"--no-session",
		"--offline",
		"--no-extensions",
		"--no-skills",
		"--model",
		opts.model,
		"--thinking",
		opts.thinking,
		"--tools",
		opts.tools.join(","),
		"-e",
		opts.extensionPath,
		"--append-system-prompt",
		DELEGATE_PROMPT,
		"-p",
		opts.task,
	];
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, args, {
			cwd: opts.cwd,
			env: { ...process.env, INKPEN_CHILD: "1" },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let text = "";
		let turns = 0;
		let inputTokens = 0;
		let stderr = "";
		child.stdout.on(
			"data",
			lines((l) => {
				let ev: any;
				try {
					ev = JSON.parse(l);
				} catch {
					return;
				}
				if (ev.type === "turn_end") {
					turns++;
					const u = ev.message?.usage;
					if (u) inputTokens = Math.max(inputTokens, (u.input ?? 0) + (u.cacheRead ?? 0));
				}
				if (ev.type === "tool_execution_start") opts.onProgress?.(`${ev.toolName} ${JSON.stringify(ev.args ?? {}).slice(0, 80)}`);
				if (ev.type === "message_end" && ev.message?.role === "assistant") {
					const t = (ev.message.content ?? [])
						.filter((c: any) => c.type === "text")
						.map((c: any) => c.text)
						.join("")
						.trim();
					if (t) text = t;
				}
			}),
		);
		child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-4000)));
		const abort = () => child.kill();
		opts.signal?.addEventListener("abort", abort, { once: true });
		child.on("error", reject);
		child.on("close", (code) => {
			opts.signal?.removeEventListener("abort", abort);
			resolve({ text, turns, inputTokens, exitCode: code, stderr });
		});
	});
}
