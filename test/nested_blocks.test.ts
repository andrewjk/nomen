import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("nested_blocks");

// Bare nested blocks: `{ ... }` as a statement is a plain lexical scope.
// Deterministic destruction runs at the closing brace — the one-zero-cost
// way to release a mv value before the enclosing function ends (the honest
// form of the `if true { … }` workaround).

describe("bare nested blocks", () => {
	batch.test(
		"declarations die at the closing brace",
		`
var string outer_alive = "still here"
{
	var string inner = "block-local"
	Console.write(inner)
	Console.write("|")
}
Console.write(outer_alive)
`,
		"nested_block_scope",
		"block-local|still here",
	);

	// The heap string is created and consumed inside the block; its
	// scope-exit free must fire at the closing brace, not the function's.
	batch.test(
		"a mv value is released at the block's end (audit-clean)",
		`
var string before = "before"
{
	var string temp = "heap value".to_string()
	Console.write(temp)
	Console.write("|")
}
Console.write(before)
`,
		"nested_block_destroy",
		"heap value|before",
	);

	test("a block-local is invisible after the block (checker)", () => {
		const parsed = parse_with_imports(
			`
{
	var int hidden = 5
	Console.write("\\{hidden}")
}
var int z = hidden
`,
		) as any;
		const result = build(parsed.root, { arch: "c" });
		const errors = [...parsed.errors, ...(result.errors ?? [])];
		expect(errors.some((e: any) => e.message.includes("Unknown value: hidden"))).toBe(true);
	});

	batch.test(
		"a block shadows an outer binding",
		`
var string x = "outer"
{
	var string x = "inner"
	Console.write(x)
	Console.write("|")
}
Console.write(x)
`,
		"nested_block_shadow",
		"inner|outer",
	);

	batch.test(
		"return inside a block returns from the function",
		`
func pick = (int k, out string) {
	{
		if k == 0 {
			return "seven"
		}
	}
	return "nine"
}
Console.write(pick(0))
Console.write("|")
Console.write(pick(1))
`,
		"nested_block_return",
		"seven|nine",
	);

	batch.test(
		"nested blocks nest",
		`
{
	var string a = "a"
	{
		var string b = "b"
		Console.write(b)
		Console.write("|")
	}
	Console.write(a)
}
Console.write("done")
`,
		"nested_block_deep",
		"b|adone",
	);

	batch.test(
		"a destructuring declaration inside a block",
		`
func pair = (out [int, int]) {
	return [7, 8]
}
{
	const [a, b] = pair()
	Console.write("\\{a} \\{b}")
}
Console.write("|done")
`,
		"nested_block_destructure",
		"7 8|done",
	);

	// Each backend takes a different arm; both destructure and print 7.
	batch.test(
		"a destructuring declaration inside a #if arm",
		`
func pair = (out [int, int]) {
	return [3, 4]
}
#if META.arch == "c" {
	const [a, b] = pair()
	Console.write("\\{a + b}")
} else {
	const [a, b] = pair()
	Console.write("\\{b + a}")
}
`,
		"pragma_if_destructure",
		"7",
	);

	// Each block's `m` is destroyed by its own type: the second block's
	// List must not be freed as the first block's string.
	batch.test(
		"sibling blocks reuse a name with a different type (audit-clean)",
		`
{
	const string m = "a".to_string()
	Console.write(m)
}
{
	var List<int> m = List<int>()
	m.push(1)
	Console.write("\\{m.length}")
}
Console.write("|done")
`,
		"nested_block_sibling_retype",
		"a1|done",
	);

	batch.test(
		"an inner block shadows an outer name with a different type",
		`
var string x = "outer".to_string()
{
	var List<int> x = List<int>()
	x.push(5)
	Console.write("\\{x.length}|")
}
Console.write(x)
`,
		"nested_block_shadow_retype",
		"1|outer",
	);
});

// `_ = expr` / `var _ = expr` and a bare owned-result call statement destroy
// the discarded value right after the statement (each is wrapped in its own
// nested block), not at the end of the enclosing scope.
describe("discards destroy at the statement", () => {
	batch.test(
		"discarded owned values are destroyed immediately",
		`
mv struct Res {
	var int id
	func #destroy = (self) {
		Console.write("~\\{self.id} ")
	}
}

func make = (int id, out Res) {
	return Res(id)
}

func early = (bool stop, out int) {
	_ = make(7)
	if stop {
		return 1
	}
	return 0
}

var list = List<Res>()
list.push(Res(1))
list.push(Res(2))
_ = list.remove_at_or_panic(0)
Console.write("a ")
var _ = make(3)
Console.write("b ")
var r = Res(4)
_ = mv r
Console.write("c ")
make(5)
Console.write("d ")
for i of 0..2 {
	_ = make(10 + i)
}
Console.write("e ")
const n = early(true)
Console.write("f\\{n} ")
_ = 5
Console.write("end ")
`,
		"discard_destroys_now",
		"~1 a ~3 b ~4 c ~5 d ~10 ~11 e ~7 f1 end ~2 ",
	);
});
