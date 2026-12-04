/**
 * Thinking loops: Inkling-2-Mini sometimes keeps repeating the same reasoning (its model card says so, especially
 * while debugging code). Two watchers, with no model calls:
 *
 *  - ThinkingWatch reads the thinking (or, with twice the repeats, the answer) while it streams and finds a phrase
 *    (a run of words) that keeps coming back;
 *  - RepeatedCalls finds the same tool called with the same arguments several times in a row.
 *
 * The policy (decided by the user): the first time a repetition is seen, warn and let the model go on; if the same
 * repetition comes back after the warning, act.
 */

import { deflateRawSync } from "node:zlib";

export interface WatchOptions {
	/** Words in a phrase. */
	words: number;
	/** Times a phrase must appear before it counts as a repetition. */
	repeats: number;
	/** Characters of recent thinking checked for compressibility; 0 turns that check off. */
	window: number;
	/** Compressed size / raw size under which the recent thinking is going round in circles. */
	ratio: number;
}

export const DEFAULT_WATCH: WatchOptions = { words: 12, repeats: 5, window: 4000, ratio: 0.12 };

export type Verdict = { action: "none" } | { action: "warn" | "act"; phrase: string; count: number; why: "phrase" | "compress" };

/** Words compared without case and punctuation: "Wait, let me re-check." and "wait let me re-check" are the same. */
function words(s: string): string[] {
	return s
		.toLowerCase()
		.split(/\s+/)
		.map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
		.filter(Boolean);
}

/**
 * Follows the thinking of one message after another. The phrases warned about stay remembered for the session:
 * after a warning, the same phrase coming back `repeats` more times (in this message or in a later one) means act.
 */
export class ThinkingWatch {
	private counts = new Map<string, number>();
	private recent: string[] = [];
	private pending = "";
	private text = "";
	private checkedAt = 0;
	/**
	 * phrase → its count in the current message when it was warned about (0 for a warning in an earlier message).
	 * A loop is a cycle of many phrases that all come back together: a warning covers every phrase that is about
	 * as frequent as the one that triggered it, so the same loop gives one warning, not one per phrase.
	 */
	private warned = new Map<string, number>();
	private nWarnings = 0;

	readonly opt: WatchOptions;

	constructor(opt: WatchOptions = DEFAULT_WATCH) {
		this.opt = opt;
	}

	/** A new assistant message: the counts start again, the warnings stay. */
	startMessage(): void {
		this.counts.clear();
		this.recent = [];
		this.pending = "";
		this.text = "";
		this.checkedAt = 0;
		for (const k of this.warned.keys()) this.warned.set(k, 0);
	}

	/** After acting: the loop has been dealt with, a later one starts from a warning again. */
	forget(): void {
		this.warned.clear();
	}

	/** Warnings given in the session (one per loop). */
	get warnings(): number {
		return this.nWarnings;
	}

	/** Feeds a piece of thinking; returns what to do now. */
	push(delta: string): Verdict {
		this.text += delta;
		this.pending += delta;
		// only whole words: the last piece may be cut in the middle of one
		const cut = this.pending.search(/\s\S*$/);
		if (cut < 0) return { action: "none" };
		const done = words(this.pending.slice(0, cut));
		this.pending = this.pending.slice(cut);
		let best: { phrase: string; count: number } | undefined;
		for (const w of done) {
			this.recent.push(w);
			if (this.recent.length > this.opt.words) this.recent.shift();
			if (this.recent.length < this.opt.words) continue;
			const phrase = this.recent.join(" ");
			const c = (this.counts.get(phrase) ?? 0) + 1;
			this.counts.set(phrase, c);
			if (!best || c > best.count) best = { phrase, count: c };
		}
		if (!best) return { action: "none" };
		const v = this.judge(best.phrase, best.count, "phrase");
		if (v.action !== "none") return v;
		// a loop that rewords itself a little: the recent thinking compresses far better than reasoning that moves on
		if (this.opt.window > 0 && this.text.length >= this.opt.window && this.text.length - this.checkedAt >= this.opt.window / 4) {
			this.checkedAt = this.text.length;
			const tail = Buffer.from(this.text.slice(-this.opt.window));
			if (deflateRawSync(tail).length / tail.length < this.opt.ratio) {
				const top = this.top();
				if (top && top.count >= 2) return this.judge(top.phrase, Math.max(top.count, this.opt.repeats), "compress");
			}
		}
		return { action: "none" };
	}

