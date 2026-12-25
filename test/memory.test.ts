import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, describe, test } from "vite-plus/test";

import { run_test_file } from "../cli/src/test.ts";
import build from "../src/build";
import check_output from "./check_output.ts";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

describe("memory_double_free", () => {
	const batch = output_batch("memory_double_free");

	describe("memory double free", () => {
		batch.test(
			"assigning heap string to another does not double-free",
			`
var int x = 1
var int y = 2
var string s = x.to_string()
var string t = y.to_string()
t = s.copy()
Console.write(s)
Console.write(t)
`,
			"dfree_assign_heap_string",
			"11",
		);

		batch.test(
			"returning heap string is not use-after-free",
			`
func make_greeting = (int x, out string) {
  var string s = x.to_string()
  return s
}
var string result = make_greeting(42)
Console.write(result)
`,
			"dfree_return_heap_string",
			"42",
		);

		batch.test(
			"reassigning heap string to literal does not free non-heap pointer",
			`
var int x = 42
var string s = x.to_string()
s = "literal"
Console.write(s)
`,
			"dfree_reassign_to_literal",
			"literal",
		);

		batch.test(
			"reassigning heap string frees old value",
			`
var int a = 1
var int b = 2
var string s = a.to_string()
s = b.to_string()
Console.write(s)
`,
			"dfree_reassign_leaks_old",
			"2",
		);

		batch.test(
			"struct with string field does not leak on destroy",
			`
mv struct Named {
  var int id
  mv string name
}

var int id = 1
var string name = 42.to_string()
var Named n = Named(id, mv name)
Console.write("\\{n.id}")
`,
			"dfree_struct_string_field",
			"1",
		);

		batch.test(
			"break does not leak heap string in loop body",
			`
var int i = 0
while i < 3 {
  var string s = i.to_string()
  if i == 1 {
    i += 1
    break
  }
  Console.write(s)
  i += 1
}
Console.write("done")
`,
			"leak_break_heap_string",
			"0done",
		);

		batch.test(
			"continue does not leak heap string in loop body",
			`
var int i = 0
while i < 3 {
  var string s = i.to_string()
  i += 1
  if i == 2 {
    continue
  }
  Console.write(s)
}
Console.write("done")
`,
			"leak_continue_heap_string",
			"02done",
		);

		batch.test(
			"aliasing heap string via declaration then reassigning original is not UAF",
			`
var string a = 42.to_string()
var string b = a.copy()
a = "literal"
Console.write(b)
`,
			"uaf_alias_then_reassign",
			"42",
		);

		batch.test(
			"assigning heap string to another variable does not leak old value",
			`
var string s = 42.to_string()
mv string t = s
Console.write(t)
`,
			"leak_alias_declaration",
			"42",
		);

		{
			const input = `
mv struct Resource {
  var int handle

  func #destroy = (ref self) {
    self.handle = -1
  }
}

var int i = 0
while i < 3 {
  var Resource r = Resource(i)
  if i == 1 {
    i += 1
    break
  }
  i += 1
}
Console.write("done")
`;
			batch.test("break runs struct destroy in loop", input, "leak_break_struct_destroy", "done");
			test("break runs struct destroy in loop (checks)", () => {
				const parsed = parse_with_imports(input, { arch: "aarch64" });
				const result = build(parsed.root, { arch: "aarch64", audit: true });
				expect(parsed.errors).toEqual([]);
				expect(result.code).toContain("bl Resource_destroy");
				expect(result.code.match(/bl Resource_destroy/g)?.length).toBe(2);
			});
		}

		{
			const input = `
mv struct Resource {
  var int handle

  func #destroy = (ref self) {
    self.handle = -1
  }
}

var int i = 0
while i < 3 {
  var Resource r = Resource(i)
  i += 1
  if i == 2 {
    continue
  }
}
Console.write("done")
`;
			batch.test(
				"continue runs struct destroy in loop",
				input,
				"leak_continue_struct_destroy",
				"done",
			);
			test("continue runs struct destroy in loop (checks)", () => {
				const parsed = parse_with_imports(input, { arch: "aarch64" });
				expect(parsed.errors).toEqual([]);
				const result = build(parsed.root, { arch: "aarch64", audit: true });
				expect(result.code).toContain("bl Resource_destroy");
				expect(result.code.match(/bl Resource_destroy/g)?.length).toBe(2);
			});
		}

		batch.test(
			"assigning class to another does not double-free",
			`
mv struct Box {
  var int value
}

var Box s = Box(1)
var Box t = Box(2)
t = mv s swap Box(0)
Console.write("\\{s.value}")
Console.write("\\{t.value}")
`,
			"dfree_assign_class",
			"01",
		);

		batch.test(
			"returning class is not use-after-free",
			`
mv struct Box {
  var int value
}

func make_box = (int x, out Box) {
  var Box b = Box(x)
  return b
}
var Box result = make_box(42)
Console.write("\\{result.value}")
`,
			"dfree_return_class",
			"42",
		);

		{
			const input = `
mv struct Box {
  var int value
}

func get_box = (int x, out Box) {
  var Box b = Box(x)
  if x == 42 {
    return b
  }
  return b
}
var Box result = get_box(42)
Console.write("\\{result.value}")
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			const result = build(parsed.root, { arch: "aarch64", audit: true });
			batch.test(
				"returning class from nested scope frees old instance",
				input,
				"dfree_class_nested_scope_leaks",
				"42",
			);
			test("returning class from nested scope frees old instance (checks)", () => {
				expect(parsed.errors).toEqual([]);
				expect(result.code).toContain("bl _nomen_free_wrap");
				// The tiny constructor may be spliced at its call (asm_leaf_call_inline.ts);
				// its definition is always emitted.
				expect(result.code).toContain("Box_init:");
			});
		}

		batch.test(
			"break does not leak class in loop body",
			`
mv struct Box {
  var int value
}

var int i = 0
while i < 3 {
  var Box b = Box(i)
  if i == 1 {
    i += 1
    break
  }
  Console.write("\\{b.value}")
  i += 1
}
Console.write("done")
`,
			"leak_break_class",
			"0done",
		);

		batch.test(
			"continue does not leak class in loop body",
			`
mv struct Box {
  var int value
}

var int i = 0
while i < 3 {
  var Box b = Box(i)
  i += 1
  if i == 2 {
    continue
  }
  Console.write("\\{b.value}")
}
Console.write("done")
`,
			"leak_continue_class",
			"02done",
		);

		batch.test(
			"aliasing class via declaration then reassigning original is not UAF",
			`
mv struct Cell {
  var int value
}

var Box<Cell> a = Box<Cell>(Cell(42))
ref Box<Cell> b = a
a = Box<Cell>(Cell(99))
Console.write("\\{b.value}")
`,
			"uaf_class_alias_then_reassign",
			"42",
		);

		batch.test(
			"assigning class to another variable does not leak old value",
			`
mv struct Cell {
  var int value
}

var Box<Cell> s = Box<Cell>(Cell(42))
ref Box<Cell> t = s
Console.write("\\{t.value}")
`,
			"leak_class_alias_declaration",
			"42",
		);

		batch.test(
			"reassigning struct from self method call does not double-free buffer",
			`
var BigInt k = BigInt()
k = BigInt(1)
var BigInt k2 = BigInt()
k2 = BigInt(2)
k = BigInt(3)
var int d = k.to_digit()
Console.write(d.to_string())
`,
			"dfree_struct_self_method_reassign",
			"3",
		);

		batch.test(
			"struct reassignment in loop does not double-free buffer",
			`
var BigInt k = BigInt()
var int i = 0
while i < 3 {
	k = BigInt(i)
	var int d = k.to_digit()
	Console.write(d.to_string())
	i += 1
}
`,
			"dfree_struct_loop_reassign",
			"012",
		);

		batch.test(
			"class field access borrow is not destroyed",
			`
mv struct Box {
  var int value
}

mv struct Holder {
  mv Box box
}

func get_value = (ref Holder h, out int) {
  var Box b = mv h.box swap Box(0)
  return b.value
}

var Box box = Box(42)
var Holder h = Holder(mv box)
var int v = get_value(ref h)
Console.write("\\{v}")
`,
			"dfree_class_field_borrowed_ref",
			"42",
		);
	});

	describe("returning a borrowed string", () => {
		// Regression: a function that returns a string it does NOT own — a
		// parameter passed through, a borrow-initialized local, a container
		// `.at(i)` result, or a literal local — handed the caller a non-owned
		// pointer. The C backend strdup's every string return so the caller can
		// free it, but it missed bare-variable/borrow-accessor returns; the
		// aarch64 backend classifies a function as heap-returning via an AST walk,
		// but `value_is_owned_string` treated every non-literal variable as owned.
		// Both crashed (the caller freed a borrowed/static pointer).

		batch.test(
			"returning a string parameter",
			`
func echo = (string s, out string) {
  return s
}
const string r = echo("hello")
Console.write(r)
`,
			"dfree_return_param",
			"hello",
		);

		batch.test(
			"returning a borrow-initialized local",
			`
func first_or = (List<string> xs, string fallback, out string) {
  if xs.length > 0 {
    const string t = xs.at(0)
    return t
  }
  return fallback
}
var List<string> names = List<string>()
names.push("zebra")
const string r = first_or(names, "none")
Console.write(r)
`,
			"dfree_return_borrow_local",
			"zebra",
		);

		batch.test(
			"returning a container .at directly",
			`
func first_or = (List<string> xs, string fallback, out string) {
  if xs.length > 0 {
    return xs.at(0)
  }
  return fallback
}
var List<string> names = List<string>()
names.push("ok")
const string r = first_or(names, "none")
Console.write(r)
`,
			"dfree_return_at_direct",
			"ok",
		);

		batch.test(
			"returning a literal local",
			`
func label = (int n, out string) {
  if n > 0 {
    const string pos = "positive"
    return pos
  }
  const string zero = "zero"
  return zero
}
const string r = label(5)
Console.write(r)
`,
			"dfree_return_literal_local",
			"positive",
		);

		// `s` is an owned heap string (from to_string); returning it transfers
		// ownership to the caller. It must not be strdup'd (that would leak the
		// original) and must not be freed at the callee's scope exit.
		batch.test(
			"returning an owned local still does not leak or double-free",
			`
func make_greeting = (int x, out string) {
  var string s = x.to_string()
  if x == 42 {
    return s
  }
  return s
}
var string result = make_greeting(42)
Console.write(result)
`,
			"dfree_return_owned_no_leak",
			"42",
		);
	});

	describe("returning a container borrow (backend parity)", () => {
		// Regression for the "Backend divergence: returning a container borrow"
		// follow-up: on the C backend a function returning `xs.at(i)` handed the
		// caller an independent (strdup'd) copy, while the aarch64 backend passed
		// the raw borrow through — tied to the receiver's storage (the result
		// observed later mutations of the source container). The aarch64 backend
		// now normalizes container-borrow returns at the return site (a strdup,
		// mirroring the C backend's boundary-strdup), so both backends hand the
		// caller an owned copy. Pinned by mutating the source container after the
		// call: the result keeps the ORIGINAL element value on both backends
		// (pre-fix aarch64 printed the replacement — the borrow aliased the slot,
		// which `set` frees and refills).

		batch.test(
			"returning a container .at directly yields an independent copy",
			`
func pick = (List<string> xs, out string) {
	var int i = 0
	if i >= 0 && i < xs.length {
		return xs.at(i)
	}
	return "none"
}
var List<string> names = List<string>()
names.push("zebra")
const string r = pick(names)
var int j = 0
if j >= 0 && j < names.length {
	names.set(j, "viper")
}
Console.write(r)
`,
			"dfree_return_at_copy",
			"zebra",
		);

		batch.test(
			"returning a borrow-initialized local yields an independent copy",
			`
func pick_via_local = (List<string> xs, out string) {
	var int i = 0
	if i >= 0 && i < xs.length {
		const string t = xs.at(i)
		return t
	}
	return "none"
}
var List<string> names = List<string>()
names.push("zebra")
const string r = pick_via_local(names)
var int j = 0
if j >= 0 && j < names.length {
	names.set(j, "viper")
}
Console.write(r)
`,
			"dfree_return_borrow_local_copy",
			"zebra",
		);

		// The heap classification is whole-function: once ANY return is owned
		// (the `.at` here), the caller frees EVERY result — so the parameter
		// fallback branch must be copied too, not passed through raw.
		batch.test(
			"a borrow fallback alongside a container borrow is also normalized",
			`
func first_or = (List<string> xs, string fallback, out string) {
	var int i = 0
	if i >= 0 && i < xs.length {
		return xs.at(i)
	}
	return fallback
}
var List<string> names = List<string>()
const string r = first_or(names, "none")
Console.write(r)
`,
			"dfree_return_at_param_fallback",
			"none",
		);

		batch.test(
			"returning a container borrow via match yields an independent copy",
			`
func pick_match = (List<string> xs, int c, out string) {
	var int i = 0
	if i >= 0 && i < xs.length {
		return match c {
			case 1 -> xs.at(i)
			case _ -> "none"
		}
	}
	return "none"
}
var List<string> names = List<string>()
names.push("zebra")
const string r = pick_match(names, 1)
var int j = 0
if j >= 0 && j < names.length {
	names.set(j, "viper")
}
Console.write(r)
`,
			"dfree_return_at_match_copy",
			"zebra",
		);

		// `get` is `ref out`: it lends the slot. A `.copy()` owns its bytes,
		// so the displaced value's free doesn't reach it.
		batch.test(
			"Map<string> get copied with .copy() outlives a set",
			`
var Map<int, string> m = Map<int, string>()
m.set(1, "zebra")
const string r = m.get(1).copy()
m.set(1, "viper")
Console.write(r)
`,
			"dfree_map_get_copy",
			"zebra",
		);

		test("a Map<string> get borrow held past a set is rejected", () => {
			const parsed = parse_with_imports(`
var Map<int, string> m = Map<int, string>()
m.set(1, "zebra")
const string r = m.get(1)
m.set(1, "viper")
Console.write(r)
`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"Borrow 'r' was invalidated by a mutation of its owner of 'm'; re-fetch it after the mutation",
			]);
		});

		// `.at`'s own body keeps the borrow: `List<string>.at` is named `at`,
		// one of the call-site borrow accessors, so it does NOT strdup (its
		// callers treat the result as a non-owned borrow and never free it —
		// a copy would leak under the audit detector).
		batch.test(
			"the accessor itself still returns a borrow (no copy leaked)",
			`
var List<string> names = List<string>()
names.push("zebra")
var int i = 0
if i >= 0 && i < names.length {
	const string s = names.at(i)
	Console.write(s)
}
`,
			"dfree_at_still_borrow",
			"zebra",
		);

		// Same whole-function rule: `maybe_render` is heap-returning (the
		// to_string branch), so the caller frees EVERY result — the field
		// branch must copy its borrow instead of handing over storage that
		// belongs to the struct (a rodata literal here, which free rejects).
		batch.test(
			"a field borrow return alongside a heap branch is normalized",
			`
mv struct Named {
	mv string name
}
func maybe_render = (Named n, int c, out string) {
	if c > 0 {
		return n.name.copy()
	}
	return c.to_string()
}
var Named n = Named("ann")
const string r = maybe_render(n, 1)
Console.write(r)
`,
			"dfree_return_field_mixed",
			"ann",
		);
	});

	describe("container ownership across function boundaries", () => {
		// Regression for the "RAII double-free when the same class instance is
		// referenced by two lists" roadblock. Previously: `dels.push(src.at(i))`
		// silently compiled and crashed at runtime (SIGABRT) — both lists freed
		// the same class pointer on destroy. The checker now rejects the
		// shared-ownership pattern at compile time (see test/uaf-via-container),
		// and the CORRECT pattern (`pop` to extract ownership) round-trips a
		// class across a function boundary with no leak and no double-free.

		// Items pushed with values 0, 1, 2; popped in reverse; sum is 0+1+2 = 3.
		batch.test(
			"pop transfers ownership across a function boundary (no double-free)",
			`
mv struct Item { var int value = 0 }
func fill = (ref List<Item> items, int n) {
  var int i = 0
  while i < n {
    var Item x = Item()
    x.value = i
    items.push(mv x)
    i = i + 1
  }
}
func drain = (ref List<Item> src, out List<Item>) {
  var List<Item> dst = List<Item>()
  while src.length > 0 {
    dst.push(src.pop())
  }
  return dst
}
var List<Item> units = List<Item>()
fill(ref units, 3)
var List<Item> moved = drain(ref units)
var int sum = 0
var int i = 0
while i < moved.length {
  sum = sum + moved.at(i).value
  i = i + 1
}
Console.write("\\{sum}")
`,
			"dfree_pop_across_fn",
			"3",
		);
	});
});

describe("memory_errors", () => {
	const batch = output_batch("memory_errors");

	function extract_main(asm: string): string {
		const start = asm.indexOf("_main:\n");
		const ret = asm.indexOf("\nret\n", start);
		return start >= 0 && ret >= 0 ? asm.substring(start, ret + 5) : "";
	}

	describe("memory errors", () => {
		describe("runtime bugs (codegen issues)", () => {
			batch.test(
				"reassigning struct variable frees old Buffer.data",
				`
var List<int> a = List<int>()
a.push(1)
a.push(2)
a = List<int>()
a.push(3)
const int v = a.pop()
Console.write("\\{v}")
`,
				"leak_reassign",
				"3",
			);

			test("early return runs Buffer.destroy and audit_check", async () => {
				const input = `
var List<int> a = List<int>()
a.push(1)
a.push(2)
// A runtime condition: with \`if true\` the code after the if is
// unreachable and the jump threading pass removes it (and the jump).
if a.length > 1 {
	return
}
a.push(3)
`;
				const parsed = parse_with_imports(input, { arch: "aarch64" });
				expect(parsed.errors).toEqual([]);
				const result = build(parsed.root, { arch: "aarch64", audit: true });
				const main_asm = extract_main(result.code);

				const jumpIdx = main_asm.indexOf("b .return_0");
				const auditIdx = main_asm.indexOf("bl _nomen_audit_check");
				expect(jumpIdx).toBeGreaterThan(0);
				expect(auditIdx).toBeGreaterThan(jumpIdx);
				// The early `return` inside the if must run the outer scope's
				// Buffer cleanup BEFORE jumping to the return label (it used to
				// leak — the destroy only existed on the fall-through path), and
				// the fall-through keeps its own destroy after the if.
				const destroyIdx = main_asm.indexOf("bl Buffer_int_destroy");
				const last_destroy_idx = main_asm.lastIndexOf("bl Buffer_int_destroy");
				expect(destroyIdx).toBeGreaterThan(0);
				expect(destroyIdx).toBeLessThan(jumpIdx);
				expect(last_destroy_idx).toBeGreaterThan(jumpIdx);
			});

			batch.test(
				"assigning struct frees old Buffer.data",
				`
var List<int> a = List<int>()
a.push(1)
var List<int> b = List<int>()
b.push(2)
b = mv a
const int v = b.pop()
Console.write("\\{v}")
`,
				"leak_field_assign",
				"1",
			);

			batch.test(
				"returning local struct with owned Buffer from function",
				`
func make_list = (out List<int>) {
	var List<int> list = List<int>()
	list.push(42)
	return list
}
var List<int> a = make_list()
const int v = a.pop()
Console.write("\\{v}")
`,
				"uaf_return_local_struct",
				"42",
			);
		});

		describe("class field ownership (compile errors)", () => {
			test("class aliasing is allowed when spelled with ref", () => {
				const input = `
mv struct Cell {
	var int value
}
mv struct Holder {
	mv Box<Cell> content
}
var Box<Holder> h1 = Box<Holder>(Holder(mv Box<Cell>(Cell(42))))
ref Box<Holder> h2 = h1
Console.write("\\{h1.content.value}")
`;
				const parsed = parse_with_imports(input, { arch: "aarch64" });
				expect(parsed.errors).toEqual([]);
			});

			test("unspelled class aliasing is an error (must say ref/mv/copy)", () => {
				const input = `
mv struct Cell {
	var int value
}
mv struct Holder {
	mv Box<Cell> content
}
var Box<Holder> h1 = Box<Holder>(Holder(mv Box<Cell>(Cell(42))))
var Box<Holder> h2 = h1
Console.write("\\{h1.content.value}")
`;
				const parsed = parse_with_imports(input, { arch: "aarch64" });
				expect(parsed.errors.map((e) => e.message)).toContainEqual(
					expect.stringContaining("'h1' is aliased"),
				);
			});

			test("cannot assign mv field from another owner", () => {
				const input = `
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
var Holder h1 = Holder(mv Box(1))
var Holder h2 = Holder(mv Box(2))
h1.content = h2.content
`;
				const parsed = parse_with_imports(input, { arch: "aarch64" });
				expect(parsed.errors.length).toBeGreaterThan(0);
				expect(parsed.errors.map((e) => e.message)).toContainEqual(
					expect.stringContaining("cannot"),
				);
			});

			test("cannot mv out of a borrowed class field", () => {
				const input = `
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
func rehome = (Holder h1) {
	var Holder h2 = Holder(mv h1.content)
}
`;
				const parsed = parse_with_imports(input, { arch: "aarch64" });
				expect(parsed.errors.length).toBeGreaterThan(0);
				expect(parsed.errors.map((e) => e.message)).toContainEqual(
					expect.stringContaining("cannot"),
				);
			});

			batch.test(
				"reading class field from class is allowed",
				`
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
var Holder h = Holder(mv Box(42))
Console.write("\\{h.content.value}")
`,
				"ok_read_field",
				"42",
			);

			test("cannot copy a struct that owns a mv field by value", () => {
				const input = `
mv struct Cell {
	var int value
}
mv struct Holder {
	mv Box<Cell> content
}
var Box<Holder> h1 = Box<Holder>(Holder(mv Box<Cell>(Cell(1))))
var Box<Holder> h2 = h1
`;
				const parsed = parse_with_imports(input, { arch: "aarch64" });
				expect(parsed.errors.length).toBeGreaterThan(0);
				expect(parsed.errors.map((e) => e.message)).toContainEqual(
					expect.stringContaining("'h1' is aliased"),
				);
			});
		});
	});

	// Nomen has two kinds of `#destroy`, and only one makes a struct uncopyable:
	//
	//   - Owning (resource-releasing): the #destroy calls into a raw asm/C block to
	//     release a heap allocation or system handle (Buffer frees its `data`, File
	//     calls fclose, HandleBuffer frees each element). A byte-copy would duplicate
	//     that ownership, so both copies release the same resource on cleanup -- a
	//     double-free. These structs may not be copied from a variable.
	//
	//   - Copyable (benign): the #destroy only resets Nomen fields (e.g. Token sets
	//     `self.id = 0`). The struct is a plain value type with a cleanup hook; each
	//     independent copy runs the harmless hook at its own scope exit. These copy
	//     freely.
	//
	// The detector (`is_owning_struct_type` in src/check/utils/ownership.ts) tells
	// them apart by whether the #destroy contains a `raw` node: every real resource
	// release in Nomen is emitted through a raw block (free/fclose/release are C/asm
	// primitives), whereas a benign hook is pure Nomen field assignment. Ownership is
	// also transitive -- a struct with a mv field (e.g. List owns a Buffer) is
	// itself mv even without its own #destroy.
	describe("mv vs copyable #destroy", () => {
		test("a struct whose #destroy frees via a raw block is mv (copy rejected)", () => {
			// Buffer.#destroy calls `free(self->data)` from a raw block.
			const input = `
var Buffer<int> a = Buffer<int>()
var Buffer<int> b = a
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors.map((e) => e.message)).toContainEqual(
				expect.stringContaining("cannot copy 'Buffer'"),
			);
		});

		test("ownership is transitive through a struct field (List owns a Buffer)", () => {
			// List has no #destroy of its own, but its Buffer field is mv, so a
			// List is mv too -- copying would share the Buffer's backing data.
			const input = `
var List<int> a = List<int>()
var List<int> b = a
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors.map((e) => e.message)).toContainEqual(
				expect.stringContaining("cannot copy 'List'"),
			);
		});

		test("a Copyable struct declaring #destroy is rejected (named fix)", () => {
			// Token's #destroy just sets self.id = 0 -- no resource release -- but
			// a destructor cannot be copyable: copies would run it once per copy.
			// The declaration is the ownership contract, so the struct must be
			// declared `mv struct` (mirrors the mv-field verifier).
			const input = `
struct Token {
	var int id

	func #destroy = (ref self) {
		self.id = 0
	}
}
var Token a = Token(1)
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors.map((e) => e.message)).toContainEqual(
				expect.stringContaining("cannot be copyable — it declares #destroy"),
			);
		});

		test("a #destroy that frees inside a switch case is still mv (copy rejected)", () => {
			// The raw free sits under a switch case — the ownership detector's AST
			// walk must see through the case list to find it, or a byte-copy of
			// Filey would double-free.
			const input = `
mv struct Filey {
	var int handle

	func #destroy = (ref self) {
		switch {
			case self.handle != 0 {
				#if META.arch == "c" {
					#raw {
						free((void*)self.handle);
					}
				}
			}
		}
	}
}
var Filey a = Filey(1)
var Filey b = a
`;
			// On the C target the release is live in the tree — the ownership
			// detector's AST walk must see through the case list to find it, or a
			// byte-copy of Filey would double-free.
			const parsed = parse_with_imports(input, { allow_user_raw: true, arch: "c" });
			expect(parsed.errors.map((e) => e.message)).toContainEqual(
				expect.stringContaining("cannot copy 'Filey'"),
			);
			// On aarch64 the C arm folded away (no free exists in this tree — the
			// copy would leak, not double-free), but the struct is just as owning:
			// the folded-raw count converges the policy across targets, so the
			// copy is rejected here too.
			const aarch64 = parse_with_imports(input, { allow_user_raw: true, arch: "aarch64" });
			expect(aarch64.errors.map((e) => e.message)).toContainEqual(
				expect.stringContaining("cannot copy 'Filey'"),
			);
		});

		// A destructor requires the single-owner form: `mv b = a` transfers
		// the value, the donor is invalid, and the scope-exit destroy runs
		// exactly once (audit clean).
		batch.test(
			"a reset-only #destroy runs once on the moved owner",
			`
mv struct Token {
	var int id

	func #destroy = (ref self) {
		self.id = 0
	}
}
var Token a = Token(7)
var Token b = mv a
Console.write("\\{b.id}")
`,
			"copyable_destroy_runs",
			"7",
		);
	});

	// A mv struct may not be byte-copied from a variable (the source and the
	// copy would both free the same backing data). The escape hatch is the `mv`
	// keyword, which transfers ownership instead of copying: the bytes still mv
	// into the destination, but the source is marked moved and skipped at cleanup,
	// so only one owner frees. `mv` works in both copy sites:
	//
	//   - declaration:   `var List<int> b = mv a`
	//   - assignment:    `b = mv a`
	//
	// Requiring `mv` on both keeps the two sites consistent (previously an
	// assignment silently moved while a declaration was rejected). A struct
	// declaring `#destroy` must be `mv struct`: the declaration is the ownership
	// contract, and a Copyable destructor is rejected.
	describe("mv-struct moves (mv keyword)", () => {
		// b takes the list; a is moved (not freed). Only b is destroyed, so the
		// backing Buffer is freed exactly once (audit clean).
		batch.test(
			"declaration `var X b = mv a` transfers ownership (no double-free)",
			`
var List<int> a = List<int>()
a.push(1)
a.push(2)
var List<int> b = mv a
const int v = b.pop()
Console.write("\\{v}")
`,
			"owning_decl_mov",
			"2",
		);

		test("assignment of a mv struct requires mv", () => {
			// Plain `b = a` is rejected for mv structs -- use `b = mv a` (or
			// `.copy()` for an independent copy). Mirrors the declaration-side rule.
			const input = `
var List<int> a = List<int>()
var List<int> b = List<int>()
b = a
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors.map((e) => e.message)).toContainEqual(
				expect.stringContaining("cannot copy 'List'"),
			);
		});
	});

	describe("memory_safety_caught", () => {
		// These tests verify that the compiler catches common memory safety violations
		// at compile time. They define the current safety boundary: what IS prevented.

		describe("compiler-caught memory safety", () => {
			test("class-type fields must use mv", () => {
				const input = `
mv struct Inner { var int x }
mv struct Outer { mv Inner child }
var Inner i = Inner(5)
var Outer o = Outer(i)
`;
				const parsed = parse_with_imports(input);
				expect(parsed.errors.length).toBeGreaterThan(0);
				expect(parsed.errors[0].message).toContain("mv");
			});

			test("returning a mv-struct param through a ref borrow is rejected", () => {
				const input = `
mv struct Box { var int v }
func borrow = (ref Box b, out Box) {
	return b
}
`;
				const parsed = parse_with_imports(input);
				// B3: a bare mv-struct param is a by-VALUE copy (returning it is
				// sound), but a `ref` borrow must not escape implicitly — the return
				// names the transfer spelling.
				expect(parsed.errors.length).toBeGreaterThan(0);
				expect(parsed.errors[0].message).toContain("mv");
			});

			test("using variable after mv is rejected", () => {
				const input = `
mv struct Box { var int v }
mv struct Holder { mv Box held }
var Box b = Box(42)
var Holder h = Holder(mv b)
Console.write("\\{b.v}\\n")
`;
				const parsed = parse_with_imports(input);
				expect(parsed.errors.length).toBeGreaterThan(0);
				expect(parsed.errors[0].message).toContain("used after mv");
			});
		});
	});

	describe("memory_unsafe_interp", () => {
		// Historical regression coverage: a type-mismatch bug in string interpolation
		// on the C backend (the `_string_interpolate_N` argument ABI). The bug is
		// FIXED; these tests pin the correct per-argument conversion.
		//
		// `src/build_c/build_root_node.ts` emits `_string_interpolate_N` with every
		// argument typed `char *argN` and a `%s` format. But Nomen lets you
		// interpolate non-string values (e.g. an `int` field/method result) directly
		// into a string literal — `"...\{some_int}..."`. The compiler is supposed to
		// convert that int to its string form first. When it doesn't, the C helper
		// receives a 4-byte `int` where it expects an 8-byte `char *`, reads past the
		// actual argument (and treats the int bits as a pointer), and crashes
		// (SIGABRT / segfault) at the `snprintf`. This is an unsafe read driven by a
		// bad cast/ABI mismatch in the generated code.
		//
		// (The aarch64 backend builds the interpolated string via _snprintf with
		// correct per-argument handling, so this is C-backend specific.)

		const C = { arch: "c" as const, platform: "macos" as const, audit: true };

		describe("unsafe: string interpolation of a non-string value (C backend)", () => {
			test("interpolating an int-valued expression renders its value", async () => {
				const input = `
const string other = "after"
Console.write_line("\\{other.length} \\{other}")
`;
				const parsed = parse_with_imports(input);
				expect(parsed.errors).toEqual([]);
				const result = build(parsed.root, C);
				await check_output("unsafe_interp_int_field", result, "5 after\n", C);
			});

			test("interpolating an int variable renders its value", async () => {
				const input = `
const int n = 42
const string other = "x"
Console.write_line("\\{n} \\{other}")
`;
				const parsed = parse_with_imports(input);
				expect(parsed.errors).toEqual([]);
				const result = build(parsed.root, C);
				await check_output("unsafe_interp_int_var", result, "42 x\n", C);
			});
		});
	});

	describe("memory_var_class_param", () => {
		describe("memory ref class param", () => {
			batch.test(
				"passing a boxed child to a ref param does not double-free",
				`
import System
mv struct Node {
	var int value = 0
	mv Box<Node>? child = null
}

func set_value = (ref Box<Node> n) {
	if n.child != null {
		set_value(ref n.child)
	}
	n.value = 42
}

pub func main = () {
	var Box<Node> root = Box<Node>(Node())
	root.child = Box<Node>(Node())
	set_value(ref root)
	Console.write("\\{root.value}")
	Console.write("\\{root.child.value}")
}
`,
				"var_class_param_borrowed_field",
				"4242",
				{ raw: true },
			);

			batch.test(
				"recursive ref param over a boxed tree does not corrupt it",
				`
import System
mv struct TreeNode {
	var int data = 0
	mv Box<TreeNode>? left = null
	mv Box<TreeNode>? right = null
}

func fill = (ref Box<TreeNode> node) {
	if node.left != null {
		fill(ref node.left)
	}
	if node.right != null {
		fill(ref node.right)
	}
	node.data = node.data + 1
}

pub func main = () {
	var Box<TreeNode> a = Box<TreeNode>(TreeNode())
	a.left = Box<TreeNode>(TreeNode())
	a.right = Box<TreeNode>(TreeNode())
	fill(ref a)
	Console.write("\\{a.data}")
	Console.write("\\{a.left.data}")
	Console.write("\\{a.right.data}")
}
`,
				"var_class_param_recursive_tree",
				"111",
				{ raw: true },
			);
		});
	});

	describe("memory_use_after_free", () => {
		describe("memory UAF", () => {
			batch.test(
				"struct with destroy: inner scope assigned to outer var",
				`
mv struct Counter {
  var int count

  func #destroy = (ref self) {
    self.count = 0
  }
}

var Counter c = Counter(0)
if 1 == 1 {
  var Counter inner = Counter(5)
  c = mv inner
}
Console.write("\\{c.count}")
`,
				"uaf_struct_scope",
				"5",
			);

			batch.test(
				"struct with destroy transfers fields on an mv move",
				`
mv struct Token {
  var int id

  func #destroy = (ref self) {
    self.id = 0
  }
}

var Token a = Token(1)
var Token b = mv a
Console.write("\\{b.id}")
Console.write("\\{b.id}")
`,
				"uaf_struct_alias",
				"11",
			);

			batch.test(
				"boxed alias with destroy reads through both names",
				`
mv struct Token {
  var int id

  func #destroy = (ref self) {
    self.id = 0
  }
}

var Box<Token> a = Box<Token>(Token(1))
ref Box<Token> b = a
Console.write("\\{a.id}")
Console.write("\\{b.id}")
`,
				"uaf_class_alias",
				"11",
			);
		});
	});
});

describe("memory_leaks", () => {
	const batch = output_batch("memory_leaks");

	describe("memory leaks", () => {
		batch.test(
			"string interpolation frees malloc'd buffer",
			`
var int x = 42
Console.write("\\{x}")
`,
			"leak_interpolate",
			"42",
		);

		batch.test(
			"int.to_string frees malloc'd buffer",
			`
var string s = 42.to_string()
Console.write(s)
`,
			"leak_to_string",
			"42",
		);

		batch.test(
			"multiple interpolations free each buffer",
			`
var int a = 1
var int b = 2
var int c = 3
Console.write("\\{a}")
Console.write("\\{b}")
Console.write("\\{c}")
`,
			"leak_multiple_interpolate",
			"123",
		);

		batch.test(
			"struct destroy frees string fields",
			`
mv struct Named {
  var int id
  mv string name
}

var int id = 1
var Named n = Named(id, "Alice")
Console.write("\\{n.id}")
`,
			"leak_struct_string_field",
			"1",
		);

		batch.test(
			"inner scope string is freed",
			`
if 1 == 1 {
  var string s = 42.to_string()
  Console.write(s)
}
Console.write("done")
`,
			"leak_scope_string",
			"42done",
		);

		batch.test(
			"bare string literal does not malloc",
			`
var int x = 42
Console.write("ok")
`,
			"leak_no_leak",
			"ok",
		);

		batch.test(
			"class interpolation frees malloc'd buffer",
			`
mv struct Box {
  var int value
}

var Box b = Box(42)
Console.write("\\{b.value}")
`,
			"leak_class_interpolate",
			"42",
		);

		batch.test(
			"multiple class instances free each allocation",
			`
mv struct Box {
  var int value
}

var Box a = Box(1)
var Box b = Box(2)
var Box c = Box(3)
Console.write("\\{a.value}")
Console.write("\\{b.value}")
Console.write("\\{c.value}")
`,
			"leak_multiple_class",
			"123",
		);

		batch.test(
			"bare string literal does not class malloc",
			`
var int x = 42
Console.write("ok")
`,
			"leak_class_no_leak",
			"ok",
		);

		batch.test(
			"array of strings from to_string frees each element",
			`
var parts = Array(1.to_string(), 2.to_string(), 3.to_string())
Console.write("\\{parts.at(0)}")
Console.write("\\{parts.at(1)}")
Console.write("\\{parts.at(2)}")
`,
			"leak_array_to_string",
			"123",
		);

		batch.test(
			"array of classes frees each element",
			`
mv struct Box {
  var int value
}

var items = Array(Box(1), Box(2), Box(3))
Console.write("\\{items.at(0).value}")
Console.write("\\{items.at(1).value}")
Console.write("\\{items.at(2).value}")
`,
			"leak_array_of_classes",
			"123",
		);

		batch.test(
			"array of classes with destroy frees each element",
			`
mv struct Resource {
  var int handle

  func #destroy = (ref self) {
    self.handle = -1
  }
}

var items = Array(Resource(1), Resource(2))
Console.write("\\{items.at(0).handle}")
Console.write("\\{items.at(1).handle}")
`,
			"leak_array_class_destroy",
			"12",
		);

		batch.test(
			"inner scope array of strings is freed",
			`
if 1 == 1 {
  var parts = Array(42.to_string(), 99.to_string())
  Console.write("\\{parts.at(0)}")
}
Console.write("done")
`,
			"leak_scope_array_strings",
			"42done",
		);

		batch.test(
			"inner scope array of classes is freed",
			`
mv struct Box {
  var int value
}

if 1 == 1 {
  var items = Array(Box(10), Box(20))
  Console.write("\\{items.at(0).value}")
}
Console.write("done")
`,
			"leak_scope_array_classes",
			"10done",
		);

		batch.test(
			"for-each over string array frees elements",
			`
var parts = Array(1.to_string(), 2.to_string())
for s of parts {
  Console.write(s)
}
`,
			"leak_foreach_string_array",
			"12",
		);

		batch.test(
			"for-each over class array frees elements",
			`
mv struct Box {
  var int value
}

var items = Array(Box(1), Box(2))
for b of items {
  Console.write("\\{b.value}")
}
`,
			"leak_foreach_class_array",
			"12",
		);

		batch.test(
			"break does not leak array string elements in loop",
			`
var int i = 0
while i < 3 {
  var parts = Array(i.to_string())
  if i == 1 {
    i += 1
    break
  }
  Console.write("\\{parts.at(0)}")
  i += 1
}
Console.write("done")
`,
			"leak_break_array_strings",
			"0done",
		);

		batch.test(
			"continue does not leak array string elements in loop",
			`
var int i = 0
while i < 3 {
  var parts = Array(i.to_string())
  i += 1
  if i == 2 {
    continue
  }
  Console.write("\\{parts.at(0)}")
}
Console.write("done")
`,
			"leak_continue_array_strings",
			"02done",
		);

		batch.test(
			"struct field array of strings frees elements",
			`
mv struct Container {
  var Array<string> items
}

var c = Container(Array("hello", "world"))
Console.write("\\{c.items.at(0)}\\{c.items.at(1)}")
`,
			"leak_struct_field_string_array",
			"helloworld",
		);

		batch.test(
			"array of primitives does not heap allocate",
			`
var nums = Array(1, 2, 3)
Console.write("\\{nums.at(0)}")
Console.write("\\{nums.at(1)}")
Console.write("\\{nums.at(2)}")
`,
			"leak_array_primitives",
			"123",
		);

		// pop() relinquishes the element: the slot is zeroed so the container
		// won't free it, and the popped instance is freed by its own scope.
		batch.test(
			"popped class element is freed",
			`
mv struct Animal { var char letter }
if true {
	var List<Animal> list = List<Animal>()
	list.push(mv Animal('A'))
	var Animal a = list.pop()
	Console.write("\\{a.letter}")
}
Console.write("done\\n")
`,
			"leak_pop_element",
			"Adone\n",
		);

		// A struct that transitively owns heap resources (here List, via its Buffer
		// field) cannot be byte-copied from another variable — both copies would
		// free the same backing data (double-free). This is rejected at compile
		// time; copy with .copy() or transfer ownership with mv.
		test("struct copy of a container shares the buffer (rejected)", () => {
			const input = `
mv struct Animal { var char letter }
if true {
	var List<Animal> a = List<Animal>()
	a.push(mv Animal('A'))
	var List<Animal> b = a
}
Console.write("done\\n")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.length).toBeGreaterThan(0);
			expect(parsed.errors.map((e) => e.message)).toContainEqual(
				expect.stringContaining("cannot copy 'List'"),
			);
		});

		batch.test(
			"bare class construction (not assigned) is freed",
			`
mv struct Box {
  var int value
}

Box(42)
Console.write("done")
`,
			"leak_bare_class",
			"done",
		);

		batch.test(
			"bare class construction with destroy (not assigned) is freed",
			`
mv struct Resource {
  var int handle

  func #destroy = (ref self) {
    self.handle = -1
  }
}

Resource(7)
Console.write("done")
`,
			"leak_bare_class_destroy",
			"done",
		);

		batch.test(
			"bare function call returning a class is freed",
			`
mv struct Box {
  var int value
}

func make_box = (out Box) {
  return Box(42)
}

make_box()
Console.write("done")
`,
			"leak_bare_func_class",
			"done",
		);

		batch.test(
			"bare method call with owned return is freed",
			`
mv struct Box {
  var int value
}

var List<Box> list = List<Box>()
list.push(mv Box(1))
list.pop()
Console.write("done")
`,
			"leak_bare_method_owned",
			"done",
		);

		// Value-struct copy-assignment corners (FOLLOWUP.md): the synthesized
		// deep copy borrows its receiver and returns a fresh value, so the
		// assignment must treat it like a fresh constructor.
		// Freeing the displaced value before the call would strdup freed
		// fields (a use-after-free); never reclaiming it leaked the old
		// value's heap fields.
		batch.test(
			"self-assignment copy reclaims the displaced value after the copy",
			`
mv struct Pair {
	mv string name = ""
	var int a = 0
}

var p = Pair()
p.name = "self"
p = p.copy()
Console.write("\\{p.name} \\{p.a}")
`,
			"leak_copy_self_assign",
			"self 0",
		);

		// `var p2 = Pair(); p2 = p1.copy()` — the displaced "world" must be
		// freed and the fresh copy must stay owned by p2 (the variable was
		// spliced from its scope frame, so the copy's heap field leaked).
		batch.test(
			"copy into a displaced slot reclaims the old value and keeps the new one",
			`
mv struct Pair {
	mv string name = ""
	var int a = 0
}

var p1 = Pair()
p1.name = "hello"
p1.a = 7
var p2 = Pair()
p2.name = "world"
p2 = p1.copy()
Console.write("\\{p2.name} \\{p2.a} \\{p1.name}")
`,
			"leak_copy_displaced_slot",
			"hello 7 hello",
		);

		// The same corners through the List/Map/Set library copy (the container
		// mono is an owning value struct; the copy borrows its receiver and
		// returns a fresh container).
		batch.test(
			"container copy into a displaced slot is audit-clean",
			`
var l1 = List<int>()
l1.push(1)
l1.push(2)
var l2 = List<int>()
l2.push(9)
l2 = l1.copy()
Console.write("\\{l2.length} \\{l1.length}")
`,
			"leak_container_copy_displaced",
			"2 2",
		);

		batch.test(
			"container self-assignment copy is audit-clean",
			`
var l = List<int>()
l.push(7)
l = l.copy()
Console.write("\\{l.length}")
`,
			"leak_container_copy_self",
			"1",
		);
	});

	describe("recursive-destroy-leak", () => {
		// Regression test for the recursive-destroy bug (was KNOWN-FAILING).
		//
		// A struct with `mv` class-typed fields used to be freed only one level
		// deep: freeing a node released its direct children but never ran those
		// children's destroys, so any subtree deeper than one level leaked
		// (create_tree(3) has 15 nodes but only 3 were freed). Recursive destroy
		// of mv-owned fields now runs the full subtree's teardown; this test pins
		// that fix — a regression fails with `LEAK:` from the audit runtime.

		describe("recursive destroy leak", () => {
			batch.test(
				"boxed recursive tree stores, traverses, and frees completely",
				`
mv struct TreeNode {
  mv Box<TreeNode>? left = null
  mv Box<TreeNode>? right = null
}

func create_tree = (int depth, out TreeNode) {
  var TreeNode node = TreeNode()
  if depth > 0 {
    node.left = Box<TreeNode>(create_tree(depth - 1))
    node.right = Box<TreeNode>(create_tree(depth - 1))
  }
  return node
}

func check_tree = (ref Box<TreeNode> node, out int) {
  var int sum = 1
  if node.left != null {
    sum = sum + check_tree(ref node.left)
  }
  if node.right != null {
    sum = sum + check_tree(ref node.right)
  }
  return sum
}

var Box<TreeNode> t = Box<TreeNode>(create_tree(3))
Console.write("\\{check_tree(ref t)}\\n")
`,
				"recursive_destroy_leak",
				"15\n",
			);
		});
	});

	describe("conditional_move_string_leak", () => {
		// A loop-local owning string (`const string polled = build_status(i)`) that is
		// conditionally MOVED out in a branch (`prev = mv polled`) while sibling
		// iterations skip the branch: the mv site's static record (the C frame splice
		// / the aarch64 heap_strings delete + moved-set entry) said "moved out" for
		// the WHOLE body, so the not-taken iterations never freed the fresh heap
		// string — one leak per skipped iteration.
		//
		// Both backends carry a runtime "owns" flag for owning string locals (the
		// same conditional-move contract as owning `mv` structs / the conditional
		// `return <local>`): the mv assignment site keeps the donor's ownership
		// record and sets the flag instead of suppressing the free statically, and
		// the scope-exit / break / continue cleanups free under `flag == 0`.
		// - C: the `s = mv t` string assignment keeps the donor's declaration in its
		//   scope frame and defers `_mv_owns_<name> = 1` (mirroring the `f(mv x)`
		//   call-arg and value-struct `b = mv a` paths); free_scoped_declarations'
		//   flag-guarded free decides.
		// - aarch64: the explicit-move transfer keeps the source's heap_strings mark
		//   and marks the runtime moved flag (mark_local_moved_flag), so the moved
		//   entry's cleanup (emit_moved_local_cleanup / the loop-depth walk) is
		//   flag-guarded.

		describe("loop-local owning string conditionally moved in a branch", () => {
			const SRC = `
import System

func build_status = (int i, out string) {
	if i < 3 {
		return "same".to_string()
	}
	return "changed".to_string()
}

pub func main = (Init init) {
	var prev = ""
	var i = 0
	while i < 5 {
		const string polled = build_status(i)
		if polled != prev {
			prev = mv polled
		}
		i += 1
	}
	Console.write_line("prev=\\{prev}")
}
`;

			batch.test(
				"not-moved iterations free the loop-local string",
				SRC,
				"cond_move_string_leak",
				"prev=changed\n",
				{ raw: true },
			);
		});
	});

	describe("leak_hygiene", () => {
		// Ownership-hygiene regressions: every shape here used to leak under
		// --audit (build_and_check_output/run_test_file fail on any LEAK line).

		describe("ownership: chained receiver temps", () => {
			// A string-returning call used as a RECEIVER (`f().to_lowercase()`) is an
			// owned temp: the C backend strdup's every string return, and the aarch64
			// heap-returning classification marks the pair owned. The call site must
			// free it after the chained method consumes it — the C backend wraps the
			// call in a free-after-use statement expression, the aarch64 backend frees
			// the spilled receiver pair (frees_string_receiver). Before both fixes the
			// temp leaked on every chained call (the allmark sanitizer's per-node
			// tag/attribute checks made this ~44k allocations per suite run).
			batch.test(
				"string method on a call-result receiver is freed",
				`
func make_string = (out string) {
	return "HELLO"
}
var string name = make_string().to_lowercase()
Console.write_line(name)
`,
				"chained_receiver_temp",
				"hello\n",
			);

			batch.test(
				"string method on an accessor-temp receiver is freed",
				`
func make_list = (out List<string>) {
	var list = List<string>()
	list.push("HELLO")
	return list
}
var list = make_list()
var string name = list.at_or_panic(0).to_lowercase()
Console.write_line(name)
`,
				"chained_access_receiver_temp",
				"hello\n",
			);
		});

		describe("ownership: scope-exit cleanup with class anchors", () => {
			// A scope holding ANY class-typed local takes the anchor-slot cleanup walk
			// (emit_destroy_for_scope's heap_slots branch) — which was missing the
			// heap_array_vars arm entirely, leaking every hoisted heap `Array<T>`
			// literal (and its owned string elements) in that scope. The no-anchor
			// walk always had the arm, so the leak only fired when a class local
			// shared the scope with an array literal.
			batch.test(
				"array literal temp frees in a scope with a class anchor",
				`
mv struct Holder {
	mv items = List<string>()
}

func count_of = (Array<string> names, out int) {
	return names.length
}

var h = Holder()
var count = count_of(["a", "b", "c"])
Console.write_line(count.to_string())
`,
				"anchor_scope_array_literal",
				"3\n",
			);
		});

		describe("ownership: heap array temp on the return path", () => {
			// A hoisted `Array<T>` literal argument temp (registered in
			// `heap_array_vars` / `heap_owned_string_arrays`) is reclaimed by the
			// SCOPE-EXIT walk — but a `return` runs its own declaration cleanup
			// (build_return_node's emit_destroy_for_decl loop) and then jumps
			// straight to the function's return label, so the scope-exit walk's
			// reclaim never executed: the malloc'd buffer (and its strdup'd
			// fat-string rows) leaked on every return that exited the temp's scope.
			// Two files because that is the shape the leak was found in (the
			// allmark sanitizer audit) — a helper module returning an `Outer` whose
			// `List<Inner>` elements were built by moving `Array<string>` elements
			// into a `List<string>` field.
			const helper = `
import System

pub mv struct Inner {
	pub mv protocols = List<string>()
}

pub mv struct Outer {
	pub mv items = List<Inner>()
}

func make_inner = (Array<string> protocols, out Inner) {
	var r = Inner()
	for p of protocols {
		r.protocols.push(mv p)
	}
	return r
}

pub func build = (out Outer) {
	var o = Outer()
	var l = List<Inner>()
	l.push(make_inner(["http", "https"]))
	o.items = mv l
	return o
}
`;
			const entry = `
import System
import System::Test
import array_move_helper

pub func test_array_move_cross_file = (ref Tester t) {
	const o = build()
	t.expect(o.items.length == 1, "one inner entry")
}
`;

			test.each(["aarch64", "c"] as const)(
				"%s: array literal temp is reclaimed across a file boundary",
				async (arch) => {
					const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-arraytemp-"));
					fs.writeFileSync(path.join(dir, "array_move_helper.nm"), helper);
					const file = path.join(dir, "array_move_leak.test.nm");
					fs.writeFileSync(file, entry);
					try {
						const result = await run_test_file(file, "core", arch, true, undefined, false);
						expect(result.phase).toBeUndefined();
						expect(result.crashed).toBeUndefined();
						expect(result.ok).toBe(true);
						expect(result.leaks).toEqual([]);
					} finally {
						fs.rmSync(dir, { recursive: true, force: true });
					}
				},
				90_000,
			);
		});

		describe("ownership: container field mv-assign", () => {
			// `box.items = mv list` must splice the source local from its scope
			// frame AND reclaim the displaced field value. Both backends were wrong
			// here, each in its own way:
			//  - C's container mv-assign block looked the field type up by RAW name
			//    (`List`), which never matches the monomorphized struct
			//    (`List_string`) — the block was silently skipped for every generic
			//    container field. Fixed with resolve_struct_type.
			//  - aarch64 never reclaimed the displaced container at all (slab + mv
			//    elements leaked). It now mono-resolves the field type and emits
			//    `bl <T>_destroy` on the field's address before the struct copy
			//    (test/displaced_field_move.test.ts covers that path directly).
			// Either backend leaked 2 allocations here before its fix.
			test.each(["aarch64", "c"] as const)(
				"%s: displaced list is reclaimed and the source is spliced",
				async (arch) => {
					const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-moveassign-"));
					const file = path.join(dir, "container_move_assign.test.nm");
					fs.writeFileSync(
						file,
						`import System
import System::Test

mv struct Box {
	mv items = List<string>()
}

pub func test_move_assign = (ref Tester t) {
	var b = Box()
	b.items.push("one")
	var next = List<string>()
	next.push("two")
	b.items = mv next
	t.expect(b.items.at_or_panic(0) == "two", "moved in")
}
`,
					);
					try {
						const result = await run_test_file(file, "core", arch, true, undefined, false);
						expect(result.phase).toBeUndefined();
						expect(result.crashed).toBeUndefined();
						expect(result.ok).toBe(true);
						expect(result.leaks).toEqual([]);
					} finally {
						fs.rmSync(dir, { recursive: true, force: true });
					}
				},
				90_000,
			);
		});
	});
});

