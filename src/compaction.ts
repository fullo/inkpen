/**
 * Compaction that keeps Inkwell's prefix cache.
 *
 * pi's own compaction serializes the old messages into a new prompt and asks the model for a summary, then
 * continues with [system][summary][recent messages]. On a local engine with a prefix cache that costs twice:
 * the summary request shares nothing with the cached conversation (a full re-read of the old part), and the
 * opening of the conversation (the task, the books or documents read first) is lost.
 *
 * Inkpen instead
 *  1. asks for the summary as one more turn of the conversation itself: the request is the exact payload of
 *     the last model call plus one user message, so Inkwell reuses the whole cached prefix and only reads
 *     the instruction;
 *  2. keeps the opening of the conversation ("head") verbatim, so after compaction the context starts
 *     [system][head][summary][recent] and the cached [system][head] is still valid;
 *  3. puts the rules saved with save_rule at the top of the summary, in a fixed block.
 */

import type { ContextEvent } from "@earendil-works/pi-coding-agent";

type AgentMessage = ContextEvent["messages"][number];

export interface HeadPick {
	ids: string[];
	tokens: number;
}

interface EntryLike {
	id: string;
	type: string;
	message?: AgentMessage;
}

/** Entry types that carry no message: they can sit inside the head without breaking it. */
const SILENT = new Set(["model_change", "thinking_level_change", "label", "session_info", "custom"]);

/**
 * The opening messages to keep verbatim: whole messages from the start of the branch, at most `budget`
 * tokens, ending right before an assistant or user message (never between a tool call and its result),
 * and never reaching `firstKeptEntryId` or an earlier compaction.
 */
export function pickHead(
	entries: EntryLike[],
	firstKeptEntryId: string,
	budget: number,
	estimate: (m: AgentMessage) => number,
): HeadPick {
	const ids: string[] = [];
	const roles: string[] = [];
	let tokens = 0;
	let best: HeadPick = { ids: [], tokens: 0 };
	let openCalls = 0;
	// the head may end here if every tool call has its result and it does not end on an unanswered user message
	const mark = () => {
		if (ids.length > 0 && openCalls === 0 && (roles[roles.length - 1] !== "user" || ids.length === 1)) {
			best = { ids: [...ids], tokens };
		}
	};
	for (const e of entries) {
		if (e.id === firstKeptEntryId || e.type === "compaction" || e.type === "branch_summary") break;
		if (SILENT.has(e.type)) continue;
		if (e.type !== "message" || !e.message) break; // custom messages end the head
		const m = e.message as AgentMessage & { role: string; content?: unknown };
		if ((m.role as string) === "system") continue; // pi 1.x stores the system prompt as a message: it is not part of the head
		if (m.role === "user" || m.role === "assistant") mark();
		const t = estimate(m);
		if (tokens + t > budget) return finish(entries, best);
		ids.push(e.id);
		roles.push(m.role);
		tokens += t;
		if (m.role === "assistant" && Array.isArray(m.content)) {
			openCalls += (m.content as { type: string }[]).filter((c) => c.type === "toolCall").length;
		} else if (m.role === "toolResult") {
			openCalls = Math.max(0, openCalls - 1);
		}
	}
	mark();
	return finish(entries, best);
}

function finish(entries: EntryLike[], best: HeadPick): HeadPick {
	// a head must end with a complete exchange, and must start with the user's first message
	if (best.ids.length === 0) return best;
	const first = entries.find((e) => e.id === best.ids[0]);
	if ((first?.message as { role?: string } | undefined)?.role !== "user") return { ids: [], tokens: 0 };
	return best;
}

/**
 * Put the head back in front of the compaction summary (context event). `messages` is what pi is about to
 * send: [compactionSummary, kept..., new...]. Returns undefined when nothing changes.
 */
export function insertHead(messages: AgentMessage[], head: AgentMessage[]): AgentMessage[] | undefined {
	if (head.length === 0) return undefined;
	const i = messages.findIndex((m) => (m as { role: string }).role === "compactionSummary");
	if (i < 0) return undefined;
	return [...messages.slice(0, i), ...head, ...messages.slice(i)];
}

export interface Rule {
	text: string;
	at: number;
}

export function rulesBlock(rules: Rule[]): string {
	if (rules.length === 0) return "";
	const lines = rules.map((r, i) => `${i + 1}. ${r.text}`);
	return `## Fixed rules (saved with save_rule, always valid)\n${lines.join("\n")}\n\n`;
}

export const SUMMARY_INSTRUCTION = `Stop the current task for a moment: the conversation is about to be compacted.

The opening of this conversation (the first request and what was read right after it) and the most recent exchanges will stay verbatim. Everything in between will be replaced by the summary you write now, so it must carry everything needed to continue without rereading it.

Write the summary in the language of the conversation, with these sections:
## Goal
## Constraints & Preferences
## Progress (Done / In Progress / Blocked)
## Key Decisions (with the reason for each)
## Next Steps
## Critical Context (names, numbers, paths, quotes and data that must not be lost)

Do not call tools. Do not repeat the fixed rules saved with save_rule: they are kept separately. Answer with the summary only.`;