	private top(): { phrase: string; count: number } | undefined {
		let best: { phrase: string; count: number } | undefined;
		for (const [phrase, count] of this.counts) if (!best || count > best.count) best = { phrase, count };
		return best;
	}

	private judge(phrase: string, count: number, why: "phrase" | "compress"): Verdict {
		const at = this.warned.get(phrase);
		if (at === undefined) {
			if (count < this.opt.repeats) return { action: "none" };
			this.warned.set(phrase, count);
			for (const [p, c] of this.counts) if (c >= 2 && !this.warned.has(p)) this.warned.set(p, c);
			this.nWarnings++;
			return { action: "warn", phrase, count, why };
		}
		if (count >= at + this.opt.repeats) return { action: "act", phrase, count, why };
		return { action: "none" };
	}
}

/**
 * The same tool with the same arguments, called again and again (an agent loop rather than a thinking loop):
 * at `limit` identical calls in a row the first verdict is a warning, the next identical call is blocked.
 */
export class RepeatedCalls {
	private last = "";
	private run = 0;
	private warnedKey = "";

	readonly limit: number;

	constructor(limit = 3) {
		this.limit = limit;
	}

	push(tool: string, args: unknown): "none" | "warn" | "block" {
		const key = `${tool} ${stableJson(args)}`;
		if (key === this.last) this.run++;
		else {
			this.last = key;
			this.run = 1;
		}
		if (this.run < this.limit) return "none";
		if (this.warnedKey !== key) {
			this.warnedKey = key;
			return "warn";
		}
		return "block";
	}

	/** Another kind of step (a user message): the run is broken. */
	reset(): void {
		this.last = "";
		this.run = 0;
	}
}

function stableJson(v: unknown): string {
	if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
	if (v && typeof v === "object") {
		return `{${Object.keys(v as object)
			.sort()
			.map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`)
			.join(",")}}`;
	}
	return JSON.stringify(v);
}

/** What the model is told when a loop is cut. */
export const LOOP_NUDGE =
	"Your reasoning was going round in circles and was stopped: it kept repeating the same steps. Do not check the same thing again. Answer now with what you already know, in a few sentences; if something is still uncertain, say what, and name the one step that would settle it.";

/** What the model is told when its answer keeps repeating the same text. */
export const ANSWER_NUDGE =
	"Your answer was stopped because it kept repeating the same text. Do not write it again. Finish the answer in a few sentences: say what is done and what is left, if anything.";

/** Counters for /inkpen loops and the log. */
export interface LoopStats {
	warnings: number;
	stops: number;
	blockedCalls: number;
	truncated: number;
	thinkingChars: number[];
}

export function newStats(): LoopStats {
	return { warnings: 0, stops: 0, blockedCalls: 0, truncated: 0, thinkingChars: [] };
}

export function statsReport(s: LoopStats): string {
	const n = s.thinkingChars.length;
	const sorted = [...s.thinkingChars].sort((a, b) => a - b);
	const median = n ? sorted[Math.floor(n / 2)] : 0;
	const max = n ? sorted[n - 1] : 0;
	return [
		`Thinking loops in this session:`,
		`  warnings ${s.warnings}, loops stopped ${s.stops}, repeated tool calls blocked ${s.blockedCalls}, answers cut at max_tokens ${s.truncated}`,
		`  thinking per answer (characters): median ${median}, longest ${max}, answers ${n}`,
	].join("\n");
}
