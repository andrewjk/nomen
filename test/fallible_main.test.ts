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
 * `pub func main = (out ! E)`: an error `main` returns is printed to stderr and
 * the program exits with 1 (src/check/utils/fallible_main.ts). Only a file-scope
 * `main` is the program's entry, so these don't go through the shared helpers,
 * which nest a program in a function.
 */

const system = get_library(path.resolve(import.meta.dirname, "../core"));

const PROGRAM = `import System
import System::IO
import System::Net

struct Where: Stringable {
	pub var int line
	pub var int col
}

struct Plain {
	pub var int x
}

enum Kind {
	case small
	case big(int size)
}

mv error LoadError {
	case empty
	case bad_line(string text, int line)
	case at(Where place, Kind kind)
	case hidden(Plain p)
}

error UserError {
	case unknown_command

	func to_string = (self, out string) {
		return match self {
			case .unknown_command -> "I don't know that command"
		}
	}
}

func load = (string which, out ! LoadError) {
	if which == "empty" { return .empty }
	if which == "line" { return .bad_line("x = ", 2) }
	if which == "at" { return .at(Where(3, 4), .big(9)) }
	if which == "hidden" { return .hidden(Plain(1)) }
}

func http_error = (out string ! HttpError) {
	return .timeout
}

pub func main = (Init init, out ! LoadError, UserError, HttpError, FileError, DirectoryError) {
	const which = "part " + init.args.at(1)
	Console.write_line(which)
	load(init.args.at(1))!
	switch {
		case init.args.at(1) == "early" { return }
		case init.args.at(1) == "command" { return .unknown_command }
		case init.args.at(1) == "http" { Console.write_line(http_error()!) }
		case init.args.at(1) == "file" { return FileError.not_open }
		case init.args.at(1) == "directory" { return DirectoryError.not_empty }
		case _ {}
	}
	Console.write_line("done")
}
`;

/** What the first argument makes the program print to stderr. */
const FAILURES: Record<string, string> = {
	empty: "LoadError.empty",
	line: "LoadError.bad_line(text=x = , line=2)",
	at: "LoadError.at(place=Where(line=3, col=4), kind=Kind.big(size=9))",
	// A payload with no text of its own is left out.
	hidden: "LoadError.hidden",
	command: "I don't know that command",
	http: "HttpError.timeout",
	file: "FileError.not_open",
	directory: "DirectoryError.not_empty",
};

type Arch = "c" | "aarch64" | "js";
interface Run {
	stdout: string;
	stderr: string;
	status: number | null;
}

function build_program(source: string, name: string, arch: Arch): (...args: string[]) => Run {
	const parsed = parse(source, system, path.resolve("src/main.nm"), {
		arch,
		skip_dead_library: true,
	});
	expect(parsed.errors).toEqual([]);
	expect(parsed.warnings).toEqual([]);
	const result = build(parsed.root, { arch });
	expect(result.errors).toBeUndefined();
	const folder = path.resolve("test", "out", arch, name);
	fs.mkdirSync(folder, { recursive: true });
	const run = (command: string, args: string[]): Run => {
		const { stdout, stderr, status } = spawnSync(command, args, {
			encoding: "utf-8",
			timeout: 30_000,
		});
		return { stdout, stderr, status };
	};
	if (arch === "js") {
		const file = path.join(folder, "main.mjs");
		fs.writeFileSync(file, result.code);
		return (...args) => run(process.execPath, [file, ...args]);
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
	return (...args) => run(out, args);
}

for (const arch of ["c", "aarch64", "js"] as const) {
	test(`main's error is printed and the program exits with 1 (${arch})`, () => {
		const run = build_program(PROGRAM, "fallible_main", arch);
		for (const [arg, text] of Object.entries(FAILURES)) {
			expect(run(arg), arg).toEqual({
				stdout: `part ${arg}\n`,
				stderr: `Error: ${text}\n`,
				status: 1,
			});
		}
		expect(run("early")).toEqual({ stdout: "part early\n", stderr: "", status: 0 });
		expect(run("fine")).toEqual({ stdout: "part fine\ndone\n", stderr: "", status: 0 });
	});

	test(`main with an anonymous error set (${arch})`, () => {
		const run = build_program(
			`import System

pub func main = (out ! [.notfound, .code(int, string)]) {
	Console.write_line("start")
	return .code(4, "x")
}
`,
			"fallible_main_anon",
			arch,
		);
		expect(run()).toEqual({ stdout: "start\n", stderr: "Error: .code(4, x)\n", status: 1 });
	});

	test(`errors named like the library's type parameters (${arch})`, () => {
		const run = build_program(
			`import System

mv error E {
	case bad
	case text(string why)
}

error T {
	case other
}

func work = (int n, out int ! E) {
	if n == 1 { return E.text("so" + "!") }
	return n
}

func both = (int n, out int ! T, E) {
	if n == 2 { return E.bad }
	if n == 3 { return T.other }
	return n
}

pub func main = (Init init, out ! E, Cancelled, T) {
	const n = init.argc - 1
	async {
		var t = Coroutine(work(n)).start()
		Console.write_line("\\{t.result()!}")
	}
	Console.write_line("\\{both(n)!}")
}
`,
			"fallible_main_letters",
			arch,
		);
		expect(run()).toEqual({ stdout: "0\n0\n", stderr: "", status: 0 });
		expect(run("a")).toEqual({ stdout: "", stderr: "Error: E.text(why=so!)\n", status: 1 });
		expect(run("a", "b")).toEqual({ stdout: "2\n", stderr: "Error: E.bad\n", status: 1 });
		expect(run("a", "b", "c")).toEqual({ stdout: "3\n", stderr: "Error: T.other\n", status: 1 });
	});
}

function errors_of(source: string): [string, number][] {
	return parse(source, system, undefined, { skip_dead_library: true }).errors.map((e) => [
		e.message,
		e.line,
	]);
}

test.each(["out int ! Bad", "out int"])("main can't return a value (%s)", (out) => {
	expect(
		errors_of(
			`import System\n\nerror Bad {\n\tcase no\n}\n\npub func main = (${out}) {\n\treturn 3\n}\n`,
		),
	).toEqual([
		[
			"'main' has no caller to take its value — return only an error (`out ! E`), and end with `Process.exit(code)` for another exit status",
			7,
		],
	]);
});

test("main's error still has to be an error enum", () => {
	const errors = errors_of(
		`import System\n\nenum Bad {\n\tcase no\n}\n\npub func main = (out ! Bad) {\n\treturn .no\n}\n`,
	);
	expect(errors).toHaveLength(1);
	expect(errors[0][0]).toContain("'!' requires an error enum — 'Bad'");
	expect(errors[0][1]).toBe(7);
});

test("an error enum is named as it was written", () => {
	const source = `import System\n\nenum E {\n\tcase no\n}\n\nfunc work = (out ! E) {\n\treturn .no\n}\n\npub func main = () {\n\tvar _ = work()\n}\n`;
	expect(errors_of(source)[0][0]).toContain("'!' requires an error enum — 'E' is not declared");
});
