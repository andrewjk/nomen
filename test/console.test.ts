import { expect, describe, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import check_output from "./check_output";
import parse_with_imports from "./parse_with_imports";

const opts = { arch: "aarch64", audit: true } as const;

describe("Console.write_line", () => {
	test("writes a string followed by a newline", async () => {
		const input = `
Console.write_line("hello")
Console.write_line("world")
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64", platform: "macos", audit: true });
		await check_output("console_write_line", result, "hello\nworld\n", opts);
	});
});

describe("Console.read_char", () => {
	test("reads a single character from stdin", async () => {
		const input = `
const char c = Console.read_char()
Console.write("\\{c}")
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64", platform: "macos", audit: true });
		await check_output("console_read_char", result, "q", {
			arch: "aarch64",
			audit: true,
			provideStdin: "q",
		});
	});
});

describe("Console.read_line", () => {
	test("reads a line from stdin (without the trailing newline)", async () => {
		const input = `
const string line = Console.read_line()
Console.write_line(line)
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64", platform: "macos", audit: true });
		await check_output("console_read_line", result, "typed text\n", {
			arch: "aarch64",
			audit: true,
			provideStdin: "typed text\nsecond line\n",
		});
	});
});

describe("Console.read_password", () => {
	test("reads piped lines, then null at end of input", async () => {
		const input = `
const a = Console.read_password("Password: ")
Console.write_line("[\\{a ?? "null"}]")
const b = Console.read_password("Again: ")
Console.write_line("[\\{b ?? "null"}]")
const c = Console.read_password("More: ")
Console.write_line("[\\{c ?? "null"}]")
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64", platform: "macos", audit: true });
		await check_output(
			"console_read_password",
			result,
			"Password: [hunter2]\nAgain: []\nMore: [null]\n",
			{ arch: "aarch64", audit: true, provideStdin: "hunter2\n\n" },
		);
	});
});

describe("Console.platform", () => {
	test("returns the current target platform", async () => {
		const input = `
Console.write(Console.platform())
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64", platform: "macos", audit: true });
		await check_output("console_platform_macos", result, "macos", opts);
	});

	test("honours a different target platform", async () => {
		const input = `
Console.write(Console.platform())
`;
		const parsed = parse_with_imports(input, { arch: "aarch64", platform: "linux" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64", platform: "linux", audit: true });
		await check_output("console_platform_linux", result, "linux", opts);
	});
});

// Under the test harness stdin and stdout are pipes, not a terminal: no size,
// no raw mode, and no resize. (The pty tests in process.test.ts cover the
// terminal side.)
test("Console size and raw mode off a terminal", async () => {
	const input = `
const s = Console.size()
Console.write("\\{s == null} \\{Console.set_raw(true)} \\{Console.resized()}")
`;
	await build_and_check_output(input, "console_no_terminal", "true false false", false, {
		js: true,
	});
});
