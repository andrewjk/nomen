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
	// A file re-opened later (`nomen test`'s harness after the entry file)
	// holds generated code there: no position, so its lines never collide
	// with the file's real ones.
	const reopened = "user code\n// file:///lib/a.nm\nalpha\n// file:///entry/main.nm\nharness\n";
	const map2 = new DebugLineMap(reopened, "/entry/main.nm");
	expect(map2.lookup(reopened.indexOf("code"))?.line).toBe(1);
	expect(map2.lookup(reopened.indexOf("harness"))).toBeUndefined();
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
	// The epilogue switches the CFA back to sp once x29 is reloaded, and
	// restores the saved registers.
	const add_body = add.slice(0, add.indexOf(".cfi_endproc"));
	expect(add_body).toMatch(
		/ldp x29, x30, \[sp\], #16\n\.cfi_def_cfa sp, 0\n\.cfi_restore w29\n\.cfi_restore w30\n/,
	);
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
	// A call inside a statement gets its own segment, at the call's column.
	const i = lines.findIndex((l) => /total = .*add\(total, i\)/.test(l));
	const call = map.findEntry(i, lines[i].indexOf("add(")) as {
		originalLine?: number;
		originalColumn?: number;
	};
	expect(call.originalLine).toBe(16);
	expect(call.originalColumn).toBe(SAMPLE.split("\n")[16].indexOf("add("));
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

// Line numbers below are 1-based lines of TYPES_SAMPLE.
const TYPES_SAMPLE = `import System

struct Point {
	var int x
	var int y
}

enum Shape {
	case circle(int radius)
	case rect(int w, int h)
}

func area = (Point p, Shape s, out int) {
	const base = p.x * p.y
	return base
}

func bump = (ref Point p) {
	p.x = p.x + 1
}

pub func main = () {
	var nums = [1, 2, 3]
	var int? maybe = null
	maybe = 7
	var xs = List<int>()
	xs.push(4)
	var p = Point(2, 3)
	bump(ref p)
	const s = Shape.rect(2, 4)
	const a = area(p, s)
	var total = 0
	for n of nums {
		const doubled = n * 2
		total = total + doubled
	}
	if total > 0 {
		const doubled = total * 10
		Console.write("\\{doubled}\\n")
	}
	Console.write("\\{a} \\{maybe ?? 0} \\{xs.length}\\n")
}
`;

