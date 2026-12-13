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

// An inferred `uint32` local with bit 31 set (Map's probe-tag shape) must
// widen with a zero extension: `as uint64`, `as int`, a compare against a
// uint64, and a spill/reload across a call in a loop.
const TAGS = `struct Tags<T> {
	var int n = 0
	pub func wide = (self, T key, uint32 tag, out uint64) {
		const h = tag | 2147483648
		var t = h
		var uint64 total = 0
		var i = 0
		while i < 3 {
			total += self.bump(t as uint64)
			i += 1
		}
		return total - 3 - (t as uint64) * 3 + (h as uint64)
	}
	pub func as_int = (self, T key, uint32 tag, out int) {
		const h = tag | 2147483648
		const back = h as int
		return back
	}
	pub func equal = (self, T key, uint32 tag, out bool) {
		const h = tag | 2147483648
		const t = h
		var uint64 big = 2147483653
		return (t as uint64) == big && t == h
	}
	func bump = (self, uint64 v, out uint64) {
		return v + 1
	}
}
`;

const TAGS_MAIN = `pub func main = () {
	const t = Tags<int>()
	Console.write("\\{t.wide(1, 5)} \\{t.as_int(1, 5)} \\{t.equal(1, 5)}")
}
`;

test("an inferred uint32 local with bit 31 set widens unsigned", async () => {
	const input = `import System\n\n${TAGS_MAIN}\n${TAGS}`;
	await build_and_check_output(
		input,
		"generic_inferred_locals_uint32",
		"2147483653 2147483653 true",
		true,
		{ audit: true },
	);
	expect(true).toBe(true);
});
