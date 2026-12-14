import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("buffer_modify");

// Buffer.modify / HandleBuffer.modify: the encoded load→modify→store
// round-trip. The primitive applies a `func (T, out T)` to a live slot and
// handles ownership itself (displaced value freed, round-trip identity kept)
// — unlike store, which assumes a fresh slot and leaks on overwrite.

test("Buffer.modify int element", async () => {
	const input = `
var Buffer<int> b = Buffer<int>()
b.alloc(2)
b.store(0, 1)
var func (int, out int) add10 = (x, out int) => x + 10
b.modify(0, add10)
Console.write("\\{b.load(0)}")
`;
	await build_and_check_output(input, "buffer_modify_int", "11");
});

test("Buffer.modify string element (fresh + round-trip identity)", async () => {
	const input = `
var Buffer<string> b = Buffer<string>()
b.alloc(2)
b.store(0, "a")
var func (string, out string) bang = (s, out string) => s + "!"
b.modify(0, bang)
Console.write("\\{b.load(0)}")
// round-trip: fn returns the slot's own string — kept, not freed or re-copied
var func (string, out string) keep = (s, out string) => s
b.modify(0, keep)
Console.write("\\{b.load(0)}")
`;
	await build_and_check_output(input, "buffer_modify_string", "a!a!");
});

test("Buffer.modify mv struct element", async () => {
	const input = `
mv struct Named {
	mv string name
	var int hits
}

var Buffer<Named> b = Buffer<Named>()
b.alloc(2)
b.store(0, Named("x", 1))
// Rebuilds the struct: 'name' is deep-copied into the fresh instance (D3:
// strings are mv — a bare field read can't mv through a mv param),
// 'hits' is a plain copy. No leak, no double free.
var func (Named, out Named) touch = func (n, out Named) {
	return Named(n.name.copy(), n.hits + 1)
}
b.modify(0, touch)
b.modify(0, touch)
Console.write("\\{b.load(0).name}:\\{b.load(0).hits}")
`;
	await build_and_check_output(input, "buffer_modify_struct", "x:3");
});

test("Buffer.modify trivial struct element", async () => {
	const input = `
struct Pair {
	var int a
	var int b
}

var Buffer<Pair> b = Buffer<Pair>()
b.alloc(2)
b.store(0, Pair(1, 2))
var func (Pair, out Pair) swap_or_add = func (p, out Pair) {
	return Pair(p.a + 10, p.b)
}
b.modify(0, swap_or_add)
var Pair p = b.load(0)
Console.write("\\{p.a}:\\{p.b}")
`;
	await build_and_check_output(input, "buffer_modify_trivial_struct", "11:2");
});

test("HandleBuffer.modify class element", async () => {
	// HandleBuffer<T> stores pointer elements — the R shape is a Box<T>
	// element (mv struct elements are inline and retire with the class
	// tier).
	const input = `
mv struct Counter {
	var int value
}

func make_bumped = (mv Box<Counter> c, out Box<Counter>) {
	return Box<Counter>(Counter(c.value + 1))
}

struct Buffer_driver {
	func drive = (ref self, mv Box<Counter> seed, out int) {
		var HandleBuffer<Box<Counter>> cb = HandleBuffer<Box<Counter>>()
		cb.alloc_int(2)
		cb.store(0, mv seed)
		cb.modify(0, make_bumped)
		cb.modify(0, make_bumped)
		Console.write("\\{cb.load(0).value}")
		return 0
	}
}

var Buffer_driver d = Buffer_driver()
d.drive(Box<Counter>(Counter(1)))
Console.write_line("")
`;
	await build_and_check_output(input, "classbuffer_modify_class", "3\n");
});

// Regression: a generic struct method taking `func (T, out T)` must
// substitute T through the nested function signature at monomorphization
// (checker + both backends' emission).
test("generic struct method with func (T, out T) param", async () => {
	const input = `
struct Box<T> {
	var T value

	func modify = (ref self, func (T, out T) f) {
		self.value = f(self.value)
	}
}

var Box<int> bi = Box<int>(1)
var func (int, out int) add10 = (x, out int) => x + 10
bi.modify(add10)
bi.modify(add10)
Console.write("\\{bi.value}")
`;
	await build_and_check_output(input, "generic_func_param", "21");
});

