// System services: environment, time, and terminal setup.

import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch.ts";

const batch = output_batch("system_services");

describe("env", () => {
	// Env reads and changes this program's environment; a child process started
	// afterwards inherits the change.
	describe("Env", () => {
		batch.test(
			"get, has, set, remove, and a child sees the change",
			`import System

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
`,
			"env_api",
			"true unset false\ntwo=2 true false\n[]\nunset false\nseen\n",
			{ raw: true, js: true },
		);
	});
});

describe("host", () => {
	batch.test(
		"Env.erase, terminal checks, and Process.exit",
		`import System

pub func main = () {
	var _ = Env.set("NOMEN_SECRET", "abc")
	Console.write_line("\\{Env.erase("NOMEN_SECRET")} \\{Env.erase("NOMEN_SECRET")} \\{Env.has("NOMEN_SECRET")} \\{Env.erase("A=B")}")
	Console.write_line("\\{Console.output_is_terminal()} \\{(Console.terminal_name() ?? "/dev/none").starts_with("/dev/")}")
	Process.exit(0)
	Console.write_line("not reached")
}
`,
		"host_calls",
		"true false false false\nfalse true\n",
		{ raw: true, js: true },
	);

	batch.test(
		"Signal records Ctrl-C, once per press",
		`import System

pub func main = () {
	Console.write_line("\\{Signal.interrupted()}")
	Signal.catch_interrupt()
	var _ = Process.shell("kill -INT \\{Process.id()}")
	while !Signal.interrupted() {
		Time.sleep_ms(1)
	}
	Console.write_line("caught \\{Signal.interrupted()}")
}
`,
		"signal_interrupt",
		"false\ncaught false\n",
		{ raw: true },
	);

	batch.test(
		"FileLock holds a path once, and File.set_mode changes its mode",
		`import System
import System::Stream

func show = (Result<bool, FileError> r, out string) {
	return match r {
		case .ok(v) -> "\\{v}"
		case .fail(e) -> if e == .not_found -> "not found" else -> "other"
	}
}

pub func main = () {
	const path = "/tmp/nomen_lock_\\{Process.id()}"
	var _ = File.write_all(path, "x")
	Console.write_line("\\{show(File.set_mode(path, 0o600))} \\{show(File.set_mode("/tmp/nomen/gone", 0o600))}")
	const ls = Process.shell("ls -l \\{path}") !! ProcessOutput()
	Console.write_line(ls.stdout.substring(0, 10))
	var a = FileLock()
	var b = FileLock()
	Console.write_line("\\{show(a.try_take(path))} \\{show(b.try_take(path))} \\{a.is_held()} \\{b.is_held()}")
	a.release()
	Console.write_line("\\{show(b.try_take(path))} \\{show(a.try_take("/tmp/nomen/gone"))} \\{show(a.try_take("/tmp"))}")
	var _ = File.delete(path)
}
`,
		"file_lock_mode",
		"true not found\n-rw-------\ntrue false true false\ntrue not found true\n",
		{ raw: true },
	);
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
		batch.test(
			"is_tty is false when stdout is piped (test harness)",
			`${HEADER}
pub func main = (Init init) {
    if init.is_tty {
        Console.write("tty")
    } else {
        Console.write("pipe")
    }
}
`,
			"init_is_tty_piped",
			"pipe",
			{ raw: true },
		);

		batch.test(
			"is_tty reads as a bool and round-trips through a local",
			`${HEADER}
pub func main = (Init init) {
    var bool terminal = init.is_tty
    if terminal {
        Console.write("yes")
    } else {
        Console.write("no")
    }
}
`,
			"init_is_tty_local",
			"no",
			{ raw: true },
		);

		// The harness runs the binary with no forwarded program args, so argc
		// is 1 (program name only). stdout is piped, so is_tty is false.
		batch.test(
			"argc/args still work alongside is_tty",
			`${HEADER}
pub func main = (Init init) {
    Console.write("\\{init.argc}")
    if init.is_tty {
        Console.write("tty")
    } else {
        Console.write("pipe")
    }
}
`,
			"init_args_and_tty",
			"1pipe",
			{ raw: true },
		);
	});
});
