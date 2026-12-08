// Text normalization shared by the verifiers: a quote counts as found when it appears in the source
// after these changes on both sides (Unicode NFKC, lower case, typographic quotes and dashes made plain,
// Markdown emphasis removed, every run of white space made one space, soft hyphens removed).
export function normalize(s) {
	return String(s)
		.normalize("NFKC")
		.replace(/­/g, "")
		.replace(/[‘’‚‛′]/g, "'")
		.replace(/[“”„‟«»″]/g, '"')
		.replace(/[‐-―−]/g, "-")
		.replace(/[*_`]+/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.toLowerCase();
}

// Reads a delivery file: one JSON object per line. Blank lines and lines starting with // are skipped.
export function readJsonl(text) {
	const out = [];
	text.split("\n").forEach((line, i) => {
		const t = line.trim();
		if (!t || t.startsWith("//")) return;
		try {
			out.push({ line: i + 1, ...JSON.parse(t) });
		} catch (e) {
			out.push({ line: i + 1, parseError: e.message });
		}
	});
	return out;
}

export const MIN_QUOTE = 20; // shorter quotes prove too little (a common phrase is found almost anywhere)
