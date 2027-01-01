import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, test } from "vite-plus/test";

// Keeps the tree-sitter grammar (tree-sitter/) in step with the language:
// the committed parser is generated from grammar.js, the corpus passes,
// every .nm file under core/, demos/ and bench/ (and of compiler/fast, with its docs) and every README/SPEC code
// block parses with no ERROR/MISSING node or value-statement misparse, and
// the editor queries only name nodes the grammar has. A language change
// that the grammar doesn't follow fails here.

const grammar_dir = path.resolve("tree-sitter");
const cli = path.join(grammar_dir, "node_modules", ".bin", "tree-sitter");
const TIMEOUT = 120_000;
// The CLI compiles the parser into one shared cache (~/.cache/tree-sitter/lib)
// and rebuilds it only when src/parser.c is newer than the cached library, so
// worktrees with different grammars loaded each other's parser. Each checkout
// gets its own cache (parse-all.mjs derives the same directory).
const libdir = path.join(
	os.tmpdir(),
	`nomen-tree-sitter-${createHash("sha1").update(grammar_dir).digest("hex").slice(0, 12)}`,
);

function run(command: string, args: string[]): { status: number | null; output: string } {
	const result = spawnSync(command, args, {
		cwd: grammar_dir,
		encoding: "utf8",
		maxBuffer: 1 << 30,
		env: { ...process.env, TREE_SITTER_LIBDIR: libdir },
	});
	return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function require_cli(): void {
	if (!fs.existsSync(cli)) {
		throw new Error(`tree-sitter CLI not found at ${cli} — run \`pnpm install\` at the repo root`);
	}
}

function list_files(dir: string, base = dir): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		return entry.isDirectory() ? list_files(full, base) : [path.relative(base, full)];
	});
}

test(
	"the committed parser is generated from grammar.js",
	() => {
		require_cli();
		const out = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-ts-gen-"));
		try {
			const generated = run(cli, ["generate", "-o", out]);
			expect(generated.status, generated.output).toBe(0);
			const src = path.join(grammar_dir, "src");
			const stale = list_files(out).filter(
				(file) =>
					!fs.existsSync(path.join(src, file)) ||
					!fs.readFileSync(path.join(out, file)).equals(fs.readFileSync(path.join(src, file))),
			);
			// Run `npx tree-sitter generate` in tree-sitter/ and commit src/.
			expect(stale, "tree-sitter/src is stale — regenerate it").toEqual([]);
		} finally {
			fs.rmSync(out, { recursive: true, force: true });
		}
	},
	TIMEOUT,
);

test(
	"the tree-sitter corpus passes",
	() => {
		require_cli();
		const result = run(cli, ["test"]);
		expect(result.status, result.output).toBe(0);
	},
	TIMEOUT,
);

test(
	"every .nm file and README/SPEC code block parses",
	() => {
		require_cli();
		const result = run(process.execPath, [path.join(grammar_dir, "scripts", "parse-all.mjs")]);
		expect(result.status, result.output).toBe(0);
		const warnings = result.output.split("\n").filter((line) => line.startsWith("warning:"));
		expect(warnings).toEqual([]);
	},
	TIMEOUT,
);

test(
	"the queries name only nodes the grammar has",
	() => {
		require_cli();
		const sample = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-ts-query-"));
		try {
			const file = path.join(sample, "sample.nm");
			fs.writeFileSync(file, "const x = 1\n");
			const queries = fs.readdirSync(path.join(grammar_dir, "queries"));
			expect(queries.length).toBeGreaterThan(0);
			for (const query of queries) {
				const result = run(cli, ["query", path.join("queries", query), file]);
				expect(result.status, `${query}: ${result.output}`).toBe(0);
			}
		} finally {
			fs.rmSync(sample, { recursive: true, force: true });
		}
	},
	TIMEOUT,
);
