import { strict as assert } from "node:assert";
import { test } from "node:test";
import { sessionName, validSessionName } from "../src/session.ts";

test("the session name comes from the project folder", () => {
	const a = sessionName("/home/me/the-right-way", "");
	assert.ok(a && a.startsWith("the-right-way-") && validSessionName(a), a);
	assert.equal(sessionName("/home/me/the-right-way", ""), a, "same folder, same name");
	assert.notEqual(sessionName("/work/the-right-way", ""), a, "same last part, another folder: another name");
	const odd = sessionName("/tmp/Corso di prova (2026)", "")!;
	assert.ok(validSessionName(odd), odd);
	assert.ok(validSessionName(sessionName("/x/" + "y".repeat(200), "")!));
});

test("INKWELL_SESSION sets or turns off the name", () => {
	assert.equal(sessionName("/a/b", "libro"), "libro");
	assert.equal(sessionName("/a/b", "off"), undefined);
	assert.equal(sessionName("/a/b", "not valid/name"), undefined);
});
