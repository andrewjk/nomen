/**
 * The site made with the new compiler (`compiler/fast`) rather than the TypeScript one: what the scripts do when
 * `NOMEN_FAST=1` is set. Once that compiler is the one that ships, this is the only way, and the other one goes.
 *
 * It needs the compiler to be built (`compiler/fast/dev/all.sh`).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { DocEntry } from "../../cli/src/docs.ts";
import type { CatalogEntry } from "./error-catalog.ts";

export const is_fast: boolean = !!process.env.NOMEN_FAST;

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fast = path.join(repo, "compiler/fast");

/** Where README.md, SPEC.md and NOMEN_AGENTS.md are. */
export const docs_folder: string = is_fast ? path.join(fast, "docs") : repo;

/** What `make` writes to a file, read as JSON. */
function made<T>(name: string, make: (folder: string) => void): T {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-site-"));
	try {
		make(folder);
		return JSON.parse(fs.readFileSync(path.join(folder, name), "utf8")) as T;
	} finally {
		fs.rmSync(folder, { recursive: true });
	}
}

/** The library's declarations, from `nomen docs --json`. */
export function library_docs(core: string): { entries: DocEntry[]; warnings: string[] } {
	return made("api.json", (folder) => {
		const nomen = path.join(fast, "build/nomenf");
		execFileSync(nomen, ["docs", "--json", "--in", core, "--out", folder]);
	});
}

/** Every error and warning, from the compiler's source. */
export function fast_catalog(): CatalogEntry[] {
	return made("errors.json", (folder) => {
		execFileSync("python3", [path.join(fast, "dev/catalog.py"), path.join(folder, "errors.json")]);
	});
}

/** The compiler as WebAssembly, with the library, in `src/public/compiler`. */
export function bundle_compiler(): void {
	const to = path.join(repo, "site/src/public/compiler");
	execFileSync(path.join(fast, "dev/web.sh"), [to], { stdio: "inherit" });
}
