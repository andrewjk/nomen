import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// System.Process / ChildProcess: run on the C and aarch64 backends, and on the
// JS backend (Node's child_process) wherever its run-on-first-read model gives
// the same answer.

describe("Process.run / output", () => {
	test("exit code, stdout and stderr", async () => {
		const input = `
match Process.shell("echo out; echo err 1>&2; exit 3") {
	case .ok(res) {
		Console.write("code=\\{res.exit_code} ok=\\{res.success()} out=\\{res.stdout.trim()} err=\\{res.stderr.trim()}")
	}
	case .fail(e) -> Console.write("failed")
}
`;
		await build_and_check_output(
			input,
			"process_exit_code",
			"code=3 ok=false out=out err=err",
			false,
			{ js: true },
		);
	});

	test("arguments are passed as-is, without a shell", async () => {
		const input = `
match Process.run("printf", ["[%s]", "a b", "$HOME; echo injected", "'q'"]) {
	case .ok(res) -> Console.write("\\{res.exit_code} \\{res.stdout}")
	case .fail(e) -> Console.write("failed")
}
`;
		await build_and_check_output(
			input,
			"process_argv",
			"0 [a b][$HOME; echo injected]['q']",
			false,
			{ js: true },
		);
	});

	test("a missing command is not_found", async () => {
		const input = `
match Process.run("nomen-no-such-command-xyz", []) {
	case .ok(res) -> Console.write("ran")
	case .fail(e) {
		match e {
			case .not_found -> Console.write("not_found")
			case _ -> Console.write("other")
		}
	}
}
`;
		await build_and_check_output(input, "process_not_found", "not_found", false, { js: true });
	});

	test("stdin piping with output(input)", async () => {
		const input = `
match Process("sort", []).output("pear\\napple\\nfig\\n") {
	case .ok(res) -> Console.write(res.stdout.replace_all("\\n", ","))
	case .fail(e) -> Console.write("failed")
}
`;
		await build_and_check_output(input, "process_stdin_output", "apple,fig,pear,", false, {
			js: true,
		});
	});

	test("working directory", async () => {
		const input = `
var p = Process("/bin/sh", ["-c", "basename \\"$(pwd -P)\\""])
p.cwd = "/"
const a = p.output() !! ProcessOutput()
var q = Process("pwd", [])
q.cwd = "/no/such/dir/xyz"
match q.output() {
	case .ok(res) -> Console.write("ran")
	case .fail(e) {
		match e {
			case .invalid_directory -> Console.write("[\\{a.stdout.trim()}] invalid_directory")
			case _ -> Console.write("other")
		}
	}
}
`;
		await build_and_check_output(input, "process_cwd", "[/] invalid_directory", false, {
			js: true,
		});
	});

	test("environment: set, remove and clear", async () => {
		const input = `
var p = Process("/bin/sh", ["-c", "echo \${NOMEN_A:-unset} \${NOMEN_B:-unset} \${PATH:+haspath}"])
p.set_env("NOMEN_A", "one")
p.set_env("NOMEN_B", "two")
p.remove_env("NOMEN_B")
const a = p.output() !! ProcessOutput()
var q = Process("/bin/sh", ["-c", "echo \${HOME:-nohome} \${NOMEN_C:-unset}"])
q.clear_env()
q.set_env("NOMEN_C", "three")
const b = q.output() !! ProcessOutput()
Console.write("\\{a.stdout.trim()}|\\{b.stdout.trim()}")
`;
		await build_and_check_output(input, "process_env", "one unset haspath|nohome three", false, {
			js: true,
		});
	});

	test("large output on both streams does not deadlock", async () => {
		const input = `
const script = "i=0; while [ $i -lt 3000 ]; do echo 0123456789012345678901234567890123456789; echo e0123456789012345678901234567890123456789 1>&2; i=$((i+1)); done"
match Process.shell(script) {
	case .ok(res) -> Console.write("\\{res.stdout.length} \\{res.stderr.length}")
	case .fail(e) -> Console.write("failed")
}
`;
		await build_and_check_output(input, "process_large_output", "123000 126000", false, {
			js: true,
		});
	});

	test("status shares the terminal and returns the exit code", async () => {
		const input = `
Console.write_line("before")
const code = Process("/bin/sh", ["-c", "echo child; exit 4"]).status() !! -1
Console.write("after \\{code}")
`;
		await build_and_check_output(input, "process_status", "before\nchild\nafter 4", false, {
			js: true,
		});
	});
});