// Regression: a fresh constructor result passed straight into the container
// transfers ownership at the store — `store`/`replace` take `mv T`, so
// the hoisted instance temp is consumed and its scope-exit destroy+free is
// suppressed (it used to run alongside the container's per-slot destroy —
// `Counter_destroy` twice on one pointer, SIGABRT).
test("ctor result straight into HandleBuffer.store", async () => {
	const input = `
mv struct Counter {
	var int value
}

struct Buffer_driver {
	func drive = (ref self, out int) {
		var HandleBuffer<Box<Counter>> cb = HandleBuffer<Box<Counter>>()
		cb.alloc_int(2)
		cb.store(0, Box<Counter>(Counter(1)))
		cb.modify(0, make_bumped)
		Console.write("\\{cb.load(0).value}")
		return 0
	}
}

func make_bumped = (mv Box<Counter> c, out Box<Counter>) {
	return Box<Counter>(Counter(c.value + 1))
}

var Buffer_driver d = Buffer_driver()
d.drive()
Console.write_line("")
`;
	await build_and_check_output(input, "classbuffer_store_ctor", "2\n");
});

// A class local loaded from a container aliases the slot (a borrow — the
// container still owns the element): the local must NOT be destroy-tracked,
// and storing it back with `mv` must not double-free.
test("HandleBuffer slot borrow kept alive across mv", async () => {
	const input = `
mv struct Counter {
	var int value
}

struct Buffer_driver {
	func drive = (ref self, mv Box<Counter> seed, out int) {
		var HandleBuffer<Box<Counter>> cb = HandleBuffer<Box<Counter>>()
		cb.alloc_int(2)
		cb.store(0, mv seed)
		var Box<Counter> c = cb.load(0)
		Console.write("\\{c.value}")
		var Box<Counter> taken = cb.move(0)
		Console.write("\\{taken.value}")
		return 0
	}
}

var Buffer_driver d = Buffer_driver()
d.drive(Box<Counter>(Counter(1)))
Console.write_line("")
`;
	await build_and_check_output(input, "classbuffer_load_borrow", "11\n");
});

// Regression (aarch64): the auto-init strdup for a class's always-heap string
// field clobbered every still-live incoming arg register — a ctor like
// `Named("alice", 1)` stored garbage in the fields AFTER the string.
test("ctor scalar args survive a preceding string field (aarch64)", async () => {
	const input = `
mv struct Named {
	mv string name
	var int value
}

var Named n = Named("alice", 1)
Console.write_line("\\{n.value}")
Console.write_line("\\{n.name}")
`;
	await build_and_check_output(input, "ctor_string_then_scalar", "1\nalice\n");
});

// Regression (aarch64): the ctor call site computed its overflow-arg count
// from the PARAM count, not the SLOT count — a fat-string arg consumes two
// slots, so `Big(name, a..g)` dropped every overflow arg after the first.
test("ctor overflow args after a string field (aarch64)", async () => {
	const input = `
mv struct Big {
	mv string name
	var int a
	var int b
	var int c
	var int d
	var int e
	var int f
	var int g
}

var Big r = Big("n", 1, 2, 3, 4, 5, 6, 7)
var string s = r.name + " " + r.a.to_string() + r.b.to_string() + r.c.to_string()
	+ r.d.to_string() + r.e.to_string() + r.f.to_string() + r.g.to_string()
Console.write_line(s)
`;
	await build_and_check_output(input, "ctor_string_overflow_args", "n 1234567\n");
});

