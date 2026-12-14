import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";

const batch = output_batch("array_with_strings");

// `Array.with` over a string seed copies it into every slot. An empty seed
// shares the never-freed empty buffer instead of allocating per slot; a
// later `set` frees the displaced slot (a no-op for the shared buffer).

async function run(name: string, body: string, expected: string): Promise<void> {
	await build_and_check_output(
		`import System

func run = () {
${body}
}

pub func main = () {
	run()
	Console.write_line("")
}
`,
		name,
		expected,
		true,
		{ js: true, audit: true },
	);
}

test("Array.with copies a non-empty string seed into every slot", async () => {
	await run(
		"array_with_str",
		`	var Array<string> a = Array.with("abc", 4)
	a.set(1, "x")
	for s of a {
		Console.write("[\\{s}]")
	}`,
		"[abc][x][abc][abc]\n",
	);
});

test("Array.with over an empty seed, then set and read", async () => {
	await run(
		"array_with_empty",
		`	var Array<string> a = Array.with("", 5)
	a.set(2, "mid")
	a.set(4, "")
	var total = 0
	for s of a {
		Console.write("[\\{s}]")
		total += s.length
	}
	Console.write(" \\{total}")`,
		"[][][mid][][] 3\n",
	);
});

// No annotation: the element type comes from a concatenated seed, which is
// typed before the argument itself is checked. Unresolved, the call bound
// the bare `Array_with` and the aarch64 link failed.
test("Array.with infers string from a concatenated seed", async () => {
	await run(
		"array_with_concat",
		`	const tail = "c"
	var a = Array.with("ab" + tail, 2)
	var b = Array.with(("x" + "y") + "z", 3)
	var e = Array.with("" + "", 2)
	for s of a {
		Console.write("[\\{s}]")
	}
	for s of b {
		Console.write("[\\{s}]")
	}
	var bytes = 0
	for s of e {
		bytes += s.length
	}
	Console.write(" \\{e.length}:\\{bytes}")`,
		"[abc][abc][xyz][xyz][xyz] 2:0\n",
	);
});

// A string array moved out (`mv a` zeroes the local) skips its scope-exit
// slot walk: the aarch64 walk read slots through the NULL base and crashed.
batch.test(
	"a moved Array.with string array is not freed at scope exit",
	`import System

mv struct Holder {
	var Array<string> items

	func take = (ref self, mv Array<string> other) {
		self.items = mv other
	}
}

func run = () {
	var h = Holder(Array.with("x", 1))
	const a = Array.with("ab", 4)
	h.take(mv a)
	Console.write("\\{h.items.length}")
}

pub func main = () {
	run()
	Console.write_line("")
}
`,
	"array_with_moved",
	"4\n",
	{ raw: true, js: true },
);

// The seed's type comes from the operator's own result type, not a string
// special case: arithmetic and `??` seeds infer the same way.
test("Array.with infers from arithmetic and coalescing seeds", async () => {
	await run(
		"array_with_op_seed",
		`	const n = 20
	const f = 1.25
	const int? maybe = null
	var a = Array.with(n * 2 + 2, 2)
	var b = Array.with((f + 0.25) * 2.0, 2)
	var c = Array.with(maybe ?? 7, 3)
	var total = 0
	for x of a {
		total += x
	}
	for x of c {
		total += x
	}
	Console.write("\\{total} \\{b.length}")
	for x of b {
		Console.write(" \\{x}")
	}`,
		"105 2 3.0 3.0\n",
	);
});
