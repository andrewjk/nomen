import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Map.add: one probe for the counting shape `m.set(k, m.get_or(k, 0) + 1)`.
// It inserts `amount` for a new key and adds to the stored number otherwise.
// The arithmetic is guarded by `TV_IS_NUMBER`, so a map whose values aren't
// numbers still builds.

test("Map.add counts string keys", async () => {
	const input = `
var counts = Map<string, int>()
counts.add("a", 1)
counts.add("b", 5)
counts.add("a", 1)
counts.add("a", -3)
Console.write("\\{counts.get_or("a", 0)} \\{counts.get_or("b", 0)} \\{counts.length}")
`;
	await build_and_check_output(input, "map_add_string_keys", "-1 5 2");
});

test("Map.add grows through rehash", async () => {
	const input = `
var counts = Map<int, int>()
var i = 0
while i < 1000; i += 1 {
	counts.add(i % 97, i)
}
var total = 0
var k = 0
while k < 97; k += 1 {
	total += counts.get_or(k, 0)
}
Console.write("\\{counts.length} \\{total} \\{counts.get_or(5, 0)}")
`;
	// key 5 collects 5, 102, 199, ..., 975: 11 terms summing to 5390.
	await build_and_check_output(input, "map_add_rehash", "97 499500 5390");
});

// Mostly-new string keys: the miss path inserts at the slot `add` already
// probed, and re-probes only when the table grows under it.
test("Map.add inserts new string keys through growth", async () => {
	const input = `
var counts = Map<string, int>()
var i = 0
while i < 300; i += 1 {
	counts.add("k" + (i % 150).to_string(), 1)
}
var ok = 0
var k = 0
while k < 150; k += 1 {
	if counts.get_or("k" + k.to_string(), 0) == 2 {
		ok += 1
	}
}
Console.write("\\{counts.length} \\{ok}")
`;
	await build_and_check_output(input, "map_add_new_string_keys", "150 150");
});

test("Map.add with float values", async () => {
	const input = `
var sums = Map<string, float>()
sums.add("x", 1.5)
sums.add("x", 2.25)
Console.write("\\{sums.get_or("x", 0.0)}")
`;
	await build_and_check_output(input, "map_add_float", "3.75");
});

test("Map.add leaves non-number maps buildable", async () => {
	const input = `
struct Pt {
	var x = 0
}

var pts = Map<string, Pt>()
pts.set("p", Pt())
var counts = Map<string, int>()
counts.add("p", 2)
Console.write("\\{pts.length} \\{counts.get_or("p", 0)}")
`;
	await build_and_check_output(input, "map_add_mixed", "1 2");
});
