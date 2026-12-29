/**
 * Talking to Inkwell: its live profile (/v1/inkwell/profile) and the provider pi uses to reach it.
 */

export const PROVIDER = "inkwell";

export type Mode = "precise" | "fast" | "ultra_fast";

export interface Run {
	ctx: number;
	kv: string;
	prefill: number;
	decode: number;
}

/** The parts of GET /v1/inkwell/profile that Inkpen reads. Every field may be missing on older servers. */
export interface Profile {
	policy?: string;
	current_mode?: Mode | null;
	cached_tokens?: number;
	kv?: string;
	/** Inkling: one entry per mode; a server of one other model (Qwen4, Mistral 5 Nano): one entry for it */
	contexts?: Partial<Record<Mode, number | null>> & Record<string, number | null | undefined>;
	models?: Partial<Record<"auto" | Mode, string>>;
	measured?: Partial<Record<"fast" | "precise" | "ultra_fast", { runs?: Run[] }>> | null;
	/** Inkwell 0.4+: the state before the last message of each prompt is kept, so side requests do not evict the conversation. */
	side_branches?: boolean;
	/** Inkwell 0.4+: checkpoints requested with cache_control (limits and current states). */
	checkpoints?: Record<string, unknown> | null;
	/** Inkwell 0.7+: what the loaded engine really got. */
	engine?: { mode?: Mode; context?: number; prefill_chunk?: number; experts_in_ram_gib?: number; all_in_vram?: boolean } | null;
	/** Inkwell 0.8: the session in VRAM, and what the engine is doing between requests (for example a save) */
	session?: string | null;
	activity?: string | null;
}

/** Whether the server honours cache_control marks (Inkwell 0.4+). */
export function supportsCheckpoints(profile: Profile | undefined): boolean {
	return profile?.side_branches === true || (profile?.checkpoints != null && typeof profile.checkpoints === "object");
}

export function baseUrl(): string {
	return (process.env.INKWELL_URL ?? "http://127.0.0.1:8085").replace(/\/+$/, "").replace(/\/v1$/, "");
}

/**
 * The key Inkwell asks for when it listens on the network (`inkwell serve --api-key`, Inkwell 0.8). On this
 * machine (127.0.0.1) Inkwell needs none, and any value is accepted.
 */
export function apiKey(): string {
	return process.env.INKWELL_API_KEY || "inkwell";
}

let session: string | undefined;

/** The Inkwell session (project) of this pi session, sent as X-Inkwell-Session (see src/session.ts). */
export function setSession(name: string | undefined): void {
	session = name;
}

export function currentSession(): string | undefined {
	return session;
}

/** The session header alone (also given to pi for the requests of the model). */
export function sessionHeaders(): Record<string, string> {
	return session ? { "X-Inkwell-Session": session } : {};
}

/** Headers of every request Inkpen sends to Inkwell itself. */
export function authHeaders(): Record<string, string> {
	return { Authorization: `Bearer ${apiKey()}`, ...sessionHeaders() };
}

export async function fetchProfile(url = baseUrl(), timeoutMs = 1500): Promise<Profile | undefined> {
	try {
		const r = await fetch(`${url}/v1/inkwell/profile`, { headers: authHeaders(), signal: AbortSignal.timeout(timeoutMs) });
		if (!r.ok) return undefined;
		return (await r.json()) as Profile;
	} catch {
		return undefined;
	}
}

/**
 * Prefill rate (tokens/s) measured on this machine for a mode, at the run whose context is closest to `tokens`
 * and, when possible, with the same KV format the server uses. Undefined when the profile has no measures.
 */
export function prefillRate(p: Profile | undefined, mode: Mode, tokens: number): number | undefined {
	const runs = p?.measured?.[mode]?.runs;
	if (!runs?.length) return undefined;
	const sameKv = runs.filter((r) => r.kv === p?.kv);
	const pool = sameKv.length ? sameKv : runs;
	let best = pool[0];
	for (const r of pool) if (Math.abs(r.ctx - tokens) < Math.abs(best.ctx - tokens)) best = r;
	return best.prefill;
}

