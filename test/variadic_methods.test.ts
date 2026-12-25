import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("variadic_methods");

describe("variadic arguments", () => {
	batch.test(
		"strings built in the arguments are made in order and freed",
		`import System

func say = (ref int turn, string text, mv out string) {
	turn += 1
	return "\\{turn}\\{text}"
}

func pairs = (...[string, string] items) {
	for i of 0..items.length {
		var [mv name, mv value] = items.at(i)
		Console.write("\\{name}=\\{value} ")
	}
}

func texts = (...string items) {
	for item of items {
		Console.write("\\{item} ")
	}
}

pub func main = () {
	var turn = 0
	for _ of 0..2 {
		pairs(["a", say(ref turn, "x")], [say(ref turn, "y"), "b" + "\\{turn}"])
		texts("c", say(ref turn, "z"), "d".to_uppercase())
	}
	const string? none = null
	texts(none ?? "e")
	const one = Map(["k", "v"])
	const counts = Map(["k\\{turn}", 1])
	const sorted = SortedMap([2, "\\{turn}"])
	Console.write_line("\\{one.get_or("k", "?")} \\{counts.get_or("k6", 0)} \\{sorted.get_or(2, "?")}")
}
`,
		"variadic_strings",
		"a=1x 2y=b2 c 3z D a=4x 5y=b5 c 6z D e v 1 6\n",
		{ raw: true, js: true },
	);
});
