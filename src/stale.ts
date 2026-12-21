// Reads that show nothing new: the model asks again for lines it has already seen, with commands that differ a little.
// Seen three times (9/12 twice, 21/12): 190-380 calls of `grep -n "" f | sed -n 'X,Yp'` on one file and never an edit.
// Counting reads in a row (progress.ts) must leave room for real exploration, so it acts late. This watch looks at what
// the reads print: a read counts when at least 80% of its lines were already shown. The count starts again when a file
// of the project really changes, when a command runs something (tests, node), after a compaction, and when the user
// writes. Reads with new lines and writes in the temporary folder neither count nor reset.
// The limits come from a replay of 65 recorded sessions (fullo/inkwell, tests/regress-codegen/reread-sim).

import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import type { CallKind, ProgressVerdict } from "./progress.ts";
import { isInside, normalizePath } from "./sandbox.ts";
import { parseCommand } from "./shell.ts";

const SHARE = 0.8;

/** A line as it is in the file: without the line number of grep -n, nl or cat -n, and without the marks of cat -A. */
export function lineKey(line: string): string {
	return line.replace(/^\s*\d+[:\-\t→ ]/, "").replace(/\^I/g, "\t").replace(/\$$/, "").trim();
}

export class StaleReads {
	count = 0;
	warnings = 0;
	blocked = 0;
	warnAt: number;
	blockAt: number;
	private seen = new Set<string>();
	constructor(warnAt = Number(process.env.INKPEN_STALE_WARN ?? 15), blockAt = Number(process.env.INKPEN_STALE_BLOCK ?? 25)) {
		this.warnAt = warnAt;
		this.blockAt = blockAt;
	}

	/** Before a call: true when it must be blocked. What a read shows is known only once it has run, so the block is on the next one. */
	blocks(kind: CallKind): boolean {
		return kind === "read" && this.blockAt > 0 && this.count >= this.blockAt;
	}

	/** After a call: `text` is what it printed, `changed` says whether a file of the project is now different. */
	result(kind: CallKind, text: string, changed: boolean): ProgressVerdict {
		if (changed || kind === "run") this.count = 0;
		if (kind !== "read") return "none";
		const lines = text.split("\n").map(lineKey).filter((l) => l.length > 2); // braces and blank lines say nothing
		const old = lines.filter((l) => this.seen.has(l)).length;
		for (const l of lines) this.seen.add(l);
		if (!lines.length || old < SHARE * lines.length) return "none";
		this.count++;
		if (this.warnAt > 0 && this.count === this.warnAt) {
			this.warnings++;
			return "warn";
		}
		return "none";
	}

	/** After a compaction the model no longer has those lines: reading them again is right. */
	forget(): void {
		this.count = 0;
		this.seen.clear();
	}
}

const MAX_HASHED = 20e6;

/** The files of the project that the calls name: tells whether one of them really changed (date and size, then the text). */
export class RepoFiles {
	private files = new Map<string, { stamp: string; hash: string }>();

	private look(path: string, before?: { stamp: string; hash: string }): { stamp: string; hash: string } {
		try {
			const s = statSync(path);
			if (!s.isFile()) return { stamp: "other", hash: "other" };
			const stamp = `${s.mtimeMs}:${s.size}`;
			if (before?.stamp === stamp) return before;
			return { stamp, hash: s.size > MAX_HASHED ? stamp : createHash("sha1").update(readFileSync(path)).digest("hex") };
		} catch {
			return { stamp: "none", hash: "none" };
		}
	}

	/** Before a call: remember how the files it names are now. */
	track(tool: string, input: Record<string, unknown>, cwd: string): void {
		const add = (p: string, from: string) => {
			if (!p || p.length > 300 || /[\n*?]/.test(p)) return;
			const abs = normalizePath(p, from, homedir());
			if (isInside(abs, [normalizePath(cwd, cwd, homedir())]) && !this.files.has(abs)) this.files.set(abs, this.look(abs));
		};
		if (tool !== "bash") {
			if (typeof input.path === "string") add(input.path, cwd);
			return;
		}
		let from = cwd;
		for (const { words, writes } of parseCommand(String(input.command ?? "")).stages) {
			if (words[0] === "cd" && words[1]) {
				from = normalizePath(words[1], from, homedir());
				continue;
			}
			for (const f of writes) add(f, from);
			for (const w of words.slice(1)) if (/[./\\]/.test(w) && !/\s/.test(w)) add(w, from);
		}
	}

	/** After a call: true when a tracked file is not as it was at the last look. */
	changed(): boolean {
		let any = false;
		for (const [path, was] of this.files) {
			const now = this.look(path, was);
			if (now === was) continue;
			if (now.hash !== was.hash) any = true;
			this.files.set(path, now);
		}
		return any;
	}
}

export const STALE_WARN = (n: number) =>
	`Inkpen: ${n} reads showed only lines you have already seen, and no file has changed. You have what you need: make the change now with edit or write, run the tests, or ask if you are blocked. More reads like these will be blocked.`;
export const STALE_BLOCK = (n: number) =>
	`Blocked by Inkpen: ${n} reads showed only lines you have already seen, and no file has changed. Do not read again. Make the change now (edit or write), run the tests, or ask for help with what you know.`;
