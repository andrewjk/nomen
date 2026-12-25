import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

const batch = output_batch("logger");

describe("Logger", () => {
	batch.test(
		"levels, named values, quoting and JSON, in a file",
		`import System
import System::IO

pub func main = () {
	var log = Logger()
	log.path = "logger_lines.log"
	var _ = File.delete(log.path)
	log.debug("hidden")
	log.info("listening", ["port", "\\{8080}"])
	log.warning("two\\nlines \\x1b[31m", ["a b", "x y"], ["q", "say \\"hi\\""], ["e", ""])
	const child = log.with(["id", "7f3a"])
	child.error("failed", ["why", "a=b"])
	log.level = LogLevel.debug
	log.debug("shown")
	log.level = LogLevel.off
	log.error("nothing")
	Console.write_line("\\{log.writes(LogLevel.error)} \\{child.writes(LogLevel.info)} \\{child.writes(LogLevel.debug)}")
	const text = File.read_all(log.path) !! ""
	for line of text.split("\\n") {
		// Without the time, which is always as long.
		Console.write_line(line.substring(24, line.length))
	}
	var json = Logger()
	json.path = "logger_json.log"
	json.json = true
	var _ = File.delete(json.path)
	json.with(["id", "1"]).info("j\\"son\\\\", ["ü", "tab\\t"])
	const object = File.read_all(json.path) !! ""
	const start = object.starts_with("{\\"time\\":\\"2")
	Console.write_line("\\{start} " + object.substring(33, object.length))
}
`,
		"logger_lines",
		`false true false
 INFO listening port=8080
 WARNING two\\nlines \\u001b[31m a b="x y" q="say \\"hi\\"" e=""
 ERROR failed id=7f3a why="a=b"
 DEBUG shown

true ","level":"info","message":"j\\"son\\\\","id":"1","ü":"tab\\t"}
`,
		{ raw: true },
	);

	batch.test(
		"lines and Console.write_error go to standard error",
		`import System

foreign func dup2 = (int32 from, int32 to, out int32)

pub func main = () {
	// Send standard error where the test can see it. It isn't buffered, so it comes first.
	Console.write_line("printed")
	var _ = dup2(1, 2)
	Console.write_error("a")
	Console.write_error_line("b")
	Console.write_error("")
	var log = Logger()
	log.level = LogLevel.error
	log.info("hidden")
}
`,
		"logger_standard_error",
		"ab\nprinted\n",
		{ raw: true },
	);

	test("JS writes them to standard error too", () => {
		const input = `import System

pub func main = () {
	Console.write_line("printed")
	Console.write_error("a")
	Console.write_error_line("b")
	var log = Logger()
	log.info("ready", ["port", "80"])
}
`;
		const parsed = parse_program(input, { arch: "js" });
		expect(parsed.errors).toEqual([]);
		const folder = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-logger-"));
		try {
			const file = path.join(folder, "main.mjs");
			fs.writeFileSync(file, build(parsed.root, { arch: "js" }).code);
			const run = spawnSync("node", [file], { encoding: "utf-8" });
			expect(run.stdout).toBe("printed\n");
			expect(run.stderr).toMatch(
				/^ab\n\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z INFO ready port=80\n$/,
			);
		} finally {
			fs.rmSync(folder, { recursive: true, force: true });
		}
	});
});
