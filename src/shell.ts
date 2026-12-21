// A small reader of bash commands: it separates them only outside quotes, so that a "\|" or a ";" in a pattern, or the
// text of a heredoc, is not taken for another command. It does not expand anything.

export interface Stage {
	/** Program and arguments, without quotes. */
	words: string[];
	/** Files written with > or >>. */
	writes: string[];
}

export interface Parsed {
	stages: Stage[];
	/** Commands inside $(...), `...` and <(...). */
	inner: string[];
}

function withoutHeredocs(command: string): string {
	const lines = command.split("\n");
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		out.push(line);
		for (const m of line.matchAll(/(?<!<)<<(-?)\s*(['"]?)([A-Za-z_]\w*)\2/g)) {
			while (++i < lines.length && (m[1] ? lines[i].trim() : lines[i]) !== m[3]);
		}
	}
	return out.join("\n");
}

/** Index of the parenthesis that closes the one at `open`. */
function closing(s: string, open: number): number {
	let depth = 0;
	for (let i = open; i < s.length; i++) {
		if (s[i] === "(") depth++;
		else if (s[i] === ")" && --depth === 0) return i;
	}
	return s.length;
}

export function parseCommand(command: string): Parsed {
	const s = withoutHeredocs(command);
	const stages: Stage[] = [];
	const inner: string[] = [];
	let stage: Stage = { words: [], writes: [] };
	let word: string | undefined;
	let target: "read" | "write" | undefined; // the next word is the file of a redirection
	const endWord = () => {
		if (word === undefined) return;
		if (target === "write") stage.writes.push(word);
		else if (!target) stage.words.push(word);
		target = undefined;
		word = undefined;
	};
	const endStage = () => {
		endWord();
		target = undefined;
		if (stage.words.length || stage.writes.length) stages.push(stage);
		stage = { words: [], writes: [] };
	};
	// $(...) or `...` at i: remember the command inside, return the index of its last character
	const substitution = (i: number): number => {
		const end = s[i] === "`" ? s.indexOf("`", i + 1) : closing(s, i + 1);
		const last = end < 0 ? s.length : end;
		const text = s.slice(s[i] === "`" ? i + 1 : i + 2, last);
		// grep "$(\"td-save\")": code being searched for, with the quotes in the wrong place, not a command to run
		if (!/^\s*\\?["']/.test(text)) inner.push(text);
		word = (word ?? "") + s.slice(i, last + 1);
		return last;
	};
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (c === "'") {
			const end = s.indexOf("'", i + 1);
			word = (word ?? "") + s.slice(i + 1, end < 0 ? s.length : end);
			i = end < 0 ? s.length : end;
		} else if (c === '"') {
			word ??= "";
			for (i++; i < s.length && s[i] !== '"'; i++) {
				if (s[i] === "\\" && '"\\$`'.includes(s[i + 1])) word += s[++i];
				else if (s[i] === "`" || (s[i] === "$" && s[i + 1] === "(")) i = substitution(i);
				else word += s[i];
			}
		} else if (c === "\\") {
			if (s[i + 1] !== "\n") word = (word ?? "") + (s[i + 1] ?? "");
			i++;
		} else if (c === "`" || (c === "$" && s[i + 1] === "(") || (c === "<" && s[i + 1] === "(")) {
			i = substitution(i);
		} else if (c === "#" && word === undefined) {
			while (i + 1 < s.length && s[i + 1] !== "\n") i++;
		} else if (c === "<" || c === ">" || (c === "&" && s[i + 1] === ">")) {
			if (word !== undefined && /^\d$/.test(word)) word = undefined; // the 2 of 2>
			else endWord();
			if (c === "&") i++;
			if (c === "<" && s[i + 1] === "<") {
				i += s[i + 2] === "<" || s[i + 2] === "-" ? 2 : 1;
				target = "read"; // the mark of the heredoc, or a here-string
				continue;
			}
			if (s[i + 1] === ">" || s[i + 1] === "|") i++;
			if (s[i + 1] === "&") {
				i++;
				while (/[\d-]/.test(s[i + 1] ?? "")) i++; // 2>&1
			} else target = c === "<" ? "read" : "write";
		} else if (c === "|" || c === ";" || c === "&" || c === "\n" || c === "(" || c === ")") endStage();
		else if (/\s/.test(c)) endWord();
		else word = (word ?? "") + c;
	}
	endStage();
	return { stages, inner };
}
