/**
 * corpus_search: find passages in a folder of books and notes without loading whole files into the context.
 *
 * The material for a course can be millions of tokens (books, transcripts, sources). Loading it all makes every
 * generated token slower (the KV of the whole context is read for each one); reading the right twenty passages
 * keeps the context small and the answer tied to the sources. The index is BM25 over chunks split at Markdown
 * headings (about 2,000 characters each), built in memory on first use and rebuilt when a file changes.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";

const EXT = new Set([".md", ".markdown", ".txt", ".vtt", ".srt", ".html", ".htm", ".rst", ".tex", ".csv"]);
const SKIP_DIRS = new Set([".git", "node_modules", ".pi", ".claude", "dist", "build", "target"]);
const CHUNK = 2000;
const MAX_FILE = 5_000_000;

export interface Chunk {
	file: string;
	line: number;
	heading: string;
	text: string;
}

interface Index {
	root: string;
	stamp: string;
	chunks: Chunk[];
	tf: Map<string, number>[];
	len: number[];
	df: Map<string, number>;
	avg: number;
}

export function normalize(s: string): string {
	return s
		.toLowerCase()
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "");
}

export function terms(s: string): string[] {
	return normalize(s)
		.split(/[^\p{L}\p{N}]+/u)
		.filter((w) => w.length > 1);
}

function listFiles(root: string, out: string[] = []): string[] {
	for (const name of readdirSync(root)) {
		if (name.startsWith(".")) continue;
		const p = join(root, name);
		let st;
		try {
			st = statSync(p);
		} catch {
			continue;
		}
		if (st.isDirectory()) {
			if (!SKIP_DIRS.has(name)) listFiles(p, out);
		} else if (EXT.has(extname(name).toLowerCase()) && st.size <= MAX_FILE) {
			out.push(p);
		}
	}
	return out;
}

/** Split a file into chunks at headings, then by size, remembering the starting line of each. */
export function chunkText(file: string, text: string): Chunk[] {
	if (/\.vtt$|\.srt$/i.test(file)) {
		// subtitles: drop cue numbers and timings, keep the spoken text
		text = text
			.split("\n")
			.filter((l) => !/^\d+$/.test(l.trim()) && !/-->/.test(l) && l.trim() !== "WEBVTT")
			.join("\n");
	}
	const lines = text.split("\n");
	const out: Chunk[] = [];
	let heading = "";
	let buf: string[] = [];
	let start = 1;
	const flush = (next: number) => {
		const t = buf.join("\n").trim();
		if (t) out.push({ file, line: start, heading, text: t });
		buf = [];
		start = next;
	};
	lines.forEach((l, i) => {
		const h = /^#{1,6}\s+(.*)/.exec(l);
		if (h) {
			flush(i + 1);
			heading = h[1].trim();
		} else if (buf.join("\n").length + l.length > CHUNK && buf.length) {
			flush(i + 1);
		}
		buf.push(l);
	});
	flush(lines.length);
	return out;
}

const cache = new Map<string, Index>();

function build(root: string): Index {
	const files = listFiles(root);
	const stamp = files.map((f) => `${f}:${statSync(f).mtimeMs}`).join("|");
	const old = cache.get(root);
	if (old && old.stamp === stamp) return old;
	const chunks: Chunk[] = [];
	for (const f of files) {
		try {
			chunks.push(...chunkText(relative(root, f).split(sep).join("/"), readFileSync(f, "utf8")));
		} catch {
			// unreadable file: skip
		}
	}
	const tf: Map<string, number>[] = [];
	const len: number[] = [];
	const df = new Map<string, number>();
	for (const c of chunks) {
		const m = new Map<string, number>();
		const ts = terms(`${c.heading} ${c.text}`);
		for (const t of ts) m.set(t, (m.get(t) ?? 0) + 1);
		for (const t of m.keys()) df.set(t, (df.get(t) ?? 0) + 1);
		tf.push(m);
		len.push(ts.length);
	}
	const avg = len.reduce((s, x) => s + x, 0) / Math.max(1, len.length);
	const idx = { root, stamp, chunks, tf, len, df, avg };
	cache.set(root, idx);
	return idx;
}

export interface Hit extends Chunk {
	score: number;
}

export function search(root: string, query: string, k = 8): { hits: Hit[]; files: number; chunks: number } {
	const idx = build(root);
	const q = [...new Set(terms(query))];
	const N = idx.chunks.length;
	const k1 = 1.2;
	const b = 0.75;
	const scored: Hit[] = [];
	idx.chunks.forEach((c, i) => {
		let s = 0;
		for (const t of q) {
			const f = idx.tf[i].get(t);
			if (!f) continue;
			const n = idx.df.get(t) ?? 0;
			const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
			s += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * idx.len[i]) / idx.avg));
		}
		if (s > 0) scored.push({ ...c, score: s });
	});
	scored.sort((x, y) => y.score - x.score);
	return { hits: scored.slice(0, k), files: new Set(idx.chunks.map((c) => c.file)).size, chunks: N };
}