/** Build `source` with the CLI in a temp dir and run lldb over `commands`. */
function lldb_run(
	source: string,
	arch: "c" | "aarch64",
	commands: string[],
	file = "main.nm",
	cli_args = ["build", "--in", "main.nm", "--arch", arch],
	binary = path.join("build", "main"),
): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), `nomen-debug-${arch}-`));
	try {
		fs.writeFileSync(path.join(dir, file), source);
		spawnSync(tsx, [cli, ...cli_args], { cwd: dir, stdio: "pipe" });
		expect(fs.existsSync(path.join(dir, binary))).toBe(true);
		const result = spawnSync(
			"lldb",
			["--batch", ...commands.flatMap((c) => ["-o", c]), path.join(dir, binary)],
			{ encoding: "utf8", timeout: 60_000 },
		);
		return result.stdout + result.stderr;
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

test.skipIf(!has_lldb)(
	"lldb: aarch64 describes params, refs, enums, arrays, nullables, containers and scopes",
	() => {
		const out = lldb_run(TYPES_SAMPLE, "aarch64", [
			"breakpoint set --file main.nm --line 19",
			"breakpoint set --file main.nm --line 15",
			"breakpoint set --file main.nm --line 35",
			"breakpoint set --file main.nm --line 39",
			"breakpoint set --file main.nm --line 33",
			"run",
			// bump: a `ref Point` param (its register holds the address).
			"frame variable p",
			"continue",
			// area: a struct param and an enum-with-data param.
			"frame variable p s base",
			"continue",
			// Back in main before the loop: the loop's variables are out of scope.
			// (`lldb --batch` stops at a failing command, so list every variable
			// rather than ask for `doubled` by name.)
			"frame variable",
			"continue",
			// In the loop body: its item and its own `doubled`.
			"frame variable n doubled total",
			"breakpoint delete 3",
			"continue",
			// The `if` block's `doubled` is a different variable.
			"frame variable doubled",
			"kill",
		]);
		expect(out).toMatch(/\(Point\) p = \{\s*x = 2\s*y = 3\s*\}/);
		expect(out).toMatch(/\(Point\) p = \{\s*x = 3\s*y = 3\s*\}/);
		expect(out).toMatch(/\(Shape\) s = \{\s*tag = rect[\s\S]*rect = \(w = 2, h = 4\)/);
		expect(out).toMatch(/\(long\) base = 9/);
		expect(out).toMatch(
			/\(int\[3\]\) nums = \{\s*length = 3\s*items = \(\[0\] = 1, \[1\] = 2, \[2\] = 3\)/,
		);
		expect(out).toMatch(/\(int\?\) maybe = \(value = 7, has = true\)/);
		expect(out).toMatch(/\(List_int\) xs = \{\s*length = 1/);
		const before_loop = out.slice(out.indexOf("breakpoint 5.1"));
		expect(before_loop.slice(0, before_loop.indexOf("(lldb) continue"))).not.toContain(
			") doubled =",
		);
		expect(out).toMatch(/\(long\) n = 1\n\(long\) doubled = 2\n\(long\) total = 0/);
		expect(out).toMatch(/\(long\) doubled = 120/);
	},
);

const HEAP_SAMPLE = `import System

func total = (int[] xs, out int) {
	var sum = 0
	for x of xs {
		sum = sum + x
	}
	return sum
}

func make = (out int[]) {
	var result = Array<int>(1, 2, 3, 4)
	return result
}

pub func main = () {
	var big = make()
	const pair = [3, "hi"]
	const t = total(big)
	Console.write("\\{t} \\{pair._0} \\{pair._1}\\n")
}
`;

test.skipIf(!has_lldb)("lldb: aarch64 shows heap arrays with their length, and tuples", () => {
	const out = lldb_run(HEAP_SAMPLE, "aarch64", [
		"breakpoint set --file main.nm --line 19",
		"breakpoint set --file main.nm --line 6",
		"breakpoint set --file main.nm --line 20",
		"run",
		"frame variable big",
		"continue",
		// A heap-array parameter, after another frame's array was shown.
		"frame variable xs",
		"breakpoint delete 2",
		"continue",
		"frame variable pair t",
		"kill",
	]);
	expect(out).toMatch(/\(long\[\]\) big = \(\[0\] = 1, \[1\] = 2, \[2\] = 3, \[3\] = 4\)/);
	expect(out).toMatch(/\(long\[\]\) xs = \(\[0\] = 1, \[1\] = 2, \[2\] = 3, \[3\] = 4\)/);
	expect(out).toMatch(/\(\[int, string\]\) pair = \{\s*_0 = 3\s*_1 = \(ptr = "hi", len = 2\)/);
	expect(out).toMatch(/\(long\) t = 10/);
});

test.skipIf(!has_lldb)("lldb: aarch64 unwinds through a function's epilogue", () => {
	const steps = Array.from({ length: 6 }, () => ["thread step-inst", "bt 2"]).flat();
	const out = lldb_run(TYPES_SAMPLE, "aarch64", [
		"breakpoint set --name bump",
		"run",
		...steps,
		"kill",
	]);
	// Every step inside bump (prologue done, body, epilogue, ret) still
	// finds main one frame up.
	const frames = [...out.matchAll(/frame #0: .*?`(\w+)[\s\S]*?frame #1: .*?`(\w+)/g)];
	expect(frames.length).toBeGreaterThan(0);
	for (const [, frame0, frame1] of frames) {
		if (frame0 === "bump") expect(frame1).toBe("main");
	}
});

test.skipIf(!has_lldb)("lldb: nomen test --debug builds a debuggable harness", () => {
	const source = `import System
import System::Test

func add = (int a, int b, out int) {
	const sum = a + b
	return sum
}

pub func test_add = (ref Tester t) {
	t.expect(add(2, 2) == 4, "2 + 2 should be 4")
}
`;
	const out = lldb_run(
		source,
		"aarch64",
		["breakpoint set --file math.test.nm --line 6", "run", "bt 3", "frame variable sum", "kill"],
		"math.test.nm",
		["test", "--debug"],
		path.join("build", "test", "math.test"),
	);
	expect(out).toMatch(/frame #0: .*`add\(a=2, b=2\) at math\.test\.nm:6/);
	expect(out).toMatch(/frame #1: .*`test_add.* at math\.test\.nm:10/);
	expect(out).toMatch(/\(long\) sum = 4/);
});

const has_elf_tools =
	process.platform === "darwin" &&
	spawnSync("dwarfdump", ["--version"], { stdio: "ignore" }).status === 0;

test.skipIf(!has_elf_tools)("AArch64 debug info assembles and verifies on ELF", () => {
	const parsed = parse(TYPES_SAMPLE, system, ENTRY, {
		allow_internal: true,
		arch: "aarch64",
		platform: "linux",
	});
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, {
		arch: "aarch64",
		platform: "linux",
		debug: { generated_file: "main.s" },
	});
	expect(result.code).toContain('.section .debug_info,"",@progbits');
	expect(result.code).toMatch(/^\.Lnm_fbeg\d+:/m);
	// The backend still spells some data references the Mach-O way on Linux
	// (FOLLOWUP.md, "AArch64 backend on Linux"): patch those, so this checks
	// the debug info alone.
	const elf = result.code
		.replace(/^(adrp [^,]+, )([\w$.]+)@PAGE$/gm, "$1$2")
		.replace(/^(add [^,]+, [^,]+, )([\w$.]+)@PAGEOFF$/gm, "$1:lo12:$2")
		.replace(/^\.section __DATA_CONST,__nomen_lit.*$/gm, ".section .rodata")
		.replace(/^\.section __DATA,__data.*$/gm, ".data")
		.replace(/^\.private_extern /gm, ".hidden ")
		.replace(/^\.weak_definition /gm, ".weak ");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-debug-elf-"));
	try {
		fs.writeFileSync(path.join(dir, "main.s"), elf);
		const as = spawnSync(
			"clang",
			["--target=aarch64-linux-gnu", "-gdwarf-4", "-c", "main.s", "-o", "main.o"],
			{ cwd: dir, encoding: "utf8" },
		);
		expect(as.stderr).not.toContain("error:");
		const verify = spawnSync("dwarfdump", ["--verify", "main.o"], { cwd: dir, encoding: "utf8" });
		expect(verify.stdout).toContain("No errors.");
		const info = spawnSync("dwarfdump", ["--debug-info", "main.o"], { cwd: dir, encoding: "utf8" });
		expect(info.stdout).toContain("DW_TAG_lexical_block");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function escape(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}
