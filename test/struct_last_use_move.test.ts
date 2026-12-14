import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { scan_last_use_string_moves } from "../src/check/utils/last_use";
import { set_move_on_last_use_enabled } from "../src/check/utils/last_use";
import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";
import { parse_program, parse_raw } from "./parse_with_imports";

const batch = output_batch("struct_last_use_move");

// Move-on-last-use for structs (PERF_PLAN item 3): `a = b.copy()` /
// `var a = b.copy()` where the checker resolved the SYNTHESIZED deep-copy
// method and `b` is provably dead after the site rewrites the RHS to
// `mv b` — the explicit-transfer lowering both backends already implement
// (donor cleanup suppressed, displaced-value reclaim kept) replaces the
// per-field deep copy (strdup per string field, fresh container per List
// field). Every guard mirrors the string pass's posture: it may MISS a
// last use, never invent one.

const LOOP_DONOR = `
import System

mv struct Row {
	mv name = ""
	mv tags = List<int>()
}

func fill = (int i, out Row) {
	var src = Row()
	src.name = "row\\{i}"
	src.tags.push(i)
	src.tags.push(i * 10)
	return src
}

pub func main = (Init init) {
	var acc = 0
	var int i = 0
	while i < 6 {
		var src = fill(i)
		var dst = src.copy()
		acc = acc + dst.tags.pop()
		i += 1
	}
	Console.write("\\{acc}")
}
`;

