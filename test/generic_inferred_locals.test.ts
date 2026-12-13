import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A mono method clone is never re-checked, and a generic declared below its
// first use is cloned before its body is checked at all: an inferred local
// whose initializer reads another inferred local, or is arithmetic over a
// cast (`const h = (key.hash() as uint32) | 2147483648`), reached the C
// backend with no type — a bare `top = hi;` / `h = ...;` that clang
// rejected as an undeclared identifier. The monomorphizer now infers each
// local's type in source order, nested blocks included.
const BAG = `struct Bag<T: Hashable> {
	var int n = 0
	pub func tag = (self, T key, out bool) {
		const h = (key.hash() as uint32) | 2147483648
		var i = (h as int) & 7
		if i < 0 {
			i = 0
		}
		return h >= 2147483648 && i < 8
	}
	pub func span = (self, int n, int len, out int) {
		var lo = n
		const hi = len
		if lo < 10 {
			var top = hi
			if top > 10 {
				top = 10
			}
			lo = top
		}
		var steps = 0
		while lo < hi {
			const base = (lo >> 8) << 8
			var top = hi
			if top > base + 256 {
				top = base + 256
			}
			lo = top
			steps += 1
		}
		const scaled = lo * 2 + self.n
		return scaled + steps
	}
}
`;

const MAIN = `pub func main = () {
	const b = Bag<int>()
	const s = Bag<string>()
	Console.write("\\{b.tag(5)} \\{s.tag("x")} \\{b.span(3, 700)} \\{s.span(20, 5)}")
}
`;

test("inferred locals in a generic declared below its use build on C", async () => {
	const input = `import System\n\n${MAIN}\n${BAG}`;
	await build_and_check_output(input, "generic_inferred_locals_below", "true true 1403 40", true, {
		audit: true,
	});
	expect(true).toBe(true);
});

test("inferred locals in a generic declared above its use build on C", async () => {
	const input = `import System\n\n${BAG}\n${MAIN}`;
	await build_and_check_output(input, "generic_inferred_locals_above", "true true 1403 40", true, {
		audit: true,
	});
	expect(true).toBe(true);
});
