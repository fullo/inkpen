import assert from "node:assert/strict";
import { test } from "node:test";
import { modelWindows, type Profile, providerModels, realWindow } from "../src/inkwell.ts";
import { baseThreshold, ceiling, effectiveWindow, floorBudgets, measure, moveThreshold, neededRoom, promptTokens, trimRecent } from "../src/threshold.ts";

const RESERVE = 16384; // pi's default compaction.reserveTokens

test("baseThreshold: a share of the window, never above window - reserve", () => {
	// 152K (fast weights, 8-bit KV, all in VRAM on 9/12): 80% is below the ceiling
	assert.equal(baseThreshold(155648, RESERVE, 0.8), 124518);
	// 64K: 80% would leave 13K free, the ceiling (16K free) wins
	assert.equal(baseThreshold(65536, RESERVE, 0.8), 49152);
	assert.equal(baseThreshold(65536, RESERVE, 1), ceiling(65536, RESERVE));
	// a share outside (0, 1] means pi's own point
	assert.equal(baseThreshold(131072, RESERVE, 0), ceiling(131072, RESERVE));
	assert.equal(baseThreshold(131072, RESERVE, 1.5), ceiling(131072, RESERVE));
});

test("effectiveWindow: the window that makes pi compact at the threshold", () => {
	for (const [window, threshold] of [[155648, 124518], [131072, 104857], [65536, 49152]]) {
		const eff = effectiveWindow(threshold, RESERVE, window);
		assert.ok(eff <= window, "never more than Inkwell really has");
		// pi: compact when tokens > contextWindow - reserveTokens
		assert.equal(eff - RESERVE, threshold);
	}
	assert.equal(effectiveWindow(200000, RESERVE, 131072), 131072);
});

test("neededRoom: the minimum, twice the largest step, at most half of the ceiling", () => {
	const ceil = ceiling(155648, RESERVE);
	assert.equal(neededRoom(32768, 0, ceil), 32768);
	assert.equal(neededRoom(32768, 10000, ceil), 32768);
	assert.equal(neededRoom(32768, 25000, ceil), 50000, "a 25K file read asks for 50K of room");
	assert.equal(neededRoom(32768, 60000, ceil), Math.floor(ceil / 2), "one very large step cannot ask for the whole window");
	assert.equal(neededRoom(32768, 0, ceiling(65536, RESERVE)), 24576, "64K: half of 49152");
});

test("moveThreshold: up only when the room is short, never above the ceiling, never down", () => {
	const ceil = ceiling(155648, RESERVE); // 139264
	// enough room already: nothing moves
	assert.deepEqual(moveThreshold(124518, 60000, 32768, ceil), { threshold: 124518, room: 64518, short: 0 });
	// floor 100K: 24.5K of room, 32768 wanted: the threshold goes to floor + room
	assert.deepEqual(moveThreshold(124518, 100000, 32768, ceil), { threshold: 132768, room: 32768, short: 0 });
	// floor 120K: even the ceiling leaves 19K
	assert.deepEqual(moveThreshold(124518, 120000, 32768, ceil), { threshold: ceil, room: 19264, short: 13504 });
	// a threshold that moved up stays there
	assert.equal(moveThreshold(132768, 60000, 32768, ceil).threshold, 132768);
});

test("floorBudgets: what stays verbatim leaves the room (9/12: 64K left 4.6K with the fixed budget)", () => {
	// 64K: threshold 49152, room 24576 -> 16384 for opening and recent messages after the summary
	const small = floorBudgets({ threshold: 49152, room: 24576, window: 65536, share: 0.25, keepRecent: 20000, summary: 8192, recentMin: 8192 });
	assert.deepEqual(small, { head: 8192, recent: 8192 });
	assert.ok(small.head + small.recent + 8192 + 24576 <= 49152);
	// 152K: the share limits the opening, pi's keepRecentTokens the recent messages
	const eff = effectiveWindow(124518, RESERVE, 155648);
	const large = floorBudgets({ threshold: 124518, room: 32768, window: eff, share: 0.25, keepRecent: 20000, summary: 8192, recentMin: 8192 });
	assert.deepEqual(large, { head: Math.floor(eff * 0.25), recent: 20000 });
	// no room at all: no opening, the smallest tail of recent messages
	assert.deepEqual(floorBudgets({ threshold: 20000, room: 16000, window: 36384, share: 0.25, keepRecent: 20000, summary: 8192, recentMin: 8192 }), { head: 0, recent: 8192 });
	// keepRecentTokens below the minimum is respected
	assert.equal(floorBudgets({ threshold: 5000, room: 2000, window: 6000, share: 0.25, keepRecent: 600, summary: 1000, recentMin: 8192 }).recent, 600);
});

const msg = (id: string, role: string, input?: number, cacheRead = 0) => ({
	id,
	type: "message",
	message: { role, ...(input !== undefined ? { usage: { input, cacheRead } } : {}) },
});

