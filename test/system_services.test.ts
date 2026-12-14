// System services: environment, time, and terminal setup.

import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch.ts";

const batch = output_batch("system_services");

describe("env", () => {
	// Env reads and changes this program's environment; a child process started
	// afterwards inherits the change.
	describe("Env", () => {
		test("get, has, set, remove, and a child sees the change", async () => {
			const input = `import System

pub func main = () {
	const home = Env.get("HOME")
	Console.write_line("\\{home != null} \\{Env.get("NOMEN_ENV_TEST") ?? "unset"} \\{Env.has("NOMEN_ENV_TEST")}")
	var _ = Env.set("NOMEN_ENV_TEST", "one")
	var _ = Env.set("NOMEN_ENV_TEST", "two=2")
	Console.write_line("\\{Env.get("NOMEN_ENV_TEST") ?? "unset"} \\{Env.has("NOMEN_ENV_TEST")} \\{Env.set("A=B", "x")}")
	var _ = Env.set("NOMEN_ENV_EMPTY", "")
	Console.write_line("[\\{Env.get("NOMEN_ENV_EMPTY") ?? "unset"}]")
	var _ = Env.remove("NOMEN_ENV_TEST")
	Console.write_line("\\{Env.get("NOMEN_ENV_TEST") ?? "unset"} \\{Env.has("NOMEN_ENV_TEST")}")
	var _ = Env.set("NOMEN_ENV_CHILD", "seen")
	match Process.shell("printf %s \\"$NOMEN_ENV_CHILD\\"") {
		case .ok(out) -> Console.write_line(out.stdout)
		case .fail(e) -> Console.write_line("spawn failed")
	}
}
`;
			await build_and_check_output(
				input,
				"env_api",
				"true unset false\ntwo=2 true false\n[]\nunset false\nseen\n",
				true,
				{ audit: true, js: true },
			);
		});
	});
});

describe("time", () => {
	describe("Time", () => {
		batch.test(
			"Time.now_ms returns a positive value",
			`
const uint64 t = Time.now_ms()
if t > 0 {
	Console.write("ok")
} else {
	Console.write("bad")
}
`,
			"time_now_ms",
			"ok",
		);

		batch.test(
			"Time.now_unix returns a positive value",
			`
const uint64 t = Time.now_unix()
if t > 0 {
	Console.write("ok")
} else {
	Console.write("bad")
}
`,
			"time_now_unix",
			"ok",
		);

		batch.test(
			"Time.sleep_ms advances the clock",
			`
const uint64 before = Time.now_ms()
Time.sleep_ms(60)
const uint64 after = Time.now_ms()
if after > before {
	Console.write("slept")
} else {
	Console.write("nosleep")
}
`,
			"time_sleep",
			"slept",
		);
	});
});

describe("init_tty", () => {
	// `Init.is_tty` mirrors `process.stdout.isTTY`: it is `isatty(1)` at program
	// start. The test harness captures stdout through a pipe, so the compiled
	// binary always observes a NON-terminal stdout (`is_tty == false`) here — a
	// deterministic value to assert against on both backends.
	//
	// These tests define their own `pub func main = (Init init)` entry point, so
	// they use the `raw` parse path (parse_with_imports wraps source in a
	// parameterless `main`, which would shadow the Init-taking entry).

	const HEADER = `import System\n`;

	describe("Init.is_tty", () => {
		test("is_tty is false when stdout is piped (test harness)", async () => {
			const input = `${HEADER}
pub func main = (Init init) {
    if init.is_tty {
        Console.write("tty")
    } else {
        Console.write("pipe")
    }
}
`;
			await build_and_check_output(input, "init_is_tty_piped", "pipe", true);
		});

		test("is_tty reads as a bool and round-trips through a local", async () => {
			const input = `${HEADER}
pub func main = (Init init) {
    var bool terminal = init.is_tty
    if terminal {
        Console.write("yes")
    } else {
        Console.write("no")
    }
}
`;
			await build_and_check_output(input, "init_is_tty_local", "no", true);
		});

		test("argc/args still work alongside is_tty", async () => {
			const input = `${HEADER}
pub func main = (Init init) {
    Console.write("\\{init.argc}")
    if init.is_tty {
        Console.write("tty")
    } else {
        Console.write("pipe")
    }
}
`;
			// The harness runs the binary with no forwarded program args, so argc
			// is 1 (program name only). stdout is piped, so is_tty is false.
			await build_and_check_output(input, "init_args_and_tty", "1pipe", true);
		});
	});
});
