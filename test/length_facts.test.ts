import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports, { parse_program } from "./parse_with_imports";

const batch = output_batch("length_facts");

// Exact-length facts for List<T> (one-value path ranges on `xs.length`) and the
// contract-discharge extensions built on them. The verifier now models the
// List mutators' length effects — push appends one element, pop /
// remove_at_or_panic remove one (floor 0), set/set_or_panic/reserve are
// neutral, and any other `ref self` mutator kills the exact fact — so an
// unguarded `xs.at(i)` verifies when the pushes/pops prove the index in
// bounds. Locals only (a global's length can change behind the caller's
// back through any opaque callee).
//
// Alongside the effect model, the discharge rules gained: an INCLUSIVE
// lower bound implies a strict one one step up (`>= 2` ⟹ `> 1`), a
// singleton-range variable counts as a constant (`var int idx = 1`), a
// negated guard records the inverted comparison (`if !(x.length <= 0)`),
// a length-snapshot alias carries its guard (`var n = x.length; if n > 0`),
// and an exact-length fact discharges the flipped comparison numerically.
// Pop/remove_at narrow derived facts (decrement literal lower bounds,
// drop symbolic ones) so a stale pre-pop fact can't prove an OOB read.

function errors_of(source: string): string[] {
	const parsed = parse_with_imports(source);
	return parsed.errors.map((e) => e.message);
}

describe("List length facts discharge the at() contract", () => {
	// The FOLLOWUP shapes that motivated the work: push/pop effects are
	// length facts.
	test("push then unguarded at(0)", () => {
		expect(
			errors_of(`
			var List<int> x = List<int>()
			x.push(2)
			var int y = x.at(0)
		`),
		).toEqual([]);
	});

	test("push,push,pop then unguarded at(0)", () => {
		expect(
			errors_of(`
			var List<int> x = List<int>()
			x.push(2)
			x.push(4)
			x.pop()
			var int y = x.at(0)
		`),
		).toEqual([]);
	});

	test("push,push then unguarded at(1)", () => {
		expect(
			errors_of(`
			var List<int> x = List<int>()
			x.push(2)
			x.push(4)
			var int y = x.at(1)
		`),
		).toEqual([]);
	});

	test("push,push then unguarded at(idx) with idx pinned to 1", () => {
		expect(
			errors_of(`
			var List<int> x = List<int>()
			x.push(2)
			x.push(4)
			var int idx = 1
			var int y = x.at(idx)
		`),
		).toEqual([]);
	});

	// mv-enum elements (the shape the FOLLOWUP entry was recorded for).
	test("mv-enum at(0) after push", () => {
		expect(
			errors_of(`
			mv enum Item {
				case missing
				case small(int id)
			}
			var List<Item> l = List<Item>()
			l.push(Item.small(3))
			var it = l.at(0)
		`),
		).toEqual([]);
	});

	// Scalar element borrows reach List parity with Map (the element-borrow
	// rewrite site verifies the same contract).
	test("ref int borrow from List.at after push", () => {
		expect(
			errors_of(`
			var List<int> x = List<int>()
			x.push(7)
			ref int v = x.at(0)
		`),
		).toEqual([]);
	});

	// Inclusive lower bound implies the strict relation one step up.
	test("if length >= 2 guards at(1)", () => {
		expect(
			errors_of(`
			var List<int> x = List<int>()
			x.push(2)
			x.push(4)
			if x.length >= 2 {
				var int y = x.at(1)
			}
		`),
		).toEqual([]);
	});

	// Negated comparison guard records the inverted relation.
	test("if !(x.length <= 0) guards at(0)", () => {
		expect(
			errors_of(`
			var List<int> x = List<int>()
			x.push(2)
			if !(x.length <= 0) {
				var int y = x.at(0)
			}
		`),
		).toEqual([]);
	});

	// A length-snapshot variable carries its guard through the alias.
	test("var n = x.length; if n > 0 guards at(0)", () => {
		expect(
			errors_of(`
			var List<int> x = List<int>()
			x.push(2)
			var int n = x.length
			if n > 0 {
				var int y = x.at(0)
			}
		`),
		).toEqual([]);
	});

	// Guard-derived facts survive a push (growth cannot invalidate a lower
	// bound) and pop NARROWS them (a literal bound decrements).
	test("guard>1, pop, at(0) still verifies", () => {
		expect(
			errors_of(`
			var List<int> x = List<int>()
			x.push(2)
			x.push(4)
			if x.length > 1 {
				x.pop()
				var int y = x.at(0)
			}
		`),
		).toEqual([]);
	});
});

