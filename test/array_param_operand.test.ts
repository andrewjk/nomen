import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A raw array parameter (`int[] xs`, `...int xs`) passed to an `Array<T>`
// parameter — `+`'s `other`, or a free function's — must arrive with its
// array header. The checker heap-copies a stack local, but a raw param has
// no length until a call site stamps one, so the builds wrap it (C: a header
// temp; aarch64: the base just before the element pointer). Before, `xs + xs`
// passed the bare element pointer: C read `xs[1]` as the length and aarch64
// passed the address of `xs`'s own slot.

const SRC = `import System
func doubled = (int[] xs, out int[]) {
	return xs + xs
}

func joined = (int[] xs, int[] ys, out int[]) {
	return xs.add(ys)
}

func twice = (...int xs, out int[]) {
	return xs + xs
}

func total = (Array<int> ys, out int) {
	var t = 0
	for y of ys {
		t += y
	}
	return t
}

func forward = (int[] xs, out int) {
	return total(xs)
}

struct Twice {
	func of = (self, int[] xs, out int[]) {
		return xs + xs
	}
}

pub func main = () {
	var a = [1, 2, 3]
	var b = [4, 5]
	const c = doubled(a)
	const d = joined(a, b)
	const e = twice(7, 8)
	const f = Twice().of(b)
	for x of c {
		Console.write("\\{x} ")
	}
	Console.write("| ")
	for x of d {
		Console.write("\\{x} ")
	}
	Console.write("| ")
	for x of e {
		Console.write("\\{x} ")
	}
	Console.write("| ")
	for x of f {
		Console.write("\\{x} ")
	}
	Console.write("| \\{forward(a)}")
}
`;

describe("a raw array param as an Array<T> argument", () => {
	for (const arch of ["c", "aarch64"] as const) {
		test(`xs + xs, xs.add(ys), and forwarding (${arch})`, async () => {
			await build_and_check_output(
				SRC,
				`array_param_operand_${arch}`,
				"1 2 3 1 2 3 | 1 2 3 4 5 | 7 8 7 8 | 4 5 4 5 | 6",
				true,
				{ arches: [arch], audit: true },
			);
		});
	}
});
