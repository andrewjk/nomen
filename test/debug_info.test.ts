import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { SourceMap } from "node:module";
import os from "node:os";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { DebugLineMap, finalize_c_lines } from "../src/build_common/debug_info";
import { get_library } from "../src/lib";
import parse from "../src/parse";

/**
 * Source-level debug info (docs/DEBUGGING.md): `#line` directives on the C
 * backend, `.file`/`.loc` + CFI + DWARF on AArch64, source maps on JS. The
 * emission tests check the mappings point at the right `.nm` lines; the lldb
 * tests (skipped without lldb on an arm64 Mac) drive a real debugger session
 * through the CLI on both native backends.
 */

const system = get_library(path.resolve(import.meta.dirname, "../core"));

// Line numbers below are 1-based lines of SAMPLE.
const SAMPLE = `import System

struct Point {
	var int x
	var int y
}

func add = (int a, int b, out int) {
	const sum = a + b
	return sum
}

pub func main = () {
	var p = Point(2, 3)
	var total = 0
	for i of 0..5 {
		total = add(total, i)
	}
	p.x = total
	Console.write("total: \\{p.x}\\n")
}
`;

const ENTRY = path.resolve("/virtual/debug/main.nm");

function parsed_sample(arch: "c" | "aarch64" | "js") {
	const parsed = parse(SAMPLE, system, ENTRY, { allow_internal: true, arch });
	expect(parsed.errors).toEqual([]);
	return parsed;
}

test("DebugLineMap maps joined-source offsets back to files and lines", () => {
	const source =
		"line one\nline two\n// file:///lib/a.nm\nalpha\nbeta\n// file:///lib/b.nm\ngamma\n";
	const map = new DebugLineMap(source, "/entry/main.nm");
	expect(map.lookup(source.indexOf("two"))).toEqual({
		file: path.resolve("/entry/main.nm"),
		line: 2,
		column: 6,
	});
	expect(map.lookup(source.indexOf("beta"))).toEqual({
		file: path.resolve("/lib/a.nm"),
		line: 2,
		column: 1,
	});
	expect(map.lookup(source.indexOf("gamma"))?.file).toBe(path.resolve("/lib/b.nm"));
	expect(map.lookup(source.indexOf("gamma"))?.line).toBe(1);
	// Synthetic offsets and the marker lines themselves have no position.
	expect(map.lookup(0)).toBeUndefined();
	expect(map.lookup(source.indexOf("// file:///lib/a.nm") + 3)).toBeUndefined();
});

test("finalize_c_lines pins every code line under a #line and resets generated code", () => {
	const code = [
		"int x;",
		'#line 7 "a.nm"',
		"int f()",
		"{",
		"",
		"return 1;",
		"#line __NOMEN_GENERATED__",
		"int g() { return 2; }",
	].join("\n");
	const out = finalize_c_lines(code, "main.c").split("\n");
	expect(out).toEqual([
		"int x;",
		'#line 7 "a.nm"',
		"int f()",
		'#line 7 "a.nm"',
		"{",
		"",
		'#line 7 "a.nm"',
		"return 1;",
		'#line 10 "main.c"',
		"int g() { return 2; }",
	]);
});

