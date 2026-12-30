import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import { apple_link_flags } from "../cli/src/link_flags";
import build from "../src/build";
import { postprocess_macos } from "../src/build_common/postprocess_macos";
import { C_SEMANTICS_FLAGS } from "../src/c_flags";
import { get_library } from "../src/lib";
import parse from "../src/parse";

/**
 * A panic says where in the program it was. The user's own panics know their
 * line in every build; one inside the System library gives its caller's line,
 * which takes a debug build (src/build_common/library_call_places.ts).
 */

const system = get_library(path.resolve(import.meta.dirname, "../core"));

// The number of arguments picks the panic. Line numbers are lines of this text.
const PROGRAM = `import System

mv enum Res {
	case err(string message)
	case ok(int value)
}

func key_of = (string name, out string) {
	return name + "!"
}

func at_from = (List<int> xs, int i, out int) {
	return xs.at_or_panic(i)
}

func fail = (int kind) {
	var List<int> xs = List()
	xs.push(4)
	var Map<string, string> m = Map()
	m.set("k", "v")
	if kind == 1 {
		panic("own \\"panic\\"")
	}
	if kind == 2 {
		todo("own todo")
	}
	if kind == 3 {
		const int[3] numbers = [1, 2, 3]
		Console.write_line("\\{numbers.at_or_panic(kind)}")
	}
	if kind == 4 {
		var Res r = Res.err("boom".copy())
		var Res.ok narrow = r as Res.ok
	}
	if kind == 5 {
		Console.write_line("\\{at_from(xs, 0)}")
		Console.write_line("\\{at_from(xs, 1)}")
	}
	if kind == 6 {
		const v = m.get_or_panic(key_of("z"))
		Console.write_line(v)
	}
	if kind == 7 {
		const n = xs.at_or_panic(at_from(xs, 0))
		Console.write_line("\\{n}")
	}
}

pub func main = (Init init) {
	fail(init.argc - 1)
}
`;

/** Panics in the user's own code: [message, line]. */
const OWN: [string, number][] = [
	['own "panic"', 22],
	["own todo", 25],
	["index out of range", 29],
	["base to case conversion: the value carries a different variant", 33],
];
/** Panics in the library: [message, the caller's line]. */
const LIBRARY: [string, number][] = [
	["index out of range", 13],
	["key not found", 40],
	["index out of range", 44],
];

type Arch = "c" | "aarch64" | "js";

function build_program(arch: Arch, debug: boolean): (args: number) => string {
	const entry = path.resolve("src/main.nm");
	const parsed = parse(PROGRAM, system, entry, { arch, skip_dead_library: true });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch, debug });
	expect(result.errors).toBeUndefined();
	const folder = path.resolve("test", "out", arch, `panic_places${debug ? "_debug" : ""}`);
	fs.mkdirSync(folder, { recursive: true });
	const args = (count: number) => Array<string>(count).fill("x");
	if (arch === "js") {
		const file = path.join(folder, "main.mjs");
		fs.writeFileSync(file, result.code);
		return (count) =>
			spawnSync(process.execPath, [file, ...args(count)], { encoding: "utf-8" }).stderr;
	}
	const ext = process.platform === "darwin" ? ".m" : ".c";
	const files = [path.join(folder, arch === "aarch64" ? "main.s" : `main${ext}`)];
	fs.writeFileSync(files[0], postprocess_macos(result.code, false, arch));
	fs.writeFileSync(path.join(folder, "main.h"), result.headers);
	if (result.companion) {
		files.push(path.join(folder, `main_companion${ext}`));
		fs.writeFileSync(files[1], result.companion);
	}
	const out = path.join(folder, "main.out");
	execFileSync("clang", [
		...C_SEMANTICS_FLAGS,
		"-o",
		out,
		...files,
		...apple_link_flags(process.platform === "darwin" ? "macos" : "linux", result),
	]);
	return (count) => spawnSync(out, args(count), { encoding: "utf-8", timeout: 30_000 }).stderr;
}

for (const arch of ["c", "aarch64", "js"] as const) {
	const prefix = arch === "js" ? "panic: " : "";

	test(`a panic says which line it is on (${arch})`, () => {
		const run = build_program(arch, false);
		OWN.forEach(([message, line], i) => {
			const stderr = run(i + 1).replace("panic: todo: ", "panic: ");
			expect(stderr.split("\n")[0]).toBe(`${prefix}${message}`);
			expect(stderr.split("\n")[1]).toBe(`  at src/main.nm:${line}`);
		});
	});

	test(`a library panic says which line called it (${arch})`, () => {
		const run = build_program(arch, true);
		[...OWN, ...LIBRARY].forEach(([message, line], i) => {
			const stderr = run(i + 1);
			expect(stderr, message).toContain(message);
			expect(stderr.split("\n").slice(1), message).toEqual([`  at src/main.nm:${line}`, ""]);
		});
	});
}

test("a file outside the working directory is named without its folders", () => {
	const parsed = parse(PROGRAM, system, "/somewhere/else/main.nm", {
		arch: "c",
		skip_dead_library: true,
	});
	const { code } = build(parsed.root, { arch: "c" });
	expect(code).toContain("\\n  at main.nm:22\\n");
	expect(code).not.toContain("/somewhere");
});
