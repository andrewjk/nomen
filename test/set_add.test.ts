import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// `Set.add` probes first and leaves the insert to a second function: values that
// are new, repeated, repeated when the table is just about to grow, and added
// again after a removal, for plain, string and owning values. The build runs under
// audit, so a repeated value that isn't freed (or is freed twice) shows.
const PROGRAM = `
import System

mv struct Tag: Equatable, Hashable {
	mv string name
	var int n
}

func numbers = (int count, int distinct: distinct > 0, out int) {
	var set = Set<int>()
	for i of 0..count {
		set.add(i % distinct)
		set.add(i % distinct)
	}
	var total = 0
	for n of set {
		total += n
	}
	return total * 1000 + set.length
}

pub func main = () {
	Console.write_line("\\{numbers(0, 1)} \\{numbers(6, 6)} \\{numbers(7, 6)} \\{numbers(500, 97)}")
	var names = Set<string>()
	for i of 0..60 {
		names.add("name \\{i % 25}")
	}
	Console.write_line("\\{names.length} \\{names.has("name 24")} \\{names.has("name 25")}")
	var tags = Set<Tag>()
	for i of 0..40 {
		tags.add(Tag("tag \\{i % 13}", i % 13))
	}
	Console.write_line("\\{tags.length} \\{tags.has(Tag("tag 12", 12))} \\{tags.has(Tag("tag 12", 11))}")
	var again = Set<int>()
	for i of 0..6 {
		again.add(i)
	}
	again.remove(3)
	again.add(3)
	again.add(3)
	again.add(6)
	Console.write_line("\\{again.length} \\{again.has(3)} \\{again.has(7)}")
}
`;

test("Set.add with new, repeated and re-added values", async () => {
	await build_and_check_output(
		PROGRAM,
		"set_add",
		`0 15006 15006 4656097
25 true false
13 true false
7 true false
`,
		true,
	);
});
