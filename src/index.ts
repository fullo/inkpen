/**
 * Inkpen: a pi extension that makes pi work well with Inkwell, a local inference engine with a prefix cache.
 *
 *  - registers Inkwell as a pi provider, with the context each mode really has (read from the server);
 *  - compacts without losing the cache: the summary is one more turn of the cached conversation, and the
 *    opening of the conversation stays verbatim;
 *  - save_rule: lasting decisions, kept in a fixed block at the top of every summary;
 *  - web_fetch: web pages as Markdown, not HTML;
 *  - a footer meter: context used, cache hits, what a full re-read would cost on this machine.
 */

import type { ContextEvent } from "@earendil-works/pi-coding-agent";

type AgentMessage = ContextEvent["messages"][number];
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { compact, estimateTokens } from "@earendil-works/pi-coding-agent";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Box, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
	checkpointsOf,
	completionText,
	fileListsSection,
	inPlaceRequest,
	insertHead,
	markHeadEnd,
	pickHead,
	type Rule,
	tokenRatio,
	rulesBlock,
	SUMMARY_INSTRUCTION,
} from "./compaction.ts";
import { search } from "./corpus.ts";
import { appendFileSync } from "node:fs";
import { ANSWER_NUDGE, DEFAULT_WATCH, LOOP_NUDGE, newStats, RepeatedCalls, statsReport, ThinkingWatch } from "./loops.ts";
import { fetchPage } from "./fetch.ts";
import { checkCall, loadSandbox, type Sandbox } from "./sandbox.ts";
import { homedir } from "node:os";
import { classify, NO_PROGRESS_BLOCK, NO_PROGRESS_WARN, NoProgressWatch } from "./progress.ts";
import { RepoFiles, STALE_BLOCK, STALE_WARN, StaleReads } from "./stale.ts";
import { feedback, UnreadableCalls, unreadableError } from "./unreadable.ts";
import { assistantAsOpenAI, BTW_INSTRUCTION, runDelegate } from "./side.ts";
import { decodeAt, decodeLine, tokensForSpeed } from "./speed.ts";
import { baseThreshold, ceiling, effectiveWindow, floorBudgets, measure, moveThreshold, neededRoom, trimRecent } from "./threshold.ts";
import {
	apiKey,
	authHeaders,
	baseUrl,
	fetchProfile,
	isInkwellModel,
	type Mode,
	modeOfModelId,
	type Profile,
	PROVIDER,
	providerModels,
	realWindow,
	rereadSeconds,
	currentSession,
	sessionHeaders,
	setSession,
	supportsCheckpoints,
} from "./inkwell.ts";
import { sessionName } from "./session.ts";

const RULE_ENTRY = "inkpen-rule";
const STATUS_KEY = "inkpen";
/** Share of the context window the verbatim opening may take after compaction. */
const HEAD_SHARE = Number(process.env.INKPEN_HEAD_SHARE ?? "0.25");
/**
 * Generation speed to defend (tokens/s): Inkpen compacts once the context would make generation slower than
 * this. 0 turns it off (pi then compacts only near the context window).
 */
const MIN_DECODE = Number(process.env.INKPEN_MIN_DECODE ?? "25");
/**
 * Where a session starts compacting, as a share of Inkwell's context (never above window - reserveTokens). After
 * every compaction Inkpen moves the point up if the room left to work in is too small (threshold.ts). 1: pi's own
 * point from the start.
 */
const COMPACT_AT = Number(process.env.INKPEN_COMPACT_AT ?? "0.8");
/** Tokens of room a compaction should leave before the next one (or twice the largest step seen, if larger). */
const MIN_ROOM = Number(process.env.INKPEN_MIN_ROOM ?? "32768");
/** The recent messages a compaction always keeps, in real tokens, even when the room is short. */
const RECENT_MIN = Number(process.env.INKPEN_RECENT_MIN ?? "8192");
const THRESHOLD_ENTRY = "inkpen-threshold";
/** Thinking-loop watch: "off" disables it; INKPEN_LOOP_WORDS / INKPEN_LOOP_REPEATS tune it. */
const LOOP_WATCH = process.env.INKPEN_LOOP_WATCH !== "off";
/** Optional JSONL file with one line per loop event (warning, stop, blocked call, cut answer). */
const LOOP_LOG = process.env.INKPEN_LOOP_LOG;
/** Set in the pi processes started by delegate: no nested delegation, no speed budget. */
const CHILD = process.env.INKPEN_CHILD === "1";
const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

interface InkpenDetails {
	inkpen?: { headIds: string[]; method: "in-place" | "pi"; rules: number };
	readFiles?: string[];
	modifiedFiles?: string[];
}

export function fmtTokens(n: number): string {
	return n >= 10000 ? `${Math.round(n / 1000)}K` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : `${n}`;
}

export function fmtSeconds(s: number): string {
	if (s < 60) return `${Math.round(s)} s`;
	const m = Math.floor(s / 60);
	const r = Math.round(s - m * 60);
	return r ? `${m} min ${r} s` : `${m} min`;
}