describe("StableList guard facts survive growth and set", () => {
	test("guard>2, push, at(2) still verifies", () => {
		expect(
			errors_of(`
			var xs = StableList<int>()
			xs.push(1)
			xs.push(2)
			xs.push(3)
			if xs.length > 2 {
				xs.push(4)
				var int y = xs.at(2)
			}
		`),
		).toEqual([]);
	});

	test("guard>2, set, at(2) still verifies", () => {
		expect(
			errors_of(`
			var xs = StableList<int>()
			xs.push(1)
			xs.push(2)
			xs.push(3)
			if xs.length > 2 {
				xs.set(0, 9)
				var int y = xs.at(2)
			}
		`),
		).toEqual([]);
	});
});

describe("length facts keep rejecting out-of-bounds shapes", () => {
	test("at(0) on an empty list is provably unsatisfied", () => {
		const errs = errors_of(`
			var List<int> x = List<int>()
			var int y = x.at(0)
		`);
		expect(errs.join(" ")).toContain("not satisfied");
	});

	// Declared effects promise only a floor (`push` is `+= 1`, `pop` is
	// `-= 1`), so after a mutator the length is a lower bound, not exact.
	test("pop to empty then at(0) is rejected", () => {
		const errs = errors_of(`
			var List<int> x = List<int>()
			x.push(2)
			x.pop()
			var int y = x.at(0)
		`);
		expect(errs.join(" ")).toContain("cannot be verified");
	});

	// The stale-fact hole this work closes: before the pop narrowing, the
	// guard's `length > 1` fact survived the pop and admitted an OOB read at
	// runtime (the real length is 1).
	test("guard>1, pop, at(1) is rejected", () => {
		const errs = errors_of(`
			var List<int> x = List<int>()
			x.push(2)
			x.push(4)
			if x.length > 1 {
				x.pop()
				var int y = x.at(1)
			}
		`);
		expect(errs.join(" ")).toContain("cannot be verified");
	});

	// An opaque callee holding the list can mutate it: the exact fact dies.
	test("passing the list to a ref parameter kills its length facts", () => {
		const errs = errors_of(`
			func consume = (ref List<int> xs, out int) {
				return xs.pop()
			}
			var List<int> x = List<int>()
			x.push(2)
			var int dropped = consume(x)
			var int y = x.at(0)
		`);
		expect(errs.join(" ")).toContain("cannot be verified");
	});

	// StableList.truncate declares `out: self.length = n`: truncate(0) sets
	// the length to exactly 0, replacing the guard's fact.
	test("guard>2, StableList truncate, at(2) is rejected", () => {
		const errs = errors_of(`
			var xs = StableList<int>()
			xs.push(1)
			xs.push(2)
			xs.push(3)
			if xs.length > 2 {
				xs.truncate(0)
				var int y = xs.at(2)
			}
		`);
		expect(errs.join(" ")).toContain("not satisfied");
	});

	test("guard>2 on a field path, truncate, at(2) is rejected", () => {
		const errs = errors_of(`
			mv struct Holder {
				mv xs = StableList<int>()
			}
			var h = Holder()
			h.xs.push(1)
			h.xs.push(2)
			h.xs.push(3)
			if h.xs.length > 2 {
				h.xs.truncate(0)
				var int y = h.xs.at(2)
			}
		`);
		expect(errs.length).toBeGreaterThan(0);
	});

	// Globals keep no exact length, but their guard facts still erode. (A
	// whole program, so `g` really is a global: the default harness wraps
	// the snippet in `main`.)
	test("guard>2 on a global, pop, at(2) is rejected", () => {
		const program = (body: string) => `
import System

var List<int> g = List<int>()

func f = () {
	if g.length > 2 {
		${body}
		var int y = g.at(2)
	}
}

pub func main = () {
	f()
}
`;
		const errs = (body: string) => parse_program(program(body)).errors.map((e) => e.message);
		// The guard alone proves the read; the pop takes that away.
		expect(errs("")).toEqual([]);
		expect(errs("g.pop()").join(" ")).toContain("cannot be verified");
	});

	test("weak guard does not admit a bigger literal index", () => {
		const errs = errors_of(`
			var List<int> x = List<int>()
			x.push(2)
			x.push(4)
			if x.length > 1 {
				var int y = x.at(5)
			}
		`);
		expect(errs.length).toBeGreaterThan(0);
	});
});

