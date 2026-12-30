import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_program } from "./parse_with_imports";
import test_error from "./test_error";

describe("ref_binding", () => {
	const batch = output_batch("ref_binding");

	const system = get_library(path.resolve("core"));

	function check(source: string) {
		return parse(source, system, undefined, { allow_internal: true }).errors;
	}

	// STRUCT_PLAN_3 Phase A — spelled `ref` bindings. `ref Box<Cell> q = p` is the ONLY
	// way to alias a class instance: `var Box<Cell> q = p` is a compile error. The rules
	// (§A3): mutation through a ref requires a `var` source; a ref is not
	// reassignable; nothing moves through a ref. Positive tests run BOTH backends
	// (the aarch64 alias-classification asymmetry this exposes was fixed — see
	// BUGS.md #3).

	describe("ref binding: runtime", () => {
		batch.test(
			"read a field through a ref alias",
			`
mv struct Cell { var int v }
	var Box<Cell> p = Box<Cell>(Cell(1))
	ref Box<Cell> q = p
	Console.write("\\{q.v}")
`,
			"ref_binding_read",
			"1",
		);

		batch.test(
			"mutate through a ref alias is visible through the owner",
			`
mv struct Cell { var int v }
	var Box<Cell> p = Box<Cell>(Cell(1))
	ref Box<Cell> q = p
	q.v = 5
	Console.write("\\{q.v} \\{p.v}")
`,
			"ref_binding_mutate",
			"5 5",
		);

		batch.test(
			"mutate through a ref alias via a method call",
			`
mv struct Cell {
	var int v
	func bump = (ref self) {
		self.v = self.v + 1
	}
}
	var Box<Cell> p = Box<Cell>(Cell(1))
	ref Box<Cell> q = p
	q.bump()
	q.bump()
	Console.write("\\{p.v}")
`,
			"ref_binding_method_mutate",
			"3",
		);

		batch.test(
			"a ref alias declared in a nested scope mutates the owner",
			`
mv struct Cell { var int v }
	var Box<Cell> p = Box<Cell>(Cell(1))
	if true {
		ref Box<Cell> q = p
		q.v = 7
	}
	Console.write("\\{p.v}")
`,
			"ref_binding_nested_scope",
			"7",
		);

		batch.test(
			"a ref alias declared in a loop body mutates the owner each iteration",
			`
mv struct Cell { var int v }
	var Box<Cell> p = Box<Cell>(Cell(0))
	for i of 0..5 {
		ref Box<Cell> q = p
		q.v = q.v + 1
	}
	Console.write("\\{p.v}")
`,
			"ref_binding_loop",
			"5",
		);

		batch.test(
			"two aliases share one instance",
			`
mv struct Cell { var int v }
	var Box<Cell> p = Box<Cell>(Cell(1))
	ref Box<Cell> q = p
	ref Box<Cell> r = p
	q.v = 4
	r.v = r.v + 1
	Console.write("\\{p.v}")
`,
			"ref_binding_two_aliases",
			"5",
		);

		batch.test(
			"reassigning the OWNER leaves the alias on the old instance",
			`
mv struct Cell { var int v }
	var Box<Cell> p = Box<Cell>(Cell(1))
	ref Box<Cell> q = p
	p = Box<Cell>(Cell(2))
	Console.write("\\{q.v} \\{p.v}")
`,
			"ref_binding_owner_reassign",
			"1 2",
		);

		batch.test(
			"a ref alias may alias a field borrow",
			`
mv struct Cell { var int v }
mv struct Holder {
	mv Box<Cell> c
}
	var Holder h = Holder(mv Box<Cell>(Cell(6)))
	ref Box<Cell> q = h.c
	q.v = q.v + 1
	Console.write("\\{h.c.v}")
`,
			"ref_binding_field_borrow",
			"7",
		);

		batch.test(
			"a root-scope ref alias is readable in main and at the root",
			`
import System
mv struct Cell { var int v }
var Box<Cell> p = Box<Cell>(Cell(1))
ref Box<Cell> q = p
Console.write("\\{q.v} \\{p.v}\\n")
pub func main = () {
	Console.write("\\{q.v}")
}
`,
			"ref_binding_root_scope",
			"1 1\n1",
			// Alone: it reads file-scope globals, which the shared program
			// would make locals of its test function.
			{ raw: true, alone: true },
		);

		batch.test(
			"mv transfer (prefix form) invalidates the source and destroys once",
			`
mv struct Cell {
	var int v
	func #destroy = (ref self) {
		Console.write("D")
	}
}
	var Box<Cell> p = Box<Cell>(Cell(1))
	mv Box<Cell> r = p
	Console.write("\\{r.v}\\n")
`,
			"ref_binding_prefix_move_transfer",
			"1\nD",
		);

		batch.test(
			"mv transfer of a mv value struct (prefix form)",
			`
mv struct H {
	mv List<int> items
}
	var H p = H(List<int>())
	p.items.push(42)
	mv H q = p
	const int v = q.items.pop()
	Console.write("\\{v}")
`,
			"ref_binding_prefix_move_struct",
			"42",
		);

		batch.test(
			"a ref binding is destroyed exactly once with its owner",
			`
mv struct Cell {
	var int v
	func #destroy = (ref self) {
		Console.write("D")
	}
}
	var Box<Cell> p = Box<Cell>(Cell(1))
	ref Box<Cell> q = p
	Console.write("x\\n")
`,
			"ref_binding_single_destroy",
			"x\nD",
		);
	});

	// ERRORS
	describe("ref binding: errors", () => {
		// A user type's `at` is an ordinary call even when the type also has a
		// `slot_ptr` method: only the library containers lower an element read to
		// a slot borrow. It used to be rewritten to the user's `slot_ptr`, whose
		// `int` was then used as the element's address.
		const user_shelf = `
import System
struct Cell {
	var int v = 7
}
struct Shelf {
	var int base = 0
	func at = (self, int i, out Cell) {
		var c = Cell()
		c.v = self.base + i + 7
		return c
	}
	func slot_ptr = (self, int i, out int) {
		return 42
	}
}
`;

		test("a user type's at is not a slot borrow, whatever its methods are named", () => {
			const input = `${user_shelf}
pub func main = () {
	const s = Shelf()
	ref c = s.at(0)
	Console.write_line("\\{c.v}")
}
`;
			expect(check(input).map((e) => e.message)).toEqual([
				"'ref' binds an alias to a heap-resident instance (a Box<T>) — use a plain binding, or 'Box<Cell>' if you need an alias",
			]);
		});

		batch.test(
			"a user type's at reads its own result as a receiver",
			`${user_shelf}
pub func main = () {
	const s = Shelf()
	Console.write_line("\\{s.at(1).v}")
}
`,
			"ref_user_at_receiver",
			"8",
			{ raw: true },
		);

		test("an unspelled class alias is an error", () => {
			const input = `
import System
mv struct Cell { var int v }
var Box<Cell> p = Box<Cell>(Cell(1))
var Box<Cell> q = p
`;
			const expected = [
				test_error(
					input,
					"'p' is aliased — use 'ref' to share it, 'mv' to transfer it, or '.copy()' for a deep copy",
					5,
					19,
				),
			];
			expect(check(input)).toEqual(expected);
		});

		test("mutation through a ref requires a var source (§A3.1)", () => {
			const input = `
import System
mv struct Cell { var int v }
const Box<Cell> p = Box<Cell>(Cell(1))
ref Box<Cell> q = p
q.v = 5
`;
			const expected = [
				test_error(input, "cannot mutate through 'q' — source 'p' is not var", 6, 1),
			];
			expect(check(input)).toEqual(expected);
		});

		test("re-pointing a ref alias adopts the assignment into its own slot", () => {
			// `q = I2` re-points the ALIAS: q stops aliasing p and owns the fresh
			// instance (anchored, freed at scope exit). p keeps instance 1 — the
			// divergence mirrors the owner-reassignment direction, which already
			// leaves the alias on the old instance.
			const input = `
import System
mv struct Cell { var int v }
var Box<Cell> p = Box<Cell>(Cell(1))
ref Box<Cell> q = p
q = Box<Cell>(Cell(3))
`;
			expect(check(input)).toEqual([]);
		});

		test("mv through a ref is rejected (§A3.3, expression form)", () => {
			const input = `
import System
mv struct Cell { var int v }
var Box<Cell> p = Box<Cell>(Cell(1))
ref Box<Cell> q = p
mv Box<Cell> r = mv q
`;
			const expected = [test_error(input, "'q' is a ref — mv the owner instead", 6, 21)];
			expect(check(input)).toEqual(expected);
		});

		test("mv through a ref is rejected (§A3.3, prefix form)", () => {
			const input = `
import System
mv struct Cell { var int v }
var Box<Cell> p = Box<Cell>(Cell(1))
ref Box<Cell> q = p
mv Box<Cell> r = q
`;
			const expected = [test_error(input, "'q' is a ref — mv the owner instead", 6, 18)];
			expect(check(input)).toEqual(expected);
		});

		test("'ref' cannot declare a function-typed binding", () => {
			const input = `
func f = (out int) {
	return 1
}
ref func (out int) g = f
`;
			expect(check(input).map((e) => e.message)).toContainEqual(
				"'ref' cannot declare a function-typed binding",
			);
		});

		test("'ref' requires a reference type (value structs get the Box/plain-binding fix)", () => {
			const input = `
struct P {
	var int v
}
var P origin = P(1)
ref P r = origin
`;
			const expected = [
				test_error(
					input,
					"'ref' binds an alias to a heap-resident instance (a Box<T>) — use a plain binding, or 'Box<P>' if you need an alias",
					6,
					1,
				),
			];
			expect(check(input)).toEqual(expected);
		});

		test("'ref' over a copying element read names '.at(i)'", () => {
			const input = `
import System

mv struct Header {
	mv name = ""
}
var hs = List<Header>()
hs.push(Header())
ref h = hs.at_or_panic(0)
`;
			const expected = [
				test_error(
					input,
					"'ref' can't alias the copy 'at_or_panic' returns — borrow the element with '.at(i)', or use a plain binding",
					9,
					1,
				),
			];
			expect(check(input)).toEqual(expected);
		});

		test("the 'view' slice suggestion is kept for sliceable sources", () => {
			const input = `
import System

var name = "nomen"
ref string r = name
`;
			const expected = [
				test_error(
					input,
					"'ref' binds an alias to a heap-resident instance (a Box<T>); use 'view' for a slice of 'string'",
					5,
					1,
				),
			];
			expect(check(input)).toEqual(expected);
		});

		test("'ref' requires an existing binding (fresh constructor)", () => {
			const input = `
import System
mv struct Cell { var int v }
ref Box<Cell> q = Box<Cell>(Cell(1))
`;
			const expected = [
				test_error(input, "'ref' requires an existing binding to alias, got an owned value", 4, 19),
			];
			expect(check(input)).toEqual(expected);
		});

		test("'ref' requires an existing binding (owned call result)", () => {
			const input = `
import System
mv struct Cell { var int v }
func make = (out Box<Cell>) {
	return Box<Cell>(Cell(1))
}
ref Box<Cell> q = make()
`;
			const expected = [
				test_error(input, "'ref' requires an existing binding to alias, got an owned value", 7, 19),
			];
			expect(check(input)).toEqual(expected);
		});

		test("'ref' never takes ownership (mv initializer)", () => {
			const input = `
import System
mv struct Cell { var int v }
var Box<Cell> p = Box<Cell>(Cell(1))
ref Box<Cell> q = mv p
`;
			expect(check(input).map((e) => e.message)).toContainEqual(
				"'ref' binds an alias — 'mv' cannot transfer through it",
			);
		});
	});

	// Re-pointing a ref alias adopts the assignment into the alias's OWN slot
	// (the checker clears the alias link; the slot becomes an owning var). The
	// previously-aliased instance stays owned by its owner — nothing is
	// displaced — and the adopted instance is anchored and freed exactly once
	// at scope exit. Runtime shapes on BOTH backends with the leak auditor on.
	describe("ref alias adoption (runtime)", () => {
		batch.test(
			"adoption diverges the alias from the owner, no leak",
			`
mv struct Cell { var int v }

var Box<Cell> p = Box<Cell>(Cell(1))
ref Box<Cell> q = p
q = Box<Cell>(Cell(3))
q.v = 30
Console.write("\\{p.v} \\{q.v}")
`,
			"ref_alias_adopt_diverge",
			"1 30",
		);

		batch.test(
			"mutation after adoption needs no var source (own instance)",
			`
mv struct Cell { var int v }

const Box<Cell> p = Box<Cell>(Cell(1))
ref Box<Cell> q = p
q = Box<Cell>(Cell(3))
q.v = 30
Console.write("\\{p.v} \\{q.v}")
`,
			"ref_alias_adopt_after_const",
			"1 30",
		);

		batch.test(
			"adopted instances are reclaimed across loop re-points",
			`
mv struct Cell { var int v }

var Box<Cell> p = Box<Cell>(Cell(1))
ref Box<Cell> q = p
var int i = 0
while i < 3; i += 1 {
	q = Box<Cell>(Cell(10 + i))
	Console.write("\\{q.v}")
}
Console.write("\\{p.v}")
`,
			"ref_alias_adopt_loop",
			"1011121",
		);
	});
});