export default async function inkpen(pi: ExtensionAPI) {
	let profile: Profile | undefined = await fetchProfile();

	/** Compaction threshold per model id, once it has moved from its starting point (threshold.ts). */
	const thresholds = new Map<string, number>();
	/** The compaction whose floor has already been judged, and the windows last registered with pi. */
	let judged: string | undefined;
	let registered = "";

	/** The last request body sent to Inkwell, exactly as sent (the prefix the server has cached). */
	let lastPayload: Record<string, unknown> | undefined;
	let warnedSwitch = false;
	/** Context size at the last compaction Inkpen started (-1: just compacted, measure at the next turn). */
	let compactedAt = 0;
	/** Head marked with cache_control in the last request, and the last head Inkwell confirmed a checkpoint for. */
	let markedHead: string[] | undefined;
	let checkpointedHead: string[] | undefined;

	const branch = (ctx: ExtensionContext) => ctx.sessionManager.getBranch() as unknown as Array<Record<string, any>>;

	const rules = (ctx: ExtensionContext): Rule[] =>
		branch(ctx)
			.filter((e) => e.type === "custom" && e.customType === RULE_ENTRY && e.data?.text)
			.map((e) => e.data as Rule);

	const latestCompaction = (ctx: ExtensionContext) => {
		const b = branch(ctx);
		for (let i = b.length - 1; i >= 0; i--) if (b[i].type === "compaction") return b[i];
		return undefined;
	};

	const modeNow = (ctx: ExtensionContext): Mode | undefined => {
		const m = ctx.model ? modeOfModelId(ctx.model.id) : undefined;
		if (m && m !== "auto") return m;
		return profile?.current_mode ?? undefined;
	};

	const lastUsage = (ctx: ExtensionContext) => {
		const b = branch(ctx);
		for (let i = b.length - 1; i >= 0; i--) {
			const m = b[i].type === "message" ? b[i].message : undefined;
			if (m?.role === "assistant" && m.usage) return m.usage as { input: number; cacheRead: number };
		}
		return undefined;
	};

	const updateStatus = (ctx: ExtensionContext) => {
		if (!ctx.hasUI || !isInkwellModel(ctx.model)) {
			ctx.ui.setStatus(STATUS_KEY, undefined);
			return;
		}
		const usage = ctx.getContextUsage();
		const parts: string[] = [];
		const mode = modeNow(ctx);
		parts.push(`inkwell ${mode ?? "?"}`);
		if (usage?.tokens != null) {
			// the real context of Inkwell and the point where pi compacts (pi's own window is the effective one)
			const z = sizing(ctx);
			parts.push(`${fmtTokens(usage.tokens)}/${fmtTokens(z.window)} (compacts at ${fmtTokens(z.threshold)})`);
		}
		const line = mode ? decodeLine(profile, mode) : undefined;
		if (line && usage?.tokens != null) parts.push(`~${Math.round(decodeAt(line, usage.tokens))} tok/s`);
		const u = lastUsage(ctx);
		if (u && u.input + u.cacheRead > 0) parts.push(`cache ${Math.round((100 * u.cacheRead) / (u.input + u.cacheRead))}%`);
		if (usage?.tokens && mode) {
			const s = rereadSeconds(profile, mode, usage.tokens);
			if (s) parts.push(`full re-read ${fmtSeconds(s)}`);
		}
		ctx.ui.setStatus(STATUS_KEY, parts.join(" · "));
	};

	// --- provider payloads -------------------------------------------------------------------------

	/**
	 * The head the next compaction would keep: the one already kept by an earlier compaction, or else the
	 * opening that fits in the head budget now. Marking its end lets Inkwell keep a state there.
	 */
	const headNow = (ctx: ExtensionContext): string[] => {
		const est = calibratedEstimate(ctx);
		const b = budgets(ctx);
		const kept = (latestCompaction(ctx)?.details as InkpenDetails | undefined)?.inkpen?.headIds;
		const keptTokens = kept && (headMessages(ctx, kept) ?? []).reduce((t, m) => t + est(m), 0);
		if (kept !== undefined && (keptTokens ?? 0) <= b.head) return kept;
		// it must also end well before the recent messages a compaction keeps, or the compaction would cut it
		// short and the mark would be wasted
		const entries = branch(ctx);
		let total = 0;
		for (const e of entries) if (e.type === "message" && e.message && e.message.role !== "system") total += est(e.message);
		const budget = Math.min(b.head, Math.floor(total - 1.5 * b.recent));
		return budget > 0 ? pickHead(entries as any, "", budget, est).ids : [];
	};

	/** pi's compaction settings for the model in use: a per-model override, the ordinary setting, pi's default. */
	const compactionSetting = (field: "reserveTokens" | "keepRecentTokens", fallback: number, modelId?: string): number => {
		try {
			const c = (pi as any).getSettings?.()?.compaction;
			const o = modelId ? c?.modelOverrides?.[`${PROVIDER}/${modelId}`]?.[field] : undefined;
			const k = typeof o === "number" ? o : c?.[field];
			return typeof k === "number" && k > 0 ? k : fallback;
		} catch {
			return fallback;
		}
	};

	/** pi's compaction.reserveTokens (default 16384): pi compacts when the context passes window - reserveTokens. */
	const reserveTokens = (modelId?: string): number => compactionSetting("reserveTokens", 16384, modelId);

	/** The point where pi compacts for a model, in real tokens, and the real context Inkwell has for it. */
	const thresholdOf = (id: string, window: number): number => {
		const r = reserveTokens(id);
		const t = thresholds.get(id) ?? baseThreshold(window, r, COMPACT_AT);
		return Math.min(ceiling(window, r), Math.max(baseThreshold(window, r, COMPACT_AT), t));
	};

	/**
	 * Tell pi the windows that make it compact at the thresholds: again whenever a threshold moves or Inkwell
	 * comes back with other contexts. Before pi's settings can be read (at load) the real windows are registered.
	 */
	const registerModels = (settingsReady: boolean) => {
		const models = providerModels(profile, settingsReady ? (id, window) => effectiveWindow(thresholdOf(id, window), reserveTokens(id), window) : undefined);
		const key = JSON.stringify([currentSession(), models.map((m) => [m.id, m.contextWindow])]);
		if (key === registered) return;
		registered = key;
		pi.registerProvider(PROVIDER, { name: "Inkwell", baseUrl: `${baseUrl()}/v1`, apiKey: apiKey(), api: "openai-completions", headers: sessionHeaders(), models });
	};

	// the project of this pi session for Inkwell (Inkwell 0.8): the folder pi runs in, again at session_start
	setSession(sessionName(process.cwd()));
	// at load pi's settings cannot be read yet: the real windows now, the thresholds at session_start
	registerModels(false);

	/** Real context of the model in use, its threshold, and the room a compaction cycle needs in this session. */
	const sizing = (ctx: ExtensionContext) => {
		const id = ctx.model?.id;
		const window = realWindow(profile, id) ?? ctx.model?.contextWindow ?? 128000;
		const reserve = reserveTokens(id);
		const ceil = ceiling(window, reserve);
		const m = measure(branch(ctx) as any);
		const threshold = id ? thresholdOf(id, window) : baseThreshold(window, reserve, COMPACT_AT);
		return { id, window, reserve, ceil, threshold, room: neededRoom(MIN_ROOM, m.largestStep, ceil), m };
	};

	/** What the next compaction may keep verbatim (opening and recent messages), in real tokens. */
	const budgets = (ctx: ExtensionContext) => {
		const z = sizing(ctx);
		return floorBudgets({
			threshold: z.threshold,
			room: z.room,
			window: effectiveWindow(z.threshold, z.reserve, z.window),
			share: HEAD_SHARE,
			keepRecent: keepRecentTokens(z.id),
			summary: Math.min(8192, z.reserve),
			recentMin: RECENT_MIN,
		});
	};

	/**
	 * After a compaction, once the first answer says how long the context really is: move the threshold up if the
	 * room left before the next compaction is less than the conversation needs.
	 */
	const adapt = (ctx: ExtensionContext) => {
		if (CHILD || !isInkwellModel(ctx.model)) return;
		const z = sizing(ctx);
		if (!z.id || !z.m.compactionId || z.m.floor === undefined || judged === z.m.compactionId) return;
		judged = z.m.compactionId;
		const move = moveThreshold(z.threshold, z.m.floor, z.room, z.ceil);
		if (move.threshold > z.threshold) {
			thresholds.set(z.id, move.threshold);
			pi.appendEntry(THRESHOLD_ENTRY, { model: z.id, threshold: move.threshold, window: z.window, floor: z.m.floor, room: z.room, at: Date.now() });
			registerModels(true);
			if (ctx.hasUI) {
				ctx.ui.notify(
					`Inkpen: after the compaction the context restarts at ${fmtTokens(z.m.floor)} tokens. Compaction point moved from ${fmtTokens(z.threshold)} to ${fmtTokens(move.threshold)} (Inkwell context ${fmtTokens(z.window)}), to leave ${fmtTokens(move.room)} tokens of room.`,
					"info",
				);
			}
		}
		if (move.short > 0 && ctx.hasUI) {
			ctx.ui.notify(
				`Inkpen: after the compaction the context restarts at ${fmtTokens(z.m.floor)} tokens and only ${fmtTokens(move.room)} are left before the next one (wanted: ${fmtTokens(z.room)}), with the compaction point already at its highest (${fmtTokens(z.ceil)} of ${fmtTokens(z.window)}). The next compaction keeps a shorter opening and fewer recent messages; if it keeps happening, split the task or use a mode with a larger context.`,
				"warning",
			);
		}
	};

	/**
	 * pi's estimate from characters, corrected with the real prompt size Inkwell reported for the last answer
	 * (input + cache read). The prompt also holds the system prompt and tools, so the ratio errs on the high side.
	 */
	const calibratedEstimate = (ctx: ExtensionContext): ((m: AgentMessage) => number) => {
		const b = branch(ctx);
		let last = -1;
		for (let i = b.length - 1; i >= 0; i--) {
			const m = b[i].type === "message" ? b[i].message : undefined;
			if (m?.role === "assistant" && m.usage) { last = i; break; }
		}
		if (last < 0) return estimateTokens;
		const u = (b[last] as any).message.usage as { input?: number; cacheRead?: number };
		let est = 0;
		for (let i = 0; i < last; i++) {
			const m = b[i].type === "message" ? b[i].message : undefined;
			if (m && (m.role as string) !== "system") est += estimateTokens(m);
		}
		const ratio = tokenRatio((u.input ?? 0) + (u.cacheRead ?? 0), est);
		return (m: AgentMessage) => Math.ceil(estimateTokens(m) * ratio);
	};

	/** pi's compaction.keepRecentTokens (default 20000): what a compaction keeps verbatim at the end. */
	const keepRecentTokens = (modelId?: string): number => compactionSetting("keepRecentTokens", 20000, modelId);

	const headMessages = (ctx: ExtensionContext, ids: string[]) => {
		const byId = new Map(ctx.sessionManager.getEntries().map((e: any) => [e.id, e]));
		const head = ids.map((id) => (byId.get(id) as any)?.message).filter(Boolean) as AgentMessage[];
		return head.length === ids.length ? head : undefined;
	};

	pi.on("before_provider_request", (event, ctx) => {
		if (!isInkwellModel(ctx.model) || !event.payload || typeof event.payload !== "object") return undefined;
		let payload = event.payload as Record<string, unknown>;
		markedHead = undefined;
		// not in delegated sessions: their marks would take Inkwell's few checkpoint slots from the main conversation
		if (!CHILD && supportsCheckpoints(profile)) {
			try {
				const ids = headNow(ctx);
				const head = ids.length ? headMessages(ctx, ids) : undefined;
				const marked = head ? markHeadEnd(payload, head as unknown as { role: string }[]) : undefined;
				if (marked) {
					payload = marked;
					markedHead = ids;
				}
			} catch {
				// a stale context (print mode shutting down): send the payload as it is
			}
		}
		lastPayload = structuredClone(payload);
		return payload === event.payload ? undefined : payload;
	});

	const noteCheckpoints = (usage: unknown) => {
		const c = checkpointsOf(usage);
		if (c && c.length > 0 && markedHead) checkpointedHead = markedHead;
	};

	pi.on("provider_stream_event", (event) => {
		const usage = (event.data as { usage?: unknown } | undefined)?.usage;
		if (usage) noteCheckpoints(usage);
	});

	// --- the verbatim opening goes back in front of the summary ------------------------------------

	pi.on("context", (event, ctx) => {
		const c = latestCompaction(ctx);
		const ids: string[] | undefined = (c?.details as InkpenDetails | undefined)?.inkpen?.headIds;
		if (!ids?.length) return undefined;
		const byId = new Map(ctx.sessionManager.getEntries().map((e: any) => [e.id, e]));
		const head = ids.map((id) => (byId.get(id) as any)?.message).filter(Boolean) as AgentMessage[];
		if (head.length !== ids.length) return undefined;
		const messages = insertHead(event.messages, head);
		return messages ? { messages } : undefined;
	});

	// --- compaction ---------------------------------------------------------------------------------

	pi.on("session_before_compact", async (event, ctx) => {
		const { preparation, branchEntries, signal, customInstructions } = event;
		const prev = latestCompaction(ctx)?.details as InkpenDetails | undefined;
		// prefer the head Inkwell already holds a checkpoint for, if it still ends before the kept messages
		const order = new Map((branchEntries as any[]).map((e, k) => [e.id, k]));
		const keptAt = order.get(preparation.firstKeptEntryId) ?? Infinity;
		const checkpointed =
			checkpointedHead?.length && checkpointedHead.every((id) => (order.get(id) ?? Infinity) < keptAt) ? checkpointedHead : undefined;
		const est = calibratedEstimate(ctx);
		// what may stay verbatim so that the context restarts with enough room before the next compaction
		const { head: budget, recent: recentBudget } = budgets(ctx);
		const fresh = () => pickHead(branchEntries as any, preparation.firstKeptEntryId, budget, est);
		// an earlier head is kept while it fits the budget; if not, a shorter start of it (still a cached prefix)
		const fits = (ids: string[]) => (headMessages(ctx, ids) ?? []).reduce((t, m) => t + est(m), 0) <= budget;
		const head =
			prev?.inkpen?.headIds !== undefined
				? fits(prev.inkpen.headIds) ? { ids: prev.inkpen.headIds, tokens: 0 } : fresh()
				: checkpointed && fits(checkpointed)
					? { ids: checkpointed, tokens: 0 }
					: fresh();
		const saved = rules(ctx);
		const fileOps = preparation.fileOps;
		const modified = new Set([...fileOps.edited, ...fileOps.written]);
		const readFiles = [...fileOps.read].filter((f) => !modified.has(f)).sort();
		const modifiedFiles = [...modified].sort();
		const details: InkpenDetails = { readFiles, modifiedFiles, inkpen: { headIds: head.ids, method: "in-place", rules: saved.length } };

		// 1. in place, on Inkwell: the cached conversation plus one question
		if (isInkwellModel(ctx.model) && lastPayload) {
			const instruction = customInstructions ? `${SUMMARY_INSTRUCTION}\n\nAlso: ${customInstructions}` : SUMMARY_INSTRUCTION;
			const body = inPlaceRequest(lastPayload, instruction);
			if (ctx.hasUI) ctx.ui.notify("Inkpen: compacting in place (the cached conversation is reused)", "info");
			try {
				const t0 = Date.now();
				const r = await fetch(`${baseUrl()}/v1/chat/completions`, {
					method: "POST",
					headers: { "Content-Type": "application/json", ...authHeaders() },
					body: JSON.stringify(body),
					signal,
				});
				if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
				const json = await r.json();
				noteCheckpoints((json as any)?.usage);
				const text = completionText(json);
				if (text.length > 0) {
					const cached = (json as any)?.usage?.prompt_tokens_details?.cached_tokens;
					if (ctx.hasUI) {
						const how = typeof cached === "number" ? `, ${fmtTokens(cached)} tokens from cache` : "";
						ctx.ui.notify(`Inkpen: summary ready in ${fmtSeconds((Date.now() - t0) / 1000)}${how}`, "info");
					}
					return {
						compaction: {
							summary: rulesBlock(saved) + text + fileListsSection(readFiles, modifiedFiles),
							// pi keeps keepRecentTokens counted at about 4 characters per token; here they are real
							// tokens. The summary was written from the whole conversation, so a later cut loses nothing
							firstKeptEntryId: trimRecent(branchEntries as any, preparation.firstKeptEntryId, recentBudget, (e) =>
								e.type === "message" && e.message && (e.message.role as string) !== "system" ? est(e.message as AgentMessage) : 0,
							),
							tokensBefore: preparation.tokensBefore,
							details,
						},
					};
				}
				if (ctx.hasUI) ctx.ui.notify("Inkpen: empty summary, falling back to pi's compaction", "warning");
			} catch (e) {
				if (signal.aborted) return { cancel: true };
				if (ctx.hasUI) ctx.ui.notify(`Inkpen: in-place summary failed (${(e as Error).message}), falling back`, "warning");
			}
		}

		// 2. any other model: pi's own summary, without the head, plus the rules
		if (!ctx.model) return undefined;
		const auth = await ctx.modelRegistry.getApiKeyAndHeaders(ctx.model);
		if (!auth.ok) return undefined;
		const headMsgs = new Set(
			(branchEntries as any[]).filter((e) => head.ids.includes(e.id)).map((e) => e.message),
		);
		const prep = { ...preparation, messagesToSummarize: preparation.messagesToSummarize.filter((m) => !headMsgs.has(m)) };
		try {
			const res = await compact(prep, ctx.model, auth.apiKey ?? "", auth.headers as Record<string, string> | undefined, customInstructions, signal);
			details.inkpen!.method = "pi";
			return {
				compaction: {
					summary: rulesBlock(saved) + res.summary,
					firstKeptEntryId: res.firstKeptEntryId,
					tokensBefore: res.tokensBefore,
					details: { ...(res.details as object), inkpen: details.inkpen },
				},
			};
		} catch (e) {
			if (signal.aborted) return { cancel: true };
			return undefined; // let pi try on its own
		}
	});

	// --- rules ----------------------------------------------------------------------------------------

	pi.registerTool({
		name: "save_rule",
		label: "Save rule",
		description:
			"Save a lasting rule or decision for the whole work (style, terminology, sources, structure). Saved rules survive compaction: they are kept verbatim at the top of every summary.",
		promptSnippet: "Save a lasting rule or decision so that it survives compaction",
		promptGuidelines: [
			"Use save_rule when the user states a lasting decision, constraint or style rule for the whole work, or confirms one you proposed; one rule per call, in one or two sentences.",
		],
		parameters: Type.Object({
			rule: Type.String({ description: "The rule, self-contained (understandable without the conversation)" }),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const text = params.rule.trim().replace(/\s+/g, " ");
			const n = rules(ctx).length + 1;
			pi.appendEntry(RULE_ENTRY, { text, at: Date.now() } satisfies Rule);
			return {
				content: [{ type: "text", text: `Rule ${n} saved: ${text}` }],
				details: { n, text },
			};
		},
	});

	pi.registerCommand("rules", {
		description: "Inkpen: list the rules saved with save_rule",
		handler: async (_args, ctx) => {
			const list = rules(ctx);
			ctx.ui.notify(
				list.length ? list.map((r, i) => `${i + 1}. ${r.text}`).join("\n") : "No rules saved yet (the model saves them with save_rule).",
				"info",
			);
		},
	});

	// --- web pages ------------------------------------------------------------------------------------

	pi.registerTool({
		name: "web_fetch",
		label: "Web fetch",
		description:
			"Read a web page as clean Markdown (main content only: no menus, scripts or styles). With query, keep only the sections of a long page that match it.",
		promptSnippet: "Read a web page as Markdown (main content only)",
		promptGuidelines: [
			"Use web_fetch instead of curl or wget to read web pages; pass query with a few keywords to keep only the relevant sections of long pages.",
		],
		parameters: Type.Object({
			url: Type.String({ description: "http(s) URL of the page" }),
			query: Type.Optional(Type.String({ description: "Keywords: keep only the sections that match them" })),
			max_chars: Type.Optional(Type.Number({ description: "Maximum characters returned (default 20000)" })),
		}),
		async execute(_id, params, signal) {
			const maxChars = Math.max(1000, Math.min(params.max_chars ?? 20000, 200000));
			const page = await fetchPage(params.url, { query: params.query, maxChars, signal });
			const head = `# ${page.title || page.url}\nSource: ${page.url}\n\n`;
			const tail = page.truncated
				? `\n\n[web_fetch: ${page.markdown.length} of ${page.fullLength} characters${params.query ? `, sections matching "${params.query}"` : ""}. Call again with another query or a larger max_chars for more.]`
				: "";
			return {
				content: [{ type: "text", text: head + page.markdown + tail }],
				details: { url: page.url, title: page.title, chars: page.markdown.length, fullLength: page.fullLength },
			};
		},
	});

	// --- the material of the work -------------------------------------------------------------------

	pi.registerTool({
		name: "corpus_search",
		label: "Corpus search",
		description:
			"Search a folder of books, chapters, notes and transcripts (Markdown, text, subtitles) and return the best-matching passages with file and line. Much cheaper than reading whole files: use it first, then read only the lines you need.",
		promptSnippet: "Find passages in books, notes and transcripts without reading whole files",
		promptGuidelines: [
			"Use corpus_search before reading whole books or long sources: it returns the matching passages with file:line; then read only the needed lines (read with offset/limit). Every file kept in the context slows down each generated token.",
		],
		parameters: Type.Object({
			query: Type.String({ description: "Words to look for (any language; accents are ignored)" }),
			path: Type.Optional(Type.String({ description: "Folder to search, relative to the working directory (default: the working directory)" })),
			k: Type.Optional(Type.Number({ description: "Number of passages (default 8, max 30)" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const root = resolve(ctx.cwd, params.path ?? ".");
			const k = Math.max(1, Math.min(params.k ?? 8, 30));
			const r = search(root, params.query, k);
			if (r.hits.length === 0) {
				return { content: [{ type: "text", text: `No passage matches "${params.query}" (${r.files} files searched).` }], details: { hits: 0 } };
			}
			const body = r.hits
				.map((h) => {
					const t = h.text.length > 1500 ? `${h.text.slice(0, 1500)}…` : h.text;
					return `### ${h.file}:${h.line}${h.heading ? ` (${h.heading})` : ""}\n${t}`;
				})
				.join("\n\n");
			return {
				content: [{ type: "text", text: `${r.hits.length} passages from ${r.files} files:\n\n${body}` }],
				details: { hits: r.hits.length, files: r.files, chunks: r.chunks },
			};
		},
	});

	// --- side work: /btw and delegate -------------------------------------------------------------

	const BTW_ENTRY = "inkpen-btw";
	/** Inkwell runs one request at a time: side work waits for its turn instead of piling up. */
	let sideQueue: Promise<unknown> = Promise.resolve();
	const exclusive = <T>(f: () => Promise<T>): Promise<T> => {
		const run = sideQueue.then(f, f);
		sideQueue = run.catch(() => undefined);
		return run;
	};

	try {
		pi.registerEntryRenderer<{ question: string; answer: string }>(BTW_ENTRY, (entry, _o, theme) => {
			const d = entry.data;
			if (!d) return undefined;
			const box = new Box(1, 1, (t: string) => theme.bg("customMessageBg", t));
			box.addChild(new Text(`${theme.fg("accent", "btw")} ${theme.fg("dim", d.question)}`, 0, 0));
			box.addChild(new Text(d.answer, 0, 0));
			return box;
		});
	} catch {
		// older pi without entry renderers: /btw still answers through a notification
	}

	pi.registerCommand("btw", {
		description: "Inkpen: ask a side question about the conversation; the answer is not added to it (uses Inkwell's cache)",
		handler: async (args, ctx) => {
			const question = args.trim();
			if (!question) return ctx.ui.notify("Usage: /btw <question>", "info");
			if (!isInkwellModel(ctx.model) || !lastPayload) {
				return ctx.ui.notify("/btw needs a conversation already sent to Inkwell in this pi process (ask after the first answer).", "warning");
			}
			await ctx.waitForIdle();
			const b = branch(ctx);
			const lastMsg = [...b].reverse().find((e) => e.type === "message")?.message;
			const base = structuredClone(lastPayload);
			const tail = assistantAsOpenAI(lastMsg);
			if (tail) base.messages = [...((base.messages as unknown[]) ?? []), tail];
			const body = inPlaceRequest(base, BTW_INSTRUCTION(question), 2048);
			ctx.ui.setStatus("inkpen-btw", "btw: thinking…");
			try {
				const t0 = Date.now();
				const r = await exclusive(() =>
					fetch(`${baseUrl()}/v1/chat/completions`, {
						method: "POST",
						headers: { "Content-Type": "application/json", ...authHeaders() },
						body: JSON.stringify(body),
					}),
				);
				if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
				const json: any = await r.json();
				const answer = completionText(json) || "(empty answer)";
				const cached = json?.usage?.prompt_tokens_details?.cached_tokens;
				pi.appendEntry(BTW_ENTRY, { question, answer, at: Date.now(), cached, seconds: (Date.now() - t0) / 1000 });
				if (!ctx.hasUI) return;
				ctx.ui.notify(`btw: ${answer}`, "info");
			} catch (e) {
				ctx.ui.notify(`/btw failed: ${(e as Error).message}`, "error");
			} finally {
				ctx.ui.setStatus("inkpen-btw", undefined);
			}
		},
	});

	if (!CHILD) {
		pi.registerTool({
			name: "delegate",
			label: "Delegate",
			description:
				"Run a reading or research task in a separate, short-lived session (read-only tools: read, grep, find, ls, corpus_search, web_fetch) and get back only a compact report with file:line sources. Use it when the task needs reading a lot of material whose details you will not need afterwards: the material stays out of this conversation, which keeps it small and fast.",
			promptSnippet: "Have a separate session read a lot of material and return only a compact report",
			promptGuidelines: [
				"Use delegate for tasks that need reading much material once (several chapters, transcripts, long web pages) when only the conclusions matter here; give it a self-contained task with paths and what to report. Do not use delegate for small lookups (use corpus_search) or for work that must edit files.",
			],
			parameters: Type.Object({
				task: Type.String({ description: "Self-contained task: what to read (paths, URLs), what to find, what to report" }),
			}),
			async execute(_id, params, signal, onUpdate, ctx) {
				if (!ctx.model) throw new Error("no model selected");
				const r = await exclusive(() =>
					runDelegate({
						task: params.task,
						cwd: ctx.cwd,
						model: `${ctx.model!.provider}/${ctx.model!.id}`,
						thinking: pi.getThinkingLevel(),
						extensionPath: PACKAGE_DIR,
						tools: ["read", "grep", "find", "ls", "corpus_search", "web_fetch"],
						signal,
						onProgress: (s) => onUpdate?.({ content: [{ type: "text", text: `delegate: ${s}` }], details: {} }),
					}),
				);
				if (!r.text) throw new Error(`the delegated session produced no answer (exit ${r.exitCode}): ${r.stderr.slice(-500)}`);
				const report = r.text.length > 12000 ? `${r.text.slice(0, 12000)}\n[report cut at 12000 characters]` : r.text;
				return {
					content: [{ type: "text", text: report }],
					details: { turns: r.turns, contextTokens: r.inputTokens },
				};
			},
		});
	}

	// pi 1.x re-sends the last request to keep a provider's cache alive; Inkwell's cache does not expire, so it
	// would only keep the GPU busy
	try {
		(pi.on as (e: string, h: (e: unknown, ctx: ExtensionContext) => unknown) => void)("cache_warming_decision", (_e, ctx) =>
			isInkwellModel(ctx.model) ? { action: "stop" } : undefined,
		);
	} catch {
		// older pi: no cache warming
	}

	// --- meter and warnings -------------------------------------------------------------------------

	pi.on("session_start", async (_e, ctx) => {
		lastPayload = undefined;
		warnedSwitch = false;
		compactedAt = 0;
		// thresholds this session already moved (a resumed session), then the windows that make pi follow them
		thresholds.clear();
		judged = undefined;
		for (const e of branch(ctx)) {
			if (e.type === "custom" && e.customType === THRESHOLD_ENTRY && typeof e.data?.model === "string" && typeof e.data?.threshold === "number") {
				thresholds.set(e.data.model, e.data.threshold);
			}
		}
		// a compaction already followed by an answer was judged before this start
		const m = measure(branch(ctx) as any);
		judged = m.floor !== undefined ? m.compactionId : undefined;
		setSession(sessionName(ctx.cwd));
		profile = (await fetchProfile()) ?? profile;
		registerModels(true);
		updateStatus(ctx);
	});

	// --- Inkwell sessions (Inkwell 0.8): say when a request waits, save the project when pi closes ----------
	// Inkwell keeps one project in VRAM: a request of this project can wait while Inkwell saves another one (about
	// 3 s per GB). While a turn waits for its first token, the status line says what Inkwell is doing.
	let waitTimer: ReturnType<typeof setInterval> | undefined;
	const stopWaitWatch = (ctx: ExtensionContext) => {
		if (waitTimer) clearInterval(waitTimer);
		waitTimer = undefined;
		if (ctx.hasUI) ctx.ui.setStatus("inkpen-wait", undefined);
	};
	pi.on("turn_start", async (_e, ctx) => {
		if (!ctx.hasUI || !isInkwellModel(ctx.model) || !currentSession()) return;
		stopWaitWatch(ctx);
		const t0 = Date.now();
		waitTimer = setInterval(async () => {
			const p = await fetchProfile(baseUrl(), 800);
			const what = p?.activity;
			if (!waitTimer) return; // the answer started meanwhile
			ctx.ui.setStatus("inkpen-wait", what ? `Inkwell: ${what}, waiting ${Math.round((Date.now() - t0) / 1000)} s` : undefined);
		}, 1000);
	});
	pi.on("message_start", async (e, ctx) => {
		if (e.message.role === "assistant") stopWaitWatch(ctx);
	});
	pi.on("turn_end", async (_e, ctx) => stopWaitWatch(ctx));
	pi.on("session_shutdown", async (_e, ctx) => {
		stopWaitWatch(ctx);
		const name = currentSession();
		if (!name || !isInkwellModel(ctx.model)) return;
		// save this project now, so that a restart of Inkwell does not lose the turns not saved yet
		try {
			await fetch(`${baseUrl()}/v1/inkwell/sessions/${encodeURIComponent(name)}/suspend`, { method: "POST", headers: authHeaders(), signal: AbortSignal.timeout(30000) });
		} catch {
			// an Inkwell older than 0.8, or not running: nothing to save
		}
	});

	/** Tokens beyond which generation would drop under MIN_DECODE, for the current mode. */
	const speedBudget = (ctx: ExtensionContext): number | undefined => {
		const mode = modeNow(ctx);
		const line = mode && MIN_DECODE > 0 ? decodeLine(profile, mode) : undefined;
		return line ? tokensForSpeed(line, MIN_DECODE) : undefined;
	};

	pi.on("agent_end", async (_e, ctx) => {
		if (!isInkwellModel(ctx.model)) return;
		profile = (await fetchProfile()) ?? profile;
		// pi may have shut the session down while the profile was loading (print mode exits after the answer)
		try {
			ctx.sessionManager.getLeafId();
		} catch {
			return;
		}
		// Inkwell restarted with other contexts (--ctx auto follows the free VRAM): follow them
		registerModels(true);
		adapt(ctx);
		updateStatus(ctx);
		// defend the generation speed: compact when the context makes generation slower than MIN_DECODE
		const tokens = ctx.getContextUsage()?.tokens;
		const budget = speedBudget(ctx);
		const window = ctx.model?.contextWindow ?? Infinity;
		if (compactedAt === -1 && tokens) compactedAt = tokens;
		if (!CHILD && tokens && budget && budget < window - 16384 && tokens > budget && budget > 48000) {
			// after a compaction the context is head + summary + recent turns; compact again only once it has grown
			if (compactedAt === 0 || tokens > compactedAt + budget * 0.2) {
				compactedAt = tokens;
				if (ctx.hasUI) {
					ctx.ui.notify(
						`Inkpen: ${fmtTokens(tokens)} tokens in context; beyond ${fmtTokens(budget)} generation drops under ${MIN_DECODE} tok/s. Compacting.`,
						"info",
					);
				}
				ctx.compact({
					onComplete: () => {
						compactedAt = -1; // measured at the next agent_end
						updateStatus(ctx);
					},
				});
				return;
			}
		}
		// the automatic model leaves the precise weights once the conversation outgrows their context
		const usage = ctx.getContextUsage();
		const precise = profile?.contexts?.precise;
		if (
			ctx.hasUI &&
			!warnedSwitch &&
			ctx.model &&
			modeOfModelId(ctx.model.id) === "auto" &&
			profile?.current_mode === "precise" &&
			precise &&
			usage?.tokens &&
			usage.tokens + 8192 > precise * 0.9
		) {
			warnedSwitch = true;
			ctx.ui.notify(
				`Inkpen: ${fmtTokens(usage.tokens)} tokens, close to the precise context (${fmtTokens(precise)}). Beyond it Inkwell moves to the fast weights. Run /compact now to stay on the precise ones.`,
				"warning",
			);
		}
	});

	// --- thinking loops: warn the first time, act if the same repetition comes back ------------------------

	const watch = new ThinkingWatch({
		...DEFAULT_WATCH,
		words: Number(process.env.INKPEN_LOOP_WORDS ?? DEFAULT_WATCH.words),
		repeats: Number(process.env.INKPEN_LOOP_REPEATS ?? DEFAULT_WATCH.repeats),
	});
	// the answer: twice the repeats (a table or a list may repeat on purpose) and no compressibility check (code
	// and tables compress well without being loops)
	const answerWatch = new ThinkingWatch({ ...watch.opt, repeats: watch.opt.repeats * 2, window: 0 });
	const calls = new RepeatedCalls(3);
	const stale = new StaleReads();
	const loopStats = newStats();
	let thinkingChars = 0;
	let stopped = false;
	let nudgePending: string | undefined;
	const loopEvent = (ctx: ExtensionContext, kind: string, detail: Record<string, unknown>, text: string, level: "info" | "warning") => {
		if (ctx.hasUI) ctx.ui.notify(text, level);
		if (LOOP_LOG) {
			try {
				appendFileSync(LOOP_LOG, JSON.stringify({ t: new Date().toISOString(), kind, model: ctx.model?.id, ...detail }) + "\n");
			} catch {
				// the log is a convenience: never break the session for it
			}
		}
	};
	const short = (p: string) => (p.length > 80 ? `${p.slice(0, 77)}...` : p);

	pi.on("message_start", async (e, _ctx) => {
		if (e.message.role === "assistant") {
			watch.startMessage();
			answerWatch.startMessage();
			thinkingChars = 0;
			stopped = false;
		} else if (e.message.role === "user") {
			calls.reset();
			stale.count = 0; // a new request may ask about the same lines
		}
	});

	pi.on("message_update", async (e, ctx) => {
		const ev = e.assistantMessageEvent as { type: string; delta?: string };
		if (!LOOP_WATCH || !ev.delta || stopped) return;
		const thinking = ev.type === "thinking_delta";
		if (!thinking && ev.type !== "text_delta") return;
		if (thinking) thinkingChars += ev.delta.length;
		const w = thinking ? watch : answerWatch;
		const part = thinking ? "thinking" : "answer";
		const v = w.push(ev.delta);
		if (v.action === "warn") {
			loopStats.warnings++;
			loopEvent(ctx, "warn", { part, phrase: v.phrase, count: v.count, why: v.why }, `Inkpen: the ${part} is repeating itself ("${short(v.phrase)}", ${v.count} times). Letting it go on; if the same repetition comes back, Inkpen stops it.`, "warning");
		} else if (v.action === "act") {
			loopStats.stops++;
			stopped = true;
			nudgePending = thinking ? LOOP_NUDGE : ANSWER_NUDGE;
			w.forget();
			loopEvent(ctx, "stop", { part, phrase: v.phrase, count: v.count, why: v.why, thinkingChars }, `Inkpen: the same repetition came back after the warning ("${short(v.phrase)}", ${v.count} times). Stopping the ${part} and asking the model to finish.`, "warning");
			ctx.abort();
		}
	});

	pi.on("message_end", async (e, ctx) => {
		const m = e.message as { role: string; stopReason?: string; content?: Array<{ type: string; text?: string }> };
		if (m.role !== "assistant") return;
		loopStats.thinkingChars.push(thinkingChars);
		if (m.stopReason === "length") {
			loopStats.truncated++;
			const answered = (m.content ?? []).some((c) => c.type === "text" && c.text?.trim());
			loopEvent(ctx, "cut", { thinkingChars, answered }, answered ? "Inkpen: the answer was cut at max_tokens." : "Inkpen: the answer was cut at max_tokens while the model was still thinking (a possible loop).", "warning");
		}
	});

	pi.on("agent_end", async (_e, ctx) => {
		const nudge = nudgePending;
		if (!nudge) return;
		nudgePending = undefined;
		// the thinking level stays as it is: Inkwell writes it before the first message, so changing it would
		// make the whole conversation be read again
		// an aborted run does not take queued follow-ups: wait until pi is idle, then start a new turn
		const started = Date.now();
		const timer = setInterval(() => {
			if (ctx.isIdle()) {
				clearInterval(timer);
				pi.sendUserMessage(nudge);
			} else if (Date.now() - started > 10000) {
				clearInterval(timer);
				if (ctx.hasUI) ctx.ui.notify("Inkpen: the loop was stopped; ask for the answer when ready.", "warning");
			}
		}, 50);
	});

	// --- sandbox: per-project allowed folders and a default bash timeout (see src/sandbox.ts) ----------------
	let sandbox: Sandbox | undefined | null = null; // null = not loaded yet
	const sandboxFor = (ctx: ExtensionContext): Sandbox | undefined => {
		if (sandbox === null) {
			sandbox = loadSandbox(ctx.cwd, homedir());
			if (sandbox && ctx.hasUI) ctx.ui.notify(`Inkpen sandbox (${sandbox.source}): ${sandbox.allow.join(", ")}; bash timeout ${sandbox.bashTimeout}s`, "info");
		}
		return sandbox;
	};
	pi.on("session_start", async (_e, ctx) => {
		sandbox = null;
		sandboxFor(ctx);
	});
	pi.on("tool_call", async (e, ctx) => {
		const sb = sandboxFor(ctx);
		if (!sb) return undefined;
		const v = checkCall(e.toolName, e.input as Record<string, unknown>, sb, ctx.cwd, homedir());
		if (v.block) {
			loopEvent(ctx, "sandbox-block", { tool: e.toolName }, v.block, "warning");
			return { block: true, reason: v.block };
		}
		return undefined;
	});

	// --- many reads in a row and no change (see src/progress.ts) ------------------------------------------
	const progress = new NoProgressWatch();
	pi.on("tool_call", async (e, ctx) => {
		if (!LOOP_WATCH) return undefined;
		const v = progress.push(e.toolName, e.input as Record<string, unknown>, ctx.cwd);
		if (v === "warn") loopEvent(ctx, "warn-reads", { reads: progress.reads }, NO_PROGRESS_WARN(progress.reads), "warning");
		if (v === "block") {
			loopEvent(ctx, "block-reads", { reads: progress.reads }, NO_PROGRESS_BLOCK(progress.reads), "warning");
			return { block: true, reason: NO_PROGRESS_BLOCK(progress.reads) };
		}
		return undefined;
	});

	// --- reads that show nothing new (see src/stale.ts) ---------------------------------------------------
	const repoFiles = new RepoFiles();
	pi.on("tool_call", async (e, ctx) => {
		if (!LOOP_WATCH) return undefined;
		const input = e.input as Record<string, unknown>;
		if (stale.blocks(classify(e.toolName, input, ctx.cwd))) {
			stale.blocked++;
			loopEvent(ctx, "block-stale", { reads: stale.count }, STALE_BLOCK(stale.count), "warning");
			return { block: true, reason: STALE_BLOCK(stale.count) };
		}
		repoFiles.track(e.toolName, input, ctx.cwd);
		return undefined;
	});
	pi.on("tool_result", async (e, ctx) => {
		if (!LOOP_WATCH) return undefined;
		const text = e.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
		if (stale.result(classify(e.toolName, e.input, ctx.cwd), text, repoFiles.changed()) !== "warn") return undefined;
		loopEvent(ctx, "warn-stale", { reads: stale.count }, STALE_WARN(stale.count), "warning");
		// the model must see the warning too: a line after what the read printed (the cached prompt stays as it is)
		return { content: [...e.content, { type: "text" as const, text: STALE_WARN(stale.count) }] };
	});
	pi.on("session_compact", async () => stale.forget());

	pi.on("tool_call", async (e, ctx) => {
		if (!LOOP_WATCH) return undefined;
		const r = calls.push(e.toolName, e.input);
		if (r === "warn") {
			loopStats.warnings++;
			loopEvent(ctx, "warn-call", { tool: e.toolName }, `Inkpen: ${e.toolName} called ${calls.limit} times in a row with the same arguments. One more identical call will be blocked.`, "warning");
		} else if (r === "block") {
			loopStats.blockedCalls++;
			loopEvent(ctx, "block-call", { tool: e.toolName }, `Inkpen: blocked a repeated ${e.toolName} call (same arguments again).`, "warning");
			return {
				block: true,
				reason: `Blocked by Inkpen: this exact ${e.toolName} call already ran ${calls.limit} times in a row with the same arguments. Do not repeat it; change approach, or answer with what you know.`,
			};
		}
		return undefined;
	});

	// --- tool calls Inkwell could not read: show the model what it wrote, instead of pi's blind retry ----------
	// (see src/unreadable.ts). INKPEN_UNREADABLE_LIMIT=0 leaves these errors to pi.
	const unreadable = new UnreadableCalls(Number(process.env.INKPEN_UNREADABLE_LIMIT ?? 3));
	let unreadableNote: string | undefined;

	pi.on("message_end", async (e, ctx) => {
		const m = e.message as { role: string; stopReason?: string; errorMessage?: string; content?: unknown[] };
		if (!unreadable.push(m)) return undefined;
		const error = unreadableError(m) as string;
		unreadableNote = feedback(error);
		loopEvent(ctx, "unreadable-call", { error: short(error) }, "Inkpen: Inkwell could not read a tool call; showing the model what it wrote and asking it to write the call again.", "warning");
		// pi leaves error messages out of the model's context and may retry them blindly: end this one normally,
		// and the note added at turn_end tells the model what went wrong
		return {
			message: {
				...(e.message as object),
				stopReason: "stop",
				errorMessage: undefined,
				content: [...(m.content ?? []), { type: "text", text: "(tool call not readable: not run)" }],
			} as typeof e.message,
		};
	});

	pi.on("turn_end", async (e) => {
		const note = unreadableNote;
		if (!note) return undefined;
		unreadableNote = undefined;
		return {
			entries: [...e.entries, { type: "custom_message" as const, customType: "inkpen-unreadable-call", content: note, display: true }],
			continue: true,
		};
	});

	pi.on("turn_end", async (_e, ctx) => {
		// the first answer after a compaction says how long the context really is now
		try {
			adapt(ctx);
		} catch {
			// a stale context (print mode shutting down)
		}
		updateStatus(ctx);
	});
	pi.on("session_compact", async (_e, ctx) => updateStatus(ctx));

	const warnReread = (ctx: ExtensionContext, what: string) => {
		if (!ctx.hasUI || !isInkwellModel(ctx.model)) return;
		const tokens = ctx.getContextUsage()?.tokens;
		const mode = modeNow(ctx);
		if (!tokens || tokens < 4096 || !mode) return;
		const s = rereadSeconds(profile, mode, tokens);
		ctx.ui.notify(
			`Inkpen: ${what} changes the start of the prompt, so Inkwell reads the whole conversation again (${fmtTokens(tokens)} tokens${s ? `, about ${fmtSeconds(s)}` : ""}).`,
			"warning",
		);
	};

	pi.on("thinking_level_select", async (e, ctx) => {
		if (e.previousLevel !== undefined && e.level !== e.previousLevel) warnReread(ctx, "changing the thinking level");
	});

	pi.on("model_select", async (e, ctx) => {
		if (e.source === "restore" || !e.previousModel) return updateStatus(ctx);
		if (isInkwellModel(e.model) && isInkwellModel(e.previousModel) && e.model.id !== e.previousModel.id) {
			warnReread(ctx, "changing Inkwell mode (weights reload in 15-30 s)");
		}
		updateStatus(ctx);
	});

	pi.registerCommand("inkpen", {
		description: "Inkpen: Inkwell status, context and cache (/inkpen loops: thinking-loop counters)",
		handler: async (args, ctx) => {
			if (args?.trim() === "loops") {
				ctx.ui.notify(`${statsReport(loopStats)}\n  reads that showed nothing new: ${stale.count} now, warnings ${stale.warnings}, reads blocked ${stale.blocked}${LOOP_WATCH ? "" : "\n  (watch off: INKPEN_LOOP_WATCH=off)"}`, "info");
				return;
			}
			profile = (await fetchProfile()) ?? profile;
			const usage = ctx.getContextUsage();
			const mode = modeNow(ctx);
			const lines = [
				`Inkwell ${profile ? `at ${baseUrl()}` : `not reachable at ${baseUrl()}`}`,
				profile ? `weights loaded: ${profile.current_mode ?? "?"}, KV ${profile.kv ?? "?"}, cached tokens ${fmtTokens(profile.cached_tokens ?? 0)}` : "",
				profile?.contexts
					? `contexts: ${Object.entries(profile.contexts)
							.filter(([, v]) => v)
							.map(([k, v]) => `${k} ${fmtTokens(v as number)}`)
							.join(", ")}`
					: "",
				ctx.model ? `pi model: ${ctx.model.provider}/${ctx.model.id}` : "",
				usage?.tokens != null ? `context used: ${fmtTokens(usage.tokens)}` : "",
			];
			if (isInkwellModel(ctx.model)) {
				const z = sizing(ctx);
				const b = budgets(ctx);
				lines.push(
					`compaction point: ${fmtTokens(z.threshold)} of ${fmtTokens(z.window)} (starts at ${Math.round(COMPACT_AT * 100)}%, highest ${fmtTokens(z.ceil)}); room wanted after a compaction: ${fmtTokens(z.room)}${z.m.largestStep ? ` (largest step seen ${fmtTokens(z.m.largestStep)})` : ""}`,
				);
				if (z.m.floor !== undefined) lines.push(`after the last compaction the context restarted at ${fmtTokens(z.m.floor)} tokens: ${fmtTokens(Math.max(0, z.threshold - z.m.floor))} of room`);
				lines.push(`next compaction keeps verbatim: opening up to ${fmtTokens(b.head)}, recent messages up to ${fmtTokens(b.recent)} (real tokens)`);
				const e = profile?.engine;
				if (e?.context) lines.push(`Inkwell engine: context ${fmtTokens(e.context)}, prompt chunk ${e.prefill_chunk ?? "?"}, experts in RAM ${(e.experts_in_ram_gib ?? 0).toFixed(2)} GiB`);
			}
			if (usage?.tokens && mode) {
				const s = rereadSeconds(profile, mode, usage.tokens);
				if (s) lines.push(`full re-read on ${mode}: ${fmtSeconds(s)}; in-place compaction reads only the instruction`);
			}
			const line = mode ? decodeLine(profile, mode) : undefined;
			if (line && usage?.tokens != null) {
				lines.push(`generation now ~${Math.round(decodeAt(line, usage.tokens))} tok/s (${Math.round(decodeAt(line, 0))} with an empty context, ${Math.round(decodeAt(line, 1_000_000))} at 1M)`);
				const budget = speedBudget(ctx);
				if (budget) lines.push(`speed budget: compaction beyond ${fmtTokens(budget)} tokens (INKPEN_MIN_DECODE=${MIN_DECODE} tok/s)`);
			}
			const c = latestCompaction(ctx)?.details as InkpenDetails | undefined;
			if (supportsCheckpoints(profile)) lines.push(`opening checkpoint: ${checkpointedHead ? `confirmed by Inkwell (${checkpointedHead.length} messages)` : "not confirmed yet"}`);
			if (c?.inkpen) lines.push(`last compaction: ${c.inkpen.method}, ${c.inkpen.headIds.length} opening messages kept, ${c.inkpen.rules} rules`);
			lines.push(`rules saved: ${rules(ctx).length}`);
			ctx.ui.notify(lines.filter(Boolean).join("\n"), "info");
		},
	});
}