describe("memory_oob_gaps", () => {
	// Out-of-bounds memory access: the aarch64/C backends inline
	// `Array.at` / `Array.set` / `Buffer.load_int` into a single strided
	// load/store with NO runtime bounds check -- they rely entirely on the
	// compile-time parameter-constraint verifier
	// (`index >= 0 && index < self.length`). These tests lock in the
	// verifier fixes found by fuzzing the generated code under AddressSanitizer.
	//
	// See also: `MEMORY.md` "Compile-time bounds checking".

	describe("off-by-one: while i <= length guards an at/set access", () => {
		// `arr.at(i)` inside `while i <= arr.length` lets i reach
		// `arr.length` (an out-of-bounds index; valid indices are
		// 0..length-1). The verifier must NOT treat the inclusive
		// `i <= arr.length` bound as satisfying the strict
		// `i < arr.length` constraint.
		test("read past the last element is rejected", () => {
			const input = `
var arr = Array(10, 20, 30)
var int i = 0
while i <= arr.length {
    Console.write("\\{arr.at(i)} ")
    i = i + 1
}
Console.write("\\nDONE")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.some((e) => e.message.includes("constraint"))).toBe(true);
		});

		test("write past the last element (memory corruption) is rejected", () => {
			const input = `
var arr = Array(10, 20, 30)
var int i = 0
while i <= arr.length {
    arr.set(i, 99)
    i = i + 1
}
Console.write("\\nDONE")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.some((e) => e.message.includes("constraint"))).toBe(true);
		});
	});

	describe("strict-plus-one upper bound is provably out of bounds", () => {
		// `for i of 0 .. arr.length + 1` makes the loop's upper bound
		// numerically exceed the container length, so the `i < arr.length`
		// constraint is provably unsatisfiable and the access is rejected.
		test("for i of 0 .. arr.length + 1 is rejected", () => {
			const input = `
var arr = Array(10, 20, 30)
for i of 0 .. arr.length + 1 {
    Console.write("\\{arr.at(i)} ")
}
Console.write("\\nDONE")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.some((e) => e.message.includes("constraint"))).toBe(true);
		});
	});

	describe("guards establish the bound so the access verifies", () => {
		// An explicit `if i < arr.length` (or `if n < arr.length`) gives the
		// verifier the strict `i < arr.length` bound it needs, so the access
		// is accepted. These document the intended escape hatch for runtime
		// (unverifiable) loop bounds -- once unverifiable index constraints
		// are themselves rejected (see known gap below), guarding is how the
		// programmer satisfies the check.
		test("if i < arr.length inside the loop", () => {
			const input = `
var arr = Array(10, 20, 30)
var int n = 10
for i of 0 .. n {
    if i < arr.length {
        Console.write("\\{arr.at(i)} ")
    }
}
Console.write("\\nDONE")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});

		test("if n < arr.length once, outside the loop", () => {
			const input = `
var arr = Array(10, 20, 30)
var int n = 10
if n < arr.length {
    for i of 0 .. n {
        Console.write("\\{arr.at(i)} ")
    }
}
Console.write("\\nDONE")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});
	});

	// CLOSED GAP (was "not yet caught"): a `for i of 0 .. n` loop whose
	// upper bound `n` is an unrelated runtime value (not provably <= the
	// indexed container's length) is now REJECTED — the constraint verifier
	// refuses unverifiable index bounds ("Parameter constraint cannot be
	// verified") instead of emitting an unchecked access. Guarding the
	// access with `if i < arr.length` (or `if n < arr.length`) as above is
	// the escape hatch that re-establishes the strict bound.
	describe("known gap: runtime-bounded for loops over an unrelated upper bound", () => {
		test("for i of 0 .. n with n > length should be rejected (requires guard)", () => {
			const input = `
var arr = Array(10, 20, 30)
var int n = 10
for i of 0 .. n {
    Console.write("\\{arr.at(i)} ")
}
Console.write("\\nDONE")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.some((e) => e.message.includes("constraint"))).toBe(true);
		});
	});

	// Soundness: a `var` reassigned to an out-of-bounds value in one branch of
	// an if/else (or switch) must NOT keep its pre-branch bounds in the parent
	// scope. Otherwise `if c { i = 100 } arr.at(i)` would wrongly prove
	// `i < arr.length` using the stale pre-if range. The fix is to merge bounds
	// across branches conservatively (intersect bound exprs, take the loosest
	// numeric range; clear when any branch clears).
	describe("branch reconciliation does not leak stale bounds", () => {
		test("if/else reassigning i to oob value is rejected", () => {
			const input = `
var arr = Array(10, 20, 30)
var int i = 0
var int cond = 1
if cond == 1 {
	i = 100
} else {
	i = 0
}
Console.write("\\{arr.at(i)}")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.some((e) => e.message.includes("constraint"))).toBe(true);
		});

		test("single-if reassigning i to oob value is rejected", () => {
			const input = `
var arr = Array(10, 20, 30)
var int i = 0
var int cond = 1
if cond == 1 {
	i = 100
}
Console.write("\\{arr.at(i)}")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.some((e) => e.message.includes("constraint"))).toBe(true);
		});

		test("both branches keep i in range is accepted", () => {
			const input = `
var arr = Array(10, 20, 30)
var int i = 0
var int cond = 1
if cond == 1 {
	i = 1
} else {
	i = 2
}
Console.write("\\{arr.at(i)}")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});

		test("switch case reassigning i to oob value is rejected", () => {
			const input = `
var arr = Array(10, 20, 30)
var int i = 0
switch {
	case i < 5 {
		i = 100
	}
	case _ {
		i = 0
	}
}
Console.write("\\{arr.at(i)}")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.some((e) => e.message.includes("constraint"))).toBe(true);
		});
	});
});