/**
 * The summary request: the last payload sent to Inkwell (exact bytes up to its last message, so the prefix
 * is a cache hit) plus one user message. Same tools and reasoning effort, since Inkwell renders both before
 * the first message: changing them would invalidate the whole cache.
 */
export function inPlaceRequest(lastPayload: Record<string, unknown>, instruction: string, maxTokens = 8192) {
	const body: Record<string, unknown> = structuredClone(lastPayload);
	// no checkpoint marks in side requests: the main requests already hold them (a mark here is harmless on
	// Inkwell 0.4 with fullo/inkwell#4, but cost the next main turn its cache on an earlier build of it)
	const messages = Array.isArray(body.messages)
		? (body.messages as Record<string, unknown>[]).map((m) => {
				if (!m || typeof m !== "object" || !("cache_control" in m)) return m;
				const { cache_control: _, ...rest } = m;
				return rest;
			})
		: [];
	messages.push({ role: "user", content: instruction });
	body.messages = messages;
	body.stream = false;
	delete body.stream_options;
	if ("max_completion_tokens" in body) body.max_completion_tokens = maxTokens;
	else body.max_tokens = maxTokens;
	return body;
}

/** Text of a non-streaming chat completion, without a thinking preamble. */
export function completionText(resp: unknown): string {
	const r = resp as { choices?: { message?: { content?: unknown } }[] };
	const c = r?.choices?.[0]?.message?.content;
	if (typeof c === "string") return c.trim();
	if (Array.isArray(c)) return c.map((p) => (typeof p === "string" ? p : (p?.text ?? ""))).join("").trim();
	return "";
}

export function fileListsSection(readFiles: string[], modifiedFiles: string[]): string {
	const out: string[] = [];
	if (readFiles.length) out.push(`<read-files>\n${readFiles.join("\n")}\n</read-files>`);
	if (modifiedFiles.length) out.push(`<modified-files>\n${modifiedFiles.join("\n")}\n</modified-files>`);
	return out.length ? `\n\n${out.join("\n\n")}` : "";
}

const PAYLOAD_ROLE: Record<string, string> = { user: "user", assistant: "assistant", toolResult: "tool" };

/**
 * Ask Inkwell for a checkpoint at the end of the head: `cache_control` on the payload message that closes the
 * first `head.length` messages after the system prompt. With a restorable state there, the prompt after a
 * compaction ([system][head][summary]...) is read from the head on, not from the start. Returns undefined
 * when the payload does not line up with the head (then nothing is marked).
 */
export function markHeadEnd(
	payload: Record<string, unknown>,
	head: { role: string }[],
): Record<string, unknown> | undefined {
	const messages = payload.messages;
	if (!Array.isArray(messages) || head.length === 0) return undefined;
	let sys = 0;
	while (sys < messages.length && ["system", "developer"].includes((messages[sys] as { role?: string })?.role ?? "")) sys++;
	const i = sys + head.length - 1;
	const last = head[head.length - 1].role;
	// the head must be followed by something, and the message at i must be the head's last one
	if (i + 1 >= messages.length || (messages[i] as { role?: string })?.role !== PAYLOAD_ROLE[last]) return undefined;
	if (head.some((m, k) => (messages[sys + k] as { role?: string })?.role !== PAYLOAD_ROLE[m.role])) return undefined;
	const out = [...messages];
	out[i] = { ...(messages[i] as object), cache_control: { type: "ephemeral" } };
	return { ...payload, messages: out };
}

/** Token positions of the restorable checkpoints Inkwell reports for the marks of a request. */
export function checkpointsOf(usage: unknown): number[] | undefined {
	const c = (usage as { inkwell_checkpoints?: unknown } | undefined)?.inkwell_checkpoints;
	return Array.isArray(c) ? c.filter((x): x is number => typeof x === "number") : undefined;
}

/**
 * Token budget for the head kept verbatim. Besides the share of the window, the head must leave room for the
 * summary and the recent messages, or the context after a compaction is already over pi's threshold
 * (window - reserveTokens) and pi compacts again at the next turn (seen on 9/12: head 28K real tokens, 64K window).
 */
export function headBudget(window: number, share: number, reserveTokens: number, keepRecentTokens: number, summaryTokens = Math.min(8192, reserveTokens)): number {
	return Math.max(0, Math.floor(Math.min(window * share, window - reserveTokens - keepRecentTokens - summaryTokens)));
}

/**
 * Ratio between the real prompt tokens Inkwell counted and pi's estimate from characters for the same messages.
 * The estimate (about 4 characters per token) is about half the real count on code and JSON (measured on 9/12).
 * Clamped to [1, 3]: over-estimating only keeps a shorter head.
 */
export function tokenRatio(realPromptTokens: number | undefined, estimatedTokens: number): number {
	if (!realPromptTokens || !(estimatedTokens > 0)) return 1;
	return Math.min(3, Math.max(1, realPromptTokens / estimatedTokens));
}
