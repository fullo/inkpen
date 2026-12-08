/**
 * Supervisor link: a pi extension that lets a master agent (for example Claude Code) supervise this pi session
 * through files in one task folder, as in "Stop Wasting Your Tokens" (arXiv 2510.26585), with the help inbox of
 * Francesco's supervision prompt. It works the same in an interactive pi and in `pi --mode rpc`.
 *
 * Folder (INKPEN_SUPERVISOR_DIR, absolute):
 *   events.jsonl     one short line per notable event, written here, read by the master (wait.mjs)
 *   status.json      current state: running or idle, turns, errors, loops, pending question
 *   help/Hn.md       questions from pi (tool ask_supervisor), written as .tmp then renamed
 *   replies/Rn.md    answers from the master; this extension injects them as "REPLY Hn" and renames them .done
 *   replies/Mn.md    other messages from the master (new step, correction); injected the same way
 *   delivery.json    the final report in a fixed format (tool deliver)
 *
 * Issue mode (INKPEN_SUPERVISOR_ISSUE="owner/repo#n", needs the GitHub CLI `gh` logged in): questions and the
 * delivery are also posted as comments on that issue, and every 20 s the issue is read for new comments that start
 * with "REPLY Hn" or "MASTER"; they are dropped into replies/ and injected like the files above. No model involved.
 *
 * Rules without a model (from the paper's filter): a tool error, the same tool call three times in a row, the end
 * of a run and a delivery are written to events.jsonl; nothing else is. The master reads only those lines.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, watch, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { execFile } from "node:child_process";

const LOOP_REPEATS = 3;

export default function supervisor(pi: ExtensionAPI) {
	const dir = process.env.INKPEN_SUPERVISOR_DIR;
	if (!dir || !isAbsolute(dir)) return; // not supervised: the extension does nothing
	for (const d of ["help", "replies"]) mkdirSync(join(dir, d), { recursive: true });

	const st = { state: "idle", turns: 0, toolCalls: 0, errors: 0, loops: 0, pending: null as string | null, asked: 0, delivered: false, contextTokens: 0 };
	const recent: string[] = [];
	let idle = true;
	let ctxRef: ExtensionContext | undefined;

	const now = () => new Date().toISOString();
	const event = (o: Record<string, unknown>) => appendFileSync(join(dir, "events.jsonl"), JSON.stringify({ t: now(), ...o }) + "\n");
	const save = () => {
		writeFileSync(join(dir, "status.json.tmp"), JSON.stringify({ ...st, updated: now() }, null, 1));
		renameSync(join(dir, "status.json.tmp"), join(dir, "status.json"));
	};
	const atomic = (path: string, text: string) => {
		writeFileSync(path + ".tmp", text);
		renameSync(path + ".tmp", path);
	};
	const issue = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(process.env.INKPEN_SUPERVISOR_ISSUE ?? "");
	const gh = (args: string[]) =>
		new Promise<string>((res, rej) => execFile("gh", args, { maxBuffer: 1 << 24 }, (e, out) => (e ? rej(e) : res(out))));
	const comment = async (body: string) => {
		if (!issue) return;
		try {
			await gh(["api", `repos/${issue[1]}/issues/${issue[2]}/comments`, "-f", `body=${body}`]);
		} catch (e) {
			event({ ev: "supervisor_error", error: `comment: ${String(e).slice(0, 200)}` });
		}
	};
	if (issue) {
		const seenFile = join(dir, "seen-comments.json");
		const seen = new Set<number>(existsSync(seenFile) ? JSON.parse(readFileSync(seenFile, "utf8")) : []);
		let first = !existsSync(seenFile);
		let mCount = readdirSync(join(dir, "replies")).filter((f) => /^M\d+\.md/.test(f)).length;
		const poll = async () => {
			try {
				const out = await gh(["api", `repos/${issue[1]}/issues/${issue[2]}/comments?per_page=100`]);
				for (const c of JSON.parse(out) as { id: number; body: string }[]) {
					if (seen.has(c.id)) continue;
					seen.add(c.id);
					if (first) continue; // comments that existed before this session are history, not new answers
					const body = (c.body ?? "").trim();
					const r = /^REPLY H(\d+)\b/.exec(body);
					const name = r ? `R${r[1]}.md` : /^MASTER\b/.test(body) ? `M${++mCount}.md` : null;
					if (!name) continue;
					atomic(join(dir, "replies", name), body.replace(/^REPLY H\d+\s*|^MASTER\s*/, "") + "\n");
					event({ ev: "issue_comment", file: name, id: c.id });
				}
				first = false;
				writeFileSync(seenFile, JSON.stringify([...seen]));
				pump();
			} catch (e) {
				event({ ev: "supervisor_error", error: `poll: ${String(e).slice(0, 200)}` });
			}
		};
		poll();
		setInterval(poll, 20000).unref();
	}

	// question numbers continue after a restart
	for (const f of readdirSync(join(dir, "help"))) {
		const m = /^H(\d+)\.md$/.exec(f);
		if (m) st.asked = Math.max(st.asked, Number(m[1]));
	}

	pi.on("session_start", async (_e, ctx) => {
		ctxRef = ctx;
		event({ ev: "session_start" });
		save();
	});
	pi.on("agent_start", async () => {
		idle = false;
		st.state = "running";
		save();
	});
	pi.on("turn_end", async (e: any) => {
		st.turns++;
		const u = e.message?.usage;
		if (u) st.contextTokens = (u.input ?? 0) + (u.cacheRead ?? 0);
		save();
	});
	pi.on("tool_execution_start", async (e: any) => {
		st.toolCalls++;
		const key = e.toolName + ":" + createHash("sha1").update(JSON.stringify(e.args ?? {})).digest("hex").slice(0, 12);
		recent.push(key);
		if (recent.length > LOOP_REPEATS) recent.shift();
		if (recent.length === LOOP_REPEATS && recent.every((k) => k === key)) {
			st.loops++;
			event({ ev: "loop", tool: e.toolName, args: JSON.stringify(e.args ?? {}).slice(0, 200), repeats: LOOP_REPEATS });
		}
		save();
	});
	pi.on("tool_execution_end", async (e: any) => {
		if (!e.isError) return;
		st.errors++;
		const text = (e.result?.content ?? []).map((c: any) => c.text ?? "").join("").slice(0, 300);
		event({ ev: "tool_error", tool: e.toolName, error: text });
		save();
	});
	pi.on("agent_settled", async (e: any) => {
		idle = true;
		st.state = "idle";
		event({ ev: "settled", aborted: !!e.aborted, turns: st.turns, contextTokens: st.contextTokens, pending: st.pending, delivered: st.delivered });
		save();
		setTimeout(pump, 50); // a reply that arrived during the run
	});

	// --- answers from the master ---------------------------------------------------------------------------
	let pumping = false;
	const pump = () => {
		if (pumping) return;
		pumping = true;
		try {
			pumpOnce();
		} catch (e) {
			event({ ev: "supervisor_error", error: String(e).slice(0, 200) });
		} finally {
			pumping = false;
		}
	};
	const pumpOnce = () => {
		const rdir = join(dir, "replies");
		const files = readdirSync(rdir)
			.filter((f) => /^[RM]\d+\.md$/.test(f))
			.sort((a, b) => Number(a.slice(1, -3)) - Number(b.slice(1, -3)));
		for (const f of files) {
			const text = readFileSync(join(rdir, f), "utf8").trim();
			renameSync(join(rdir, f), join(rdir, f + ".done"));
			const isReply = f.startsWith("R");
			const label = isReply ? `REPLY H${f.slice(1, -3)}` : `MESSAGE FROM SUPERVISOR ${f.slice(0, -3)}`;
			if (isReply && st.pending === `H${f.slice(1, -3)}`) st.pending = null;
			const body = `${label}\n${text}`;
			if (idle) pi.sendUserMessage(body);
			else pi.sendUserMessage(body, { deliverAs: "steer" });
			event({ ev: "injected", file: f, whileRunning: !idle });
		}
		save();
	};
	try {
		watch(join(dir, "replies"), () => setTimeout(pump, 100));
	} catch {
		/* fs.watch unavailable: the interval below still works */
	}
	setInterval(pump, 3000).unref();

	// --- tools --------------------------------------------------------------------------------------------
	pi.registerTool({
		name: "ask_supervisor",
		label: "Ask supervisor",
		description:
			"Ask the supervisor (another agent) for information, a decision or help. Use it before repeating an approach that failed without new evidence. Only one question at a time. If blocked, end your turn after asking: the answer arrives as a message starting with REPLY Hn. If not blocked, keep working.",
		promptSnippet: "Ask the supervising agent a question when stuck or before repeating a failed approach",
		parameters: Type.Object({
			step: Type.String({ description: "What you are doing now" }),
			question: Type.String({ description: "One specific question" }),
			tried: Type.String({ description: "What you tried and the evidence (errors, file names, short excerpts)" }),
			blocked: Type.Boolean({ description: "true if you cannot continue without the answer" }),
		}),
		async execute(_id, p) {
			if (st.pending) return { content: [{ type: "text", text: `${st.pending} is still waiting for an answer. Do not ask again: continue other work or end your turn.` }], details: {} as { id?: string } };
			const id = `H${++st.asked}`;
			atomic(join(dir, "help", `${id}.md`), `HELP ${id}\nCurrent step: ${p.step}\nSpecific question: ${p.question}\nTried / relevant evidence: ${p.tried}\nBlocked: ${p.blocked ? "yes" : "no"}\n`);
			st.pending = id;
			await comment(`HELP ${id}\nCurrent step: ${p.step}\nSpecific question: ${p.question}\nTried / relevant evidence: ${p.tried}\nBlocked: ${p.blocked ? "yes" : "no"}`);
			event({ ev: "help", id, blocked: p.blocked, question: p.question.slice(0, 200) });
			save();
			return { content: [{ type: "text", text: `${id} sent. ${p.blocked ? "End your turn now; the answer will arrive as REPLY " + id + "." : "Keep working; the answer will arrive as REPLY " + id + "."} Do not poll or resend.` }], details: { id } as { id?: string } };
		},
	});

	pi.registerTool({
		name: "deliver",
		label: "Deliver",
		description:
			"Deliver the result of the assigned task to the supervisor, in a fixed short format. Call it once when the task is done or when you are blocked for good. The supervisor checks the result itself: list exactly what to check.",
		promptSnippet: "Deliver the task result to the supervising agent in a fixed short format",
		parameters: Type.Object({
			status: Type.Union([Type.Literal("done"), Type.Literal("blocked")]),
			summary: Type.String({ description: "At most 5 sentences: what was done" }),
			files: Type.Array(Type.String(), { description: "Files created or changed, relative paths" }),
			checks: Type.Union([Type.String(), Type.Array(Type.String())], { description: "How the supervisor can verify the result (commands, files)" }),
			doubts: Type.String({ description: "Open doubts or limits; empty if none" }),
		}),
		async execute(_id, p) {
			const checks = Array.isArray(p.checks) ? p.checks.join("\n") : p.checks;
			atomic(join(dir, "delivery.json"), JSON.stringify({ ...p, checks, at: now(), turns: st.turns, toolCalls: st.toolCalls, errors: st.errors, loops: st.loops, contextTokens: st.contextTokens }, null, 1));
			st.delivered = true;
			await comment(`DELIVERY\nStatus: ${p.status}\nSummary: ${p.summary}\nFiles: ${p.files.join(", ")}\nChecks: ${checks}\nDoubts: ${p.doubts || "none"}`);
			event({ ev: "delivered", status: p.status, files: p.files.length });
			save();
			return { content: [{ type: "text", text: "Delivered. The supervisor will verify it. End your turn." }], details: {} };
		},
	});
}
