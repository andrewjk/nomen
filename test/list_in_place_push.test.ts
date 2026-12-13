import { describe, expect, test } from "vite-plus/test";

import build, { default_platform } from "../src/build";
import { set_leaf_call_inline_enabled } from "../src/build_aarch64/asm_leaf_call_inline";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports, { parse_raw } from "./parse_with_imports";

// The in-place construction guarantee, container-push tranche:
// `items.push(parse(line))` constructs the parsed record directly into the
// new slot (List.reserve, sret/pair-store into items.data[length], length
// bump) — no `_param_N` temp home, no callee-side slot copy, no temp free.
// The named-donor form (`const p = parse(line); items.push(p)`) keeps the
// hoisted lowering; both spellings converge on the same semantics.

describe("in-place push: string elements", () => {
	test("push of a call result reads back", async () => {
		const input = `
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	items.push(fake_parse("x"))
	items.push(fake_parse("y"))
	Console.write("\\{items.pop()}\\{items.pop()}")
}
`;
		await build_and_check_output(input, "inplace_push_string_readback", "yx", true);
	});

	test("push across the growth boundary", async () => {
		const input = `
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	var int i = 0
	while i < 12; i += 1 {
		items.push(fake_parse("\\{i}"))
	}
	var string s = ""
	while items.length > 0 {
		s = s + items.pop()
	}
	Console.write(s)
}
`;
		// LIFO pops appended: 11, 10, …, 0.
		await build_and_check_output(input, "inplace_push_growth", "11109876543210", true);
	});

	test("named donor converges on the in-place lowering", async () => {
		const input = `
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	var p = fake_parse("k")
	items.push(mv p)
	Console.write("\\{items.pop()}")
}
`;
		// The donor form with a single adjacent use gets the SAME in-place
		// lowering as the direct form: the declaration constructs into the
		// slot and the push is just the length bump.
		await build_and_check_output(input, "inplace_push_named_donor", "k", true);
	});

	test("donor with a struct element lands in the slot", async () => {
		const input = `
import System

mv struct Vec {
	var int x
	var int y
}

func make_vec = (int x, int y, out Vec) {
	return Vec(x, y)
}

pub func main = (Init init) {
	var List<Vec> vs = List<Vec>()
	var v = make_vec(3, 9)
	vs.push(mv v)
	mv Vec w = vs.pop()
	Console.write("\\{w.x},\\{w.y}")
}
`;
		await build_and_check_output(input, "inplace_push_donor_struct", "3,9", true);
	});

	test("op-tree and nested-call arguments under a struct sret", async () => {
		const input = `
import System

func fake_int = (int k, out int) {
	return k * 2
}

mv struct Vec {
	var int x
	var int y
}

func make_vec = (int x, int y, out Vec) {
	return Vec(x, y)
}

pub func main = (Init init) {
	var List<Vec> vs = List<Vec>()
	var int i = 3
	vs.push(make_vec(fake_int(i), i * 10))
	mv Vec v = vs.at_or_panic(0)
	Console.write("\\{v.x},\\{v.y}")
}
`;
		// `fake_int(i)` is a nested call (a `bl` mid-argument-build — the
		// preset sret destination must be re-established) and `i * 10` an op
		// tree. The construct lands in the slot: 6, 30.
		await build_and_check_output(input, "inplace_push_op_args", "6,30", true);
	});

	test("string concat argument constructs in place", async () => {
		const input = `
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	items.push(fake_parse("ab" + "cd"))
	Console.write("\\{items.at_or_panic(0)}")
}
`;
		await build_and_check_output(input, "inplace_push_concat_arg", "abcd", true);
	});
});

