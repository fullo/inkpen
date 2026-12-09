import assert from "node:assert/strict";
import { test } from "node:test";
import { feedback, UnreadableCalls, unreadableError } from "../src/unreadable.ts";

// the error text Inkwell sends (src/server.rs, parse_tool_json), with a call like the ones seen in the second run
const ERR =
	'tool call JSON is not valid (trailing characters at line 1 column 62); raw text of the tool call: {"name":"bash","args":{"command":"npm test"},"timeout":120}}';

const err = (errorMessage = ERR) => ({ role: "assistant", stopReason: "error", errorMessage });
const ok = { role: "assistant", stopReason: "toolUse" };

test("unreadable: only Inkwell's unreadable-call errors are recognised", () => {
	assert.equal(unreadableError(err()), ERR);
	assert.equal(unreadableError(err("fetch failed")), undefined);
	assert.equal(unreadableError({ ...ok, errorMessage: ERR }), undefined);
	assert.equal(unreadableError({ role: "user", stopReason: "error", errorMessage: ERR }), undefined);
});

test("unreadable: the feedback shows the reason, the raw text and the expected shape", () => {
	const f = feedback(ERR);
	assert.match(f, /could not be read, so it did not run \(tool call JSON is not valid \(trailing characters at line 1 column 62\)\)/);
	assert.match(f, /What you wrote:\n\{"name":"bash","args":\{"command":"npm test"\},"timeout":120\}\}/);
	assert.match(f, /"arguments": \{\.\.\.\}\}: every parameter \(timeout too\) goes inside "arguments"/);
});

test("unreadable: a long raw text is cut", () => {
	const f = feedback(`tool call without a tool name; raw text of the tool call: ${"x".repeat(5000)}END`);
	assert.match(f, /\[\.\.\. 3503 characters left out \.\.\.\] x+END/);
	assert.ok(f.length < 2000);
});

test("unreadable: at most `limit` in a row, then pi's own handling; a normal message resets", () => {
	const u = new UnreadableCalls(3);
	assert.deepEqual([u.push(err()), u.push(err()), u.push(err()), u.push(err())], [true, true, true, false]);
	assert.equal(u.push(ok), false);
	assert.equal(u.push(err()), true);
	assert.equal(u.total, 5);
});

test("unreadable: other errors and aborts do not reset the count", () => {
	const u = new UnreadableCalls(1);
	assert.equal(u.push(err()), true);
	u.push(err("fetch failed"));
	u.push({ role: "assistant", stopReason: "aborted" });
	assert.equal(u.push(err()), false);
});
