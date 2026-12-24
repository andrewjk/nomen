import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import util from "node:util";

import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";

import { parse_args } from "../cli/src/args.ts";
import build from "../src/build";
import { trace_functions_lines } from "../src/build_aarch64/asm_trace.ts";
import { C_SEMANTICS_FLAGS } from "../src/c_flags.ts";
import { parse_program } from "./parse_with_imports";

// `--trace` (src/trace_runtime.c, src/build_common/trace.ts): every function
// the program wrote reports its calls, time and allocations.

const execFile_async = util.promisify(execFile);
const src = path.resolve(import.meta.dirname, "../src");

let dir: string;
beforeAll(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-trace-"));
});
afterAll(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const PROGRAM = `
import System

trait Speaker {
	func say = (self, out string)

	func twice = (self, out string) {
		return self.say() + self.say()
	}
}

struct Dog : Speaker {
	pub func say = (self, out string) => "woof"
}

struct Counter {
	pub var int n

	pub func #init = (ref self, int start) {
		self.n = start
	}

	pub func get = (self, out int) => self.n
}

func fib = (int n, out int) {
	if n < 2 {
		return n
	}
	return fib(n - 1) + fib(n - 2)
}

func repeat = (int n, out string) {
	var s = ""
	for i of 0 .. n {
		s = "\\{s}ab"
	}
	return s
}

func wait = (int n, out int) {
	Time.sleep_ms(60)
	return fib(n)
}

func many = (int a, int b, int c, int d, int e, int f, int g, int h, int i, float x, out float) {
	return (a + b + c + d + e + f + g + h + i) as float * x
}

func half = (int n, out int?) {
	if n % 2 == 1 {
		return null
	}
	return n / 2
}

func in_background = (out int) {
	var total = 0
	async {
		var a = Coroutine(wait(3)).start()
		var b = Coroutine(wait(4)).start()
		var t = Thread(fib(5)).start()
		total = (a.result() !! 0) + (b.result() !! 0) + (t.result() !! 0)
	}
	return total
}

pub func main = () {
	const d = Dog()
	const c = Counter(4)
	Console.write_line("\\{fib(10)} \\{c.get()} \\{d.twice()}")
	Console.write_line(repeat(5))
	Console.write_line("\\{many(1, 2, 3, 4, 5, 6, 7, 8, 9, 0.5)} \\{half(3) ?? 7} \\{half(4) ?? 7}")
	Console.write_line("\\{in_background()}")
}
`;
const OUTPUT = "55 4 woofwoof\nababababab\n22.5 7 2\n10\n";
// fib(n) makes 2 * fib(n + 1) - 1 calls: 177 for 10, then 5, 9 and 15.
const FIB_CALLS = 177 + 5 + 9 + 15;

async function build_traced(arch: "aarch64" | "c", optimize: boolean): Promise<string> {
	const parsed = parse_program(PROGRAM, { arch });
	expect(parsed.errors).toEqual([]);
	const built = build(parsed.root, { arch, trace: true, optimize });
	expect(built.errors ?? []).toEqual([]);
	const folder = path.join(dir, `${arch}-${optimize}`);
	fs.mkdirSync(folder);
	const ext = process.platform === "darwin" ? "m" : "c";
	const inputs = [path.join(folder, arch === "c" ? `main.${ext}` : "main.s")];
	fs.writeFileSync(path.join(folder, "main.h"), built.headers);
	fs.writeFileSync(inputs[0], built.code);
	if (built.companion) {
		inputs.push(path.join(folder, `companion.${ext}`));
		fs.writeFileSync(inputs[1], built.companion);
	}
	const audit = path.join(folder, "audit.o");
	await execFile_async("clang", [
		"-DNOMEN_TRACE_RUNTIME",
		"-c",
		path.join(src, "audit_runtime.c"),
		"-o",
		audit,
	]);
	const bin = path.join(folder, "main");
	const flags = [...C_SEMANTICS_FLAGS, ...(optimize ? ["-O3"] : []), "-w"];
	await execFile_async("clang", [
		...flags,
		...inputs,
		audit,
		path.join(src, "trace_runtime.c"),
		// The hooks' cleanups refer to the ObjC runtime in a .m file; the CLI
		// always links it on macOS.
		...(process.platform === "darwin" ? ["-lobjc"] : []),
		"-o",
		bin,
	]);
	return bin;
}

async function run(bin: string, report: string) {
	const result = await execFile_async(bin, [], {
		cwd: path.dirname(bin),
		env: { ...process.env, NOMEN_TRACE: report },
	});
	// The program itself is unchanged, and still frees what it allocates (the
	// audit check would print a LEAK line).
	expect(result.stdout).toBe(OUTPUT);
	return result.stderr;
}

/** A table's rows, by function name, as their column texts. */
function rows(report: string): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const line of report.split("\n")) {
		const cols = line.trim().split(/\s{2,}|(?<=%) +| (?=\d+ +\d+(?:\.\d+)? [num]?s )/);
		if (cols.length >= 6) out.set(cols.at(-1)!, cols);
	}
	return out;
}