describe("in-place push: checker gating", () => {
	test("donor with a second use keeps the ordinary lowering", async () => {
		const input = `
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	var List<string> echo = List<string>()
	var p = fake_parse("k")
	items.push(mv p)
	echo.push(mv p)
	Console.write("\\{items.length}\\{echo.length}")
}
`;
		// A second `mv p` is a use-after-move — the ordinary ownership rules
		// reject the shape, so this asserts the diagnosis rather than output.
		const parsed = parse_raw(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});

	test("method-call argument (pop) keeps the hoisted lowering", async () => {
		const input = `
import System

pub func main = (Init init) {
	var List<string> items = List<string>()
	items.push("a")
	items.push("b")
	items.push(items.pop())
	const c = items.pop()
	const d = items.pop()
	Console.write("\\{c}\\{d}\\{items.length}")
}
`;
		await build_and_check_output(input, "inplace_push_pop_arg", "ba0", true);
	});

	test("scalar pushes keep the ordinary lowering", async () => {
		const input = `
import System

func fake_int = (int k, out int) {
	return k * 2
}

pub func main = (Init init) {
	var List<int> nums = List<int>()
	nums.push(fake_int(21))
	const n = nums.pop()
	Console.write("\\{n}")
}
`;
		// Scalar elements are excluded from the in-place shape (nothing to
		// elide) — the ordinary hoisted lowering must keep working.
		await build_and_check_output(input, "inplace_push_scalar_excluded", "42", true);
	});
});

describe("in-place push: value-struct elements (sret into the slot)", () => {
	test("struct with a string field lands in the slot and survives", async () => {
		const input = `
import System

mv struct Rec {
	mv string name
	var int n
}

func make_rec = (string s, int k, out Rec) {
	return Rec(mv s.copy(), k)
}

pub func main = (Init init) {
	var List<Rec> recs = List<Rec>()
	recs.push(make_rec("a", 1))
	recs.push(make_rec("b", 2))
	recs.push(make_rec("c", 3))
	mv Rec r3 = recs.pop()
	mv Rec r2 = recs.pop()
	mv Rec r1 = recs.pop()
	Console.write("\\{r1.name}\\{r2.n}\\{r3.name}\\{r1.n}")
}
`;
		await build_and_check_output(input, "inplace_push_struct_slot", "a2c1", true);
	});

	test("plain int-field struct grows across the boundary", async () => {
		const input = `
import System

mv struct Vec {
	var int x
	var int y
}

func make_vec = (int x, int y, out Vec) {
	return Vec(x, y)
}

pub func main = (Init init) {
	var List<Vec> vs = List<Vec>()
	var int i = 0
	while i < 9; i += 1 {
		vs.push(make_vec(i, i * i))
	}
	mv Vec v = vs.pop()
	mv Vec w = vs.pop()
	Console.write("\\{vs.length}:\\{v.x},\\{v.y},\\{w.x}")
}
`;
		// Two pops: v = (8, 64) is the last push, w = (7, 49) precedes it;
		// seven elements remain.
		await build_and_check_output(input, "inplace_push_vec_growth", "7:8,64,7", true);
	});
});

describe("in-place push: lowering shape", () => {
	test("C backend reserves and constructs into the slot, no temp", async () => {
		const input = `
import System
func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	items.push(fake_parse("x"))
	Console.write("\\{items.pop()}")
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "c" });
		expect(result.errors ?? []).toEqual([]);
		const code = result.code ?? "";
		const at = code.indexOf("List_string_reserve(&items");
		expect(at).toBeGreaterThan(0);
		// The push statement is reserve → construct-into-slot → length bump.
		expect(code).toContain(
			"*( nomen_string*)(unsigned long long)List_string_append_slot_ptr(&items)",
		);
		expect(code).toMatch(/append_slot_ptr\(&items\) = \w*fake_parse\(/);
		expect(code).toContain("items.length += 1L");
		// No call site takes the hoisted push: the mono'd push body label may
		// be emitted, but nothing calls it.
		expect(code).not.toContain("List_string_push(&items");
		// The in-place sequence carries no temp home and no temp free.
		const seq = code.slice(at, code.indexOf("items.length += 1L", at) + 18);
		expect(seq).not.toContain("_param_");
		expect(seq).not.toContain("List_string_push");
	});

	test("C backend elides the donor binding entirely", async () => {
		const input = `
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	var p = fake_parse("x")
	items.push(mv p)
	Console.write("\\{items.pop()}")
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "c" });
		expect(result.errors ?? []).toEqual([]);
		const code = result.code ?? "";
		const at = code.indexOf("List_string_reserve(&items");
		expect(at).toBeGreaterThan(0);
		// The declaration constructs into the slot; the binding itself never
		// materializes (no declaration, no temp, no auto-free), and the push
		// statement is the length bump alone.
		expect(code).toMatch(/append_slot_ptr\(&items\) = \w*fake_parse\(/);
		expect(code).not.toMatch(/nomen_string p =/);
		expect(code).not.toContain("List_string_push(&items");
		const seq = code.slice(at, code.indexOf("items.length += 1L", at) + 18);
		expect(seq).not.toContain("_param_");
	});

	test("aarch64 backend reserves, spills the slot, stores the pair", async () => {
		const input = `
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	items.push(fake_parse("x"))
	Console.write("\\{items.pop()}")
}
`;
		const parsed = parse_raw(input, { arch: "aarch64" });
		const result = build(parsed.root, { arch: "aarch64" });
		expect(result.errors ?? []).toEqual([]);
		const code = result.code ?? "";
		// The mono'd push body also calls reserve (its own reserve(1)); the
		// in-place site is the occurrence whose sequence stores the result
		// pair through the spilled slot address.
		let at = -1;
		let seq = "";
		for (
			let pos = code.indexOf("bl _List_string_reserve");
			pos >= 0;
			pos = code.indexOf("bl _List_string_reserve", pos + 1)
		) {
			const window = code.slice(pos, pos + 420);
			if (window.includes("str x0, [x10]") && window.includes("str x1, [x10, #8]")) {
				at = pos;
				seq = window;
				break;
			}
		}
		expect(at).toBeGreaterThan(0);
		// The in-place sequence: slot address from the container's
		// append_slot_ptr, spilled, the result pair stored through it, the
		// length bumped.
		expect(seq).toContain("str x0, [x29, #");
		expect(seq).not.toContain("bl _List_string_push");
		expect(seq).not.toContain("_param_");
	});

	test("aarch64 backend elides the donor binding entirely", async () => {
		const input = `
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	var p = fake_parse("x")
	items.push(mv p)
	Console.write("\\{items.pop()}")
}
`;
		const parsed = parse_raw(input, { arch: "aarch64" });
		const result = build(parsed.root, { arch: "aarch64" });
		expect(result.errors ?? []).toEqual([]);
		const code = result.code ?? "";
		// The donor declaration's construct sequence exists (reserve, spill,
		// pair store); the mono'd push is never called, and the length bump
		// re-derives the receiver afterwards. The mono'd push body's own
		// reserve(1) also appears — the donor site is the occurrence whose
		// window stores the result pair through the spilled slot address.
		let at = -1;
		for (
			let pos = code.indexOf("bl _List_string_reserve");
			pos >= 0;
			pos = code.indexOf("bl _List_string_reserve", pos + 1)
		) {
			const window = code.slice(pos, pos + 400);
			if (window.includes("str x0, [x10]") && window.includes("str x1, [x10, #8]")) {
				at = pos;
				break;
			}
		}
		expect(at).toBeGreaterThan(0);
		const donor_seq = code.slice(at, at + 400);
		expect(donor_seq).toContain("str x1, [x10, #8]");
		const bump = code.indexOf("add x10, x10, #1", at);
		expect(bump).toBeGreaterThan(at);
		expect(code.slice(bump, bump + 40)).toContain("str x10, [x9, #");
		// Scope the negatives to main's own body: the mono'd List_string_copy
		// body legitimately calls the mono'd push elsewhere in the TU.
		const main_start = code.indexOf("\n_main:\n");
		const main_body = code.slice(main_start, code.indexOf(".p2align", main_start));
		expect(main_body).not.toContain("bl _List_string_push");
		expect(main_body).not.toMatch(/_param_\d+ = main_fake_parse/);
	});
});

