#!/usr/bin/env node
// Checks a delivery of claims with exact quotes from web pages, without any model.
// Usage: node verify-web.mjs <delivery.jsonl> [--json] [--timeout-ms 20000]
// Each line: {"claim": "...", "url": "https://...", "quote": "exact sentence from the page"}
// The page is downloaded again, scripts, styles and tags are removed, entities decoded, then the normalized
// quote is searched in the normalized text. A page that changed since the agent read it can fail: the report
// says "quote not in page", not that the agent invented it. Exit code 0 only when every claim passes.
import { readFileSync } from "node:fs";
import { normalize, readJsonl, MIN_QUOTE } from "./lib/normalize.mjs";

const args = process.argv.slice(2);
const deliveryPath = args[0];
if (!deliveryPath) {
	console.error("usage: node verify-web.mjs <delivery.jsonl> [--json] [--timeout-ms N]");
	process.exit(2);
}
const ti = args.indexOf("--timeout-ms");
const timeoutMs = ti > 0 ? Number(args[ti + 1]) : 20000;

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function htmlToText(html) {
	return html
		.replace(/<(script|style|noscript|template)[\s\S]*?<\/\1>/gi, " ")
		.replace(/<!--[\s\S]*?-->/g, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
		.replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
		.replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}

const pages = new Map();
async function page(url) {
	if (!pages.has(url))
		pages.set(
			url,
			(async () => {
				const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": "verify-web/0.1" } });
				if (!r.ok) throw new Error(`HTTP ${r.status}`);
				const body = await r.text();
				const type = r.headers.get("content-type") ?? "";
				return normalize(type.includes("html") ? htmlToText(body) : body);
			})(),
		);
	return pages.get(url);
}

const items = readJsonl(readFileSync(deliveryPath, "utf8"));
const results = [];
for (const it of items) {
	if (it.parseError) { results.push({ line: it.line, ok: false, reason: `not JSON: ${it.parseError}` }); continue; }
	if (!it.claim || !it.url || !it.quote) { results.push({ line: it.line, ok: false, reason: "missing claim, url or quote" }); continue; }
	if (!/^https?:\/\//.test(it.url)) { results.push({ line: it.line, ok: false, reason: "not an http(s) URL" }); continue; }
	const q = normalize(it.quote);
	if (q.length < MIN_QUOTE) { results.push({ line: it.line, ok: false, reason: `quote shorter than ${MIN_QUOTE} characters` }); continue; }
	try {
		const found = (await page(it.url)).includes(q);
		results.push({ line: it.line, ok: found, url: it.url, reason: found ? "" : "quote not in page" });
	} catch (e) {
		results.push({ line: it.line, ok: false, url: it.url, reason: `download failed: ${e.message}` });
	}
}
const passed = results.filter((r) => r.ok).length;
const summary = { total: results.length, passed, share: results.length ? passed / results.length : 0, failed: results.filter((r) => !r.ok) };
if (args.includes("--json")) console.log(JSON.stringify(summary));
else {
	console.log(`web quotes: ${passed}/${results.length} verified (${(summary.share * 100).toFixed(1)}%)`);
	for (const f of summary.failed) console.log(`  line ${f.line}: ${f.reason}${f.url ? ` (${f.url})` : ""}`);
}
process.exit(results.length > 0 && passed === results.length ? 0 : 1);