// Runtime behavior on both backends under the audit runtime: the reads land
// on real elements and the mv-enum match sums correctly.
describe("length-fact shapes run correctly", () => {
	batch.test(
		"unguarded at after push/pop",
		`
import System

pub func main = (Init init) {
	var List<int> x = List<int>()
	x.push(2)
	x.push(4)
	x.pop()
	Console.write("\\{x.at(0)}")
	x.push(9)
	Console.write(" \\{x.at(1)}")
}
`,
		"len_facts_runtime",
		"2 9",
		{ raw: true },
	);

	batch.test(
		"scalar element borrow reads the pushed element",
		`
import System

pub func main = (Init init) {
	var List<int> x = List<int>()
	x.push(7)
	ref int v = x.at(0)
	Console.write("\\{v}")
}
`,
		"len_facts_borrow",
		"7",
		{ raw: true },
	);
});

describe("declared length effects (`out: self.length += k`)", () => {
	test("a user method's declared growth shifts the caller's guard", () => {
		const src = (idx: number) => `
			mv struct Bag {
				mv items = List<int>()
				pub func add_two = (ref self, int a, int b, out: self.items.length += 2) {
					self.items.push(a)
					self.items.push(b)
				}
			}
			var bag = Bag()
			if bag.items.length > 0 {
				bag.add_two(1, 2)
				var y = bag.items.at(${idx})
			}
		`;
		expect(errors_of(src(2))).toEqual([]);
		expect(errors_of(src(3)).join(" ")).toContain("cannot be verified");
	});

	test("an undeclared ref self method kills a field path's guard", () => {
		const errs = errors_of(`
			mv struct Bag {
				mv items = List<int>()
				pub func shake = (ref self) {
					if self.items.length > 0 {
						var discard = self.items.pop()
					}
				}
			}
			var bag = Bag()
			if bag.items.length > 0 {
				bag.shake()
				var y = bag.items.at(0)
			}
		`);
		expect(errs.join(" ")).toContain("cannot be verified");
	});

	test("a ref parameter's declared shrink erodes the caller's guard", () => {
		const src = (idx: number) => `
			func consume = (ref List<int> xs: xs.length > 0, out int: xs.length -= 1) {
				return xs.pop()
			}
			var x = List<int>()
			x.push(1)
			x.push(2)
			x.push(3)
			if x.length > 2 {
				var dropped = consume(ref x)
				var y = x.at(${idx})
			}
		`;
		expect(errors_of(src(1))).toEqual([]);
		expect(errors_of(src(2)).join(" ")).toContain("cannot be verified");
	});

	test("a declared set to a parameter carries its bounds to the length", () => {
		const src = (rel: string) => `
			func shrink = (ref StableList<int> xs, int n: n >= 1 && n <= xs.length, int i: i >= 0 && i ${rel} n) {
				xs.truncate(n)
				var y = xs.at(i)
			}
		`;
		expect(errors_of(src("<"))).toEqual([]);
		expect(errors_of(src("<=")).join(" ")).toContain("not satisfied");
	});

	test("an effect-only out contract cannot carry a condition", () => {
		const errs = errors_of(`
			mv struct Bag {
				mv items = List<int>()
				pub func f = (ref self, out: self.items.length += 1 && self.items.length > 0) {
					self.items.push(1)
				}
			}
		`);
		expect(errs.join(" ")).toContain("can only declare effects");
	});

	test("an effect term may follow a result condition", () => {
		const errs = errors_of(`
			mv struct Bag {
				mv items = List<int>()
				pub func take = (ref self, out int: out >= 0 && self.items.length -= 1) {
					return 0
				}
			}
		`);
		expect(errs).toEqual([]);
	});
});

