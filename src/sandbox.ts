// Per-project path limits for pi's built-in tools, and a default timeout for bash.
//
// pi has no sandbox of its own: "The working folder controls resource discovery and the default location for
// tools, but it does not prevent commands from accessing other paths available to the Pi process"
// (pi docs/security.md). This module blocks tool calls whose paths fall outside the folders a project allows.
//
// It is a guard rail for an agent that is trying to do its job, not a security boundary: read, write, edit, ls,
// grep and find are checked exactly; for bash only the paths written in the command are checked (a script, a
// variable or a program can still reach other files). For a real boundary run pi in a container or VM
// (pi docs/containerization.md).
//
// Configuration, first match wins:
//   1. INKPEN_SANDBOX=off                      -> no limits
//   2. INKPEN_SANDBOX_ALLOW="dir1;dir2"        -> allowed folders (relative to the working folder)
//   3. <working folder>/.pi/inkpen-sandbox.json  { "allow": ["."], "bashTimeout": 120, "bashTimeoutMax": 600 }
//   none of these                              -> no limits (as before)
// INKPEN_BASH_TIMEOUT / INKPEN_BASH_TIMEOUT_MAX (seconds) override the file values.

import { existsSync, readFileSync } from "node:fs";
import { posix } from "node:path";

export const SANDBOX_FILE = ".pi/inkpen-sandbox.json";

export interface Sandbox {
	/** Allowed roots, normalized (forward slashes, lower-case drive letter). */
	allow: string[];
	/** Seconds given to a bash call that sets no timeout. */
	bashTimeout: number;
	/** Upper limit for a bash call that sets its own timeout. */
	bashTimeoutMax: number;
	/** Where the configuration came from, for messages. */
	source: string;
}

export interface Verdict {
	block?: string;
	/** Set when the input was changed (bash timeout). */
	changed?: boolean;
}

const WIN_DRIVE = /^([A-Za-z]):[\\/]?/;

function isWindowsPath(p: string): boolean {
	return WIN_DRIVE.test(p);
}

/**
 * Absolute, normalized form of a path as a tool or a shell would see it from `cwd`.
 * Handles C:\x, C:/x, Git Bash /c/x (only when cwd is a Windows path), ~ and $HOME.
 */
