// Many reads in a row with no change: the model keeps looking at the same files without acting.
// Seen on 9/12 (configurator #20, fast mode, 83K context): 382 calls of `sed -n` / `grep -n` on the same lines of
// one file in 20 minutes, never an edit. The repeated-call watch did not see it because every command differed a
// little. This watch counts tool calls since the last change (write, edit, or a bash command that is not a plain
// read) and warns, then blocks reads, so the model has to act or ask.

import { homedir, tmpdir } from "node:os";
import { isInside, normalizePath } from "./sandbox.ts";
import { parseCommand, type Stage } from "./shell.ts";

const READ_TOOLS = new Set(["read", "grep", "find", "ls"]);
const READ_PROGRAMS = new Set(
	"sed grep egrep fgrep rg findstr cat head tail wc ls find awk sort uniq less more nl cut tr diff cmp od xxd hexdump echo printf pwd cd stat file type which true false test [".split(" "),
);
const GIT_READS = new Set(["diff", "log", "show", "status", "grep", "blame", "ls-files", "rev-parse"]);
const FILE_CHANGERS = new Set(["rm", "rmdir", "mv", "cp", "ln", "tee", "touch", "mkdir", "truncate", "chmod"]);
const NOWHERE = /^(\/dev\/(null|stdout|stderr)|nul)$/i;

/**
 * What a tool call does:
 *  - read: it only reads;
 *  - idle: it writes only outside the project, in the temporary folder (cat > /tmp/x, rm /tmp/x);
 *  - change: it writes files, and nothing else;
 *  - run: it runs something (tests, node, git commit, any other tool).
 */
export type CallKind = "read" | "idle" | "change" | "run";
const ORDER: CallKind[] = ["read", "idle", "change", "run"];
const most = (kinds: CallKind[]): CallKind => ORDER[Math.max(0, ...kinds.map((k) => ORDER.indexOf(k)))];

function isTemporary(path: string, cwd: string): boolean {
	const abs = (p: string) => normalizePath(p, cwd, homedir());
	const p = abs(path.replace(/^\$\{?(TMPDIR|TEMP|TMP)\}?/, tmpdir()));
	return !isInside(p, [abs(cwd)]) && isInside(p, ["/tmp", "/var/tmp", "/private/tmp", tmpdir()].map(abs));
}

function programKind(words: string[], cwd: string): CallKind {
	const [program, ...args] = words;
	const writing = (files: string[]): CallKind => {
		const real = files.filter((f) => !NOWHERE.test(f));
		return files.length > 0 && real.every((f) => isTemporary(f, cwd)) ? "idle" : "change";
	};
	if (FILE_CHANGERS.has(program)) {
		const files = args.filter((a) => !a.startsWith("-"));
		return writing(program === "cp" ? files.slice(-1) : files);
	}
	if (program === "git") return GIT_READS.has(args[0]) ? "read" : "run";
	if (!READ_PROGRAMS.has(program)) return args.length === 1 && /^(--version|-v|-V)$/.test(args[0]) ? "read" : "run";
	if (program === "sed") {
		if (args.some((a) => /^(-[a-zE]*i|--in-place)/.test(a))) {
			const files = args.filter((a) => !a.startsWith("-"));
			return writing(args.some((a) => /^(-e|-f|--expression)/.test(a)) ? files.slice(-1) : files.slice(1));
		}
		return args.some((a) => /^(-[a-zE]*n|--quiet|--silent)/.test(a)) ? "read" : "run";
	}
	if (program === "find") {
		if (args.includes("-delete")) return "change";
		const e = args.findIndex((a) => /^-(exec|execdir|ok|okdir)$/.test(a));
		return e < 0 ? "read" : programKind(args.slice(e + 1).filter((a) => !/^([;+]|\{\})$/.test(a)), cwd);
	}
	if (program === "sort" && args.some((a) => /^(-o|--output)/.test(a))) return "change";
	if (program === "awk" && args.some((a) => />\s*"|\bsystem\s*\(|\|\s*"/.test(a))) return "run";
	return "read";
}

function stageKind(stage: Stage, cwd: string): CallKind {
	const words = [...stage.words];
	while (/^\w+=/.test(words[0] ?? "")) words.shift(); // LANG=C grep ...
	const kinds: CallKind[] = words.length ? [programKind(words, cwd)] : [];
	for (const f of stage.writes) if (!NOWHERE.test(f)) kinds.push(isTemporary(f, cwd) ? "idle" : "change");
	return most(kinds);
}

export function classify(tool: string, input: Record<string, unknown>, cwd = process.cwd()): CallKind {
	if (READ_TOOLS.has(tool)) return "read";
	if (tool === "edit" || tool === "write") return "change";
	if (tool !== "bash") return "run";
	const { stages, inner } = parseCommand(String(input.command ?? ""));
	if (!stages.length && !inner.length) return "idle"; // nothing to run
	return most([...stages.map((s) => stageKind(s, cwd)), ...inner.map((c) => classify("bash", { command: c }, cwd))]);
}

export function isReadOnly(tool: string, input: Record<string, unknown>, cwd?: string): boolean {
	return classify(tool, input, cwd) === "read";
}

export type ProgressVerdict = "none" | "warn" | "block";

export class NoProgressWatch {
	reads = 0;
	warnings = 0;
	blocks = 0;
	warnAt: number;
	blockAt: number;
	constructor(warnAt = Number(process.env.INKPEN_READS_WARN ?? 30), blockAt = Number(process.env.INKPEN_READS_BLOCK ?? 45)) {
		this.warnAt = warnAt;
		this.blockAt = blockAt;
	}

	/** Call for every tool call; returns what to do with it. */
	push(tool: string, input: Record<string, unknown>, cwd?: string): ProgressVerdict {
		const kind = classify(tool, input, cwd);
		if (kind !== "read") {
			if (kind !== "idle") this.reads = 0; // an empty write in /tmp is not progress
			return "none";
		}
		this.reads++;
		if (this.blockAt > 0 && this.reads >= this.blockAt) {
			this.blocks++;
			return "block";
		}
		if (this.warnAt > 0 && this.reads === this.warnAt) {
			this.warnings++;
			return "warn";
		}
		return "none";
	}
}

export const NO_PROGRESS_WARN = (n: number) =>
	`Inkpen: ${n} reads in a row and no change. You have read enough: make the change now with edit or write, or ask if you are blocked. More reads without a change will be blocked.`;
export const NO_PROGRESS_BLOCK = (n: number) =>
	`Blocked by Inkpen: ${n} reads in a row without any change. Do not read again. Make the change now (edit or write), run the tests, or ask for help with what you know.`;