describe("memory_soundness_gaps", () => {
	const batch = output_batch("memory_soundness_gaps");

	// Borrowed class references (from a field access, an intermediate variable, or
	// a function return) are now lifetime-checked: a borrow defaults to staying in
	// the scope it was taken in, and escaping it (assigning to an outer-scope
	// variable, or returning it) is rejected at compile time. To extract ownership
	// the user must use `mv` (with swap).

	describe("borrow-escape rejection (caught at compile time)", () => {
		test("direct field-access assignment requires mv/swap", () => {
			const input = `
mv struct Box { var int v }
mv struct Holder { mv Box c }
var Holder h = Holder(mv Box(1))
var Box b = Box(0)
b = h.c
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.some((e) => e.message.includes("cannot copy 'Box' out of field"))).toBe(
				true,
			);
		});

		test("field extraction is a swap transfer; moving it onward composes", () => {
			// `tmp` is extracted from p.a with a revalidating swap — it OWNS the
			// instance, so assigning it to the outer `stolen` is a plain transfer
			// (no aliasing, no escape hazard). The class-era borrow-escape
			// rejection is replaced by copy/transfer semantics.
			const input = `
mv struct Box { var int v }
mv struct Pair {
    mv Box a
    mv Box b
}
var Box stolen = Box(0)
if true {
    var Pair p = Pair(mv Box(1), mv Box(2))
    var Box tmp = mv p.a swap Box(0)
    stolen = mv tmp
}
Console.write("\\{stolen.v}\\n")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});

		test("returning a field read by value is rejected (copy of a mv field)", () => {
			// `return h.c` reads the mv field by value — a copy that would
			// share the field's owned state. Rejected; transfer it with
			// `mv ... swap` instead.
			const input = `
mv struct Box { var int v }
mv struct Holder { mv Box c }
func getc = (ref Holder h, out Box) {
    return h.c
}
pub func main = () {
    var Box b = Box(0)
    if true {
        var Holder h = Holder(mv Box(5))
        b = getc(ref h)
    }
    Console.write("\\{b.v}\\n")
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.some((e) => e.message.includes("cannot copy 'Box' out of field"))).toBe(
				true,
			);
		});

		test("in-scope extraction with a swap is allowed", () => {
			// `b` takes the field's instance with a revalidating swap — the
			// field never holds a moved-out value — and reads it in scope.
			const input = `
mv struct Box { var int v }
mv struct Holder { mv Box c }
var Holder h = Holder(mv Box(1))
var Box b = mv h.c swap Box(0)
Console.write("\\{b.v}\\n")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});

		test("container element reads are owned copies (escape is impossible)", () => {
			// `.at()` of a mv element deep-copies, so `cur` owns its value
			// and using it after the container's scope is sound — no borrow to
			// escape. (`.pop()` is an owned return, as before.)
			const input = `
mv struct Animal { var char letter }
var Animal cur = Animal(' ')
if true {
    var List<Animal> list = List<Animal>()
    list.push(mv Animal('Z'))
    if list.length > 0 {
        cur = list.at_or_panic(0)
    }
}
Console.write("\\{cur.letter}\\n")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});

		test("constructor and static factory returns are owned (escapable)", () => {
			// Fresh allocations from constructors / static factories are owned, not
			// borrows, so assigning them across scopes is fine.
			const input = `
mv struct Box { var int v }
func mk = (out Box) {
    return Box(7)
}
var Box b
if true {
    b = mk()
}
Console.write("\\{b.v}\\n")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});
	});

	// Same-scope owner reassignment is sound via deferred reclamation: the old
	// instance is freed at scope exit, not at the reassignment, so a borrow in the
	// same scope stays valid. The replacement is anchored in the variable's
	// declaration frame, so reassigning inside a nested scope (e.g. a loop body)
	// does not free the live instance each iteration.

	describe("deferred reclamation across owner reassignment", () => {
		batch.test(
			"extracted instance stays valid across owner reassignment",
			`
mv struct Box { var int v }
mv struct Holder { mv Box c }
var Holder h = Holder(mv Box(1))
var Box b = mv h.c swap Box(0)
h = Holder(mv Box(2))
Console.write("\\{b.v}\\n")
`,
			"defer_reassign_borrow",
			"1\n",
		);

		// The replacement anchors in h's declaration frame, so it isn't freed
		// at each iteration's scope exit; h holds the last value (5), audit
		// balanced (old instances reclaimed at scope exit).
		batch.test(
			"class reassignment inside a loop keeps the live instance",
			`
mv struct Box { var int v }
mv struct Holder { mv Box c }
var Holder h = Holder(mv Box(0))
var int i = 1
while i <= 5 {
    var Box tmp = Box(i)
    h = Holder(mv tmp)
    i = i + 1
}
Console.write("\\{h.c.v}\\n")
`,
			"defer_reassign_loop",
			"5\n",
		);
	});

	// Copying a mv struct out of a field (`var Own x = obj.field`) duplicates
	// the backing pointer, so both the copy and the owner would free the same data
	// (double-free). This is now caught: the copy is rejected unless the field is
	// moved out with `mv` AND a `swap` that revalidates it
	// (`var Own x = mv obj.field swap <replacement>`). The `swap` is mandatory for
	// a field mv because a field cannot be left holding a moved-out value -- the
	// replacement is stored back in so the owner never destroys a moved field. (The
	// `Map`/`Set` `rehash` functions use exactly this idiom.)
	describe("mv-struct member-access copy", () => {
		test("member-access copy of a mv struct is rejected", () => {
			const input = `
struct Pair {
	mv List<int> first = List<int>()
}
func take = (ref Pair p) {
	var List<int> leak = p.first
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.map((e) => e.message)).toContainEqual(
				expect.stringContaining("cannot copy"),
			);
		});

		test("member-access copy of a mv struct (Buffer) is rejected", () => {
			const input = `
mv struct Holder {
	mv Buffer<int> buf = Buffer<int>()
}
func take = (ref Holder h) {
	var Buffer<int> leak = h.buf
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.map((e) => e.message)).toContainEqual(
				expect.stringContaining("cannot copy"),
			);
		});

		test("mv out of a field without a swap is rejected", () => {
			// `mv` alone would leave the field holding a moved-out (invalid) value.
			const input = `
mv struct Holder {
	mv Buffer<int> buf = Buffer<int>()
}
func take = (ref Holder h) {
	var Buffer<int> leak = mv h.buf
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.map((e) => e.message)).toContainEqual(
				expect.stringContaining("requires a swap"),
			);
		});

		test("mv out of a field with a swap is allowed", () => {
			const input = `
mv struct Holder {
	mv Buffer<int> buf = Buffer<int>()
}
func take = (ref Holder h) {
	var Buffer<int> old = mv h.buf swap Buffer<int>()
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});
	});

	// `mv` transfers ownership, so the source is invalidated and may not be used
	// again until it is reassigned (or revalidated by a swap). This is enforced at
	// compile time: a moved variable read afterward is a "used after mv" error.
	describe("use-after-mv", () => {
		test("using a variable after it is moved out is rejected", () => {
			const input = `
var List<int> a = List<int>()
a.push(1)
var List<int> b = mv a
a.push(2)
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.map((e) => e.message)).toContainEqual(
				expect.stringContaining("used after mv"),
			);
		});

		test("a moved variable is revalidated by reassignment", () => {
			const input = `
var List<int> a = List<int>()
a.push(1)
var List<int> b = mv a
a = List<int>()
a.push(2)
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});
	});

	// `b = mv a swap <replacement>` swaps a mv struct variable out: b takes
	// a's value, and the replacement is struct-copied back into a (which is then
	// un-marked moved, so it is destroyed normally). This mirrors the field-swap
	// path used by Map/Set rehash.
	describe("mv-struct variable swap", () => {
		batch.test(
			"swapping a mv-struct variable revalidates the source",
			`
var List<int> a = List<int>()
a.push(1)
var List<int> b = List<int>()
b = mv a swap List<int>()
const int v = b.pop()
Console.write("\\{v}")
`,
			"var_swap",
			"1",
		);
	});
});

describe("memory_unsafe_reads", () => {
	// Regression tests for unsafe memory operations that were previously present
	// in the hand-written `#arch: c` blocks in core/System. Both were fixed:
	//
	//   1. String.#op_mul (core/System/String.nm) used 32-bit `int` arithmetic
	//      for `str_len * count + 1`, so large multiplications overflowed,
	//      `malloc` got a far-too-small size, and the `memcpy` loop wrote past
	//      the buffer (heap overflow / crash). Now computed with `size_t`.
	//
	//   2. Console.read_line (core/System/Console.nm) grew its buffer only when
	//      `len + 1 >= cap`, leaving no room for the trailing NUL; the final
	//      `buf[len] = 0` terminator wrote one byte past the allocation on the
	//      exact-cap boundary. Now it reserves room for the terminator
	//      (`len + 2 > cap`).
	//
	// NOTE: The aarch64 backend already used 64-bit arithmetic in these paths,
	// so the overflow class was C-backend specific.

	const C = { arch: "c" as const, platform: "macos" as const, audit: true };

	describe("regression: String.#op_mul uses width-safe arithmetic (C backend)", () => {
		test("moderate repetition produces the right length", async () => {
			const input = `
const string big = "ab" * 50000
Console.write("\\{big.length}\\n")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, C);
			await check_output("reg_opmul_moderate", result, "100000\n", C);
		});

		test("single-char repetition length is exact", async () => {
			const input = `
const string big = "x" * 12345
Console.write("\\{big.length}\\n")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, C);
			await check_output("reg_opmul_single", result, "12345\n", C);
		});
	});

	describe("regression: Console.read_line reserves room for the NUL (C backend)", () => {
		// The bug only manifested on input whose length landed on the grow
		// boundary (exact multiples of the 16-byte initial capacity, e.g. 16,
		// 32, ...). Print with a plain write_line (no interpolation) so the test
		// isolates the reader rather than the string-interpolation path.
		test("input of exactly 16 chars does not overrun", async () => {
			const input = `
const string line = Console.read_line()
Console.write_line(line)
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, C);
			await check_output("reg_readline_16", result, "0123456789abcdef\n", {
				...C,
				provideStdin: "0123456789abcdef\n",
			});
		});

		test("input of exactly 32 chars does not overrun", async () => {
			const input = `
const string line = Console.read_line()
Console.write_line(line)
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, C);
			await check_output("reg_readline_32", result, "0123456789abcdef0123456789abcdef\n", {
				...C,
				provideStdin: "0123456789abcdef0123456789abcdef\n",
			});
		});

		test("short input still works", async () => {
			const input = `
const string line = Console.read_line()
Console.write_line(line)
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, C);
			await check_output("reg_readline_short", result, "hi\n", {
				...C,
				provideStdin: "hi\n",
			});
		});
	});
});
