/**
 * How generation slows down as the context grows, from the measures in Inkwell's profile.
 *
 * Every generated token reads the KV of the global-attention layers, so the time per token grows linearly with
 * the tokens in the context: t(n) = a + b·n. Two or more measured runs (e.g. 32K and 128K) fix a and b.
 * On an RTX 5060 Ti 16 GB with Inkwell 0.5 and mixed KV (4 Dec 2026): precise 39.3 / 37.6 / 32.6 tok/s at 32K / 64K /
 * 128K, i.e. about 12 tok/s at 1M; fast 56.3 / 52.8 / 50.6 / 38.8 tok/s at 32K / 64K / 128K / 256K, about 19 at 1M.
 */

import type { Mode, Profile } from "./inkwell.ts";

export interface Line {
	/** seconds per token with an empty context */
	a: number;
	/** extra seconds per token for each token in the context */
	b: number;
}

/** Least-squares fit of seconds-per-token against context length, over the runs with the server's KV format. */
export function decodeLine(p: Profile | undefined, mode: Mode): Line | undefined {
	const all = p?.measured?.[mode]?.runs ?? [];
	const same = all.filter((r) => r.kv === p?.kv);
	let runs = same.length >= 2 && new Set(same.map((r) => r.ctx)).size >= 2 ? same : all;
	// one point per context length (median of the KV variants), so that the many 32K runs do not dominate
	const byCtx = new Map<number, number[]>();
	for (const r of runs) if (r.decode > 0) byCtx.set(r.ctx, [...(byCtx.get(r.ctx) ?? []), 1 / r.decode]);
	const pts = [...byCtx].map(([x, ys]) => [x, ys.sort((u, v) => u - v)[Math.floor(ys.length / 2)]] as const);
	if (pts.length < 2) return undefined;
	const n = pts.length;
	const mx = pts.reduce((s, [x]) => s + x, 0) / n;
	const my = pts.reduce((s, [, y]) => s + y, 0) / n;
	const sxx = pts.reduce((s, [x]) => s + (x - mx) ** 2, 0);
	const sxy = pts.reduce((s, [x, y]) => s + (x - mx) * (y - my), 0);
	const b = sxy / sxx;
	if (!(b > 0)) return undefined;
	return { a: my - b * mx, b };
}

export function decodeAt(line: Line, tokens: number): number {
	return 1 / (line.a + line.b * tokens);
}

/** The largest context that still generates at least `minTokPerSec`. */
export function tokensForSpeed(line: Line, minTokPerSec: number): number {
	return Math.max(0, Math.floor((1 / minTokPerSec - line.a) / line.b));
}
