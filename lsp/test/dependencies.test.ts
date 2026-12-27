import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { TextDocument } from "vscode-languageserver-textdocument";

import { is_affected_by } from "../src/dependencies.ts";
import { analyze_text } from "../src/documents.ts";
import { forget_libraries_for, load_library } from "../src/library.ts";
import { build_source_map } from "../src/source_map.ts";

// Which files on disk can change a document's analysis.

let root: string;

beforeEach(() => {
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nomen-deps-")));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function write(rel: string, text: string): string {
	const full = path.join(root, rel);
	fs.mkdirSync(path.dirname(full), { recursive: true });
	fs.writeFileSync(full, text);
	return full;
}

/** The `changed` paths (relative to the root) that affect the file at `rel`. */
function affecting(rel: string, changed: string[]): string[] {
	const file = path.join(root, rel);
	const { dependencies } = build_source_map(file, fs.readFileSync(file, "utf8"), undefined);
	return changed.filter((c) => is_affected_by(file, dependencies, path.join(root, c)));
}

test("modules a document reads, or would read once created", () => {
	write("app/src/main.nm", "import types::Point\nimport missing::Thing\n");
	write("app/src/types/Point.nm", "pub struct Point { var int x }\n");
	expect(
		affecting("app/src/main.nm", [
			"app/src/main.nm",
			"app/src/new_sibling.nm",
			"app/parent.nm",
			"app/src/types/Point.nm",
			"app/src/types/Other.nm",
			"app/src/missing/Thing.nm",
			"app/test/out/case/main.nm",
			".claude/worktrees/x/app/src/main.nm",
		]),
	).toEqual([
		"app/src/new_sibling.nm",
		"app/parent.nm",
		"app/src/types/Point.nm",
		"app/src/missing/Thing.nm",
	]);
});

test("a test file reads the program's src folder", () => {
	write("app/list.test.nm", "test f = () { }\n");
	expect(affecting("app/list.test.nm", ["app/src/List.nm", "app/docs/List.nm"])).toEqual([
		"app/src/List.nm",
	]);
});

test("manifests above the document, and a package an import waits for", () => {
	write("app/package.jsonc", "{}");
	write("app/src/main.nm", "import Allmark\n");
	write("app/src/plain.nm", "var x = 1\n");
	const changed = [
		"package.jsonc",
		"app/package.jsonc",
		"app/core/package.jsonc",
		"app/test/out/case/package.jsonc",
		"app/.nomen/packages/Allmark-1234/Allmark.nm",
	];
	expect(affecting("app/src/main.nm", changed)).toEqual([
		"package.jsonc",
		"app/package.jsonc",
		"app/core/package.jsonc",
		"app/.nomen/packages/Allmark-1234/Allmark.nm",
	]);
});

test("a changed library is read again", () => {
	write("app/package.jsonc", `{ "imports": { "System": "../lib" } }`);
	const file = write("app/main.nm", "import System\n");
	write("lib/package.jsonc", `{ "name": "System", "exports": ["./System/*"] }`);
	const source = write("lib/System/Thing.nm", "pub struct Thing { var int x }\n");

	const before = load_library(file)!;
	expect([...before.types.keys()]).toContain("Thing");
	const { dependencies } = build_source_map(file, "import System\n", before);
	expect(is_affected_by(file, dependencies, source)).toBe(true);

	fs.writeFileSync(source, "pub struct Renamed { var int x }\n");
	forget_libraries_for([path.join(root, "elsewhere/Thing.nm")]);
	expect(load_library(file)).toBe(before);
	forget_libraries_for([source]);
	expect([...load_library(file)!.types.keys()]).toContain("Renamed");
});

test("a library file's own bodies are checked, whether or not anything names them", () => {
	write("core/package.jsonc", `{ "name": "System", "exports": ["./System/*"] }`);
	const text = "func unused_helper = (out int) {\n\treturn no_such_name\n}\n";
	const file = write("core/System/Thing.nm", text);
	const document = TextDocument.create(pathToFileURL(file).href, "nomen", 1, text);
	const state = analyze_text(document, text);
	expect(state.errors.filter((e) => e.start < text.length)).not.toEqual([]);
});