describe("ChildProcess", () => {
	test("spawn, write, read, wait", async () => {
		const input = `
match Process("cat", []).spawn() {
	case .ok(started) {
		var child = mv started
		var _ = child.write("line one\\n")
		match child.read_stdout() {
			case .ok(chunk) -> Console.write("read=\\{chunk.trim()} ")
			case .fail(e) -> Console.write("read failed ")
		}
		var _ = child.write("line two\\n")
		match child.wait_output() {
			case .ok(res) -> Console.write("rest=\\{res.stdout.trim()} code=\\{res.exit_code}")
			case .fail(e) -> Console.write("wait failed")
		}
	}
	case .fail(e) -> Console.write("spawn failed")
}
`;
		await build_and_check_output(input, "process_spawn_pipe", "read=line one rest=line two code=0");
	});

	test("write then wait_output (stdin piping)", async () => {
		const input = `
match Process("wc", ["-l"]).spawn() {
	case .ok(started) {
		var child = mv started
		var _ = child.write("a\\nb\\n")
		var _ = child.write("c\\n")
		match child.wait_output() {
			case .ok(res) -> Console.write("lines=\\{res.stdout.trim()} code=\\{res.exit_code}")
			case .fail(e) -> Console.write("wait failed")
		}
		match child.write("late") {
			case .ok -> Console.write(" wrote")
			case .fail(e) {
				match e {
					case .closed -> Console.write(" closed")
					case _ -> Console.write(" other")
				}
			}
		}
	}
	case .fail(e) -> Console.write("spawn failed")
}
`;
		await build_and_check_output(input, "process_spawn_write", "lines=3 code=0 closed", false, {
			js: true,
		});
	});

	test("kill", async () => {
		const input = `
match Process("sleep", ["30"]).spawn() {
	case .ok(started) {
		var child = mv started
		const before = child.is_running()
		var _ = child.kill()
		const code = child.wait() !! -1
		match child.kill() {
			case .ok -> Console.write("killed again")
			case .fail(e) {
				match e {
					case .not_running -> Console.write("\\{before} \\{code} \\{child.is_running()} not_running")
					case _ -> Console.write("other")
				}
			}
		}
	}
	case .fail(e) -> Console.write("spawn failed")
}
`;
		await build_and_check_output(input, "process_kill", "true 137 false not_running", false, {
			js: true,
		});
	});
});

// aarch64: an `#init` taking an `Array<T>` parameter read `.length` (and the
// elements) as if it were a stack array — `Process("ls", ["-l"])` needs it.
test("constructor with an Array<T> parameter", async () => {
	const input = `
mv struct Cmd {
	mv args = List<string>()
	var n = 0

	func #init = (ref self, Array<string> args, Array<int> sizes) {
		for a of args {
			self.args.push(a.copy())
		}
		self.n = sizes.length
	}
}

const c = Cmd(["a", "bb"], [1, 2, 3])
const d = Cmd([], [])
Console.write("\\{c.args.length} \\{c.args.at_or(1, "?")} \\{c.n} \\{d.args.length} \\{d.n}")
`;
	await build_and_check_output(input, "init_array_param", "2 bb 3 0 0");
});

test("Process(program) with no arguments", async () => {
	const input = `
var p = Process("echo")
p.arg("hi")
const res = p.output() !! ProcessOutput()
Console.write(res.stdout.trim())
`;
	await build_and_check_output(input, "process_no_args", "hi", false, { js: true });
});

describe("Process.spawn_pty", () => {
	// The child sees a terminal: a controlling tty of the requested size, TERM
	// from set_env, and default signal handlers (not this program's ignored
	// SIGPIPE). Its input is what we write; its output is read back raw.
	test("a shell on a pty", async () => {
		const input = `
var p = Process("/bin/sh", ["-c", "tty >/dev/null && echo tty; stty size; echo $TERM; (exec 3</dev/tty) && echo ctty; read line; echo got:$line; exit 7"])
p.set_env("TERM", "xterm-256color")
match p.spawn_pty(100, 30) {
	case .ok(child) {
		var c = mv child
		var _ = c.write("hello\\r")
		var sb = StringBuilder()
		var open = true
		while open {
			match c.read_wait() {
				case .ok(chunk) -> sb.append_string_view(chunk)
				case .fail(e) -> open = false
			}
		}
		const code = c.wait() !! -1
		const text = sb.to_string().replace_all("\\r", "").replace_all("\\n", ",")
		Console.write("\\{text} exit=\\{code} running=\\{c.is_running()}")
	}
	case .fail(e) -> Console.write("spawn failed")
}
`;
		await build_and_check_output(
			input,
			"process_pty_shell",
			"hello,tty,30 100,xterm-256color,ctty,got:hello, exit=7 running=false",
		);
	});

	// resize sends SIGWINCH and the child sees the new size; read polls
	// without waiting.
	test("resize and non-blocking read", async () => {
		const input = `
var p = Process("/bin/sh", ["-c", "trap 'stty size' WINCH; echo ready; read line; read line"])
var c = p.spawn_pty(80, 24) !! return
var sb = StringBuilder()
var polls = 0
while !sb.to_string().contains("ready") {
	const chunk = c.read() !! ""
	if chunk.length == 0 {
		polls += 1
		var _ = Task.sleep_ms(5)
	}
	sb.append_string_view(chunk)
}
c.resize(132, 50)
var sizes = StringBuilder()
while !sizes.to_string().contains("50 132") {
	sizes.append_string_view(c.read_wait() !! "")
}
var _ = c.kill()
const code = c.wait() !! -1
Console.write("polled=\\{polls > 0} resized=true exit=\\{code}")
`;
		await build_and_check_output(input, "process_pty_resize", "polled=true resized=true exit=137");
	});

	// Node has no ptys: the JS backend reports unsupported (and the native
	// ones spawn), so both print the same line.
	test("unsupported under JS", async () => {
		const input = `
const js = Console.platform() == "js"
match Process("/bin/sh", ["-c", "true"]).spawn_pty(80, 24) {
	case .ok(c) {
		if !js {
			Console.write("ok")
		}
	}
	case .fail(e) {
		match e {
			case .unsupported {
				if js {
					Console.write("ok")
				}
			}
			case _ -> Console.write("other")
		}
	}
}
`;
		await build_and_check_output(input, "process_pty_js", "ok", false, { js: true });
	});

	test("a missing program fails to spawn", async () => {
		const input = `
match Process("nomen-no-such-command-xyz").spawn_pty(80, 24) {
	case .ok(c) -> Console.write("spawned")
	case .fail(e) {
		match e {
			case .not_found -> Console.write("not_found")
			case _ -> Console.write("other")
		}
	}
}
`;
		await build_and_check_output(input, "process_pty_not_found", "not_found");
	});
});