describe("struct move-on-last-use: readback", () => {
	// acc = (0+1+2+3+4+5) * 10 — the transferred rows stay intact (the
	// string field reads back through dst.name's owner, the List pops in
	// order), and the audit ledger asserts the transfer leaks nothing and
	// frees nothing twice.
	batch.test(
		"loop-local donor transfers instead of deep-copying",
		LOOP_DONOR,
		"struct_lu_loop_donor",
		"150",
		{ raw: true },
	);

	{
		const input = `
import System

mv struct Rec {
	mv name = ""
	var n = 0
}

func make = (int i, out Rec) {
	var src = Rec()
	src.name = "r\\{i}"
	src.n = i * 2
	return src.copy()
}

pub func main = (Init init) {
	var acc = 0
	var int i = 0
	while i < 5 {
		var r = make(i)
		acc = acc + r.n + r.name.length
		i += 1
	}
	Console.write("\\{acc}")
}
`;
		batch.test(
			"return-site donor transfers instead of deep-copying",
			input,
			"struct_lu_return",
			"30",
			{ raw: true },
		);
		test("return-site donor transfers instead of deep-copying (checks)", () => {
			// `return src.copy()` at src's last use: the synthesized copy is
			// elided, the donor's bytes transfer to the caller. Each iteration
			// reads back through the transferred fields (audit on: exactly-once
			// release).
			// (0+1+...+4)*2 + 5*2 = 20 + 10 = 30
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			expect(result.code).not.toMatch(/Rec_copy\(&/);
		});
	}

	{
		const input = `
import System

mv struct Rec {
	mv name = ""
	var n = 0
}

pub func main = (Init init) {
	var list = List<Rec>()
	var acc = 0
	var int i = 0
	while i < 5 {
		var src = Rec()
		src.name = "r\\{i}"
		src.n = i
		list.push(src.copy())
		i += 1
	}
	while list.length > 0 {
		var r = list.pop()
		acc = acc + r.n
	}
	Console.write("\\{acc}")
}
`;
		batch.test(
			"container-store donor transfers instead of deep-copying",
			input,
			"struct_lu_push",
			"10",
			{ raw: true },
		);
		test("container-store donor transfers instead of deep-copying (checks)", () => {
			// `list.push(src.copy())` at src's last use: the push's `mv T value`
			// parameter takes the donor's state — the checker-hoisted `_param_N`
			// copy temp drops out (audit on: every element released exactly once).
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			// Only main's push site: List<Rec>'s own methods (to_array) copy by design.
			const code = result.code as string;
			const main_body = code.slice(code.indexOf("\nint main("));
			expect(main_body).toContain("List_Rec_push");
			expect(main_body).not.toMatch(/Rec_copy\(&/);
		});
	}

	// `holder.r = src.copy()` at src's last use: the field takes the
	// donor's state (audit on: the displaced field value released, the
	// donor not double-released).
	// (0+1+2+3) + 4*9 = 6 + 36 = 42, name = r3
	batch.test(
		"field-store donor transfers instead of deep-copying",
		`
import System

mv struct Rec {
	mv name = ""
	var n = 0
}

mv struct Holder {
	mv r = Rec()
	var tag = 0
}

pub func main = (Init init) {
	var h = Holder()
	h.tag = 9
	var acc = 0
	var int i = 0
	while i < 4 {
		var src = Rec()
		src.name = "r\\{i}"
		src.n = i
		h.r = src.copy()
		acc = acc + h.r.n + h.tag
		i += 1
	}
	Console.write("\\{acc}\\{h.r.name}")
}
`,
		"struct_lu_field",
		"42r3",
		{ raw: true },
	);

	{
		const input = `
import System

pub func main = (Init init) {
	var acc = 0
	var int i = 0
	while i < 5 {
		var list = List<int>()
		list.push(i)
		list.push(i * 10)
		var dst = list.copy()
		acc = acc + dst.pop()
		i += 1
	}
	Console.write("\\{acc}")
}
`;
		batch.test(
			"container-typed donor (List) transfers instead of deep-copying",
			input,
			"struct_lu_list_donor",
			"100",
			{ raw: true },
		);
		test("container-typed donor (List) transfers instead of deep-copying (checks)", () => {
			// `var dst = list.copy()` at list's last use: the container mv
			// transfer hands the slab over — the library copy malloc drops out.
			// 10+20+30+40+50 = 100
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			// The definition is still emitted (unconditional); nothing calls it.
			expect(result.code).toContain("List_int_copy(struct List_int *self)");
			expect(result.code).not.toMatch(/List_int_copy\(&/);
		});
	}

	{
		const input = `
import System

pub func main = (Init init) {
	var acc = 0
	var int i = 0
	while i < 5 {
		var list = StableList<int>()
		list.push(i)
		list.push(i * 10)
		var dst = list.copy()
		acc = acc + dst.at_or(1, 0)
		i += 1
	}
	Console.write("\\{acc}")
}
`;
		batch.test(
			"container-typed donor (StableList) transfers instead of deep-copying",
			input,
			"struct_lu_stable_list_donor",
			"100",
			{ raw: true },
		);
		test("container-typed donor (StableList) transfers instead of deep-copying (checks)", () => {
			// The container case is read off the copy's signature (a library copy
			// returning the receiver's own instantiated type), so a StableList
			// takes the same transfer as List.
			// 0+10+20+30+40 = 100
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			expect(result.code).not.toMatch(/StableList_int_copy\(&/);
		});
	}

	{
		const input = `
import System

mv struct Rec {
	mv name = ""
	var n = 0
}

func consume = (mv Rec r, out int) {
	return r.n
}

pub func main = (Init init) {
	var acc = 0
	var int i = 0
	while i < 5 {
		var src = Rec()
		src.name = "r\\{i}"
		src.n = i * 3
		var got = consume(src.copy())
		acc = acc + got
		i += 1
	}
	Console.write("\\{acc}")
}
`;
		batch.test(
			"free-call mv-param donor transfers instead of deep-copying",
			input,
			"struct_lu_call_arg",
			"30",
			{ raw: true },
		);
		test("free-call mv-param donor transfers instead of deep-copying (checks)", () => {
			// `consume(src.copy())` where consume takes `mv Rec`: the rewritten
			// argument is the explicit `mv src` donor spelling — no `_param_N`
			// copy temp, no synthesized copy (audit on).
			// (0+1+2+3+4)*3 = 30
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			expect(result.code).not.toMatch(/Rec_copy\(&/);
		});
	}

	batch.test(
		"assignment form transfers and reads back",
		`
import System

mv struct Pair {
	mv name = ""
	var a = 0
}

pub func main = (Init init) {
	var p1 = Pair()
	p1.name = "hello"
	p1.a = 7
	var p2 = Pair()
	p2.name = "world"
	p2 = p1.copy()
	Console.write("\\{p2.name} \\{p2.a}")
}
`,
		"struct_lu_assign_readback",
		"hello 7",
		{ raw: true },
	);

	// The synthesized copy recurses (inner routes through Inner.copy), so
	// the whole subtree transfers in one move.
	batch.test(
		"nested-copyable field transfers without deep copies",
		`
import System

mv struct Inner {
	mv text = ""
}

mv struct Outer {
	mv name = ""
	mv inner = Inner()
}

pub func main = (Init init) {
	var o = Outer()
	o.name = "x"
	o.inner.text = "deep"
	var p = o.copy()
	Console.write("\\{p.name} \\{p.inner.text}")
}
`,
		"struct_lu_nested_copy",
		"x deep",
		{ raw: true },
	);
});

describe("struct move-on-last-use: nested-expression arguments", () => {
	{
		const input = `
import System

mv struct Rec {
	mv name = ""
	var n = 0
}

func consume = (mv Rec r, out int) {
	return r.n
}

pub func main = (Init init) {
	var acc = 0
	var int i = 0
	while i < 5 {
		var src = Rec()
		src.name = "r\\{i}"
		src.n = i * 3
		acc = acc + consume(src.copy())
		i += 1
	}
	Console.write("\\{acc}")
}
`;
		batch.test(
			"free-call argument nested in an expression transfers instead of deep-copying",
			input,
			"struct_lu_nested_call_arg",
			"30",
			{ raw: true },
		);
		test("free-call argument nested in an expression transfers instead of deep-copying (checks)", () => {
			// `acc = acc + consume(src.copy())`: the hoisted `_param_N` temp rides
			// on the CALL node itself (a nested call's promote_allocations lands
			// there, not on the statement), so the walk must frame it from the
			// call — the rewrite splices it and stamps the bare `mv src` donor.
			// (0+1+2+3+4)*3 = 30
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			expect(result.code).not.toMatch(/Rec_copy\(&/);
		});
	}

	{
		// Same shape through the ACCESS path: the hoisted temp lands on the
		// whole `u.eat(src.copy())` access node, and the rewrite moves the
		// access_func's parameter. The callee consumes the mv param (the
		// method teardown both backends implement).
		// (0+100)+(1+100)+(2+100)+(3+100) = 406
		const input = `
import System

mv struct Rec {
	mv name = ""
	var n = 0
}

mv struct Util {
	var tag = 0
	func eat = (ref self, mv Rec r, out int) {
		return r.n + self.tag
	}
}

pub func main = (Init init) {
	var u = Util()
	u.tag = 100
	var acc = 0
	var int i = 0
	while i < 4 {
		var src = Rec()
		src.name = "r\\{i}"
		src.n = i
		acc = acc + u.eat(src.copy())
		i += 1
	}
	Console.write("\\{acc}")
}
`;
		batch.test(
			"method-call argument nested in an expression transfers instead of deep-copying",
			input,
			"struct_lu_nested_method_arg",
			"406",
			{ raw: true },
		);
		test("method-call argument nested in an expression transfers instead of deep-copying (checks)", () => {
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			expect(result.code).not.toMatch(/Rec_copy\(&src\)/);
		});
	}

	{
		// The value argument is index 1 (past the key): the same hoisted-temp
		// splice applies, with Map.set's `mv TV value` as the taker. The
		// read-back is the plain owning read — an owning read of a
		// user-struct-valued Map returns an independent copy (the load
		// specialization owns its string fields).
		// (0+7+14+21) + 4*2 = 42 + 8 = 50
		const input = `
import System

mv struct Rec {
	mv name = ""
	var n = 0
}

pub func main = (Init init) {
	var map = Map<int, Rec>()
	var acc = 0
	var int i = 0
	while i < 4 {
		var src = Rec()
		src.name = "r\\{i}"
		src.n = i * 7
		map.set(i, src.copy())
		i += 1
	}
	while i > 0 {
		i -= 1
		acc = acc + map.get(i).n + map.get(i).name.length
	}
	Console.write("\\{acc}")
}
`;
		batch.test(
			"Map.set two-argument store transfers instead of deep-copying",
			input,
			"struct_lu_map_set",
			"50",
			{ raw: true },
		);
		test("Map.set two-argument store transfers instead of deep-copying (checks)", () => {
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			// (The Map<int, Rec> monos still call Rec_copy inside the library
			// copies — the pin is the donor site, not the definitions.)
			expect(result.code).not.toMatch(/Rec_copy\(&src\)/);
		});
	}

	{
		// The read of src.n sits after the call inside the same statement's
		// wider expression — beyond the call's boundary, so the classify
		// refuses and the copy stays.
		// Emission-level pin only: the keep means the program then reads a
		// still-owned src — 6 + 6 = 12. build_and_check_output asserts the
		// readback; here we assert the rewrite decision.
		const input = `
import System

mv struct Rec {
	mv name = ""
	var n = 0
}

func consume = (mv Rec r, out int) {
	return r.n
}

pub func main = (Init init) {
	var src = Rec()
	src.name = "r"
	src.n = 6
	var acc = consume(src.copy()) + src.n
	Console.write("\\{acc}")
}
`;
		batch.test(
			"nested-expression guard: a sibling/later read of the donor keeps the copy",
			input,
			"struct_lu_nested_guard",
			"12",
			{ raw: true },
		);
		test("nested-expression guard: a sibling/later read of the donor keeps the copy (checks)", () => {
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			expect(result.code).toMatch(/Rec_copy\(&src\)/);
		});
	}

	test("the kill-switch restores a nested site's hoisted temp on rebuild", () => {
		const input = `
import System

mv struct Rec {
	mv name = ""
	var n = 0
}

func consume = (mv Rec r, out int) {
	return r.n
}

pub func main = (Init init) {
	var src = Rec()
	src.n = 4
	var acc = 1 + consume(src.copy())
	Console.write("\\{acc}")
}
`;
		const parsed = parse_program(input);
		expect(parsed.errors).toEqual([]);

		const moved = build(parsed.root, { arch: "c" });
		expect(moved.errors ?? []).toEqual([]);
		expect(moved.code).not.toMatch(/Rec_copy\(&/);

		set_move_on_last_use_enabled(false);
		try {
			const copied = build(parsed.root, { arch: "c" });
			expect(copied.errors ?? []).toEqual([]);
			expect(copied.code).toMatch(/Rec_copy\(&src\)/);
		} finally {
			set_move_on_last_use_enabled(true);
		}

		// Switching back on re-fires the rewrite (the spliced temp is
		// re-inserted into the call node's own allocations array).
		const again = build(parsed.root, { arch: "c" });
		expect(again.errors ?? []).toEqual([]);
		expect(again.code).not.toMatch(/Rec_copy\(&/);
	});
});

describe("struct move-on-last-use: guards keep the deep copy", () => {
	{
		const input = `
import System

mv struct Pair {
	mv name = ""
	var a = 0
}

pub func main = (Init init) {
	var p1 = Pair()
	p1.name = "hello"
	var p2 = p1.copy()
	Console.write("\\{p2.name}/\\{p1.name}")
}
`;
		batch.test(
			"a later read of the donor keeps the copy",
			input,
			"struct_lu_later_read",
			"hello/hello",
			{ raw: true },
		);
		test("a later read of the donor keeps the copy (checks)", () => {
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			expect(result.code).toMatch(/Pair_copy\(&p1\)/);
		});
	}

	{
		const input = `
import System

mv struct Pair {
	mv name = ""
	var a = 0
}

pub func main = (Init init) {
	var keep = Pair()
	keep.name = "k"
	var acc = 0
	var int i = 0
	while i < 3 {
		var d = keep.copy()
		acc = acc + d.a
		i += 1
	}
	Console.write("\\{acc}\\{keep.name}")
}
`;
		batch.test(
			"a back-edge re-read of an outer-binding donor keeps the copy",
			input,
			"struct_lu_back_edge",
			"0k",
			{ raw: true },
		);
		test("a back-edge re-read of an outer-binding donor keeps the copy (checks)", () => {
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			expect(result.code).toMatch(/Pair_copy\(&keep\)/);
		});
	}

	test("self-assignment keeps the copy (the RHS reads the target)", () => {
		const input = `
import System

mv struct Pair {
	mv name = ""
	var a = 0
}

pub func main = (Init init) {
	var p = Pair()
	p.name = "self"
	p = p.copy()
	Console.write(p.name)
}
`;
		// Emission-level pin: a plain `p = p.copy()` reads the target, so the
		// copy must be KEPT (never rewritten to a transfer). The emission is
		// audit-clean too — the copy materializes into a temp before the
		// displaced reclaim (test/memory_leaks.test.ts pins the run).
		const parsed = parse_program(input);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "c" });
		expect(result.errors ?? []).toEqual([]);
		expect(result.code).toMatch(/Pair_copy\(&p\)/);
	});

	{
		const input = `
import System

mv struct Rec {
	mv name = ""
	var n = 0
}

func probe = (mv Rec r, out int) {
	var d = r.copy()
	return d.n
}

pub func main = (Init init) {
	const c = Rec()
	var d1 = c.copy()
	var d2 = Rec()
	d2.n = 5
	Console.write("\\{d1.n}\\{probe(mv d2)}")
}
`;
		batch.test(
			"a const donor and a param donor keep the copy",
			input,
			"struct_lu_const_param",
			"05",
			{ raw: true },
		);
		test("a const donor and a param donor keep the copy (checks)", () => {
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			// The const-donor site keeps its copy; the param-donor site (inside
			// probe, where the mv param is a pointer) keeps its copy too.
			expect(result.code).toMatch(/Rec_copy\(&c\)/);
			expect(result.code).toMatch(/Rec_copy\(r\)/);
		});
	}

	{
		const input = `
import System

mv struct Rec {
	mv name = ""
	var n = 0
}

func make = (int i, out Rec) {
	var src = Rec()
	src.name = "r\\{i}"
	src.n = i
	var r = src.copy()
	Console.write("\\{src.n}")
	return r
}

pub func main = (Init init) {
	Console.write("\\{make(3).n}")
}
`;
		batch.test(
			"return-site guard: a later read of the donor keeps the copy",
			input,
			"struct_lu_return_guard",
			"33",
			{ raw: true },
		);
		test("return-site guard: a later read of the donor keeps the copy (checks)", () => {
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			expect(result.code).toMatch(/Rec_copy\(&src\)/);
		});
	}

	{
		const input = `
import System

mv struct Rec {
	mv name = ""
	var n = 0
}

pub func main = (Init init) {
	var list = List<Rec>()
	var src = Rec()
	src.n = 4
	list.push(src.copy())
	Console.write("\\{src.n}")
	Console.write("\\{list.pop().n}")
}
`;
		batch.test(
			"container-store guard: a later read of the donor keeps the copy",
			input,
			"struct_lu_push_guard",
			"44",
			{ raw: true },
		);
		test("container-store guard: a later read of the donor keeps the copy (checks)", () => {
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			expect(result.code).toMatch(/Rec_copy\(&src\)/);
		});
	}

	{
		// The kept copy is a real deep copy whose displaced seed must be
		// reclaimed at the store (audit on: the displaced h.r.name free runs
		// exactly once and the copy's strdup is released at scope exit).
		const input = `
import System

mv struct Rec {
	mv name = ""
	var n = 0
}

mv struct Holder {
	mv r = Rec()
	var tag = 0
}

pub func main = (Init init) {
	var h = Holder()
	h.tag = 5
	var src = Rec()
	src.n = 2
	h.r = src.copy()
	Console.write("\\{src.n}\\{h.r.n + h.tag}")
}
`;
		batch.test(
			"field-store guard: a later read of the donor keeps the copy",
			input,
			"struct_lu_field_guard",
			"27",
			{ raw: true },
		);
		test("field-store guard: a later read of the donor keeps the copy (checks)", () => {
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			expect(result.code).toMatch(/Rec_copy\(&src\)/);
		});
	}

	{
		const input = `
import System

pub func main = (Init init) {
	var list = List<int>()
	list.push(7)
	var dst = list.copy()
	Console.write("\\{dst.pop()}\\{list.pop()}")
}
`;
		batch.test(
			"container-donor guard: a later read of the list keeps the copy",
			input,
			"struct_lu_list_guard",
			"77",
			{ raw: true },
		);
		test("container-donor guard: a later read of the list keeps the copy (checks)", () => {
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			expect(result.code).toMatch(/List_int_copy\(&list\)/);
		});
	}

	{
		const input = `
import System

mv struct Pair {
	mv name = ""
	var a = 0
}

pub func main = (Init init) {
	var p1 = Pair()
	p1.name = "x"
	#if META.arch == "c" {
		#raw {
			(void)0;
		}
	}
	#if META.arch == "aarch64" {
		#raw {
			mov x0, x1
		}
	}
	var p2 = p1.copy()
	Console.write("\\{p2.name}")
}
`;
		batch.test(
			"a raw body in the copy's own function refuses every rewrite",
			input,
			"struct_lu_raw_refusal",
			"x",
			{ raw: true },
		);
		test("a raw body in the copy's own function refuses every rewrite (checks)", () => {
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			expect(result.code).toMatch(/Pair_copy\(&p1\)/);
		});
	}
});

describe("struct move-on-last-use: lowering shape", () => {
	test("C backend lowers the last-use copy as the plain transfer", () => {
		const parsed = parse_program(LOOP_DONOR);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "c" });
		expect(result.errors ?? []).toEqual([]);
		const code = result.code ?? "";
		// The synthesized deep copy is still emitted (its definition is
		// unconditional) but nothing calls it from the loop body.
		expect(code).toContain("struct Row Row_copy(struct Row *self)");
		expect(code).not.toMatch(/Row_copy\(&/);
		// The transfer is the explicit-mv lowering: the plain byte copy from
		// the donor, and the donor's own auto-free spliced away (it owns
		// nothing after the transfer).
		expect(code).toContain("struct Row dst = src;");
		expect(code).toMatch(
			/struct Row dst = src;\n[\s\S]*?if \(!_mv_owns_dst\) \{ nomen_free\(dst\.name\.ptr\);/,
		);
		expect(code).not.toMatch(/if \(!_mv_owns_src\) \{ nomen_free\(src\.name\.ptr\);/);
	});

	test("aarch64 backend lowers the last-use copy as the word-copy transfer", () => {
		const parsed = parse_program(LOOP_DONOR, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		expect(result.errors ?? []).toEqual([]);
		const code = result.code ?? "";
		expect(code).not.toContain("bl Row_copy");
	});

	test("the kill-switch restores the deep copy on rebuild", () => {
		const parsed = parse_program(LOOP_DONOR);
		expect(parsed.errors).toEqual([]);

		const moved = build(parsed.root, { arch: "c" });
		expect(moved.errors ?? []).toEqual([]);
		expect(moved.code).not.toMatch(/Row_copy\(&/);

		set_move_on_last_use_enabled(false);
		try {
			const copied = build(parsed.root, { arch: "c" });
			expect(copied.errors ?? []).toEqual([]);
			expect(copied.code).toMatch(/Row_copy\(&src\)/);
		} finally {
			set_move_on_last_use_enabled(true);
		}

		// Switching back on re-fires the rewrite (idempotent across builds
		// of the same shared AST).
		const again = build(parsed.root, { arch: "c" });
		expect(again.errors ?? []).toEqual([]);
		expect(again.code).not.toMatch(/Row_copy\(&/);
	});
});

describe("struct move-on-last-use: scanner receipt", () => {
	test("the scanner reports last-use struct copy sites", () => {
		const parsed = parse_program(LOOP_DONOR);
		expect(parsed.errors).toEqual([]);
		const sites = scan_last_use_string_moves(parsed.root);
		expect(sites.map((s) => s.desc)).toEqual(["var dst = src.copy()"]);
	});

	test("guarded shapes report nothing", () => {
		const guarded = `
import System

mv struct Pair {
	mv name = ""
	var a = 0
}

pub func main = (Init init) {
	var p1 = Pair()
	p1.name = "hello"
	var p2 = Pair()
	p2 = p1.copy()
	Console.write_line(p1.name)
	var int i = 0
	var keep = Pair()
	keep.name = "k"
	while i < 3 {
		var d = keep.copy()
		i += 1
	}
	Console.write_line(keep.name)
}
`;
		const parsed = parse_program(guarded);
		expect(parsed.errors).toEqual([]);
		expect(scan_last_use_string_moves(parsed.root)).toHaveLength(0);
	});
});