describe("ref_class_param", () => {
	const batch = output_batch("ref_class_param");

	// A `ref` CLASS param is passed the ADDRESS of the caller's pointer slot (so the
	// callee can reassign it — see reassignment-loop.test.ts). The callee loads the
	// instance into its register, so ordinary field reads/writes through the param
	// must still target the instance, not the slot. These guard against an OOB
	// read/write regression where field access treated the &slot address as the
	// instance pointer.
	describe("ref class param field access", () => {
		batch.test(
			"read a field through a ref class param",
			`
mv struct Box { var int v }
func readv = (ref Box b, out int) {
    return b.v
}
var Box a = Box(5)
var int r = readv(ref a)
Console.write("\\{r}")
`,
			"ref_class_field_read",
			"5",
		);

		batch.test(
			"write a field through a ref class param",
			`
mv struct Box { var int v }
func setv = (ref Box b, int n) {
    b.v = n
}
var Box a = Box(5)
setv(ref a, 9)
Console.write("\\{a.v}")
`,
			"ref_class_field_write",
			"9",
		);

		batch.test(
			"reassign a ref class param then read a field of the new instance",
			`
mv struct Box { var int v }
mv struct Holder { mv Box c }
func replace = (ref Holder h, int n) {
    h = Holder(mv Box(n))
}
var Holder h = Holder(mv Box(0))
replace(ref h, 7)
replace(ref h, 8)
Console.write("\\{h.c.v}\\n")
`,
			"ref_class_reassign_read",
			"8\n",
		);

		batch.test(
			"ref class param with owned field reassigned in a loop",
			`
mv struct Box { var int v }
mv struct Holder { mv Box c }
func replace = (ref Holder h, int n) {
    h = Holder(mv Box(n))
}
var Holder h = Holder(mv Box(0))
var int i = 1
while i <= 4 {
    replace(ref h, i)
    i = i + 1
}
Console.write("\\{h.c.v}\\n")
`,
			"ref_class_field_loop",
			"4\n",
		);
	});

	// A method call on a `ref` class param passes the instance as the callee's
	// `self`. The C backend represents a `ref` class param as a double pointer
	// (`struct T **`), while a method's `self` is a single pointer (`struct T *`),
	// so the call site must dereference once (`(*c).method()` / `Method((*c))`).
	// Without that, mutations inside the method land in the wrong memory and never
	// propagate back (this was the root cause of `nomen test --arch c` reporting
	// 0|0 assertion counts for every test — the Tester methods mutated the wrong
	// slot).
	describe("ref class param method calls", () => {
		batch.test(
			"method call on a ref class param persists mutation",
			`
mv struct Counter {
    var int count = 0
    pub func bump = (ref self) {
        self.count = self.count + 1
    }
}
func run = (ref Counter c) {
    c.bump()
    c.bump()
    c.bump()
}
var Counter counter = Counter()
run(ref counter)
Console.write("\\{counter.count}\\n")
`,
			"ref_class_method_call",
			"3\n",
		);
	});

	// Forwarding a `ref` class param to ANOTHER `ref` param. The aarch64 backend
	// keeps a ref class param's instance in a callee-saved register and the
	// address of the caller's pointer slot in ref_class_slots; the call site must
	// pass that slot address (not the instance) so the callee's entry sequence can
	// dereference it. Passing the instance made the callee dereference the instance
	// pointer itself, corrupting memory (crash). The reassignment/read-after cases
	// also exercise the post-call register reload: after the callee writes a new
	// instance through the slot, the param's register is stale until reloaded.
	describe("ref class param forwarded to another ref param", () => {
		batch.test(
			"field mutation through a forwarded ref class param",
			`
mv struct Box { var int v }
func inner = (ref Box b) {
    b.v = 9
}
func outer = (ref Box b) {
    inner(ref b)
}
var Box a = Box(5)
outer(ref a)
Console.write("\\{a.v}\\n")
`,
			"ref_class_forwarded_mutation",
			"9\n",
		);

		batch.test(
			"reassignment through a forwarded ref class param propagates",
			`
mv struct Box { var int v }
func inner = (ref Box b) {
    b = Box(9)
}
func outer = (ref Box b) {
    inner(ref b)
}
var Box a = Box(5)
outer(ref a)
Console.write("\\{a.v}\\n")
`,
			"ref_class_forwarded_reassign",
			"9\n",
		);

		batch.test(
			"read forwarded ref param after the callee reassigned it",
			`
mv struct Box { var int v }
func inner = (ref Box b) {
    b = Box(42)
}
func outer = (ref Box b) {
    inner(ref b)
    Console.write("\\{b.v}\\n")
}
var Box a = Box(5)
outer(ref a)
Console.write("\\{a.v}\\n")
`,
			"ref_class_forwarded_read_after",
			"42\n42\n",
		);
	});

	// Forwarding a `ref` class param to a METHOD's `ref` param. Methods did not
	// treat `ref` class params like top-level functions: the C backend never
	// populated ref_class_params (so the body used `b->v` against a `struct T **`),
	// and the aarch64 backend had no ref-class-param prologue (so the param's
	// register held the caller slot address while the body read it as the
	// instance). Reassignment never propagated back. Both backends now mirror the
	// top-level function convention (double pointer / ref_class_slots), and the
	// call sites forward the slot address instead of the instance.
	describe("ref class param forwarded to a method ref param", () => {
		batch.test(
			"field mutation through a forwarded ref class param to a method",
			`
mv struct Box { var int v }
mv struct Mutator {
    func bump = (self, ref Box b) {
        b.v = b.v + 1
    }
}
func outer = (ref Box b) {
    var Mutator m = Mutator()
    m.bump(ref b)
}
var Box a = Box(5)
outer(ref a)
Console.write("\\{a.v}\\n")
`,
			"ref_class_method_forward_mutation",
			"6\n",
		);

		batch.test(
			"reassignment through a forwarded ref class param to a method propagates",
			`
mv struct Box { var int v }
mv struct Mutator {
    func replace = (self, ref Box b) {
        b = Box(9)
    }
}
func outer = (ref Box b) {
    var Mutator m = Mutator()
    m.replace(ref b)
}
var Box a = Box(5)
outer(ref a)
Console.write("\\{a.v}\\n")
`,
			"ref_class_method_forward_reassign",
			"9\n",
		);

		batch.test(
			"read forwarded ref param after the method reassigned it",
			`
mv struct Box { var int v }
mv struct Mutator {
    func replace = (self, ref Box b) {
        b = Box(42)
    }
}
func outer = (ref Box b) {
    var Mutator m = Mutator()
    m.replace(ref b)
    Console.write("\\{b.v}\\n")
}
var Box a = Box(5)
outer(ref a)
Console.write("\\{a.v}\\n")
`,
			"ref_class_method_forward_read_after",
			"42\n42\n",
		);
	});

	describe("trait dispatch with a ref arg rooted at a class local (C backend)", () => {
		// A trait-vtable call taking `ref State` must pass the ADDRESS of the
		// caller's slot (`&s` → `State **`). Dropping the address-of handed the
		// callee the instance pointer, which it dereferenced as the slot —
		// garbage read/write (SIGSEGV).
		test("mutation through the dispatched ref param lands in the caller's local", async () => {
			const input = `
mv struct State {
	var int v = 0
}
trait Visitor {
	func visit = (self, ref State s)
}
struct Inc: Visitor {
	func visit = (self, ref State s) {
		s.v += 1
	}
}
var Visitor v = Inc()
var State s = State()
v.visit(ref s)
Console.write("\\{s.v}")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c", audit: true });
			await check_output("trait_ref_class_local_arg", result, "1", { arch: "c", audit: true });
		});
	});

	// The aarch64 dispatch marshal had the same hole: `emit_address_of` on a
	// class local DEREFS the slot (class locals are is_local_ref_var), handing
	// the callee the instance pointer (T*) where its `ref T` ABI wants &slot
	// (T**) — the callee then read/wrote through the vtable word (SIGSEGV). The
	// trait path now mirrors the plain-call marshal: raw slot address, plus an
	// anchor re-sync after the call for callee reassignment.
	describe("trait dispatch with a ref arg rooted at a class local (both backends)", () => {
		const trait_input = `
mv struct State {
	var int v = 0
}
trait Visitor {
	func visit = (self, ref State s)
}
struct Inc: Visitor {
	func visit = (self, ref State s) {
		s.v += 1
	}
}
var Visitor v = Inc()
var State s = State()
v.visit(ref s)
Console.write("\\{s.v}")
`;
		batch.test(
			"mutation through the dispatched ref param lands in the caller's local",
			trait_input,
			"trait_ref_class_local_arg_a64",
			"1",
		);

		batch.test(
			"reassignment through the dispatched ref param propagates",
			`
mv struct State {
	var int v
}
trait Visitor {
	func visit = (self, ref State s)
}
struct New: Visitor {
	func visit = (self, ref State s) {
		s = State(9)
	}
}
var Visitor v = New()
var State s = State(1)
v.visit(ref s)
Console.write("\\{s.v}")
`,
			"trait_ref_class_local_reassign",
			"9",
		);
	});
});

describe("ref_out", () => {
	const batch = output_batch("ref_out");

	/**
	 * `ref out T` (SPEC, "Returned Ownership"): the return slot says who owns the
	 * result, and callers read only the signature. A `ref out` result is a borrow
	 * of the receiver (or a parameter); a plain `out T` is always owned.
	 */

	const SHELF = (methods: string, main = "") => `import System
mv struct Shelf {
	mv titles = List<string>()
${methods}
}

pub func main = () {
${main}
}
`;

	function apply(
		source: string,
		offset_fix: {
			insert_offset?: number;
			insert_text?: string;
			replace_start?: number;
			replace_end?: number;
			replace_text?: string;
		},
	): string {
		if (offset_fix.insert_offset !== undefined) {
			return (
				source.slice(0, offset_fix.insert_offset) +
				offset_fix.insert_text +
				source.slice(offset_fix.insert_offset)
			);
		}
		return (
			source.slice(0, offset_fix.replace_start!) +
			offset_fix.replace_text +
			source.slice(offset_fix.replace_end!)
		);
	}

	function signature_of(source: string, name: string): string | undefined {
		return source
			.split("\n")
			.find((l) => l.includes(`func ${name} =`))
			?.trim();
	}

	describe("ref out body check", () => {
		test("lending an element of self checks cleanly", () => {
			const parsed = parse_program(
				SHELF(`	func first = (self, ref out string) {
		return self.titles.at_or(0, "none")
	}`),
			);
			expect(parsed.errors).toEqual([]);
		});

		test("returning a new value is an error, and the fix drops ref", () => {
			const source = SHELF(`	func joined = (self, ref out string) {
		return self.titles.at_or(0, "") + "!"
	}`);
			const parsed = parse_program(source);
			const diag = parsed.errors.find((e) => e.message.includes("declared 'ref out'"));
			expect(diag?.message).toBe(
				"'joined' is declared 'ref out' but returns a new value here, which nothing would free --> return a borrow of 'self' or a parameter, or declare 'out string' to hand the value over",
			);
			expect(diag?.quick_fix?.title).toBe("Declare `out string`");
			const edited = apply(source, diag!.quick_fix!);
			expect(signature_of(edited, "joined")).toBe("func joined = (self, out string) {");
			expect(parse_program(edited).errors).toEqual([]);
		});
	});

	describe("missing ref out warning", () => {
		test("forwarding a ref out call through plain out warns, and the fix adds ref", () => {
			const source = SHELF(`	func first = (self, out string) {
		return self.titles.at_or(0, "none")
	}`);
			const parsed = parse_program(source);
			expect(parsed.errors).toEqual([]);
			const warning = parsed.warnings.find((w) => w.message.includes("borrowed element as a copy"));
			expect(warning?.message).toBe(
				"'first' returns a borrowed element as a copy --> declare 'ref out string' to lend it instead",
			);
			const edited = apply(source, warning!.quick_fix!);
			expect(signature_of(edited, "first")).toBe("func first = (self, ref out string) {");
			const reparsed = parse_program(edited);
			expect(reparsed.errors).toEqual([]);
			expect(reparsed.warnings.filter((w) => w.message.includes("as a copy"))).toEqual([]);
		});

		test("a plain out that builds a value does not warn", () => {
			const parsed = parse_program(
				SHELF(`	func shout = (self, out string) {
		return self.titles.at_or(0, "") + "!"
	}`),
			);
			expect(parsed.warnings.filter((w) => w.message.includes("as a copy"))).toEqual([]);
		});
	});

	describe("ref out at run time", () => {
		test("a ref out result held past a mutation of its owner is an error", () => {
			const parsed = parse_program(
				SHELF(
					`	func first = (self, ref out string) {
		return self.titles.at_or(0, "none")
	}`,
					`	var s = Shelf()
	s.titles.push("a")
	const f = s.first()
	s.titles.push("b")
	Console.write_line(f)`,
				),
			);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"Borrow 'f' was invalidated by a mutation of its owner of 's'; re-fetch it after the mutation",
			]);
		});

		batch.test(
			"lending and copying both run without leaks or double frees",
			SHELF(
				`	func first = (self, ref out string) {
		return self.titles.at_or(0, "none")
	}

	func label = (self, out string) {
		return self.titles.at_or(0, "none")
	}`,
				`	var s = Shelf()
	s.titles.push("a".copy())
	const f = s.first()
	const l = s.label()
	Console.write_line("\\{f} \\{l} \\{s.first()} \\{s.label()}")`,
			),
			"ref_out_run",
			"a a a a",
			{ raw: true },
		);
	});

	/**
	 * `at_or` lends its fallback, so a temporary fallback (`a + "back"`) must not
	 * outlive the scope it was made in. Each program reads a later allocation
	 * after the scope ends, so a dangling borrow shows as wrong output or an
	 * audit stale free.
	 */
	describe("ref out lending a temporary argument", () => {
		const FILLER = `	const filler = "zzzzzzzz".copy() + "zzzzzzzz"
	Console.write_line("\\{s} \\{filler.length}")`;

		const runs: [string, string, string][] = [
			[
				"an owning variable assigned in an inner block takes a copy",
				`	var xs = List<string>()
	var s = "init".copy()
	const a = "fall".copy()
	if xs.length == 0 {
		s = xs.at_or(5, a + "back")
	}
${FILLER}`,
				"fallback 16",
			],
			[
				"an owning variable assigned in a loop takes a copy each iteration",
				`	var xs = List<string>()
	var s = "init".copy()
	for i of 0..3 {
		s = xs.at_or(5, "v\\{i}")
	}
${FILLER}`,
				"v2 16",
			],
			[
				"a temporary bound in its own scope lives as long as the binding",
				`	var xs = List<string>()
	const a = "fall".copy()
	const s = xs.at_or(5, a + "back")
${FILLER}`,
				"fallback 16",
			],
			[
				"a field store takes a copy",
				`	var xs = List<string>()
	var h = Holder()
	const a = "fall".copy()
	if xs.length == 0 {
		h.name = xs.at_or(5, a + "back")
	}
	const filler = "zzzzzzzz".copy() + "zzzzzzzz"
	Console.write_line("\\{h.name} \\{filler.length}")`,
				"fallback 16",
			],
		];

		runs.forEach(([name, body, expected], i) => {
			batch.test(
				name,
				`import System
mv struct Holder {
	mv name = "n".copy()
}

pub func main = () {
${body}
}
`,
				`ref_out_temp_${i}`,
				expected,
				{ raw: true },
			);
		});

		test("a borrowing variable re-pointed at a temporary from an inner block is an error", () => {
			const parsed = parse_program(`import System
pub func main = () {
	var xs = List<string>()
	xs.push("x0".copy())
	var s = xs.at_or(0, "none")
	const a = "fall".copy()
	if xs.length == 1 {
		s = xs.at_or(5, a + "back")
	}
	Console.write_line(s)
}
`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"'s' would borrow a temporary that is freed at the end of this block --> '.copy()' the value",
			]);
		});

		test("a borrowing variable re-pointed at a temporary receiver's element is an error", () => {
			const parsed = parse_program(`import System
func make_list = (mv out List<string>) {
	var l = List<string>()
	l.push("m0".copy())
	return mv l
}

pub func main = () {
	var xs = List<string>()
	xs.push("x0".copy())
	var s = xs.at_or(0, "none")
	for i of 0..2 {
		s = make_list().at_or(i, "none")
	}
	Console.write_line(s)
}
`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"'s' would borrow a temporary that is freed at the end of this block --> '.copy()' the value",
			]);
		});

		batch.test(
			"an element of a temporary receiver bound in its own scope runs cleanly",
			`import System
func make_list = (mv out List<string>) {
	var l = List<string>()
	l.push("m0".copy())
	return mv l
}

pub func main = () {
	const s = make_list().at_or(0, "none")
	const filler = "zzzzzzzz".copy() + "zzzzzzzz"
	Console.write_line("\\{s} \\{filler.length}")
}
`,
			"ref_out_temp_recv",
			"m0 16",
			{ raw: true },
		);

		batch.test(
			"the borrowing variable's copy runs cleanly",
			`import System
pub func main = () {
	var xs = List<string>()
	xs.push("x0".copy())
	var s = xs.at_or(0, "none").copy()
	const a = "fall".copy()
	if xs.length == 1 {
		s = xs.at_or(5, a + "back").copy()
	}
	const filler = "zzzzzzzz".copy() + "zzzzzzzz"
	Console.write_line("\\{s} \\{filler.length}")
}
`,
			"ref_out_temp_copy",
			"fallback 16",
			{ raw: true },
		);

		test("a ref out body passing a temporary argument through is an error", () => {
			const parsed = parse_program(
				SHELF(`	mv name = "shelf".copy()

	func first = (self, ref out string) {
		return self.titles.at_or(0, self.name + "!")
	}`),
			);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"'first' is declared 'ref out' but may lend a temporary argument here, which is freed when 'first' returns --> pass a field or parameter, or declare 'out string' to hand over a copy",
			]);
		});

		batch.test(
			"a user ref out function lending a temporary in an inner block, into an owning variable",
			`import System
func pick = (string a, string b, ref out string) {
	if a.length > b.length {
		return a
	}
	return b
}

pub func main = () {
	var s = "init".copy()
	const x = "ab".copy()
	if x.length > 0 {
		s = pick(x + "cd", "z")
	}
	const filler = "qqqqqqqq".copy() + "qqqqqqqq"
	Console.write_line("\\{s} \\{filler.length}")
}
`,
			"ref_out_temp_user",
			"abcd 16",
			{ raw: true },
		);
	});
});

describe("ref_param", () => {
	const batch = output_batch("ref_param");

	// Assert the checker (run as part of `parse`) accepts the program.
	function expect_parse_ok(input: string) {
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
	}

	// BUILD
	describe("ref param dereference", () => {
		batch.test(
			"reading ref int param returns correct value",
			`
func read_ref = (ref int x, out int) {
  return x
}

var int num = 42
Console.write("\\{read_ref(ref num)}")
`,
			"ref_param_read",
			"42",
		);

		batch.test(
			"ref int param used in comparison",
			`
func count_up = (ref int limit, out int) {
  var int count = 0
  var int i = 0
  while i < limit {
    count = count + 1
    i = i + 1
  }
  return count
}

var int n = 5
Console.write("\\{count_up(ref n)}")
`,
			"ref_param_comparison",
			"5",
		);

		batch.test(
			"ref int param used in arithmetic",
			`
func add_one = (ref int x, out int) {
  return x + 1
}

var int num = 10
Console.write("\\{add_one(ref num)}")
`,
			"ref_param_arithmetic",
			"11",
		);

		batch.test(
			"writing to ref int param modifies caller variable",
			`
func set_val = (ref int x) {
  x = 99
}

var int num = 1
set_val(ref num)
Console.write("\\{num}")
`,
			"ref_param_write",
			"99",
		);

		batch.test(
			"multiple ref params read correctly",
			`
func swap_check = (ref int a, ref int b, out int) {
  var int tmp = a
  a = b
  return tmp + b
}

var int x = 3
var int y = 7
Console.write("\\{swap_check(ref x, ref y)}")
`,
			"ref_param_multiple",
			"10",
		);

		// Compound / read-modify-write writes through a ref param. `n = n + 1`
		// reads `n` (re-deriving the caller's pointer from the slot) and writes the
		// sum back; the write path must not rely on a pointer parked across the RHS
		// build (it gets clobbered), and `+=` must combine the old value with the
		// RHS rather than just storing the RHS.
		batch.test(
			"read-modify-write to ref int param persists",
			`
func bump = (ref int x) {
  x = x + 1
}

var int num = 41
bump(ref num)
Console.write("\\{num}")
`,
			"ref_param_rmw_int",
			"42",
		);

		batch.test(
			"+= on ref int param persists",
			`
func incr = (ref int x) {
  x += 5
}

var int num = 10
incr(ref num)
Console.write("\\{num}")
`,
			"ref_param_compound_int",
			"15",
		);

		batch.test(
			"read-modify-write to ref int in a loop persists",
			`
func count = (ref int acc) {
  var int i = 0
  while i < 5 {
    acc = acc + 1
    i = i + 1
  }
}

var int total = 0
count(ref total)
Console.write("\\{total}")
`,
			"ref_param_rmw_loop",
			"5",
		);
	});

	describe("ref bool as condition", () => {
		test("checker accepts ref bool directly in an if condition", () => {
			const input = `
func put = (ref bool flag, out int) {
  if flag {
    return 1
  }
  return 0
}
`;
			expect_parse_ok(input);
		});

		batch.test(
			"ref bool directly in an if condition (C runtime)",
			`
func put = (ref bool flag, out int) {
  if flag {
    return 1
  }
  return 0
}

var bool on = true
Console.write("\\{put(ref on)}")
`,
			"ref_bool_if",
			"1",
		);

		test("checker accepts ref bool directly in a while condition", () => {
			const input = `
func countdown = (ref bool keep_going, out int) {
  var int n = 0
  while keep_going {
    n = n + 1
    if n >= 3 {
      keep_going = false
    }
  }
  return n
}
`;
			expect_parse_ok(input);
		});

		batch.test(
			"ref bool in a while condition (C runtime)",
			`
func countdown = (ref bool keep_going, out int) {
  var int n = 0
  while keep_going {
    n = n + 1
    if n >= 3 {
      keep_going = false
    }
  }
  return n
}

var bool go = true
Console.write("\\{countdown(ref go)}")
`,
			"ref_bool_while",
			"3",
		);

		batch.test(
			"ref bool flipped by callee is observed by caller (C runtime)",
			`
func clear = (ref bool flag) {
  flag = false
}

var bool on = true
clear(ref on)
var int result = 0
if on {
  result = 1
}
Console.write("\\{result}")
`,
			"ref_bool_flip",
			"0",
		);

		test("checker accepts ref bool in a switch case condition", () => {
			const input = `
func classify = (ref bool flag, out int) {
  var int result = 0
  switch {
    case flag {
      result = 1
    }
  	case _ {
      result = 0
    }
  }
  return result
}
`;
			expect_parse_ok(input);
		});

		test("checker rejects a non-bool ref type as a condition", () => {
			const input = `
func bad = (ref int n, out int) {
  if n {
    return 1
  }
  return 0
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.some((e) => e.message.includes("must be a bool"))).toBe(true);
		});
	});

	describe("ref small-type params (bool/uint8 deref width)", () => {
		batch.test(
			"ref uint8 zero-extends on read",
			`
func get = (ref uint8 n, out int) {
  return n
}

var uint8 v = 250
Console.write("\\{get(ref v)}")
`,
			"ref_uint8_read",
			"250",
		);

		batch.test(
			"ref int8 sign-extends on read",
			`
func get_neg = (ref int8 n, out int) {
  return n
}

var int8 v = -5
Console.write("\\{get_neg(ref v)}")
`,
			"ref_int8_signext",
			"-5",
		);

		// Small-type writes through a ref param must store with the pointee's width
		// (`strb` for bool/uint8), not an 8-byte `str` that clobbers adjacent
		// memory. Writing `true` (1) with `str x0` would splat zeros/ones across
		// neighbouring stack slots.
		batch.test(
			"ref bool set true persists without corrupting neighbours",
			`
func turn_on = (ref bool flag) {
  flag = true
}

var bool on = false
turn_on(ref on)
var int result = 0
if on {
  result = 1
}
Console.write("\\{result}")
`,
			"ref_bool_write_true",
			"1",
		);

		batch.test(
			"ref uint8 read-modify-write persists",
			`
func grow = (ref uint8 n) {
  n = n + 5
}

var uint8 v = 3
grow(ref v)
Console.write("\\{v}")
`,
			"ref_uint8_rmw",
			"8",
		);

		batch.test(
			"+= on ref uint8 param persists",
			`
func add = (ref uint8 n) {
  n += 5
}

var uint8 v = 3
add(ref v)
Console.write("\\{v}")
`,
			"ref_uint8_compound",
			"8",
		);

		batch.test(
			"ref int16 write persists with correct width",
			`
func set = (ref int16 n) {
  n = 32000
}

func fetch = (ref int16 n, out int) {
  return n
}

var int16 v = 0
set(ref v)
Console.write("\\{fetch(ref v)}")
`,
			"ref_int16_write",
			"32000",
		);
	});

	describe("ref arg lvalue requirement", () => {
		// A `ref` argument must be a mutable lvalue — caller storage the callee
		// can borrow. Literals and computed expressions have no storage: both
		// backends used to materialize an address for them anyway (aarch64
		// emitted `adr x0, 5` — caught by the asm validator; C emitted
		// `&(a * 2L)` / `&5L`, an rvalue address clang rejects).
		test("literal ref arg is a compile error", () => {
			const parsed = parse_with_imports(`
func incr = (ref int v) {
	v = v + 1
}
incr(ref 5)
`);
			expect(
				parsed.errors.some((e) =>
					e.message.includes("Cannot pass a literal value to ref parameter 'v'"),
				),
			).toBe(true);
		});

		test("computed ref arg is a compile error", () => {
			const parsed = parse_with_imports(`
func incr = (ref int v) {
	v = v + 1
}
var a = 5
var b = 3
incr(ref a * b)
`);
			expect(
				parsed.errors.some((e) =>
					e.message.includes("Cannot pass a computed value to ref parameter 'v'"),
				),
			).toBe(true);
		});

		batch.test(
			"field-access ref arg still works",
			`
struct P {
	var int f
}

func incr = (ref int v) {
	v = v + 1
}

var P p = P(7)
incr(ref p.f)
Console.write("\\{p.f}")
`,
			"ref_field_lvalue",
			"8",
		);
	});

	describe("local_ref_var", () => {
		batch.test(
			"local ref var -- field access and assignment",
			`
import System

struct Character {
    var int gold
    var int health = 100
    var int experience = 0
}

func setGold = (ref Character c, int val) {
    c.gold = val
}

func levelUp = (ref Character c, int xp) {
    c.experience = c.experience + xp
}

pub func main = () {
    var Character glorp = Character(30)

    var Character glorp_access1 = glorp
    glorp_access1.gold = 111
    Console.write("1:\\{glorp.gold == glorp_access1.gold}!. ")

    var ref Character glorp_access2 = glorp
    glorp_access2.gold = 222
    Console.write("2:\\{glorp.gold == glorp_access2.gold}!. ")

    var ref Character glorp_access3 = glorp
    glorp_access3.gold = 333
    Console.write("3:\\{glorp.gold == glorp_access3.gold}!. ")

    Console.write("XP before:\\{glorp.experience}, ")
    levelUp(ref glorp, 200)
    Console.write("after:\\{glorp.experience}.\\n")
}
`,
			"local_ref1",
			"1:false!. 2:true!. 3:true!. XP before:0, after:200.\n",
			{ raw: true },
		);

		batch.test(
			"local ref var -- reassignment updates pointer",
			`
import System

struct Elephant {
    var char letter
    var bool visited = false
}

pub func main = () {
    var Elephant elephantA = Elephant('A')
    var Elephant elephantB = Elephant('B')

    var ref Elephant current = elephantA
    Console.write("\\{current.letter} ")
    current.visited = true

    current = elephantB
    Console.write("\\{current.letter} ")
    current.visited = true

    Console.write("A:\\{elephantA.visited} B:\\{elephantB.visited}\\n")
}
`,
			"local_ref2",
			"A B A:true B:true\n",
			{ raw: true },
		);

		batch.test(
			"local ref var -- passed to function",
			`
import System

struct Point {
    var int x = 0
    var int y = 0
}

func bump = (ref Point p) {
    p.x = p.x + 1
    p.y = p.y + 1
}

pub func main = () {
    var Point a = Point()
    var Point b = Point()
    a.x = 5
    b.x = 10
    var ref Point current = a
    bump(ref current)
    Console.write("a:\\{a.x},\\{a.y} ")

    current = b
    bump(ref current)
    Console.write("b:\\{b.x},\\{b.y}\\n")
}
`,
			"local_ref3",
			"a:6,1 b:11,1\n",
			{ raw: true },
		);
	});

	describe("ref_arg_eval", () => {
		const system = get_library(path.resolve(import.meta.dirname, "../core"));
		const opts = { arch: "aarch64", audit: false } as const;

		function run(source: string, name: string, expected: string) {
			return async () => {
				const parsed = parse(source, system, undefined, { arch: "aarch64", allow_internal: true });
				expect(parsed.errors).toEqual([]);
				const result = build(parsed.root, { arch: "aarch64" });
				await check_output(name, result, expected, opts);
			};
		}

		describe("ref args survive sibling argument evaluation", () => {
			test(
				"Regex.find with a composed-const pattern and a ref struct arg",
				run(
					`
import System

pub const PART_A = "^("
pub const PART_B = "[a-z]+"
pub const COMPOSED = PART_A + PART_B + ")$"

pub func main = () {
	var RegexMatch m = RegexMatch()
	Regex.find(COMPOSED, "hello", ref m)
	Console.write("\\{m.found} [\\{m.text}]\\n")
}
`,
					"ref_arg_composed_const",
					"true [hello]\n",
				),
			);

			test(
				"ref arg address survives a calling scalar sibling",
				run(
					`
import System

struct Box {
	var value = 0
}

func fill = (ref Box b, int v) {
	b.value = v
}

func next = (int base, out int) {
	return base + 1
}

pub func main = () {
	var Box box = Box()
	fill(ref box, next(41))
	Console.write("\\{box.value}\\n")
}
`,
					"ref_arg_calling_sibling",
					"42\n",
				),
			);
		});
	});

	describe("ref_arg_marshal_c", () => {
		/**
		 * Scalar `ref` arguments through the C backend's METHOD-call path lost their
		 * address-of: build_access_node's argument loop only emitted `&` inside the
		 * struct/trait branch, so a `ref int` param (lowered to `long *r`) received
		 * the raw value — clang rejected with -Wint-conversion. Free-function calls
		 * (build_function_call_node) always staged `&` correctly; the aarch64 backend
		 * stages `&slot` through its arg loop's ref branch.
		 *
		 * The interpolation shape additionally exercises the checker's hoisted
		 * `_param_N` temp (`int_to_string(Counter_take(c, &box))`).
		 */

		const SRC = `
import System

mv struct Counter {
	var int n
	func take = (ref self, ref int r, out int) {
		r = r + 1
		return self.n
	}
}

pub func main = () {
	var Counter c = Counter(0)
	var int box = 41
	c.take(ref box)
	Console.write("\\{box} ")
	var int box2 = 9
	Console.write("\\{c.take(ref box2)}\\{box2}\\n")
}
`;

		batch.test(
			"scalar ref method args marshal with & on C (statement + hoisted)",
			SRC,
			"ref_arg_marshal_c",
			"42 010",
			{ raw: true },
		);
	});

	describe("ref_scalar_inferred_copy", () => {
		// An inferred binding of a `ref` scalar parameter (`var i = pos` over
		// `ref int pos`) copies the value, like the annotated `var int i = pos`.
		// The inferred type used to keep the `ref`, so the binding aliased the
		// parameter — and on aarch64 held the pointer itself as its value.

		batch.test(
			"an inferred copy of a ref int/float/bool is a value copy",
			`import System

func skip_spaces = (string s, ref int pos) {
	var i = pos
	while i >= 0 && i < s.length {
		const code = s.at(i) as int
		if code != 32 {
			break
		}
		i += 1
	}
	pos = i
}

func bump = (ref int n, out int) {
	var c = n
	c += 1
	return c * 10 + n
}

func half = (ref float f) {
	var g = f
	g = g / 2.0
	f = g
}

func flip = (ref bool b) {
	var c = b
	b = !c
}

pub func main = () {
	const s = "   x"
	var p = 0
	skip_spaces(s, ref p)
	var n = 4
	const r = bump(ref n)
	var f = 3.0
	half(ref f)
	var b = false
	flip(ref b)
	Console.write_line("\\{p} \\{r} \\{n} \\{f} \\{b}")
}
`,
			"ref_scalar_inferred_copy",
			"3 54 4 1.5 true\n",
			{ raw: true, js: true },
		);

		// The same holds for a value struct (`var c = p` over `ref P p`); an owning
		// struct's copy from a `ref` source must be spelled, like any bare copy.
		batch.test(
			"an inferred copy of a ref struct is a value copy",
			`import System

struct P {
	var int x
}

func bump = (ref P p, out int) {
	var c = p
	c.x += 1
	return c.x * 100 + p.x
}

pub func main = () {
	var p = P(5)
	Console.write_line(bump(ref p).to_string())
}
`,
			"ref_struct_inferred_copy",
			"605\n",
			{ raw: true, js: true },
		);

		test("copying an owning struct out of a ref param must be spelled", () => {
			const parsed = parse_with_imports(`mv struct Named {
	mv string name
}
func f = (ref Named n) {
	var a = n
	var Named b = n
	var c = Named("x")
	c = n
	var d = n.copy()
}`);
			const msg =
				"cannot copy 'Named' by value — it owns heap resources; use 'mv' to transfer it, or .copy() for a deep copy";
			expect(parsed.errors.map((e) => e.message)).toEqual([msg, msg, msg]);
		});
	});
});
