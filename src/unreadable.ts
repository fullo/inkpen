/**
 * Tool calls that Inkwell cannot read.
 *
 * From the next Inkwell release (fullo/inkwell#37) a tool call whose JSON cannot be read ends the request with an error that
 * carries the raw text, instead of a silent `{}`. pi treats that error like a network failure: if its text matches
 * pi's retry patterns (the raw text often holds "timeout") it retries and removes the failed message from the
 * context, otherwise the run stops. Either way the model never learns what it wrote wrong, so it can write the same
 * call again (seen in the second Anne Pro 2 run: 14 unreadable calls, retried blindly).
 *
 * Inkpen turns that error into feedback: the failed message ends normally, and a short note with the raw text and
 * the expected shape is added before the next turn, so the model rewrites the call. After `limit` unreadable calls in
 * a row the error is left as it is (pi's own handling), so a model that cannot fix it does not go on for ever.
 */

/** The marker Inkwell puts in every unreadable-tool-call error (src/server.rs, parse_tool_json). */
export const RAW_MARKER = "raw text of the tool call:";

/** Characters of the raw text shown to the model, from the start and from the end (where the mistake usually is). */
export const RAW_HEAD = 1000;
export const RAW_TAIL = 500;

/** The Inkwell error text, if this message ended with an unreadable tool call. */
export function unreadableError(m: { role?: string; stopReason?: string; errorMessage?: string }): string | undefined {
	if (m.role !== "assistant" || m.stopReason !== "error" || !m.errorMessage) return undefined;
	return m.errorMessage.includes(RAW_MARKER) ? m.errorMessage : undefined;
}

/** The note the model reads before writing the call again. */
export function feedback(error: string): string {
	const at = error.indexOf(RAW_MARKER);
	const reason = (at >= 0 ? error.slice(0, at) : error).replace(/[;\s]+$/, "").trim();
	let raw = at >= 0 ? error.slice(at + RAW_MARKER.length).trim() : "";
	if (raw.length > RAW_HEAD + RAW_TAIL + 100)
		raw = `${raw.slice(0, RAW_HEAD)} [... ${raw.length - RAW_HEAD - RAW_TAIL} characters left out ...] ${raw.slice(-RAW_TAIL)}`;
	return [
		`Your last tool call could not be read, so it did not run (${reason}).`,
		raw ? `What you wrote:\n${raw}` : "",
		`A tool call is one JSON object, {"name": "<tool>", "arguments": {...}}: every parameter (timeout too) goes inside "arguments", and each brace is closed once. Write the call again.`,
	]
		.filter(Boolean)
		.join("\n\n");
}

/** Counts unreadable calls in a row; any message that ends normally resets the count. */
export class UnreadableCalls {
	private inRow = 0;
	total = 0;
	readonly limit: number;
	constructor(limit = 3) {
		this.limit = limit;
	}

	/** Called for each finished assistant message: true if Inkpen should turn this error into feedback. */
	push(m: { role?: string; stopReason?: string; errorMessage?: string }): boolean {
		if (m.role !== "assistant") return false;
		if (!unreadableError(m)) {
			if (m.stopReason !== "error" && m.stopReason !== "aborted") this.inRow = 0;
			return false;
		}
		this.total++;
		if (this.inRow >= this.limit) return false;
		this.inRow++;
		return true;
	}
}
