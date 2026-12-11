import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Map.get_or_insert: one probe that stores `make()` when the key is absent,
// calling `make` only on a miss. Bound by `ref`, it borrows the stored value
// (the checker rewrites the call to the internal `insert_ptr`), so container
// values, scalars and value structs change in place. On a hit the key is
// dropped — the audit catches a leak there.
test("map get_or_insert", async () => {
	const input = `import System

struct Stat {
	var count = 0
	var total = 0
}

func new_group = (out List<int>) {
	Console.write("+")
	return List<int>()
}

pub func main = () {
	const keys = ["a", "b", "a", "c", "b", "a"]
	var groups = Map<string, List<int>>()
	var i = 0
	while i < keys.length {
		ref g = groups.get_or_insert(keys.at(i).to_string(), new_group)
		g.push(i)
		i += 1
	}
	ref a = groups.get_or_panic("a")
	Console.write_line(" \\{groups.length} \\{a.at_or(0, -1)}\\{a.at_or(1, -1)}\\{a.at_or(2, -1)} \\{groups.get_or_panic("b").length} \\{groups.get_or_panic("c").length}")

	var counts = Map<string, int>()
	i = 0
	while i < keys.length {
		ref n = counts.get_or_insert(keys.at(i).to_string(), () => 0)
		n += 1
		i += 1
	}
	Console.write_line("\\{counts.get_or_panic("a")} \\{counts.get_or_panic("b")} \\{counts.get_or_panic("c")}")

	var stats = Map<int, Stat>()
	i = 0
	while i < 10 {
		ref s = stats.get_or_insert(i % 3, () => Stat())
		s.count += 1
		s.total += i
		i += 1
	}
	Console.write_line("\\{stats.get_or_panic(0).count} \\{stats.get_or_panic(0).total} \\{stats.get_or_panic(2).total}")

	var names = Map<int, string>()
	const one = names.get_or_insert(1, () => "one")
	Console.write_line("\\{one} \\{names.get_or_insert(1, () => "uno")} \\{names.get_or_insert(2, () => "two")} \\{names.length}")

	// Owning keys and capturing lambdas: the key is freed on every hit.
	var owned = Map<string, List<int>>()
	var round = 0
	while round < 3 {
		const key = "k".to_string()
		ref g = owned.get_or_insert(mv key, () => List<int>())
		g.push(round * 10)
		round += 1
	}
	var words = Map<int, string>()
	round = 0
	while round < 3 {
		const tail = round.to_string()
		const got = words.get_or_insert(1, () => "v" + tail)
		Console.write(got)
		round += 1
	}
	ref k = owned.get_or_panic("k")
	Console.write_line(" \\{k.length} \\{k.at_or(0, -1)} \\{k.at_or(2, -1)}")
}
`;
	await build_and_check_output(
		input,
		"map_get_or_insert",
		"+++ 3 025 2 1\n3 2 1\n4 18 15\none one two 2\nv0v0v0 3 0 20\n",
		true,
		{ audit: true, js: true },
	);
});
