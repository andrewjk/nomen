import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Two functions in one program must not share per-function build state.
// Each of these passed as a one-function program and failed once a sibling
// function used the same local names (found by the shared test programs,
// test/output_batch.ts).
describe("sibling function state", () => {
	test("folded string locals with the same name", async () => {
		const input = `
import System

func first = () {
	var string s = "ab"
	var int n = 4
	var string r = s * n
	Console.write_line(r)
}

func second = () {
	var string s = "a"
	var int n = 3
	var string r = s * n + "!"
	Console.write_line(r)
}

pub func main = () {
	first()
	second()
}
`;
		await build_and_check_output(input, "sibling_folded_strings", "abababab\naaa!\n", true);
	});

	test("tuple locals with heap string fields", async () => {
		const input = `
import System

func make_str = (out string) {
	return "zz"
}

func first = () {
	var a = [make_str(), 1]
	var b = [1, make_str(), true]
	Console.write_line("\\{a._0} \\{b._1}")
}

func second = () {
	var [a, b] = [11, "hello"]
	Console.write_line("\\{a} \\{b}")
}

func third = () {
	var [a, _, c] = [10, "mid", true]
	Console.write_line("\\{a} \\{c}")
}

pub func main = () {
	first()
	second()
	third()
}
`;
		await build_and_check_output(input, "sibling_tuple_fields", "zz zz\n11 hello\n10 true\n", true);
	});

	test("literal string destructured after an annotated tuple", async () => {
		// The first function creates the shared `_Tuple_int_string` struct
		// from an annotation; the second destructures a literal "hello" out
		// of the same tuple shape, which must stay a view (not freed).
		const input = `
import System

func first = () {
	var [int, string] t = [42, "answer"]
	Console.write_line(t._1)
}

func second = () {
	var [a, b] = [11, "hello"]
	Console.write_line("\\{a} \\{b}")
}

pub func main = () {
	first()
	second()
}
`;
		await build_and_check_output(input, "sibling_tuple_view", "answer\n11 hello\n", true);
	});

	test("nested enums with the same name", async () => {
		const input = `
import System

func first = () {
	checked enum Attempt {
		case ok
		case fail(int code)
	}

	func try_it = (int n, out Attempt) {
		if n > 0 {
			return Attempt.ok
		}
		return Attempt.fail(n)
	}

	var _ = try_it(1)
	match try_it(-4) {
		case .ok {
			Console.write_line("ok")
		}
		case .fail(code) {
			Console.write_line("error \\{code}")
		}
	}
}

func second = () {
	checked enum Attempt {
		case ok
		case fail(int code)
	}

	func try_it = (out Attempt) {
		return Attempt.ok
	}

	var _ = try_it()
	Console.write_line("done")
}

pub func main = () {
	first()
	second()
}
`;
		await build_and_check_output(input, "sibling_nested_enums", "error -4\ndone\n", true);
	});

	// Both functions nest an `S` and an `Outer { mv S inner }`, so both `S`s
	// are relabelled. The relabelled `Outer.inner` type wasn't resolved before
	// copy synthesis, so `Outer.copy()` shared `inner` with the original and
	// its strings were freed twice.
	test("sibling nested structs copy their nested struct fields", async () => {
		const input = `
import System

func first = () {
	mv struct S {
		mv string s
	}

	mv struct Outer {
		mv S inner
	}

	const a = Outer(S("a" + "b"))
	const b = a.copy()
	Console.write("\\{b.inner.s} ")
}

func second = () {
	mv struct S {
		mv string s
	}

	mv struct Outer {
		mv S inner
		mv string name
	}

	var t = Outer(S("x" + "y"), "n" + "m")
	const u = t.copy()
	t.inner.s = "z"
	Console.write("\\{u.inner.s}\\{u.name} \\{t.inner.s}")
}

pub func main = () {
	first()
	second()
}
`;
		await build_and_check_output(input, "sibling_nested_struct_copy", "ab xynm z", true);
	});
});