export function normalizePath(p: string, cwd: string, home: string): string {
	let s = p.trim().replace(/^["']|["']$/g, "");
	const win = isWindowsPath(cwd);
	if (s === "~" || s.startsWith("~/") || s.startsWith("~\\")) s = home + s.slice(1);
	s = s.replace(/^\$\{?HOME\}?/, home);
	s = s.replace(/\\/g, "/");
	if (win) {
		const gitBash = /^\/([A-Za-z])(\/|$)/.exec(s);
		if (gitBash) s = `${gitBash[1]}:/${s.slice(gitBash[0].length)}`;
	}
	const base = cwd.replace(/\\/g, "/");
	let abs: string;
	if (isWindowsPath(s)) abs = s;
	else if (s.startsWith("/")) abs = win ? `${base.slice(0, 2)}${s}` : s; // "/x" on Windows: same drive
	else abs = `${base}/${s}`;
	const drive = isWindowsPath(abs) ? abs.slice(0, 2).toLowerCase() : "";
	const rest = posix.normalize(drive ? abs.slice(2) || "/" : abs);
	const out = drive + (rest.length > 1 ? rest.replace(/\/$/, "") : rest);
	return drive ? out.toLowerCase() : out;
}

export function isInside(abs: string, roots: string[]): boolean {
	return roots.some((r) => abs === r || abs.startsWith(r.endsWith("/") ? r : `${r}/`));
}

export function loadSandbox(cwd: string, home: string, env: NodeJS.ProcessEnv = process.env): Sandbox | undefined {
	if (env.INKPEN_SANDBOX === "off") return undefined;
	let allow: string[] | undefined;
	let bashTimeout = 120;
	let bashTimeoutMax = 600;
	let source = "";
	if (env.INKPEN_SANDBOX_ALLOW) {
		allow = env.INKPEN_SANDBOX_ALLOW.split(";").map((s) => s.trim()).filter(Boolean);
		source = "INKPEN_SANDBOX_ALLOW";
	} else {
		const file = `${cwd.replace(/\\/g, "/")}/${SANDBOX_FILE}`;
		if (existsSync(file)) {
			const cfg = JSON.parse(readFileSync(file, "utf8")) as { allow?: string[]; bashTimeout?: number; bashTimeoutMax?: number };
			if (!Array.isArray(cfg.allow) || cfg.allow.length === 0) throw new Error(`${SANDBOX_FILE}: "allow" must list at least one folder`);
			allow = cfg.allow;
			if (cfg.bashTimeout) bashTimeout = cfg.bashTimeout;
			if (cfg.bashTimeoutMax) bashTimeoutMax = cfg.bashTimeoutMax;
			source = SANDBOX_FILE;
		}
	}
	if (!allow) return undefined;
	if (env.INKPEN_BASH_TIMEOUT) bashTimeout = Number(env.INKPEN_BASH_TIMEOUT);
	if (env.INKPEN_BASH_TIMEOUT_MAX) bashTimeoutMax = Number(env.INKPEN_BASH_TIMEOUT_MAX);
	return { allow: allow.map((a) => normalizePath(a, cwd, home)), bashTimeout, bashTimeoutMax, source };
}

const ALWAYS_OK = new Set(["/dev/null", "/dev/stdout", "/dev/stderr"]);

/** Windows programs whose options start with "/" (taskkill /PID 12 /F): those words are options, not paths. */
const WIN_SLASH_OPTIONS = /^(taskkill|tasklist|netstat|findstr|where|cmd|ipconfig|robocopy|xcopy|schtasks|sc|attrib|icacls|wmic|chcp|timeout)(\.exe)?$/i;

/** Shell words with quotes removed; `quoted` tells whether any part of the word was inside quotes. */
export function shellWords(command: string): { text: string; quoted: boolean; separator?: boolean }[] {
	const out: { text: string; quoted: boolean; separator?: boolean }[] = [];
	let cur = "";
	let quoted = false;
	let inWord = false;
	let q: string | undefined;
	const end = () => {
		if (inWord) out.push({ text: cur, quoted });
		cur = "";
		quoted = false;
		inWord = false;
	};
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (q) {
			if (c === q) q = undefined;
			else if (c === "\\" && q === '"' && i + 1 < command.length) cur += command[++i];
			else cur += c;
			continue;
		}
		if (c === "'" || c === '"') {
			q = c;
			quoted = true;
			inWord = true;
		} else if (/\s/.test(c) || "<>()`,".includes(c)) end();
		else if (c === ";" || c === "|" || c === "&" || c === "\n") {
			end();
			out.push({ text: c, quoted: false, separator: true });
		} else {
			cur += c;
			inWord = true;
		}
	}
	end();
	return out;
}

/**
 * Words of a shell command that look like paths outside the working folder (absolute, ~, $HOME, or with ..).
 * A quoted word is checked only if it is a single path-like word: quoted text with spaces is code or a pattern
 * (grep "layers / special", node -e "...// comment..."), not a path. A quoted "/" or "//" alone is a pattern too.
 */
export function bashPaths(command: string): string[] {
	const out: string[] = [];
	// heredoc bodies are file contents (cat > f <<'EOF' ... EOF), not command words
	command = command.replace(/<<-?\s*(['"]?)([A-Za-z_][\w]*)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, (_m, _q, _tag, rest) => `<<HEREDOC${rest}`);
	let first = true;
	let winOptions = false;
	let fileCommand = false;
	for (const w of shellWords(command)) {
		if (w.separator) {
			first = true;
			continue;
		}
		if (first) {
			const name = w.text.replace(/^.*[\\/]/, "");
			winOptions = WIN_SLASH_OPTIONS.test(name);
			fileCommand = /^(find|ls|cd|du|tree|cat|cp|mv|rm|head|tail|stat)$/.test(name);
			first = false;
		}
		if (winOptions && /^\/[A-Za-z?][\w:]*$/.test(w.text)) continue;
		if (w.quoted && (/\s/.test(w.text) || (/^\/+$/.test(w.text) && !fileCommand))) continue;
		out.push(...pathWords(w.text));
	}
	return out;
}

function pathWords(raw: string): string[] {
	const out: string[] = [];
	for (const part of raw.split("=")) {
		const w = part;
		if (!w || w.includes("://") || ALWAYS_OK.has(w)) continue;
		if (/^(\/|~|\$\{?HOME\}?)/.test(w) || isWindowsPath(w) || /(^|[\\/])\.\.([\\/]|$)/.test(w)) out.push(w);
	}
	return out;
}

function pathOf(tool: string, input: Record<string, unknown>): string | undefined {
	if (["read", "write", "edit"].includes(tool)) return String(input.path ?? "");
	if (["ls", "grep", "find"].includes(tool)) return input.path === undefined ? "." : String(input.path);
	return undefined;
}

function blocked(what: string, sb: Sandbox): string {
	return `Blocked by Inkpen sandbox (${sb.source}): ${what} is outside the folders this project allows (${sb.allow.join(", ")}). Work inside the project folder with relative paths. If you really need another folder, ask the master.`;
}

/** Checks one tool call; may change input (bash timeout). */
export function checkCall(tool: string, input: Record<string, unknown>, sb: Sandbox, cwd: string, home: string): Verdict {
	const configFile = normalizePath(SANDBOX_FILE, cwd, home);
	const p = pathOf(tool, input);
	if (p !== undefined) {
		const abs = normalizePath(p, cwd, home);
		if (!isInside(abs, sb.allow)) return { block: blocked(`${tool} path "${p}"`, sb) };
		if ((tool === "write" || tool === "edit") && abs === configFile) return { block: `Blocked by Inkpen sandbox: ${SANDBOX_FILE} can only be changed by the user.` };
		return {};
	}
	if (tool === "bash") {
		const command = String(input.command ?? "");
		if (command.includes("inkpen-sandbox")) return { block: `Blocked by Inkpen sandbox: ${SANDBOX_FILE} can only be changed by the user.` };
		for (const w of bashPaths(command)) {
			if (!isInside(normalizePath(w, cwd, home), sb.allow)) return { block: blocked(`the path "${w}" in the command`, sb) };
		}
		const t = input.timeout;
		if (typeof t !== "number" || !(t > 0)) {
			input.timeout = sb.bashTimeout;
			return { changed: true };
		}
		if (t > sb.bashTimeoutMax) {
			input.timeout = sb.bashTimeoutMax;
			return { changed: true };
		}
	}
	return {};
}
