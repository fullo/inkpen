#!/usr/bin/env node
// Downloads the HTML version of an arXiv paper and writes it as plain text with paragraphs, for verify-citations.
// Usage: node prepare-arxiv.mjs <arxiv id with version, e.g. 2510.26585v2> <output.md>
// Formulas: the MathML is replaced by its LaTeX alttext. Scripts, styles, navigation and footers are removed.
// To run where arxiv.org is reachable (the PC); the cloud proxy refuses it.
import { writeFileSync } from "node:fs";
const [id, out] = process.argv.slice(2);
if (!id || !out) { console.error("usage: node prepare-arxiv.mjs <id> <output.md>"); process.exit(2); }
const url = `https://arxiv.org/html/${id}`;
const r = await fetch(url, { headers: { "user-agent": "prepare-arxiv/0.1" } });
if (!r.ok) { console.error(`HTTP ${r.status} for ${url}`); process.exit(1); }
const html = await r.text();
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const text = html
	.replace(/<(script|style|noscript|nav|footer|header)[\s\S]*?<\/\1>/gi, " ")
	.replace(/<math[^>]*alttext="([^"]*)"[\s\S]*?<\/math>/gi, (_, alt) => ` ${alt} `)
	.replace(/<\/(p|div|h[1-6]|li|tr|figcaption|section|table|caption)>/gi, "\n\n")
	.replace(/<br\s*\/?>/gi, "\n")
	.replace(/<(h[1-6])[^>]*>/gi, "\n\n## ")
	.replace(/<\/t[dh]>/gi, " | ")
	.replace(/<[^>]+>/g, "")
	.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
	.replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
	.replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m)
	.replace(/[ \t]+/g, " ")
	.replace(/\n\s*\n\s*\n+/g, "\n\n")
	.trim();
writeFileSync(out, `Source: ${url} (downloaded ${new Date().toISOString()})\n\n${text}\n`);
console.log(`written ${out}: ${text.length} characters`);