describe("buffer_uint32_split", () => {
	/**
	 * Split-build link gap (pre-existing): a user program monomorphizing
	 * `Buffer<uint32>` failed to link. Two halves:
	 *
	 * - The user TU correctly emits `Buffer_uint32_*` itself (the canonical
	 *   system.o never instantiates that generic), but its interpolation of
	 *   `b.load_u32(3)` calls `uint32_to_string` — which existed NOWHERE: core
	 *   defines `uint8`/`uint`/`uint64` (etc.) primitive structs with raw
	 *   `to_string` bodies, but had no `uint32.nm`, so even a single-TU build
	 *   left `bl uint32_to_string` undefined.
	 * - Fixed by adding `core/System/uint32.nm` (Stringable/Hashable/Equatable
	 *   with `%u` snprintf bodies), following the `uint8.nm` template.
	 */

	batch.test(
		"Buffer<uint32> splits, links, and runs (both backends)",
		`
import System

pub func main = () {
	var Buffer<uint32> b = Buffer<uint32>()
	b.alloc_u32(4)
	var i = 0
	while i < 4; i += 1 {
		b.store_u32(i, (i * 7) as uint32)
	}
	Console.write("\\{b.load_u32(3)}\\n")
	Console.write("\\{b.load_u32(0)}\\n")
}
`,
		"buffer_uint32_split",
		"21\n0\n",
		{ raw: true },
	);
});

describe("buffer_word_pairs", () => {
	// PERF_PLAN item 14: Buffer's T_SIZE-aware slot family (load/store/replace/
	// move/shift/load_from) copies 8 < T_SIZE <= 16 elements as one ldp/stp word
	// pair instead of calling memcpy (+ memset for the move/shift zero). The
	// dispatch folds at monomorphization, so a 16-byte element splices as
	// straight-line pair moves — pinned here at the emitted-code level and at the
	// runtime level (both backends).

	function build_aarch64(source: string): string {
		const parsed = parse_with_imports(source, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		return build(parsed.root, { arch: "aarch64", audit: false }).code;
	}

	const PAIR_PROGRAM = `
struct Pair {
	var int v
}
var List<Pair> lst = List<Pair>()
var i = 0
while i < 6; i += 1 {
	lst.push(Pair(i * 2))
}
var j = 0
while j < lst.length; j += 1 {
	var p = Pair(j * 3)
	lst.set_or_panic(j, mv p)
}
var total = 0
j = 0
while j < lst.length; j += 1 {
	total = total + lst.at_or_panic(j).v
}
Console.write("\\{total}\\n")
var last = lst.pop()
Console.write("\\{last.v}\\n")
Console.write("\\{lst.length}\\n")
var lst2 = lst.copy()
Console.write("\\{lst2.at_or_panic(0).v + lst2.at_or_panic(1).v}\\n")
`;

	describe("buffer word pairs (T_SIZE <= 16)", () => {
		test("16-byte elements round-trip through set/at/pop/copy", async () => {
			// fill v = 2i; replace sweep v = 3j → sum = 3*(0+..+5) = 45;
			// pop returns v = 15, length drops to 5; the copy's first two
			// slots sum to 0 + 3 = 3.
			await build_and_check_output(PAIR_PROGRAM, "buffer_word_pairs_roundtrip", "45\n15\n5\n3\n");
		});

		test("the spliced copies are pair moves, not memcpy calls", () => {
			const code = build_aarch64(PAIR_PROGRAM);
			// T_SIZE == 16 folds the stride to a shift...
			expect(code).toContain("lsl x1, x1, #4\n");
			// ...and the spliced slot copies are the pair arms: replace/store
			// loads the value's address (x2) into the slot, load feeds the sret
			// buffer (x8) from the slot, move additionally zeroes the slot —
			// each an adjacent ldp/stp (or ldp/stp/stp) sequence that only the
			// pair arm emits.
			expect(code).toContain("ldp x9, x10, [x2]\nstp x9, x10, [x0]\n");
			expect(code).toContain("ldp x9, x10, [x0]\nstp x9, x10, [x8]\n");
			expect(code).toContain("ldp x9, x10, [x5]\nstp x9, x10, [x8]\nstp xzr, xzr, [x5]\n");
			// The folded replace splice's taken path must not reach memcpy: the
			// only memcpy left in the Pair bodies is the unreachable tail.
			const pair_start = code.indexOf("_buffer_replace_T_pair");
			const pair_end = code.indexOf("_buffer_replace_T_end", pair_start);
			expect(pair_start).toBeGreaterThan(-1);
			expect(pair_end).toBeGreaterThan(pair_start);
			expect(code.slice(pair_start, pair_end)).not.toContain("bl _memcpy");
		});
	});
});
