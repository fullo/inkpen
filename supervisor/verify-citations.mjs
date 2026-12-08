#!/usr/bin/env node
// Checks a delivery of claims with exact quotes from local files, without any model.
// Usage: node verify-citations.mjs <delivery.jsonl> <corpus-root> [--json]
// Each line of the delivery: {"claim": "...", "file": "relative/path.md", "quote": "exact sentence from the file"}
// A claim passes when the file exists inside the corpus root, the quote has at least MIN_QUOTE characters,
// and the normalized quote appears in the normalized file. Exit code 0 only when every claim passes.
// Reads text files (.md, .txt, .html, ...). PDF and EPUB must be converted to text first.
import { readFileSync, existsSync, statSync } from "node:fs";
import { resolve, relative, isAbsolute } from "node:path";
import { normalize, readJsonl, MIN_QUOTE } from "./lib/normalize.mjs";

const [deliveryPath, rootArg, ...flags] = process.argv.slice(2);
if (!deliveryPath || !rootArg) {
	console.error("usage: node verify-citations.mjs <delivery.jsonl> <corpus-root> [--json]");
	process.exit(2);
}
const root = resolve(rootArg);
const items = readJsonl(readFileSync(deliveryPath, "utf8"));
const cache = new Map();
const results = items.map((it) => {
	if (it.parseError) return { line: it.line, ok: false, reason: `not JSON: ${it.parseError}` };
	if (!it.claim || !it.file || !it.quote) return { line: it.line, ok: false, reason: "missing claim, file or quote" };
	const file = resolve(root, it.file);
	const rel = relative(root, file);
	if (rel.startsWith("..") || isAbsolute(rel)) return { line: it.line, ok: false, reason: "file outside the corpus root" };
	if (!existsSync(file) || !statSync(file).isFile()) return { line: it.line, ok: false, reason: `file not found: ${it.file}` };
	const q = normalize(it.quote);
	if (q.length < MIN_QUOTE) return { line: it.line, ok: false, reason: `quote shorter than ${MIN_QUOTE} characters` };
	if (!cache.has(file)) cache.set(file, normalize(readFileSync(file, "utf8")));
	const found = cache.get(file).includes(q);
	return { line: it.line, ok: found, file: it.file, reason: found ? "" : "quote not in file" };
});
const passed = results.filter((r) => r.ok).length;
const summary = { total: results.length, passed, share: results.length ? passed / results.length : 0, failed: results.filter((r) => !r.ok) };
if (flags.includes("--json")) console.log(JSON.stringify(summary));
else {
	console.log(`citations: ${passed}/${results.length} verified (${(summary.share * 100).toFixed(1)}%)`);
	for (const f of summary.failed) console.log(`  line ${f.line}: ${f.reason}`);
}
process.exit(results.length > 0 && passed === results.length ? 0 : 1);