describe("declared length effects are checked against the body", () => {
	const bag = (body: string) => `
		mv struct Bag {
			mv items = List<int>()
			pub func helper = (ref self) {
			}
			${body}
		}
	`;

	test("every path must meet a declared growth", () => {
		expect(
			errors_of(
				bag(`pub func f = (ref self, int a, out: self.items.length += 1) {
				if a > 0 {
					self.items.push(a)
					self.items.push(a)
					return
				}
				self.items.push(a)
				var x = 0
				while x < a {
					self.items.push(x)
					x += 1
				}
			}`),
			),
		).toEqual([]);
		const errs = errors_of(
			bag(`pub func f = (ref self, int a, out: self.items.length += 2) {
				self.items.push(a)
				if a > 0 {
					self.items.push(a)
				}
			}`),
		);
		expect(errs.join(" ")).toContain("only grows by 1");
	});

	test("a shrinking loop breaks a never-shrinks declaration", () => {
		const errs = errors_of(
			bag(`pub func f = (ref self, out: self.items.length += 0) {
				while self.items.length > 0 {
					var d = self.items.pop()
				}
			}`),
		);
		expect(errs.join(" ")).toContain("may shrink by any amount");
	});

	test("a declared shrink bounds the body's worst path", () => {
		const body = (k: number) => `pub func f = (ref self, out: self.items.length -= ${k}) {
				if self.items.length > 1 {
					var d = self.items.pop()
					var e = self.items.pop()
				}
			}`;
		expect(errors_of(bag(body(2)))).toEqual([]);
		expect(errors_of(bag(body(1))).join(" ")).toContain("may shrink by 2");
	});

	test("an undeclared ref self call makes the change unknown", () => {
		const errs = errors_of(
			bag(`pub func f = (ref self, out: self.items.length += 1) {
				self.items.push(1)
				self.helper()
			}`),
		);
		expect(errs.join(" ")).toContain("may shrink by any amount");
	});

	test("a declared set must end every path with that value", () => {
		expect(
			errors_of(
				bag(`pub func f = (ref self, int n: n >= 0 && n <= self.items.length, out: self.items.length = n) {
				var s = StableList<int>()
				s.truncate(0)
				self.items = List<int>()
			}`),
			).join(" "),
		).toContain("does not end with");
	});

	test("a snapshot local carries its offset into an assignment", () => {
		expect(
			errors_of(`
			mv struct Counter {
				var length = 0
				pub func drop_one = (ref self, out: self.length -= 1) {
					if self.length <= 0 {
						return
					}
					var idx = self.length - 1
					self.length = idx
				}
			}
		`),
		).toEqual([]);
	});

	test("panicking paths need not meet the declaration", () => {
		expect(
			errors_of(
				bag(`pub func f = (ref self, int a, out: self.items.length += 1) {
				if a < 0 {
					panic("negative")
				}
				self.items.push(a)
			}`),
			),
		).toEqual([]);
	});
});

describe("field effects are not tied to the name `length`", () => {
	const shelf = (field: string, body: string) => `
		mv struct Shelf {
			mv items = List<int>()
			var ${field} = 0
			pub func put = (ref self, int v, out: self.${field} += 1) {
				self.items.push(v)
				self.${field} += 1
			}
			pub func clear = (ref self) {
				self.${field} = 0
			}
			pub func get = (self, int i: i >= 0 && i < self.${field}, out int) {
				return i
			}
		}
		${body}
	`;

	for (const field of ["extent", "count", "size"]) {
		test(`a declared effect on '${field}' shifts the caller's guard`, () => {
			expect(
				errors_of(
					shelf(
						field,
						`var s = Shelf()
						if s.${field} > 0 {
							s.put(1)
							var y = s.get(1)
						}`,
					),
				),
			).toEqual([]);
		});

		test(`an undeclared mutator drops a guard on '${field}'`, () => {
			const errs = errors_of(
				shelf(
					field,
					`var s = Shelf()
					if s.${field} > 0 {
						s.clear()
						var y = s.get(0)
					}`,
				),
			);
			expect(errs.join(" ")).toContain("cannot be verified");
		});

		test(`an undeclared mutator drops a guard on a nested '${field}'`, () => {
			const errs = errors_of(
				shelf(
					field,
					`mv struct Box {
						mv s = Shelf()
					}
					var b = Box()
					if b.s.${field} > 0 {
						b.s.clear()
						var y = b.s.get(0)
					}`,
				),
			);
			expect(errs.join(" ")).toContain("cannot be verified");
		});
	}

	// A floor effect never caps growth: an upper-bound guard on the field
	// (`n >= xs.length`) can't survive a push.
	test("a growth kills facts that bound the field from above", () => {
		const errs = errors_of(`
			func take = (int[] a, int i: i >= 0 && i < a.length, out int) {
				return a.at(i)
			}
			var xs = List<int>()
			xs.push(1)
			const a = [1, 2, 3]
			if xs.length < 3 {
				xs.push(2)
				var y = take(a, xs.length)
			}
		`);
		expect(errs.join(" ")).toContain("cannot be verified");
	});
});

