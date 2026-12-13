// The Inkwell session of a pi project (Inkwell 0.8, issue #79 of fullo/inkwell). Inkwell keeps one session in VRAM
// and saves the others on disk; the header X-Inkwell-Session tells it which project a request belongs to, so that it
// saves a project when another one takes the VRAM and keeps on disk the projects used last (--sessions-keep).
//
// The name comes from the project folder, with no step for the user: its last part (readable in
// /v1/inkwell/sessions) and 6 hex digits of the whole path (two folders with the same name stay apart).
// INKWELL_SESSION sets the name by hand; INKWELL_SESSION=off sends no header (Inkwell then compares prompts).

import { createHash } from "node:crypto";
import { basename, resolve } from "node:path";

/** What Inkwell accepts: 1-64 letters, digits, '.', '_' or '-'. */
export function validSessionName(v: string): boolean {
	return /^[A-Za-z0-9._-]{1,64}$/.test(v);
}

export function sessionName(cwd: string, env: string | undefined = process.env.INKWELL_SESSION): string | undefined {
	const set = env?.trim();
	if (set) {
		if (set.toLowerCase() === "off") return undefined;
		return validSessionName(set) ? set : undefined;
	}
	const full = resolve(cwd);
	const hash = createHash("sha1").update(full.toLowerCase()).digest("hex").slice(0, 6);
	const base = basename(full).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 57) || "project";
	return `${base}-${hash}`;
}
