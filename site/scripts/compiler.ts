/** What the site's scripts ask the compiler for. It has to be built (`npm run build`). */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface DocMember {
	kind: "field" | "constructor" | "method" | "static" | "case";
	name: string;
	/** The declaration as written in the source (minus `pub`/`inline`), on one line. */
	signature: string;
	doc?: string;
	line: number;
}

/** A documented top-level declaration. */
export interface DocEntry {
	kind: "struct" | "trait" | "enum" | "bitset" | "type" | "func" | "const";
	name: string;
	/** `::`-joined namespace from the file's folder (`System::Text`). */
	namespace: string;
	/** Source file, relative to the docs root, with `/` separators. */
	file: string;
	line: number;
	/** The declaration header as written (`mv struct List<T>: Viewable`). */
	signature: string;
	doc?: string;
	type_params: string[];
	/** Traits the type declares conformance to. */
	traits: string[];
	members: DocMember[];
}

export interface CatalogEntry {
	code: string;
	kind: "error" | "warning";
	/** The message forms, "…" marking each interpolated part. */
	messages: string[];
	/** `compiler/src/…:line` of every place that reports it. */
	sites: string[];
	/** Whether only 0.19 and before reported it (compiler/codes.txt). */
	is_old?: boolean;
}

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const compiler = path.join(repo, "compiler");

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
		const nomen = path.join(compiler, "build/nomen");
		execFileSync(nomen, ["docs", "--json", "--in", core, "--out", folder]);
	});
}

/** Every error and warning, from the compiler's source. */
export function error_catalog(): CatalogEntry[] {
	return made("errors.json", (folder) => {
		execFileSync("python3", [
			path.join(compiler, "dev/catalog.py"),
			path.join(folder, "errors.json"),
		]);
	});
}

/** The compiler as WebAssembly, with the library, in `src/public/compiler`. */
export function bundle_compiler(): void {
	const to = path.join(repo, "site/src/public/compiler");
	execFileSync(path.join(compiler, "dev/web.sh"), [to], { stdio: "inherit" });
}
