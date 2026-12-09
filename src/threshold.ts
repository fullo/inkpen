/**
 * When to compact, decided from the conversation.
 *
 * Inkwell reserves its context once, at startup, and a reserved context costs no speed: generation slows with the
 * tokens in the context, not with the size reserved. So the window stays as it is and Inkpen only moves the point
 * where pi compacts.
 *
 * pi compacts when the context passes `contextWindow - reserveTokens`. Inkpen tells pi a window smaller than the
 * real one ("effective window"), so that pi compacts at the threshold Inkpen wants, also in the middle of a long
 * run, and registers the models again when the threshold moves.
 *
 *  - Start: a share of the real window (INKPEN_COMPACT_AT, default 0.8), never above `window - reserveTokens`.
 *  - After every compaction: the first answer says how many tokens the context really restarts from (the floor:
 *    system prompt, opening kept verbatim, summary, recent messages). What is left up to the threshold is the room
 *    to work in before the next compaction. If it is less than the room the conversation needs, the threshold moves
 *    up, at most to `window - reserveTokens`.
 *  - If that is not enough either, the next compaction keeps a shorter opening and fewer recent messages.
 *
 * The room the conversation needs is INKPEN_MIN_ROOM tokens (default 32768) or twice the largest growth of the
 * prompt between two answers seen so far (a large file read), whichever is larger, and never more than half of
 * what the window allows.
 */

export interface Usage {
	input?: number;
	cacheRead?: number;
}

/** Real tokens of the prompt an answer was generated from, as the server counted them. */
export function promptTokens(u: Usage | undefined): number {
	return (u?.input ?? 0) + (u?.cacheRead ?? 0);
}

/** The highest threshold: `reserve` tokens stay free for the answer (and for the summary request). */
export function ceiling(window: number, reserve: number): number {
	return Math.max(0, window - reserve);
}

/** The threshold a session starts with: a share of the window, never above the ceiling. */
export function baseThreshold(window: number, reserve: number, share: number): number {
	const s = share > 0 && share <= 1 ? share : 1;
	return Math.min(Math.floor(window * s), ceiling(window, reserve));
}

/** The window to tell pi so that it compacts at `threshold` (pi compacts beyond contextWindow - reserve). */
export function effectiveWindow(threshold: number, reserve: number, window: number): number {
	return Math.max(1, Math.min(window, threshold + reserve));
}

/** Room a compaction cycle needs: `minRoom` or twice the largest step, at most half of the ceiling. */
export function neededRoom(minRoom: number, largestStep: number, ceil: number): number {
	return Math.max(0, Math.min(Math.max(minRoom, 2 * largestStep), Math.floor(ceil / 2)));
}

export interface Move {
	/** the threshold from now on (never lower than before, never above the ceiling) */
	threshold: number;
	/** tokens of room between the floor and the new threshold */
	room: number;
	/** tokens of room still missing with the threshold at the ceiling (0: enough) */
	short: number;
}

/** After a compaction that left `floor` tokens: where the threshold goes so that `room` tokens are left. */
export function moveThreshold(current: number, floor: number, room: number, ceil: number): Move {
	const threshold = Math.min(ceil, Math.max(current, floor + room));
	return { threshold, room: Math.max(0, threshold - floor), short: Math.max(0, floor + room - ceil) };
}

export interface Budgets {
	/** tokens of the opening kept verbatim */
	head: number;
	/** tokens of the recent messages kept verbatim */
	recent: number;
}

/**
 * What a compaction may keep verbatim so that the context restarts at most `threshold - room` tokens long:
 * first the smallest useful tail of recent messages, then the opening (at most `share` of the window), then the
 * rest of the recent messages up to pi's keepRecentTokens. All in real tokens.
 */
export function floorBudgets(o: {
	threshold: number;
	room: number;
	window: number;
	share: number;
	keepRecent: number;
	summary: number;
	recentMin: number;
}): Budgets {
	const avail = Math.max(0, o.threshold - o.room - o.summary);
	const recent0 = Math.min(o.keepRecent, o.recentMin);
	const head = Math.max(0, Math.floor(Math.min(o.window * o.share, avail - recent0)));
	const recent = Math.max(recent0, Math.min(o.keepRecent, avail - head));
	return { head, recent };
}

interface EntryLike {
	id: string;
	type: string;
	message?: { role?: string; usage?: Usage };
}

export interface Measure {
	/** id of the latest compaction, if any */
	compactionId?: string;
	/** real prompt tokens of the first answer after it (undefined until that answer exists) */
	floor?: number;
	/** real prompt tokens of the last answer before it */
	before?: number;
	/** largest growth of the prompt between two consecutive answers, compactions excluded */
	largestStep: number;
}

/** What the session says about its own size: read from the answers' usage, so it survives a restart of pi. */
export function measure(entries: EntryLike[]): Measure {
	let compactionId: string | undefined;
	let floor: number | undefined;
	let before: number | undefined;
	let prev: number | undefined;
	let largestStep = 0;
	for (const e of entries) {
		if (e.type === "compaction") {
			compactionId = e.id;
			floor = undefined;
			before = prev;
			prev = undefined; // the prompt shrinks here: not a step
			continue;
		}
		if (e.type !== "message" || e.message?.role !== "assistant") continue;
		const t = promptTokens(e.message.usage);
		if (t <= 0) continue;
		if (compactionId !== undefined && floor === undefined) floor = t;
		if (prev !== undefined && t > prev) largestStep = Math.max(largestStep, t - prev);
		prev = t;
	}
	return { compactionId, floor, before, largestStep };
}

/**
 * The entry a compaction keeps from, moved later when the recent messages pi chose are more than `budget` real
 * tokens (pi counts about 4 characters per token: on code that is half the real count, so "20K recent" were up to
 * 40K). It only moves to a user or assistant message (never between a tool call and its result) and never past
 * the last assistant message: what comes before the cut must be in the request the summary is written from.
 */
export function trimRecent(entries: EntryLike[], firstKeptEntryId: string, budget: number, tokens: (e: EntryLike) => number): string {
	const k0 = entries.findIndex((e) => e.id === firstKeptEntryId);
	if (k0 < 0) return firstKeptEntryId;
	let lastAssistant = -1;
	for (let i = entries.length - 1; i >= k0; i--) {
		if (entries[i].type === "message" && entries[i].message?.role === "assistant") {
			lastAssistant = i;
			break;
		}
	}
	// tokens from each entry to the end
	const suffix = new Array<number>(entries.length + 1).fill(0);
	for (let i = entries.length - 1; i >= k0; i--) suffix[i] = suffix[i + 1] + tokens(entries[i]);
	if (suffix[k0] <= budget) return firstKeptEntryId;
	let last = -1;
	for (let i = k0; i <= lastAssistant; i++) {
		const role = entries[i].type === "message" ? entries[i].message?.role : undefined;
		if (role !== "user" && role !== "assistant") continue;
		last = i;
		if (suffix[i] <= budget) return entries[i].id;
	}
	// nothing fits: keep from the last place a cut is allowed (the last answer and its tool results)
	return last >= 0 ? entries[last].id : firstKeptEntryId;
}