test("measure: floor after the latest compaction and the largest step, from the answers' usage", () => {
	assert.equal(promptTokens({ input: 100, cacheRead: 900 }), 1000);
	assert.equal(promptTokens(undefined), 0);
	const entries = [
		msg("u1", "user"),
		msg("a1", "assistant", 5000),
		msg("t1", "toolResult"),
		msg("a2", "assistant", 200, 30000), // a file read: +25200
		msg("a3", "assistant", 300, 31000),
		{ id: "c1", type: "compaction" },
		msg("a4", "assistant", 12000, 8000), // the floor: 20000 (not a step down from 31300)
		msg("a5", "assistant", 500, 21000),
	];
	assert.deepEqual(measure(entries), { compactionId: "c1", floor: 20000, before: 31300, largestStep: 25200 });
	// right after a compaction, before any answer: no floor yet
	assert.deepEqual(measure(entries.slice(0, 6)), { compactionId: "c1", floor: undefined, before: 31300, largestStep: 25200 });
	// no compaction
	assert.deepEqual(measure(entries.slice(0, 3)), { compactionId: undefined, floor: undefined, before: undefined, largestStep: 0 });
	// the second compaction resets the floor
	const two = [...entries, { id: "c2", type: "compaction" }, msg("a6", "assistant", 15000)];
	assert.deepEqual(measure(two), { compactionId: "c2", floor: 15000, before: 21500, largestStep: 25200 });
});

test("trimRecent: recent messages in real tokens, cut only at user or assistant messages", () => {
	const entries = [
		msg("u1", "user"),
		msg("a1", "assistant"), // pi's cut
		msg("t1", "toolResult"),
		msg("a2", "assistant"),
		msg("t2", "toolResult"),
		{ id: "x", type: "custom" },
		msg("a3", "assistant"),
		msg("t3", "toolResult"),
	];
	const tokens = (e: { type: string }) => (e.type === "message" ? 1000 : 0);
	// 6 messages of 1000 from a1: fits in 6000, nothing moves
	assert.equal(trimRecent(entries, "a1", 6000, tokens), "a1");
	// 4500: a2 (4 messages) is the first cut that fits; t1 is never a cut
	assert.equal(trimRecent(entries, "a1", 4500, tokens), "a2");
	assert.equal(trimRecent(entries, "a1", 5000, tokens), "a2");
	// 2000: the last answer and its tool result
	assert.equal(trimRecent(entries, "a1", 2000, tokens), "a3");
	// nothing fits: still the last answer, never a tool result and never nothing
	assert.equal(trimRecent(entries, "a1", 500, tokens), "a3");
	// unknown id: left to pi
	assert.equal(trimRecent(entries, "zz", 500, tokens), "zz");
});

test("trimRecent: never cuts after the last answer (it is not in the request the summary is written from)", () => {
	const entries = [msg("u1", "user"), msg("a1", "assistant"), msg("t1", "toolResult"), msg("a2", "assistant"), msg("u2", "user")];
	const tokens = () => 1000;
	// u2 alone would fit, but a2 would then be in neither the summary nor the kept messages
	assert.equal(trimRecent(entries, "a1", 1000, tokens), "a2");
});

const profile: Profile = { contexts: { precise: 65536, fast: 155648, ultra_fast: null } };

test("providerModels: pi gets the effective window, Inkpen keeps the real one", () => {
	const real = providerModels(profile);
	assert.deepEqual(real.map((m) => [m.id, m.contextWindow]), [
		["inkling-2-mini-precise", 65536],
		["inkling-2-mini-fast", 155648],
		["inkling-2-mini", 155648],
	]);
	const eff = providerModels(profile, (_id, window) => effectiveWindow(baseThreshold(window, RESERVE, 0.8), RESERVE, window));
	assert.deepEqual(eff.map((m) => m.contextWindow), [65536, 124518 + RESERVE, 124518 + RESERVE]);
	// never more than the real window, whatever the callback says
	assert.ok(providerModels(profile, () => 1e9).every((m, k) => m.contextWindow === real[k].contextWindow));
	assert.equal(realWindow(profile, "inkling-2-mini-fast"), 155648);
	assert.equal(realWindow(profile, "gpt-x"), undefined);
	assert.equal(modelWindows(undefined).at(-1)?.window, 204800, "no profile: Inkwell's default context");
});

test("a server of one model (Qwen4, Nano): its own name and context, not Inkling's four", () => {
	const q4 = { models: { auto: "qwen4-35b-a3b" }, contexts: { qwen4: 32768 } } as Profile;
	assert.deepEqual(modelWindows(q4), [{ id: "qwen4-35b-a3b", name: "qwen4-35b-a3b (Inkwell)", mode: "auto", window: 32768 }]);
	assert.equal(realWindow(q4, "qwen4-35b-a3b"), 32768);
	const nano = { models: { auto: "mistral5-nano" }, contexts: { mistral5: 131072 } } as Profile;
	assert.equal(providerModels(nano)[0].contextWindow, 131072);
	assert.equal(realWindow(nano, "inkling-2-mini"), undefined);
});
