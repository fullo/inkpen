#!/usr/bin/env node
// Sends an answer or a message from the master to the supervised pi session (atomic write).
// Usage: node reply.mjs <task-folder> H3 "answer text"     -> replies/R3.md, injected as "REPLY H3"
//        node reply.mjs <task-folder> msg "new instruction" -> replies/Mn.md, injected as a supervisor message
import { mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [dir, id, ...rest] = process.argv.slice(2);
const text = rest.join(" ").trim();
if (!dir || !id || !text) { console.error('usage: node reply.mjs <task-folder> <Hn|msg> "text"'); process.exit(2); }
const rdir = join(dir, "replies");
mkdirSync(rdir, { recursive: true });
let name;
if (/^H\d+$/.test(id)) name = `R${id.slice(1)}.md`;
else {
	const n = readdirSync(rdir).filter((f) => /^M\d+\.md/.test(f)).map((f) => Number(f.slice(1).split(".")[0])).reduce((a, b) => Math.max(a, b), 0) + 1;
	name = `M${n}.md`;
}
writeFileSync(join(rdir, name + ".tmp"), text + "\n");
renameSync(join(rdir, name + ".tmp"), join(rdir, name));
console.log(`written ${name}`);
