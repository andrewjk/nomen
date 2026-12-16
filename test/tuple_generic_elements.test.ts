import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("tuple_generic_elements");

// A tuple element (or a struct field) that is a generic enum:
// `[int, Result<string, E>]`, `[int, string ! E]`, `out [A, B] ! E` and a
// `Result<[int, string], string>` parameter all check, and own what they hold.

const shapes = `import System

mv error FetchError {
	case notfound(string why)
}

func word = (string s, out string ! FetchError) {
	return s + "!"
}

func both = (out [int, Result<string, FetchError>]) {
	return [1, word("a")]
}

func both2 = (out [int, string ! FetchError]) {
	return [2, word("b")]
}

func pair = (int n, out [int, string] ! FetchError) {
	return [n, "x" + n.to_string()]
}

func take = (Result<[int, string], string> r, out string) {
	return match r {
		case .ok(v) -> v._1.copy()
		case .fail(e) -> e.copy()
	}
}

pub func main = () {
	const [n, r] = both()
	Console.write_line("\\{n} \\{r !! "fb"}")
	const [n2, r2] = both2()
	Console.write_line("\\{n2} \\{r2 !! "fb"}")
	const p = pair(3) !! [0, "fb"]
	Console.write_line(p._1)
	Console.write_line(take(.ok([4, "x4"])))
	Console.write_line(take(.fail("e5")))
}
`;

const shapes_out = "1 a!\n2 b!\nx3\nx4\ne5\n";

const holder = `import System

mv error FetchError {
	case notfound(string why)
}

func word = (string s, out string ! FetchError) {
	return s + "!"
}

struct Holder {
	var int n
	mv Result<string, FetchError> r
}

func both = (out Holder) {
	return Holder(1, word("a"))
}

pub func main = () {
	const t = both()
	Console.write_line(t.r !! "fb")
	const u = Holder(2, word("b"))
	Console.write_line(u.r !! "fb")
}
`;

describe("generic enum tuple elements", () => {
	batch.test(
		"tuples with Result elements check and own them",
		shapes,
		"tuple_generic_elements",
		shapes_out,
		{
			raw: true,
		},
	);
	batch.test(
		"tuples with Result elements (system allocator)",
		shapes,
		"tuple_generic_elements_plain",
		shapes_out,
		{ raw: true, audit: false },
	);
	batch.test("a struct field holding a Result", holder, "struct_result_field", "a!\nb!\n", {
		raw: true,
	});
});
