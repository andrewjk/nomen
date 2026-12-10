import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";

// `match call() { case .ok(v) { return v } }` returns the payload of a match
// temp. Through a `T ! E` return the Result's `.ok` takes its own copy, so the
// temp must still free the original; through a plain `out` it moves out as-is.
// The audit runtime flags a leak or a double free.
const prelude = `import System

error LoadError {
	case timeout
	case offline
}

error ParseError {
	case syntax
	case corrupt
}

func single = (int n, out string ! LoadError) {
	if n == 0 {
		return .timeout
	}
	return "s".copy() + "x"
}

func composed = (int n, out string ! LoadError, ParseError) {
	if n == 0 {
		return .timeout
	}
	if n < 0 {
		return .syntax
	}
	return "c".copy() + "x"
}
`;

const cases: Record<string, [string, string]> = {
	into_a_result: [
		`func get = (int n, out string ! LoadError) {
	match single(n) {
		case .ok(v) {
			return v
		}
		case .fail(e) {
			return e
		}
	}
}

pub func main = () {
	for n of [1, 0] {
		match get(n) {
			case .ok(v) -> Console.write_line(v)
			case .fail(e) -> Console.write_line("failed")
		}
	}
}`,
		"sx\nfailed\n",
	],
	into_a_composed_result: [
		`func get = (int n, out string ! LoadError, ParseError) {
	match composed(n) {
		case .ok(v) {
			return v
		}
		case .fail(e) {
			match e {
				case .LoadError(x) {
					return x
				}
				case .ParseError(x) {
					return x
				}
			}
		}
	}
}

pub func main = () {
	for n of [1, 0, -1] {
		match get(n) {
			case .ok(v) -> Console.write_line(v)
			case .fail(e) -> Console.write_line("failed")
		}
	}
}`,
		"cx\nfailed\nfailed\n",
	],
	into_a_plain_out: [
		`func get = (int n, out string) {
	match single(n) {
		case .ok(v) {
			return v
		}
		case .fail(e) {
			return "none"
		}
	}
}

pub func main = () {
	Console.write_line(get(1))
	Console.write_line(get(0))
}`,
		"sx\nnone\n",
	],
};

for (const [name, [body, out]] of Object.entries(cases)) {
	for (const arch of ["c", "aarch64"] as const) {
		test(`${name.replaceAll("_", " ")} (${arch})`, async () => {
			await build_and_check_output(
				`${prelude}\n${body}\n`,
				`match_call_payload_return_${name}_${arch}`,
				out,
				true,
				{ arches: [arch] },
			);
		});
	}
}