describe("const and readonly fields under undeclared calls", () => {
	test("an array's const length survives an undeclared set", () => {
		expect(
			errors_of(`
			var v = Array<int>.with(0, 5)
			v.set(2, 11)
			var y = v.at(4)
		`),
		).toEqual([]);
	});

	const pool = (methods: string, body: string) => `
		mv struct Pool {
			readonly size = 0
			pub func touch = (ref self, int v) {
			}
			pub func get = (self, int i: i >= 0 && i < self.size, out int) {
				return i
			}
			${methods}
		}
		${body}
	`;

	test("an undeclared call leaves a readonly field's facts alone", () => {
		expect(
			errors_of(
				pool(
					"",
					`var p = Pool()
					if p.size > 0 {
						p.touch(1)
						var y = p.get(0)
					}`,
				),
			),
		).toEqual([]);
	});

	test("a method that changes a readonly field must declare it", () => {
		const src = (methods: string, call: string) =>
			pool(
				methods,
				`var p = Pool()
				if p.size > 0 {
					p.${call}
					var y = p.get(0)
				}`,
			);
		const undeclared = `pub func shrink = (ref self) {
					self.size = 0
				}`;
		expect(errors_of(src(undeclared, "shrink()")).join(" ")).toContain(
			"'shrink' changes readonly field 'self.size' without declaring it",
		);
		// Calling a declared writer on self is a change to declare too.
		const shrink = `pub func shrink = (ref self, out: self.size = 0) {
					self.size = 0
				}`;
		expect(
			errors_of(
				src(
					`${shrink}
				pub func reset = (ref self) {
					self.shrink()
				}`,
					"reset()",
				),
			).join(" "),
		).toContain("'reset' changes readonly field 'self.size' without declaring it");
		// A declared effect is used as declared.
		expect(errors_of(src(shrink, "shrink()")).join(" ")).toContain("not satisfied");
		expect(
			errors_of(
				src(
					`pub func add = (ref self, out: self.size += 1) {
					self.size += 1
				}`,
					"add()",
				),
			),
		).toEqual([]);
	});

	// Buffer.grow's shape: the new capacity starts at the old one and only
	// ever rises (a literal for an empty buffer, doubling), so `+= 0` holds.
	test("a local that only rises from a snapshot verifies a never-shrinks effect", () => {
		const grow = (bump: string, constraint = ": size >= 0") =>
			pool(
				`pub func grow = (ref self, int needed, out: self.size += 0) {
					if self.size >= needed {
						return
					}
					var int next = self.size
					if next == 0 {
						next = 8
					}
					while next < needed; next ${bump} {}
					self.size = next
				}`,
				"",
			).replace("size = 0", `int size${constraint} = 0`);
		expect(errors_of(grow("*= 2"))).toEqual([]);
		expect(errors_of(grow("-= 1")).join(" ")).toContain("may shrink by any amount");
		// Doubling a negative size would shrink it.
		expect(errors_of(grow("*= 2", "")).join(" ")).toContain("may shrink by any amount");
	});
});

describe("snapshots of a changed field", () => {
	// `const h = l.head` holds the old value: a call that changes `l.head`
	// cuts the link but leaves h's own facts (lru.nm's `head_id`).
	test("a snapshot keeps its own facts when the field changes", () => {
		expect(
			errors_of(`
			func need = (int i: i >= 0) {
			}
			mv struct L {
				var head = 0
				pub func touch = (ref self) {
					self.head = -5
				}
			}
			var l = L()
			const h = l.head
			if h >= 0 {
				l.touch()
				need(h)
			}
		`),
		).toEqual([]);
	});
});

