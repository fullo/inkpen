import assert from "node:assert/strict";
import { test } from "node:test";
import { RepeatedCalls, ThinkingWatch } from "../src/loops.ts";

const LOOP = "Wait, let me re-check the parser: the token after the header switches the mode, so the test should pass. ";

/** Streams text in small pieces, like a model; returns the verdicts that were not "none". */
function stream(w: ThinkingWatch, text: string, piece = 7) {
	const out: string[] = [];
	for (let i = 0; i < text.length; i += piece) {
		const v = w.push(text.slice(i, i + piece));
		if (v.action !== "none") out.push(v.action);
	}
	return out;
}

test("loop watch: varied reasoning gives no verdict", () => {
	const w = new ThinkingWatch();
	w.startMessage();
	let t = "";
	for (let i = 0; i < 400; i++) t += `Step ${i}: the value of x${i} is ${i * 7 % 13}, which changes term ${i % 17} of the sum. `;
	assert.deepEqual(stream(w, t), []);
});

test("loop watch: one warning, then action if the same loop goes on", () => {
	const w = new ThinkingWatch();
	w.startMessage();
	const v = stream(w, LOOP.repeat(30));
	assert.equal(v[0], "warn");
	assert.equal(v.filter((x) => x === "warn").length, 1, "one warning for one loop, not one per phrase");
	assert.ok(v.includes("act"), "acts when the loop continues after the warning");
	assert.equal(w.warnings, 1);
});

test("loop watch: a loop that stops after the warning is left alone", () => {
	const w = new ThinkingWatch();
	w.startMessage();
	const v = stream(w, LOOP.repeat(6) + "Fine, the parser is right. ".repeat(1) + "Now the answer: use the second branch.");
	assert.deepEqual(v, ["warn"]);
});

test("loop watch: the same loop in a later message is acted on without a second warning", () => {
	const w = new ThinkingWatch();
	w.startMessage();
	assert.deepEqual(stream(w, LOOP.repeat(6)), ["warn"]);
	w.startMessage();
	const v = stream(w, LOOP.repeat(8));
	assert.equal(v[0], "act");
});

test("loop watch: after acting, a new loop starts from a warning", () => {
	const w = new ThinkingWatch();
	w.startMessage();
	stream(w, LOOP.repeat(30));
	w.forget();
	w.startMessage();
	assert.equal(stream(w, LOOP.repeat(6))[0], "warn");
});

test("repeated tool calls: warn at the third identical call, block the fourth", () => {
	const r = new RepeatedCalls(3);
	assert.equal(r.push("bash", { command: "npm test" }), "none");
	assert.equal(r.push("bash", { command: "npm test" }), "none");
	assert.equal(r.push("bash", { command: "npm test" }), "warn");
	assert.equal(r.push("bash", { command: "npm test" }), "block");
	// other arguments break the run
	assert.equal(r.push("bash", { command: "npm run build" }), "none");
	// key order does not matter
	assert.equal(r.push("edit", { a: 1, b: 2 }), "none");
	assert.equal(r.push("edit", { b: 2, a: 1 }), "none");
});
