import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { run_test_file } from "../cli/src/test.ts";
import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch.ts";
import parse_with_imports from "./parse_with_imports.ts";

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
	test("self-assignment copy reclaims the displaced value after the copy", async () => {
		// Freeing the displaced value before the call would strdup freed
		// fields (a use-after-free); never reclaiming it leaked the old
		// value's heap fields.
		const input = `
mv struct Pair {
	mv string name = ""
	var int a = 0
}

var p = Pair()
p.name = "self"
p = p.copy()
Console.write("\\{p.name} \\{p.a}")
`;
		await build_and_check_output(input, "leak_copy_self_assign", "self 0");
	});

	test("copy into a displaced slot reclaims the old value and keeps the new one", async () => {
		// `var p2 = Pair(); p2 = p1.copy()` — the displaced "world" must be
		// freed and the fresh copy must stay owned by p2 (the variable was
		// spliced from its scope frame, so the copy's heap field leaked).
		const input = `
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
`;
		await build_and_check_output(input, "leak_copy_displaced_slot", "hello 7 hello");
	});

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

		test("not-moved iterations free the loop-local string", async () => {
			await build_and_check_output(SRC, "cond_move_string_leak", "prev=changed\n", true);
		});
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
