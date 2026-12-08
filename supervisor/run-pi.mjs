#!/usr/bin/env node
// Starts a supervised pi session in RPC mode for one task and keeps it alive until the folder gets a file "stop".
// Usage: node run-pi.mjs <task-folder> <project-folder> [--pi <path to pi cli.js>] [--inkpen <path>] [--model M] [--thinking T]
// <task-folder>/task.md is sent as the first prompt. Everything else goes through files (see supervisor.ts).
// For an interactive pi instead: set INKPEN_SUPERVISOR_DIR to the task folder and start pi with "-e supervisor.ts".
import { spawn, execSync } from "node:child_process";
import { existsSync, readFileSync, mkdirSync, appendFileSync, createWriteStream } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const task = resolve(args[0] ?? "");
const proj = resolve(args[1] ?? "");
if (!args[0] || !args[1] || !existsSync(join(task, "task.md"))) {
	console.error("usage: node run-pi.mjs <task-folder with task.md> <project-folder> [--pi cli.js] [--inkpen dir] [--model M] [--thinking T]");
	process.exit(2);
}
let piCli = opt("--pi", "");
if (!piCli) {
	// the globally installed pi: run its cli.js through node (on Windows the "pi" command is a shell script)
	const root = execSync("npm root -g", { encoding: "utf8" }).trim();
	const pkg = join(root, "@earendil-works", "pi-coding-agent");
	piCli = join(pkg, JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")).bin.pi);
}
const extensions = [existsSync(join(here, "..", "src", "supervisor.ts")) ? join(here, "..", "src", "supervisor.ts") : join(here, "supervisor.ts")];
const inkpen = opt("--inkpen", "");
if (inkpen) extensions.unshift(inkpen);
const piArgs = [piCli, "--mode", "rpc", ...extensions.flatMap((e) => ["-e", e]), "--session-dir", join(task, "session")];
const model = opt("--model", "");
if (model) piArgs.push("--model", model);
const thinking = opt("--thinking", "");
if (thinking) piArgs.push("--thinking", thinking);

mkdirSync(join(task, "session"), { recursive: true });
const env = { ...process.env, INKPEN_SUPERVISOR_DIR: task };
const pi = spawn(process.execPath, piArgs, { cwd: proj, env, stdio: ["pipe", "pipe", "pipe"] });
const raw = createWriteStream(join(task, "rpc-events.jsonl"), { flags: "a" }); // full stream, for measurements only
pi.stdout.pipe(raw);
pi.stderr.pipe(createWriteStream(join(task, "pi-stderr.log"), { flags: "a" }));
pi.on("exit", (code) => { appendFileSync(join(task, "events.jsonl"), JSON.stringify({ t: new Date().toISOString(), ev: "pi_exit", code }) + "\n"); process.exit(code ?? 0); });

const send = (o) => pi.stdin.write(JSON.stringify(o) + "\n");
setTimeout(() => send({ id: "task", type: "prompt", message: readFileSync(join(task, "task.md"), "utf8") }), 1500);
const iv = setInterval(() => {
	if (existsSync(join(task, "stop"))) { clearInterval(iv); pi.stdin.end(); setTimeout(() => pi.kill(), 30000).unref(); }
}, 2000);