/** Seconds Inkwell needs to read `tokens` tokens again from scratch, or undefined without measures. */
export function rereadSeconds(p: Profile | undefined, mode: Mode, tokens: number): number | undefined {
	const rate = prefillRate(p, mode, tokens);
	return rate ? tokens / rate : undefined;
}

/** The mode a model id asks for, following Inkwell's own rule (server.rs, Models::choose). */
export function modeOfModelId(id: string): Mode | "auto" {
	const n = id.toLowerCase();
	if (n.includes("ultra")) return "ultra_fast";
	if (n.includes("precis")) return "precise";
	if (n.includes("fast") || n.includes("veloc")) return "fast";
	return "auto";
}

const DEFAULT_CTX = 204800;

/** Ids of the four models and the context Inkwell really has for each (the automatic one: the longest). */
export function modelWindows(p: Profile | undefined): { id: string; name: string; mode: Mode | "auto"; window: number }[] {
	const ctx = p?.contexts ?? {};
	// A server of one model that is not Inkling (Qwen4, Mistral 5 Nano) names only "auto" and gives its context
	// under the model's own key ("qwen4", "mistral5"): one model, with that context, not Inkling's four.
	const single = p?.models && Object.keys(p.models).length === 1 && p.models.auto;
	if (single) {
		const sizes = Object.values(ctx).filter((v): v is number => typeof v === "number" && v > 0);
		return [{ id: single, name: `${single} (Inkwell)`, mode: "auto", window: sizes.length ? Math.max(...sizes) : DEFAULT_CTX }];
	}
	const longest = Math.max(ctx.fast ?? 0, ctx.precise ?? 0, ctx.ultra_fast ?? 0) || DEFAULT_CTX;
	const names = p?.models ?? {};
	const out: { id: string; name: string; mode: Mode | "auto"; window: number }[] = [];
	if (ctx.precise !== null) out.push({ id: names.precise ?? "inkling-2-mini-precise", name: "Inkling 2 Mini, precise (Inkwell)", mode: "precise", window: ctx.precise ?? 65536 });
	if (ctx.fast !== null) out.push({ id: names.fast ?? "inkling-2-mini-fast", name: "Inkling 2 Mini, fast (Inkwell)", mode: "fast", window: ctx.fast ?? DEFAULT_CTX });
	if (ctx.ultra_fast) out.push({ id: names.ultra_fast ?? "inkling-2-mini-ultra-fast", name: "Inkling 2 Mini, ultra fast (Inkwell)", mode: "ultra_fast", window: ctx.ultra_fast });
	out.push({ id: names.auto ?? "inkling-2-mini", name: "Inkling 2 Mini, automatic (Inkwell)", mode: "auto", window: longest });
	return out;
}

/** The context Inkwell really has for a model id, or undefined for a model that is not one of its four. */
export function realWindow(p: Profile | undefined, id: string | undefined): number | undefined {
	return modelWindows(p).find((m) => m.id === id)?.window;
}

/**
 * Models for pi's provider registry. Each forced mode gets the context the server really has for it, so pi
 * compacts before Inkwell would have to change weights (the automatic model moves from the precise weights
 * to the fast ones once the conversation outgrows contexts.precise). `effective` may give pi a smaller window
 * for a model: pi compacts beyond contextWindow - reserveTokens, so that is how Inkpen moves the point where pi
 * compacts (threshold.ts).
 */
export function providerModels(p: Profile | undefined, effective?: (id: string, window: number) => number) {
	return modelWindows(p).map(({ id, name, window }) => ({
		id,
		name,
		reasoning: true,
		input: ["text"] as ("text" | "image")[],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: effective ? Math.min(window, Math.max(1, Math.floor(effective(id, window)))) : window,
		maxTokens: 16384,
		compat: { supportsDeveloperRole: false, maxTokensField: "max_tokens" as const, supportsStore: false },
	}));
}

export function isInkwellModel(model: { provider?: string; baseUrl?: string } | undefined): boolean {
	if (!model) return false;
	if (model.provider === PROVIDER) return true;
	const b = (model.baseUrl ?? "").replace(/\/+$/, "").replace(/\/v1$/, "");
	return b === baseUrl();
}