describe.each([
	["aarch64", false],
	["aarch64", true],
	["c", false],
	["c", true],
] as const)("trace on %s, optimize %s", (arch, optimize) => {
	let bin: string;
	beforeAll(async () => {
		bin = await build_traced(arch, optimize);
	}, 60_000);

	test("the timeline has every call, nested, and the parked coroutines", async () => {
		await run(bin, "out.json");
		const file = path.join(path.dirname(bin), "out.json");
		const events = JSON.parse(fs.readFileSync(file, "utf8")).traceEvents as {
			ph: string;
			tid: number;
			ts: number;
			dur: number;
			name: string;
			args?: { name: string };
		}[];
		const calls = events.filter((e) => e.ph === "X");
		const counts: Record<string, number> = {};
		for (const e of calls) counts[e.name] = (counts[e.name] ?? 0) + 1;
		// The parked count depends on how often the scheduler wakes each one.
		expect(counts["(parked)"]).toBeGreaterThanOrEqual(2);
		delete counts["(parked)"];
		expect(counts).toEqual({
			main: 1,
			"Counter.#init": 1,
			"Counter.get": 1,
			"Speaker.twice": 1,
			"Dog.say": 2,
			fib: FIB_CALLS,
			repeat: 1,
			many: 1,
			half: 2,
			in_background: 1,
			wait: 2,
		});
		const tracks = new Map(
			events.filter((e) => e.name === "thread_name").map((e) => [e.tid, e.args!.name]),
		);
		const waits = calls
			.filter((e) => e.name === "wait")
			.map((e) => tracks.get(e.tid))
			.sort();
		expect(waits).toEqual(["coroutine 1", "coroutine 2"]);
		for (const tid of tracks.keys()) {
			const ends: number[] = [];
			const on_track = calls.filter((e) => e.tid === tid);
			for (const e of on_track.sort((a, b) => a.ts - b.ts || b.dur - a.dur)) {
				while (ends.length && ends.at(-1)! <= e.ts + 0.002) ends.pop();
				if (ends.length) expect(e.ts + e.dur).toBeLessThanOrEqual(ends.at(-1)! + 0.002);
				ends.push(e.ts + e.dur);
			}
		}
	});

	test("time spent parked is not the function's time", async () => {
		const table = rows(await run(bin, "time"));
		expect(table.get("fib")).toContain(String(FIB_CALLS));
		// Two calls that sleep 60 ms each, and run for microseconds.
		expect(table.get("wait")!.join(" ")).not.toMatch(/\d ms|\d s\b/);
		expect(table.get("in_background")!.join(" ")).toMatch(/\d ms/);
	});

	test("allocations go to the function that made them", async () => {
		const table = rows(await run(bin, "alloc"));
		// 3 + 5 + 7 + 9 + 11 bytes, one string an iteration, NULs included.
		expect(table.get("repeat")!.slice(0, 4)).toEqual(["35 B", "5", "35 B", "35 B"]);
		expect(table.has("fib")).toBe(false);
	});

	test("folded stacks lead from main to each callee", async () => {
		await run(bin, "out.folded");
		const lines = fs
			.readFileSync(path.join(path.dirname(bin), "out.folded"), "utf8")
			.trimEnd()
			.split("\n");
		for (const line of lines) expect(line).toMatch(/^[^ ]+ \d+$/);
		const stacks = lines.map((l) => l.split(" ")[0]);
		expect(stacks).toContain("main;fib;fib;fib");
		expect(stacks).toContain("main;in_background");
		expect(stacks).toContain("wait;fib;fib");
	});
});

describe("trace hooks in AArch64 code", () => {
	const hooked = (lines: string[]): string[] =>
		trace_functions_lines(lines, new Map([["f", "f"]])).filter(
			(l) => !/^(stp|ldp) x0, x30|^adrp x0|^add x0, x0, _nomen/.test(l),
		);
	const ENTER = "bl _nomen_trace_enter_a64";
	const LEAVE = "bl _nomen_trace_leave_a64";

	test("a conditional jump out of the function leaves on that path only", () => {
		const out = hooked([".p2align 2", "f:", "cbz x0, other", "tbz x1, #3, .L1", ".L1:", "ret"]);
		expect(out.slice(0, out.indexOf(".data"))).toEqual([
			".p2align 2",
			"f:",
			ENTER,
			"cbz x0, Lnomen_trace_site_0_exit_0",
			"tbz x1, #3, .L1",
			".L1:",
			LEAVE,
			"ret",
			"Lnomen_trace_site_0_exit_0:",
			LEAVE,
			"b other",
		]);
	});

	test("a jump to its own label is a new call, and other functions are untouched", () => {
		const out = hooked([".p2align 2", "f:", "b.ne f", "b f", ".p2align 2", "g:", "ret"]);
		expect(out.slice(0, out.indexOf(".data"))).toEqual([
			".p2align 2",
			"f:",
			ENTER,
			"b.ne Lnomen_trace_site_0_exit_0",
			LEAVE,
			"b f",
			"Lnomen_trace_site_0_exit_0:",
			LEAVE,
			"b f",
			".p2align 2",
			"g:",
			"ret",
		]);
	});
});

describe("--trace on the command line", () => {
	test("is off by default, on without a value, and takes a report", () => {
		expect(parse_args(["run"]).trace).toBe(false);
		const a = parse_args(["run", "--trace", "--in", "main.nm"]);
		expect(a.trace).toBe(true);
		expect(a.in).toBe("main.nm");
		expect(parse_args(["run", "--trace=out.json"]).trace).toBe("out.json");
		expect(parse_args(["run", "--trace=alloc"]).trace).toBe("alloc");
	});

	test("rejects a report it doesn't have", () => {
		expect(() => parse_args(["run", "--trace=out.txt"])).toThrow("Unknown trace report: out.txt");
	});
});
