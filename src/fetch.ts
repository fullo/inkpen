/**
 * web_fetch: a web page as clean Markdown instead of raw HTML.
 *
 * pi has no web tool of its own, so the model falls back on `curl` and the whole HTML (menus, scripts,
 * styles, footers) lands in the context. Here the main content is extracted (Mozilla Readability, the
 * engine of Firefox's reader view), turned into Markdown (Turndown), and optionally cut to the sections
 * that match a query. No model call: it costs no GPU time and does not touch Inkwell's cache.
 */

import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";

export interface Page {
	url: string;
	title: string;
	markdown: string;
	/** characters before cutting */
	fullLength: number;
	truncated: boolean;
}

export function htmlToMarkdown(html: string, url: string): { title: string; markdown: string } {
	const { document } = parseHTML(html);
	let title = document.querySelector("title")?.textContent?.trim() ?? "";
	let contentHtml: string | undefined;
	try {
		const article = new Readability(document as unknown as Document, { charThreshold: 200 }).parse();
		if (article?.content) {
			contentHtml = article.content;
			title = article.title?.trim() || title;
		}
	} catch {
		// Readability throws on some odd documents: fall back to the body
	}
	if (!contentHtml) {
		const { document: d2 } = parseHTML(html);
		for (const sel of ["script", "style", "noscript", "nav", "footer", "header", "aside", "form", "iframe", "svg"]) {
			for (const el of Array.from(d2.querySelectorAll(sel)) as Element[]) el.remove();
		}
		contentHtml = d2.querySelector("main")?.innerHTML ?? d2.querySelector("body")?.innerHTML ?? html;
	}
	const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
	td.remove(["script", "style", "noscript", "iframe"] as never);
	// images carry no text for a text-only model: keep only their description
	td.addRule("img", {
		filter: "img",
		replacement: (_c, node) => {
			const alt = (node as HTMLElement).getAttribute?.("alt")?.trim();
			return alt ? `[image: ${alt}]` : "";
		},
	});
	let markdown = td.turndown(contentHtml);
	markdown = absolutize(markdown, url)
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return { title, markdown };
}

function absolutize(md: string, base: string): string {
	return md.replace(/\]\((\/[^)\s]*)\)/g, (_m, p: string) => {
		try {
			return `](${new URL(p, base).href})`;
		} catch {
			return `](${p})`;
		}
	});
}

/** Split Markdown into sections at headings; the text before the first heading is its own section. */
export function sections(md: string): string[] {
	const out: string[] = [];
	let cur: string[] = [];
	for (const line of md.split("\n")) {
		if (/^#{1,6}\s/.test(line) && cur.length) {
			out.push(cur.join("\n").trim());
			cur = [];
		}
		cur.push(line);
	}
	if (cur.length) out.push(cur.join("\n").trim());
	return out.filter((s) => s.length > 0);
}

/**
 * Keep the sections that best match `query` (shared words, accents ignored), in page order, within
 * `maxChars`. The first section (usually the introduction) is kept when it fits.
 */
export function selectSections(md: string, query: string, maxChars: number): string {
	const norm = (s: string) =>
		s
			.toLowerCase()
			.normalize("NFD")
			.replace(/[̀-ͯ]/g, "");
	const words = [...new Set(norm(query).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2))];
	const secs = sections(md);
	if (words.length === 0 || secs.length <= 1) return md.slice(0, maxChars);
	const scored = secs.map((s, i) => {
		const t = norm(s);
		let score = 0;
		for (const w of words) {
			const n = t.split(w).length - 1;
			if (n > 0) score += 1 + Math.log(n);
		}
		return { i, s, score: score / Math.sqrt(1 + s.length / 2000) };
	});
	const chosen = new Set<number>();
	let used = 0;
	if (secs[0].length <= maxChars / 4) {
		chosen.add(0);
		used += secs[0].length;
	}
	for (const c of [...scored].sort((a, b) => b.score - a.score)) {
		if (c.score <= 0) break;
		if (chosen.has(c.i) || used + c.s.length > maxChars) continue;
		chosen.add(c.i);
		used += c.s.length;
	}
	if (chosen.size <= (chosen.has(0) ? 1 : 0)) return md.slice(0, maxChars);
	const parts = [...chosen].sort((a, b) => a - b).map((i) => secs[i]);
	return parts.join("\n\n[…]\n\n");
}

export async function fetchPage(
	url: string,
	opts: { query?: string; maxChars: number; signal?: AbortSignal },
): Promise<Page> {
	const resp = await fetch(url, {
		redirect: "follow",
		signal: opts.signal ?? AbortSignal.timeout(30000),
		headers: { "User-Agent": "Mozilla/5.0 (compatible; inkpen)", Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5" },
	});
	if (!resp.ok) throw new Error(`HTTP ${resp.status} ${resp.statusText} for ${url}`);
	const type = resp.headers.get("content-type") ?? "";
	const body = await resp.text();
	let title = "";
	let markdown: string;
	if (/html|xml/.test(type) || /^\s*<(!doctype|html)/i.test(body)) {
		({ title, markdown } = htmlToMarkdown(body, resp.url || url));
	} else if (/^(text\/|application\/json)/.test(type) || type === "") {
		markdown = body;
	} else {
		throw new Error(`unsupported content type ${type} (web_fetch reads HTML and text pages)`);
	}
	const fullLength = markdown.length;
	let out = markdown;
	if (opts.query) out = selectSections(markdown, opts.query, opts.maxChars);
	else if (out.length > opts.maxChars) out = out.slice(0, opts.maxChars);
	return { url: resp.url || url, title, markdown: out, fullLength, truncated: out.length < fullLength };
}