test("C backend emits #line directives at each statement", () => {
	const result = build(parsed_sample("c").root, { arch: "c", debug: { generated_file: "main.c" } });
	const code = result.code;
	const dir = `"${ENTRY}"`;
	// `int` is `long long` (or `long`) depending on the C typedef mangling.
	const long = "long(?: long)?";
	expect(code).toMatch(
		new RegExp(`#line 8 ${escape(dir)}\\n${long} add\\(${long} a, ${long} b\\)`),
	);
	expect(code).toMatch(new RegExp(`#line 9 ${escape(dir)}\\n${long} sum = `));
	expect(code).toMatch(new RegExp(`#line 17 ${escape(dir)}\\ntotal = add\\(total, i\\);`));
	expect(code).toMatch(new RegExp(`#line 19 ${escape(dir)}\\np\\.x = total;`));
	// Library code maps to its own `.nm` file.
	expect(code).toMatch(/#line \d+ ".*core\/System\/[^"]+\.nm"/);
	// Generated runtime code maps back to the generated file.
	expect(code).toMatch(/#line \d+ "main\.c"/);
	// Without the option nothing changes.
	const plain = build(parsed_sample("c").root, { arch: "c" });
	expect(plain.code).not.toContain("#line");
});

test("AArch64 backend emits .file/.loc, CFI and a DWARF compile unit", () => {
	const result = build(parsed_sample("aarch64").root, {
		arch: "aarch64",
		platform: "macos",
		debug: true,
	});
	const code = result.code;
	const file = /^\.file (\d+) "(.*)"$/m;
	const files = [...code.matchAll(new RegExp(file, "gm"))];
	const entry = files.find((m) => m[2] === ENTRY);
	expect(entry).toBeDefined();
	const n = entry![1];
	// Statements of `add` and `main` map to their lines.
	for (const line of [9, 10, 14, 15, 16, 17, 19, 20]) {
		expect(code).toMatch(new RegExp(`^\\.loc ${n} ${line} \\d+ // nm_s\\d+$`, "m"));
	}
	// Function entries carry their declaration line, CFI and a frame rule.
	const add = code.slice(code.indexOf("\nadd:\n") + 1);
	expect(add).toMatch(/^add:\nLnm_fbeg\d+:\n\.cfi_startproc\n\.loc \d+ 8 0\n/);
	expect(add).toContain(".cfi_def_cfa w29, ");
	expect(code).toContain(".section __DWARF,__debug_info,regular,debug");
	expect(code).toContain(".section __DWARF,__debug_loc,regular,debug");
	// `.`-labels become assembler temporaries so DWARF ranges fold.
	expect(code).not.toMatch(/^\.for_\d+:/m);
	expect(code).toMatch(/^Lnm\.for_\d+:/m);
	const plain = build(parsed_sample("aarch64").root, { arch: "aarch64", platform: "macos" });
	expect(plain.code).not.toMatch(/^\.loc /m);
	expect(plain.code).not.toContain(".cfi_startproc");
});

test("JS backend emits a source map back to the .nm source", () => {
	const result = build(parsed_sample("js").root, {
		arch: "js",
		debug: { generated_file: "main.mjs" },
	});
	expect(result.source_map).toBeDefined();
	expect(result.code).not.toContain("/*@nm:");
	const map = new SourceMap(JSON.parse(result.source_map!));
	const lines = result.code.split("\n");
	const find = (re: RegExp) => {
		const i = lines.findIndex((l) => re.test(l));
		expect(i).toBeGreaterThan(-1);
		return map.findEntry(i, lines[i].search(/\S/)) as {
			originalSource?: string;
			originalLine?: number;
		};
	};
	const sum = find(/const sum = /);
	expect(sum.originalSource).toBe(`file://${ENTRY}`);
	expect(sum.originalLine).toBe(8); // 0-based: line 9
	expect(find(/total = .*add\(total, i\)/).originalLine).toBe(16);
});

// ---------------------------------------------------------------------------
// Real debugger sessions
// ---------------------------------------------------------------------------

const has_lldb =
	process.platform === "darwin" &&
	process.arch === "arm64" &&
	spawnSync("lldb", ["--version"], { stdio: "ignore" }).status === 0;

const repo = path.resolve(import.meta.dirname, "..");
const tsx = path.join(repo, "node_modules", ".bin", "tsx");
const cli = path.join(repo, "cli", "src", "index.ts");

function lldb_session(arch: "c" | "aarch64"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), `nomen-debug-${arch}-`));
	try {
		fs.writeFileSync(path.join(dir, "main.nm"), SAMPLE);
		execFileSync(tsx, [cli, "build", "--in", "main.nm", "--arch", arch], {
			cwd: dir,
			stdio: "pipe",
		});
		const binary = path.join(dir, "build", "main");
		expect(fs.existsSync(binary)).toBe(true);
		const result = spawnSync(
			"lldb",
			[
				"--batch",
				"-o",
				"breakpoint set --file main.nm --line 10",
				"-o",
				"run",
				"-o",
				"bt",
				"-o",
				"frame variable sum",
				"-o",
				"up",
				"-o",
				"frame variable total p",
				"-o",
				"breakpoint delete 1",
				"-o",
				"breakpoint set --file main.nm --line 19",
				"-o",
				"continue",
				"-o",
				"frame variable total",
				"-o",
				"next",
				"-o",
				"kill",
				binary,
			],
			{ encoding: "utf8", timeout: 60_000 },
		);
		return result.stdout + result.stderr;
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

for (const arch of ["c", "aarch64"] as const) {
	test.skipIf(!has_lldb)(`lldb: breakpoint, bt, step and locals on ${arch}`, () => {
		const out = lldb_session(arch);
		// Stopped in `add` at the requested .nm line…
		expect(out).toMatch(/frame #0: .* main`add.* at main\.nm:10/);
		// …with `main` (and the loop's call line) one frame up.
		expect(out).toMatch(/frame #1: .* main`main.* at main\.nm:17/);
		expect(out).toMatch(/\(long(?: long)?\) sum = 0/);
		expect(out).toMatch(/\(long(?: long)?\) total = 0/);
		expect(out).toMatch(/\(Point\) p = \{[\s\S]*x = 2[\s\S]*y = 3/);
		// After the loop: the accumulated value, then a step to the next line.
		expect(out).toMatch(/\(long(?: long)?\) total = 10/);
		expect(out).toMatch(/stop reason = step over[\s\S]*main\.nm:20/);
	});
}

function escape(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}
