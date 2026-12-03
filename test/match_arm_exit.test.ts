import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Leaving a match arm early (return/break/continue) over a call scrutinee:
// the arm's payload in the match-owned temp and the arm's own locals are
// reclaimed on the way out, a binding returned as-is transfers out, and a
// `return` inside a value branch returns from the function (only `let`
// yields a branch value). Run under --audit on every backend.
const pre = `
mv enum Fetch {
	case ok(string body)
	case fail
}
func fetch = (int u, out Fetch) {
	if u == 0 {
		return Fetch.fail
	}
	return Fetch.ok("body\\{u}")
}
`;
test("returning the binding itself transfers the payload", async () => {
	await build_and_check_output(
		pre +
			`
func body = (int u, out string) {
	match fetch(u) {
		case .ok(v) { return v }
		case .fail { return "none" }
	}
	return "?"
}
func shout = (int u, out string) {
	match fetch(u) {
		case .ok(v) { return v + "!" }
		case .fail { return "none" }
	}
	return "?"
}
Console.write_line(body(3))
`,
		"match_arm_exit_d",
		"body3\n",
		false,
		{ audit: true, js: true },
	);
});
test("returning an expression over the binding", async () => {
	await build_and_check_output(
		pre +
			`
func shout = (int u, out string) {
	match fetch(u) {
		case .ok(v) { return v + "!" }
		case .fail { return "none" }
	}
	return "?"
}
Console.write_line(shout(4))
`,
		"match_arm_exit_d2",
		"body4!\n",
		false,
		{ audit: true, js: true },
	);
});
test("break and continue out of an arm in a loop", async () => {
	await build_and_check_output(
		pre +
			`
var n = 0
for i of 0..12 {
	match fetch(i) {
		case .ok(v) {
			if v.length > 5 {
				break
			}
			n += 1
		}
		case .fail { continue }
	}
}
Console.write_line("\\{n}")
`,
		"match_arm_exit_e",
		"9\n",
		false,
		{ audit: true, js: true },
	);
});
test("return inside a value-match block arm returns from the function", async () => {
	await build_and_check_output(
		pre +
			`
func len = (int u, out int) {
	const n = match fetch(u) {
		case .ok(v) -> v.length
		case .fail {
			return -1
		}
	}
	return n * 10
}
Console.write_line("\\{len(3)} \\{len(0)}")
`,
		"match_arm_exit_f",
		"50 -1\n",
		false,
		{ audit: true, js: true },
	);
});
test("return inside a string-join branch", async () => {
	await build_and_check_output(
		pre +
			`
func label = (int n, out string) {
	const s = if n == 0 {
		return "zero"
	} else {
		let "n\\{n}"
	}
	return s + "!"
}
Console.write_line(label(0) + " " + label(4))
`,
		"match_arm_exit_g",
		"zero n4!\n",
		false,
		{ audit: true, js: true },
	);
});
test("a return in an arm over a call scrutinee frees its payload", async () => {
	await build_and_check_output(
		pre +
			`
func size = (int u, out int) {
	match fetch(u) {
		case .ok(v) { return v.length }
		case .fail { return -1 }
	}
	return 0
}
Console.write_line("\\{size(3)} \\{size(0)}")
`,
		"match_arm_exit_a",
		"5 -1\n",
		false,
		{ audit: true, js: true },
	);
});
test("a return frees the arm's own locals", async () => {
	await build_and_check_output(
		pre +
			`
func size = (int u, out int) {
	const r = fetch(u)
	match r {
		case .ok(v) {
			const w = v + "!"
			return w.length
		}
		case .fail { return -1 }
	}
	return 0
}
Console.write_line("\\{size(3)} \\{size(0)}")
`,
		"match_arm_exit_b",
		"6 -1\n",
		false,
		{ audit: true, js: true },
	);
});
test("a payload moved out in a fall-through arm", async () => {
	await build_and_check_output(
		pre +
			`
func take = (int u, out string) {
	var p = fetch(u)
	var res = "none"
	match p {
		case .ok(v) {
			var w = mv v
			res = mv w
		}
		case .fail { res = "failed" }
	}
	return res
}
Console.write_line(take(3) + " " + take(0))
`,
		"match_arm_exit_c",
		"body3 failed\n",
		false,
		{ audit: true, js: true },
	);
});

// A `case .ok(res)` binding of an mv-struct payload borrows the matched
// value: an early return out of the arm (a call or a named scrutinee) frees
// the payload once, through the value (aarch64 also destroyed the binding).
test("returning from an arm frees a struct payload once", async () => {
	const input = `
mv struct Out {
	mv string stdout
	mv string stderr
}

mv error RunError {
	case spawn(string why)
}

func run = (int n, out Out ! RunError) {
	if n > 5 {
		return .spawn("no \\{n}")
	}
	return Out(" hi\\{n} ", "e")
}

func first = (int n, out string) {
	match run(n) {
		case .ok(res) {
			return res.stdout.trim()
		}
		case .fail(_) {
		}
	}
	return "-"
}

func named = (int n, out string) {
	const x = run(n)
	match x {
		case .ok(res) {
			return res.stderr.copy()
		}
		case .fail(e) {
		}
	}
	return "-"
}

func whole = (int n, mv out Out) {
	match run(n) {
		case .ok(res) {
			return res
		}
		case .fail(_) {
		}
	}
	return Out("none", "")
}

const w = whole(3)
Console.write("\\{first(1)} \\{first(9)} \\{named(2)} \\{named(8)} \\{w.stdout.trim()} \\{whole(7).stdout}")
`;
	await build_and_check_output(
		input,
		"match_arm_return_struct_payload",
		"hi1 - e - hi3 none",
		false,
		{
			audit: true,
			js: true,
		},
	);
});

// Returning from an arm of a match on an mv `Result` local inside a loop
// freed the payload twice on aarch64 (audit: stale frees). distilled-nomen
// worked around it by assigning in the arms and returning after the match.
test("match_arm_return_in_loop", async () => {
	const input = `
mv struct Value {
	mv text = ""
	mv items = List<string>()

	func deep_copy = (self, mv out Value) {
		var v = Value()
		v.text = self.text.copy()
		for s of self.items {
			v.items.push(s.copy())
		}
		return v
	}
}

mv struct Info {
	mv tag = ""
}

mv error CallError {
	case failed(Info info)
}

func attempt = (int n, out Value ! CallError) {
	if n < 2 {
		var i = Info()
		i.tag = "retry \\{n}"
		return .failed(mv i)
	}
	var v = Value()
	v.text = "ok \\{n}"
	v.items.push("a".copy())
	return v
}

func call = (out Value ! CallError) {
	var n = 0
	while true {
		var r = attempt(n)
		match r {
			case .ok(v) {
				return v.deep_copy()
			}
			case .fail(err) {
				n += 1
				if n > 5 {
					return mv err
				}
			}
		}
	}
	return Value()
}

match call() {
	case .ok(v) -> Console.write(v.text + " \\{v.items.length}")
	case .fail(_) -> Console.write("failed")
}
`;
	await build_and_check_output(input, "match_arm_return_in_loop", "ok 2 1", false, {
		audit: true,
		js: true,
	});
});
