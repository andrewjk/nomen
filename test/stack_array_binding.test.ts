import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import { set_copy_fold_enabled } from "../src/build_aarch64/asm_copy_fold.ts";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports.ts";

const batch = output_batch("stack_array_binding");

// Binding a fixed-size array to a new name copies it (SPEC, "Copies, Moves
// and Borrows"): writing through either name leaves the other alone. It used
// to bind the same storage on every backend (and on aarch64 a `const` copy
// read zeros, a struct array failed to build in C, and a `const` array
// parameter could be written through a `var` copy in the callee).

const prelude = `import System

struct P {
	var int k
}

struct H {
	var int[2] xs = [1, 2]
}

func poke = (int[] xs) {
	var b = xs
	if b.length > 1 {
		b.set(1, 50)
	}
}
`;

function run(title: string, name: string, body: string, expected: string, js = true): void {
	batch.test(
		title,
		`${prelude}
pub func main = () {
	${body}
	Console.write_line("")
}
`,
		name,
		expected,
		{ raw: true, js, audit: true },
	);
}

run(
	"a var binding copies the array",
	"stack_array_binding_var",
	`var a = [1, 2, 3]
	var b = a
	b.set(1, 50)
	var int[3] f = a
	f.set(2, 60)
	Console.write("\\{a.at(1)} \\{a.at(2)} \\{b.at(1)} \\{f.at(2)}")`,
	"2 3 50 60\n",
);

run(
	"a const binding keeps the old values",
	"stack_array_binding_const",
	`const a = [1, 2, 3]
	var b = a
	b.set(1, 50)
	var c = [4, 5, 6]
	const d = c
	c.set(1, 70)
	Console.write("\\{a.at(1)} \\{b.at(1)} \\{c.at(1)} \\{d.at(1)}")`,
	"2 50 70 5\n",
);

run(
	"struct elements, a field, and a parameter",
	"stack_array_binding_sources",
	`var a = [P(1), P(2)]
	var b = a
	b.set(0, P(9))
	var h = H()
	var x = h.xs
	x.set(0, 50)
	const n = [1, 2, 3]
	poke(n)
	Console.write("\\{a.at(0).k} \\{b.at(0).k} \\{h.xs.at(0)} \\{x.at(0)} \\{n.at(1)}")`,
	"1 9 1 50 2\n",
);

run(
	"an array built from a range",
	"stack_array_binding_range",
	`var a = 0 .. 3
	var b = a
	b.set(0, 7)
	Console.write("\\{a.at_or(1, 0)} \\{b.at_or(2, 0)} \\{a.at(0)} \\{b.at(0)} \\{a.length}")`,
	"1 2 0 7 3\n",
);

describe("stack_array_args", () => {
	// A borrowed `Array<T>` argument built from a literal or copied from a stack
	// array keeps its buffer in the caller's frame (DeclarationNode.stack_buffer):
	// no malloc, and the scope-exit cleanup frees only owned elements. An `mv`
	// parameter (the callee owns the buffer) and an array over the size cap keep
	// the heap buffer.
	const SOURCE = `
func sum = (Array<int> a, out int) {
	var t = 0
	for v of a {
		t += v
	}
	return t
}

func total_length = (Array<string> a, out int) {
	var t = 0
	for s of a {
		t += s.length
	}
	return t
}

func first = (Array<int> a, out int) {
	return a.at_or(0, -1)
}

func take = (mv Array<int> a, out int) {
	return a.length
}

var t = 0
for i of 0..5 {
	t += sum([i, i * 2, 3])
}
const local = Array<int>(4, 5, 6)
const name = "ab"
const big = 0..200
Console.write_line("\\{t} \\{sum(local)} \\{total_length([name.copy(), name + "c", "d"])} \\{first([9])} \\{sum(big)} \\{take([7, 8])}")
`;

	batch.test(
		"borrowed array arguments run balanced on both backends",
		SOURCE,
		"stack_array_args",
		"45 15 6 9 19900 2\n",
	);

	test("only the borrowed, small temps skip malloc (C)", () => {
		const parsed = parse_with_imports(SOURCE, { arch: "c" });
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "c" }).code;
		// sum([...]) in the loop, sum(local), total_length([...]) and first([9]).
		expect(code.match(/_Alignas\(16\) unsigned char _param_\d+_buf\[/g)?.length).toBe(4);
		// take([7, 8]) hands its buffer to the callee: still malloc'd.
		expect(code).toMatch(/_param_\d+ = malloc\(sizeof\(struct Array_int\) \+ 2L \* sizeof/);
	});

	test("only the borrowed, small temps skip malloc (aarch64)", () => {
		const parsed = parse_with_imports(SOURCE, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		// The shape below is the one before copies are folded.
		set_copy_fold_enabled(false);
		let code: string;
		try {
			code = build(parsed.root, { arch: "aarch64" }).code;
		} finally {
			set_copy_fold_enabled(true);
		}
		const main = code.slice(code.indexOf("\n_main:"));
		// Four frame blocks addressed off x29 (then kept in the temp's slot, or
		// in a register calls preserve), one per borrowed temp.
		const blocks = main.match(
			/add x0, x29, #\d+\n(?:mov x9, x0\n)?(?:str x0, \[x29, #\d+\]|mov x2\d, x0)/g,
		);
		expect(blocks?.length).toBe(4);
	});
});