describe("in-place push: constructor arguments (the dominant excluded shape)", () => {
	test("ctor push with a string field lands in the slot and survives", async () => {
		const input = `
import System

mv struct Rec {
	mv string name
	var int n
}

pub func main = (Init init) {
	var List<Rec> recs = List<Rec>()
	recs.push(Rec("a", 1))
	recs.push(Rec("b", 2))
	recs.push(Rec("c", 3))
	mv Rec r3 = recs.pop()
	mv Rec r1 = recs.at_or_panic(0)
	Console.write("\\{r1.name}\\{r1.n}\\{r3.name}\\{r3.n}")
}
`;
		// The constructor writes straight into the container's fresh slot: no
		// `_param_N` temp, no push-callee copy, no temp teardown. Every slot
		// owns its own heap string (each ctor strdups its seed).
		await build_and_check_output(input, "inplace_push_ctor_slot", "a1c3", true);
	});

	test("zero-arg ctor pushes (the JsonNode pool shape)", async () => {
		const input = `
import System

mv struct Node {
	var kind = 0
	mv text = ""
	var int child = -1
}

pub func main = (Init init) {
	var List<Node> pool = List<Node>()
	var int i = 0
	while i < 40; i += 1 {
		pool.push(Node())
	}
	mv Node m = pool.pop()
	Console.write("\\{pool.length}:\\{m.kind}:\\{m.child}:\\{pool.at_or_panic(0).kind}")
}
`;
		// 40 zero-arg ctor pushes cross the growth boundary; every slot owns
		// fresh ctor defaults, and the popped node reads them back.
		await build_and_check_output(input, "inplace_push_ctor_zero_arg", "39:0:-1:0", true);
	});

	test("computed ctor arguments construct in place", async () => {
		const input = `
import System

func fake_int = (int k, out int) {
	return k * 2
}

mv struct Vec {
	var int x
	var int y
}

pub func main = (Init init) {
	var List<Vec> vs = List<Vec>()
	var int i = 3
	vs.push(Vec(fake_int(i), i * 10))
	mv Vec v = vs.at_or_panic(0)
	Console.write("\\{v.x},\\{v.y}")
}
`;
		// A nested scalar call (`bl` mid-argument-build) and an op tree —
		// the preset destination must survive both: 6, 30.
		await build_and_check_output(input, "inplace_push_ctor_computed", "6,30", true);
	});

	test("plain-field ctor pushes across the growth boundary", async () => {
		const input = `
import System

mv struct Vec {
	var int x
	var int y
}

pub func main = (Init init) {
	var List<Vec> vs = List<Vec>()
	var int i = 0
	while i < 9; i += 1 {
		vs.push(Vec(i, i * i))
	}
	mv Vec v = vs.pop()
	mv Vec w = vs.pop()
	Console.write("\\{vs.length}:\\{v.x},\\{v.y},\\{w.x}")
}
`;
		await build_and_check_output(input, "inplace_push_ctor_growth", "7:8,64,7", true);
	});

	test("donor form with a ctor initializer converges on the in-place lowering", async () => {
		const input = `
import System

mv struct Rec {
	mv string name
	var int n
}

pub func main = (Init init) {
	var List<Rec> recs = List<Rec>()
	var p = Rec("k", 5)
	recs.push(mv p)
	recs.push(Rec("j", 6))
	Console.write("\\{recs.at_or_panic(0).name}\\{recs.at_or_panic(0).n}\\{recs.at_or_panic(1).name}")
}
`;
		await build_and_check_output(input, "inplace_push_ctor_donor", "k5j", true);
	});

	test("a ctor argument that fails the arg-tree gate keeps the hoisted lowering", async () => {
		const input = `
import System

mv struct Rec {
	mv string name
	var int n
}

pub func main = (Init init) {
	var List<Rec> recs = List<Rec>()
	const src = "a"
	recs.push(Rec(src.copy(), 1))
	recs.push(Rec("b", 2))
	mv Rec r1 = recs.pop()
	mv Rec r0 = recs.pop()
	Console.write("\\{r0.name}\\{r0.n}\\{r1.name}\\{r1.n}")
}
`;
		// `src.copy()` is an access (a method call) — the argument tree gate
		// rejects the in-place shape and the ordinary hoisted lowering runs.
		// Both pushes must still read back exactly.
		await build_and_check_output(input, "inplace_push_ctor_fallback", "a1b2", true);
	});

	test("a custom #init constructor constructs in place", async () => {
		const input = `
import System

mv struct Tagged {
	mv string label
	var int n

	func #init = (ref self, mv string l, int k) {
		self.label = mv l
		self.n = k * 2
	}
}

pub func main = (Init init) {
	var List<Tagged> tags = List<Tagged>()
	tags.push(Tagged("t", 21))
	mv Tagged t = tags.pop()
	Console.write("\\{t.label}:\\{t.n}")
}
`;
		await build_and_check_output(input, "inplace_push_ctor_custom_init", "t:42", true);
	});

	test("C backend constructs the ctor into the slot, no temp and no push call", async () => {
		const input = `
import System

mv struct Rec {
	mv string name
	var int n
}

pub func main = (Init init) {
	var List<Rec> recs = List<Rec>()
	recs.push(Rec("a", 1))
	Console.write("\\{recs.pop().name}")
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "c" });
		expect(result.errors ?? []).toEqual([]);
		const code = result.code ?? "";
		const at = code.indexOf("List_Rec_reserve(&recs");
		expect(at).toBeGreaterThan(0);
		// The push statement is reserve → ctor-into-slot → length bump.
		expect(code).toMatch(
			/\*\( struct Rec\*\)\(unsigned long long\)List_Rec_append_slot_ptr\(&recs\) = Rec_init\(/,
		);
		expect(code).toContain("recs.length += 1L");
		// The hoisted lowering is gone: no temp home, no push-callee call.
		const seq = code.slice(at, code.indexOf("recs.length += 1L", at) + 18);
		expect(seq).not.toContain("_param_");
		expect(seq).not.toContain("List_Rec_push");
	});

	test("aarch64 backend loads the ctor destination from the spilled slot", async () => {
		const input = `
import System

mv struct Rec {
	mv string name
	var int n
}

pub func main = (Init init) {
	var List<Rec> recs = List<Rec>()
	recs.push(Rec("a", 1))
	Console.write("\\{recs.pop().name}")
}
`;
		const parsed = parse_raw(input, { arch: "aarch64" });
		// Pins the real calls: tiny leaf inlining would splice them.
		set_leaf_call_inline_enabled(false);
		const result = build(parsed.root, { arch: "aarch64" });
		set_leaf_call_inline_enabled(true);
		expect(result.errors ?? []).toEqual([]);
		const code = result.code ?? "";
		const main_start = code.indexOf("\n_main:\n");
		const main_body = code.slice(main_start, code.indexOf(".p2align", main_start));
		// The in-place sequence: reserve, the slot address spilled, the ctor
		// destination loaded from the spill, the ctor called, the length bump.
		expect(main_body).toContain("bl _List_Rec_reserve");
		expect(main_body).toContain("bl _List_Rec_append_slot_ptr");
		expect(main_body).toMatch(/str x0, \[x29, #\d+\]\n[\s\S]*?bl Rec_init/);
		expect(main_body).toContain("add x10, x10, #1");
		// The hoisted lowering is gone.
		expect(main_body).not.toContain("bl _List_Rec_push");
		expect(main_body).not.toContain("_param_");
	});
});

describe("in-place push: StableList (chunked storage)", () => {
	test("string pushes read back across the chunk-0 boundary", async () => {
		const input = `
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var StableList<string> items = StableList<string>()
	var int i = 0
	while i < 300; i += 1 {
		items.push(fake_parse("\\{i}"))
	}
	Console.write("\\{items.at_or_panic(0)}\\{items.at_or_panic(299)}\\{items.length}")
}
`;
		// 300 pushes cross chunk 0 (256 slots) into the directory slabs —
		// the append_slot_ptr path — and audit mode polices every slot.
		await build_and_check_output(input, "inplace_slist_growth", "0299300", true);
	});

	test("first and middle slots survive directory growth", async () => {
		const input = `
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var StableList<string> items = StableList<string>()
	items.push(fake_parse("first"))
	var int i = 1
	while i < 300; i += 1 {
		items.push(fake_parse("x"))
	}
	Console.write("\\{items.at_or_panic(0)}\\{items.at_or_panic(257)}\\{items.length}")
}
`;
		// Slot 0 was pushed before the directory ever grew; slot 257 lives in
		// a directory slab — both must read back exactly.
		await build_and_check_output(input, "inplace_slist_slots", "firstx300", true);
	});

	test("named donor on a StableList lands in the slot", async () => {
		const input = `
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var StableList<string> items = StableList<string>()
	var p = fake_parse("s")
	items.push(mv p)
	items.push(fake_parse("t"))
	Console.write("\\{items.at_or_panic(0)}\\{items.at_or_panic(1)}")
}
`;
		await build_and_check_output(input, "inplace_slist_donor", "st", true);
	});

	test("struct elements land in chunk slots", async () => {
		const input = `
import System

mv struct Vec {
	var int x
	var int y
}

func make_vec = (int x, int y, out Vec) {
	return Vec(x, y)
}

pub func main = (Init init) {
	var StableList<Vec> vs = StableList<Vec>()
	var int i = 0
	while i < 260; i += 1 {
		vs.push(make_vec(i, i + 1))
	}
	mv Vec v = vs.at_or_panic(259)
	Console.write("\\{vs.length}:\\{v.x},\\{v.y}")
}
`;
		await build_and_check_output(input, "inplace_slist_struct", "260:259,260", true);
	});
});

describe("in-place push: return-side NRVO (container returns)", () => {
	test("a returned binding constructs in the caller's variable", async () => {
		const input = `
import System

func make_two = (out List<string>) {
	var items = List<string>()
	items.push("first")
	items.push("second")
	return items
}

func build = (out List<string>) {
	var items = make_two()
	return items
}

pub func main = (Init init) {
	var result = build()
	Console.write("\\{result.at_or_panic(0)}\\{result.at_or_panic(1)}\\{result.length}")
}
`;
		// Every return of `build` is a bare `return items` and items is read
		// nowhere else — the pure-transfer shape: the binding constructs in
		// the caller's variable and the returns copy nothing.
		void default_platform;
		await build_and_check_output(input, "nrvo_return_list", "firstsecond2", true);
		// C shape: the binding IS `_return_val` (constructed once, no local
		// `items`, no copy at the return).
		const parsed = parse_raw(input);
		const result = build(parsed.root, { arch: "c" });
		expect(result.errors ?? []).toEqual([]);
		const code = result.code ?? "";
		expect(code).toContain("struct List_string _return_val = make_two();");
		const fn_start = code.indexOf("struct List_string build()");
		const fn = code.slice(fn_start, code.indexOf("\n}\n", fn_start));
		expect(fn).toContain("struct List_string _return_val = make_two();");
		expect(fn).not.toContain("_return_val = items;");
		expect(fn).not.toContain("items");
	});

	test("multiple returns of the same binding stay NRVO'd", async () => {
		const input = `
import System

func build = (int n, out List<int>) {
	var items = List<int>()
	if n > 0 {
		items.push(n)
		return items
	}
	items.push(0)
	return items
}

pub func main = (Init init) {
	var a = build(5)
	var b = build(0)
	Console.write("\\{a.at_or_panic(0)}\\{b.at_or_panic(0)}")
}
`;
		await build_and_check_output(input, "nrvo_return_multi", "50", true);
	});

	test("a binding with other reads keeps the ordinary lowering", async () => {
		const input = `
import System

func build = (out List<int>) {
	var items = List<int>()
	items.push(7)
	Console.write("\\{items.length}")
	return items
}

pub func main = (Init init) {
	var result = build()
	Console.write("\\{result.at_or_panic(0)}")
}
`;
		// items is READ inside build (the length print) — the return copies;
		// both behaviors are identical, so this pins the fallback's runtime.
		await build_and_check_output(input, "nrvo_return_other_reads", "17", true);
	});
});

describe("in-place push: checker gating", () => {
	test("a program with no push-of-call sites checks clean", async () => {
		const parsed = parse_with_imports(`
func main = () {
	var List<string> items = List<string>()
	items.push("x")
	const s = items.pop()
	Console.write(s)
}
`);
		expect(parsed.errors).toEqual([]);
	});
});

describe("in-place push: field-path receivers (the JsonTree.alloc_node shape)", () => {
	test("self-list ctor push lands in the slot and survives", async () => {
		const input = `
import System

mv struct Node {
	var kind = 0
	mv text = ""
}

mv struct Tree {
	mv nodes = List<Node>()

	func add = (ref self, out int) {
		self.nodes.push(Node())
		self.nodes.push(Node())
		return self.nodes.length - 1
	}
}

pub func main = (Init init) {
	var Tree t = Tree()
	var int i = t.add()
	Console.write("\\{i}:\\{t.nodes.at_or_panic(1).kind}:\\{t.nodes.at_or_panic(0).text}")
}
`;
		// The method receiver's field is the container: the ctor constructs
		// straight into `self.nodes`' fresh slot (the JsonTree.alloc_node
		// pool shape), audit-clean — every slot owns its ctor seed.
		await build_and_check_output(input, "inplace_push_field_path_ctor", "1:0:", true);
	});

	test("field-path string push through a producer reads back across growth", async () => {
		const input = `
import System

func dup_str = (string s, out string) {
	return s.copy()
}

mv struct Log {
	mv lines = List<string>()

	func record = (ref self, string s) {
		self.lines.push(dup_str(s))
	}
}

pub func main = (Init init) {
	var Log log = Log()
	var int i = 0
	while i < 12; i += 1 {
		log.record("\\{i}")
	}
	var string all = ""
	while log.lines.length > 0 {
		all = all + log.lines.pop()
	}
	Console.write(all)
}
`;
		// 12 pushes cross List's growth boundary through the field-path
		// receiver; LIFO pops read every slot's own buffer back.
		await build_and_check_output(input, "inplace_push_field_path_growth", "11109876543210", true);
	});

	test("field-path donor form converges on the in-place lowering", async () => {
		const input = `
import System

mv struct Node {
	var kind = 0
	mv text = ""
}

mv struct Tree {
	mv nodes = List<Node>()

	func add = (ref self, out int) {
		var Node p = Node()
		self.nodes.push(mv p)
		self.nodes.push(Node())
		return self.nodes.length - 1
	}
}

pub func main = (Init init) {
	var Tree t = Tree()
	var int i = t.add()
	Console.write("\\{i}:\\{t.nodes.at_or_panic(0).kind}:\\{t.nodes.at_or_panic(1).text}")
}
`;
		// The donor stamps carry the field path: the declaration constructs
		// into the field container's slot and the push is the length bump —
		// the same convergence the bare-local donor form got. The moved
		// donor is destroyed exactly once and the slots read back.
		await build_and_check_output(input, "inplace_push_field_path_donor", "1:0:", true);
	});

	test("a local field path pushes in place", async () => {
		const input = `
import System

mv struct Node {
	var kind = 0
	mv text = ""
}

mv struct Tree {
	mv nodes = List<Node>()
}

pub func main = (Init init) {
	var Tree t = Tree()
	t.nodes.push(Node())
	t.nodes.push(Node())
	Console.write("\\{t.nodes.length}:\\{t.nodes.at_or_panic(1).kind}:\\{t.nodes.at_or_panic(0).text}")
}
`;
		// The root need not be `self`: a local value-struct holder's field
		// is the container, and nothing the splice runs can rebind it.
		await build_and_check_output(input, "inplace_push_field_path_local", "2:0:", true);
	});

	test("a Box field hop pushes in place (the shared-container shape)", async () => {
		const input = `
import System

func dup_str = (string s, out string) {
	return s.copy()
}

mv struct Engine {
	mv events = List<string>()
}

mv struct App {
	mv engine = Box<Engine>(Engine())

	func run = (ref self) {
		self.engine.events.push(dup_str("e1"))
		self.engine.events.push(dup_str("e2"))
	}
}

pub func main = (Init init) {
	var App a = App()
	a.run()
	Console.write("\\{a.engine.events.at_or_panic(0)}\\{a.engine.events.at_or_panic(1)}\\{a.engine.events.length}")
}
`;
		// The transparent Box rewrite spells the chain `engine.__value.events`:
		// the wrapper pointer loads (class hop), `__value` is inline in the
		// pointee (add hop), and the ctor constructs into the shared list's
		// fresh slot. Audit on: the shared engine's slots are freed once.
		await build_and_check_output(input, "inplace_push_field_path_box", "e1e22", true);
	});

	test("a generic-owner field hop pushes in place", async () => {
		const input = `
import System

func dup_str = (string s, out string) {
	return s.copy()
}

mv struct Holder<T> {
	var items = List<T>()
}

mv struct Bag {
	mv hold = Holder<string>()

	func add = (ref self, string s) {
		self.hold.items.push(dup_str(s))
	}
}

pub func main = (Init init) {
	var Bag b = Bag()
	b.add("a")
	b.add("b")
	Console.write("\\{b.hold.items.at_or_panic(0)}\\{b.hold.items.at_or_panic(1)}")
}
`;
		// The intermediate hop is a MATERIALIZED generic instance
		// (`Holder_string`): the walk resolves the mono's layout, so the
		// ctor-pushed string lands in the inner list's slot directly.
		await build_and_check_output(input, "inplace_push_field_path_generic", "ab", true);
	});

	test("C backend constructs the field-path donor into the slot", async () => {
		const input = `
import System

mv struct Node {
	var kind = 0
	mv text = ""
}

mv struct Tree {
	mv nodes = List<Node>()

	func add = (ref self, out int) {
		var Node p = Node()
		self.nodes.push(mv p)
		return self.nodes.length - 1
	}
}

pub func main = (Init init) {
	var Tree t = Tree()
	var int i = t.add()
	Console.write("\\{i}")
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "c" });
		expect(result.errors ?? []).toEqual([]);
		const code = result.code ?? "";
		const at = code.indexOf("Tree_add(");
		expect(at).toBeGreaterThan(0);
		const end = code.indexOf("\n}\n", at);
		const seq = code.slice(at, end);
		// The declaration constructs into the field container's slot; the
		// binding never materializes and the push is the length bump alone.
		expect(seq).toContain("List_Node_reserve(&self->nodes, 1L)");
		expect(seq).toContain(
			"*( struct Node*)(unsigned long long)List_Node_append_slot_ptr(&self->nodes) = Node_init()",
		);
		expect(seq).toContain("self->nodes.length += 1L");
		expect(seq).not.toMatch(/struct Node p =/);
		expect(seq).not.toContain("List_Node_push(&self->nodes");
	});

	test("C backend spells the Box hop receiver", async () => {
		const input = `
import System

func dup_str = (string s, out string) {
	return s.copy()
}

mv struct Engine {
	mv events = List<string>()
}

mv struct App {
	mv engine = Box<Engine>(Engine())

	func run = (ref self) {
		self.engine.events.push(dup_str("e1"))
	}
}

pub func main = (Init init) {
	var App a = App()
	a.run()
	Console.write("\\{a.engine.events.at_or_panic(0)}")
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "c" });
		expect(result.errors ?? []).toEqual([]);
		const code = result.code ?? "";
		const at = code.indexOf("App_run(");
		expect(at).toBeGreaterThan(0);
		const end = code.indexOf("\n}\n", at);
		const seq = code.slice(at, end);
		// Wrapper pointer (`->`) then inline pointee storage (`.`).
		expect(seq).toContain("List_string_reserve(&self->engine->__value.events, 1L)");
		expect(seq).toContain("List_string_append_slot_ptr(&self->engine->__value.events) = ");
		expect(seq).toContain("self->engine->__value.events.length += 1L");
		expect(seq).not.toContain("List_string_push(&self->engine");
		expect(seq).not.toContain("_param_");
	});

	test("aarch64 backend loads the Box hop's wrapper pointer", async () => {
		const input = `
import System

func dup_str = (string s, out string) {
	return s.copy()
}

mv struct Engine {
	mv events = List<string>()
}

mv struct App {
	mv engine = Box<Engine>(Engine())

	func run = (ref self) {
		self.engine.events.push(dup_str("e1"))
	}
}

pub func main = (Init init) {
	var App a = App()
	a.run()
	Console.write("\\{a.engine.events.at_or_panic(0)}")
}
`;
		const parsed = parse_raw(input, { arch: "aarch64" });
		// Pins the real calls: tiny leaf inlining would splice them.
		set_leaf_call_inline_enabled(false);
		const result = build(parsed.root, { arch: "aarch64" });
		set_leaf_call_inline_enabled(true);
		expect(result.errors ?? []).toEqual([]);
		const code = result.code ?? "";
		const start = code.indexOf("\nApp_run:\n");
		const end = code.indexOf(".return_App_run:", start);
		const seq = code.slice(start, end);
		// The class hop LOADS the wrapper pointer the engine field holds
		// (offset 8); the inline hops sum (`__value` at 0 — the Box wrapper
		// is headerless — + `events` at 8). The first hop may read self
		// from x0, the register x19 was copied from.
		expect(seq).toMatch(
			/ldr x0, \[x(?:19|0), #8\]\nadd x0, x0, #8\nmov x1, #1\nbl _List_string_reserve/,
		);
		expect(seq).toContain("ldr x0, [x19, #8]\nadd x0, x0, #8\nbl _List_string_append_slot_ptr");
		expect(seq).toContain("ldr x9, [x19, #8]\nadd x9, x9, #8");
		expect(seq).toContain("str x10, [x9, #8]");
		expect(seq).not.toContain("bl _List_string_push");
		expect(seq).not.toContain("_param_");
	});

	test("field-path store lands in the slot (the set sibling)", async () => {
		const input = `
import System

func make = (int k, out string) {
	return "v\\{k}"
}

mv struct Store {
	mv slots = List<string>()

	func fill = (ref self) {
		var int i = 0
		while i < self.slots.length; i += 1 {
			self.slots.set(i, make(i))
		}
	}
}

pub func main = (Init init) {
	var Store s = Store()
	s.slots.push("a")
	s.slots.push("b")
	s.slots.push("c")
	s.fill()
	Console.write("\\{s.slots.at_or_panic(0)}\\{s.slots.at_or_panic(2)}\\{s.slots.length}")
}
`;
		// The store tranche shares the receiver gate: `self.slots.set(i,
		// make(i))` constructs the producer's result straight into the field
		// container's slot (the displaced seed reclaimed first).
		await build_and_check_output(input, "inplace_store_field_path", "v0v23", true);
	});

	test("C backend spells the field-path receiver through self", async () => {
		const input = `
import System

mv struct Node {
	var kind = 0
	mv text = ""
}

mv struct Tree {
	mv nodes = List<Node>()

	func add = (ref self, out int) {
		self.nodes.push(Node())
		return self.nodes.length - 1
	}
}

pub func main = (Init init) {
	var Tree t = Tree()
	var int i = t.add()
	Console.write("\\{i}")
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "c" });
		expect(result.errors ?? []).toEqual([]);
		const code = result.code ?? "";
		const at = code.indexOf("Tree_add(");
		expect(at).toBeGreaterThan(0);
		const end = code.indexOf("\n}\n", at);
		const seq = code.slice(at, end);
		// The splice addresses the receiver as `self->nodes` end to end.
		expect(seq).toContain("List_Node_reserve(&self->nodes, 1L)");
		expect(seq).toContain(
			"*( struct Node*)(unsigned long long)List_Node_append_slot_ptr(&self->nodes) = Node_init()",
		);
		expect(seq).toContain("self->nodes.length += 1L");
		// No hoisted push call at the site (the mono'd push body may exist
		// elsewhere in the TU for List's internals).
		expect(seq).not.toContain("List_Node_push(&self->nodes");
		expect(seq).not.toContain("_param_");
	});

	test("aarch64 backend addresses the receiver as base plus field offset", async () => {
		const input = `
import System

mv struct Node {
	var kind = 0
	mv text = ""
}

mv struct Tree {
	mv nodes = List<Node>()

	func add = (ref self, out int) {
		self.nodes.push(Node())
		return self.nodes.length - 1
	}
}

pub func main = (Init init) {
	var Tree t = Tree()
	var int i = t.add()
	Console.write("\\{i}")
}
`;
		const parsed = parse_raw(input, { arch: "aarch64" });
		// Pins the real calls: tiny leaf inlining would splice them.
		set_leaf_call_inline_enabled(false);
		const result = build(parsed.root, { arch: "aarch64" });
		set_leaf_call_inline_enabled(true);
		expect(result.errors ?? []).toEqual([]);
		const code = result.code ?? "";
		const start = code.indexOf("\nTree_add:\n");
		const end = code.indexOf(".return_Tree_add:", start);
		const seq = code.slice(start, end);
		// `nodes` sits at offset 8 (the VT word precedes it): the receiver
		// address is x19 (the method receiver) plus the static offset, both
		// for the reserve/append calls and for the re-derived length bump.
		// The first use still has the receiver in x0 (x19's source), and the
		// copy coalescer reads it from there.
		expect(seq).toMatch(/add x0, (x19|x0), #8\n+mov x1, #1\nbl _List_Node_reserve/);
		expect(seq).toContain("add x0, x19, #8\nbl _List_Node_append_slot_ptr");
		// The slot pointer goes straight to the init's result register (the
		// frame spill and its reload are dead and dropped).
		expect(seq).toContain("mov x8, x0\nbl Node_init");
		expect(seq).toContain("add x9, x19, #8");
		expect(seq).toContain("str x10, [x9, #8]");
		expect(seq).toContain("bl Node_init");
		expect(seq).not.toContain("bl _List_Node_push");
		expect(seq).not.toContain("_param_");
	});

	test("C backend stores through the field-path receiver", async () => {
		const input = `
import System

func make = (int k, out string) {
	return "v\\{k}"
}

mv struct Store {
	mv slots = List<string>()

	func fill = (ref self) {
		var int i = 0
		while i < self.slots.length; i += 1 {
			self.slots.set(i, make(i))
		}
	}
}

pub func main = (Init init) {
	var Store s = Store()
	s.slots.push("a")
	s.slots.push("b")
	s.slots.push("c")
	s.fill()
	Console.write("\\{s.slots.at_or_panic(2)}")
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "c" });
		expect(result.errors ?? []).toEqual([]);
		const code = result.code ?? "";
		const at = code.indexOf("Store_fill(");
		expect(at).toBeGreaterThan(0);
		const end = code.indexOf("\n}\n", at);
		const seq = code.slice(at, end);
		// The store splice addresses the slot primitive through the field
		// path and constructs the producer into it.
		expect(seq).toContain("List_string_slot_ptr(&self->slots");
		expect(seq).toMatch(/_nomen_islot = \w*make\(/);
		expect(seq).not.toContain("List_string_set(&self->slots");
		expect(seq).not.toContain("_param_");
	});
});
