import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// aarch64 registers a binding for scope-exit cleanup before it builds the
// initializer, so a `return`, `break` or `continue` inside that initializer
// (an arm of the binding's own match/if/switch) reclaimed the still-empty slot:
// the audit reported stale frees. The exit now skips a binding in flight.
// (Native only: JS skips a `break` in an expression.)
test("an exit from a binding's own initializer leaves the binding alone", async () => {
	const input = `import System

error FetchError {
	case notfound
}

mv struct Page {
	pub mv string body
}

mv enum Shape {
	case named(string name)
	case dot
}

func fetch = (string url, out Page ! FetchError) {
	if url == "" {
		return .notfound
	}
	return Page("content:" + url)
}

func s_str = (string a, out int) {
	const s = if a == "" {
		return -1
	} else {
		let a + "!"
	}
	return s.length
}

func s_enum = (string a, out int) {
	const sh = switch {
		case a == "" {
			return -1
		}
		case _ -> Shape.named(a + "?")
	}
	match sh {
		case .named(nm) -> Console.write(nm)
		case .dot -> Console.write(".")
	}
	return 1
}

func s_loop = (out int) {
	var total = 0
	for i of 0 .. 4 {
		const p = match fetch(if i == 2 -> "" else -> "x") {
			case .ok(pg) -> pg
			case .fail(e) {
				break
			}
		}
		total += p.body.length
	}
	return total
}

func s_cont = (out int) {
	var total = 0
	for i of 0 .. 4 {
		const p = try fetch(if i == 2 -> "" else -> "x") catch {
			case .notfound {
				continue
			}
		}
		total += p.body.length
	}
	return total
}

pub func main = () {
	Console.write("\\{s_str("")} \\{s_str("ab")} ")
	Console.write("\\{s_enum("")} \\{s_enum("q")} ")
	Console.write_line("\\{s_loop()} \\{s_cont()}")
}
`;
	await build_and_check_output(input, "initializer_early_exit", "-1 3 q?-1 1 18 27\n", true);
});