describe("path facts across branches and loops", () => {
	const bag = (body: string) => `
		mv struct Bag {
			mv items = List<int>()
		}
		func run = (ref Bag b, int c) {
			if b.items.length > 2 {
				${body}
				var y = b.items.at(2)
			}
		}
	`;
	const three_pops = `var d = b.items.pop()
				var e = b.items.pop()
				var f = b.items.pop()`;

	test("a shrink in one if arm reaches the code after", () => {
		expect(errors_of(bag(`if c > 0 {\n${three_pops}\n}`)).join(" ")).toContain(
			"cannot be verified",
		);
	});

	test("a shrink in one switch arm reaches the code after", () => {
		expect(errors_of(bag(`switch {\ncase c > 0 {\n${three_pops}\n}\n}`)).join(" ")).toContain(
			"cannot be verified",
		);
	});

	test("a shrink in a loop body reaches the code after", () => {
		expect(
			errors_of(
				bag(`var i = 0
				while i < c {
					var d = b.items.pop()
					i += 1
				}`),
			).join(" "),
		).toContain("cannot be verified");
	});

	test("arms that keep the fact keep it after the branch", () => {
		expect(errors_of(bag(`if c > 0 {\nb.items.push(1)\n} else {\nb.items.set(0, 1)\n}`))).toEqual(
			[],
		);
	});

	test("a bare local's shrink in an if arm reaches the code after", () => {
		expect(
			errors_of(`
			var xs = List<int>()
			xs.push(1)
			xs.push(2)
			xs.push(3)
			var c = 1
			if c > 0 {
				var d = xs.pop()
				var e = xs.pop()
				var f = xs.pop()
			}
			var y = xs.at(2)
		`).join(" "),
		).toContain("cannot be verified");
	});

	// spectral-norm's shape: a struct handed by `ref` to a function in a
	// loop keeps its readonly field's facts unless the callee's signature
	// declares a change to it.
	test("a ref parameter's readonly field survives a callee that declares no change", () => {
		const src = (work: string) => `
			mv struct Pool {
				readonly size = 0
				pub func touch = (ref self) {
				}
				pub func reset = (ref self, out: self.size = 0) {
					self.size = 0
				}
				pub func get = (self, int i: i >= 0 && i < self.size, out int) {
					return i
				}
			}
			${work}
			func run = (ref Pool p, int c) {
				if p.size > 0 {
					var i = 0
					while i < c; i += 1 {
						work(ref p)
					}
					var y = p.get(0)
				}
			}
		`;
		expect(errors_of(src("func work = (ref Pool p) { p.touch() }"))).toEqual([]);
		expect(
			errors_of(src("func work = (ref Pool p, out: p.size = 0) { p.reset() }")).join(" "),
		).toContain("cannot be verified");
	});
});

describe("exact lengths are path facts", () => {
	const holder = `
		mv struct H {
			var Array<int> xs
		}
	`;

	test("a field initialized from a known-length call keeps its length", () => {
		const src = (i: number) => `${holder}
			func run = () {
				var h = H(Array.with(5, 2))
				var y = h.xs.at(${i})
			}
		`;
		expect(errors_of(src(1))).toEqual([]);
		expect(errors_of(src(2)).join(" ")).toContain("not satisfied");
	});

	test("a field initialized from a variable keeps the variable's length", () => {
		expect(
			errors_of(`${holder}
			func run = () {
				var a = Array.with(5, 2)
				var h = H(mv a)
				var y = h.xs.at(1)
			}
		`),
		).toEqual([]);
	});

	test("an equality guard pins a field path's length", () => {
		expect(
			errors_of(`${holder}
			func run = (H h) {
				if h.xs.length == 3 {
					var y = h.xs.at(2)
				}
			}
		`),
		).toEqual([]);
	});

	test("a nested call's return contract says nothing about the variable", () => {
		// `keep` returns an array of unknown length; `Array.with(5, 2)` is
		// only its argument.
		expect(
			errors_of(`
			func keep = (Array<int> a, out Array<int>) {
				return Array.with(0, 1)
			}
			func run = () {
				var ys = keep(Array.with(5, 2))
				var y = ys.at(1)
			}
		`).join(" "),
		).toContain("cannot be verified");
	});

	test("an exact length becomes a floor after a branch that may grow it", () => {
		const src = (i: number) => `
			func run = (bool c) {
				var xs = List<int>()
				xs.push(1)
				if c {
					xs.push(2)
				}
				var y = xs.at(${i})
			}
		`;
		expect(errors_of(src(0))).toEqual([]);
		expect(errors_of(src(1)).join(" ")).toContain("cannot be verified");
	});
});
