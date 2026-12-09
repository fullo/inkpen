// Many reads in a row with no change: the model keeps looking at the same files without acting.
// Seen on 9/12 (configurator #20, fast mode, 83K context): 382 calls of `sed -n` / `grep -n` on the same lines of
// one file in 20 minutes, never an edit. The repeated-call watch did not see it because every command differed a
// little. This watch counts tool calls since the last change (write, edit, or a bash command that is not a plain
// read) and warns, then blocks reads, so the model has to act or ask.

const READ_TOOLS = new Set(["read", "grep", "find", "ls"]);
// bash commands that only read: every segment starts with one of these programs
const READ_PROGRAMS = /^(sed\s+-n|grep|rg|cat|head|tail|wc|ls|find|awk|sort|uniq|less|more|nl|cut|tr|diff|git\s+(diff|log|show|status|grep)|echo|printf|pwd|stat|file|type|which)\b/;

export function isReadOnly(tool: string, input: Record<string, unknown>): boolean {
	if (READ_TOOLS.has(tool)) return true;
	if (tool !== "bash") return false;
	const command = String(input.command ?? "");
	if (/>|\btee\b|-i\b/.test(command.replace(/2>&1|2>\/dev\/null|>\/dev\/null/g, ""))) return false;
	const segments = command.split(/\|\||&&|;|\||\n/).map((s) => s.trim()).filter(Boolean);
	return segments.length > 0 && segments.every((s) => READ_PROGRAMS.test(s.replace(/^cd\s+\S+\s*$/, "pwd")));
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
	push(tool: string, input: Record<string, unknown>): ProgressVerdict {
		if (!isReadOnly(tool, input)) {
			this.reads = 0;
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
