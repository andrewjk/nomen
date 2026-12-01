import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

describe("memory leaks", () => {
	test("string interpolation frees malloc'd buffer", async () => {
		const input = `
var int x = 42
Console.write("\\{x}")
`;
		await build_and_check_output(input, "leak_interpolate", "42");
	});

	test("int.to_string frees malloc'd buffer", async () => {
		const input = `
var string s = 42.to_string()
Console.write(s)
`;
		await build_and_check_output(input, "leak_to_string", "42");
	});

	test("multiple interpolations free each buffer", async () => {
		const input = `
var int a = 1
var int b = 2
var int c = 3
Console.write("\\{a}")
Console.write("\\{b}")
Console.write("\\{c}")
`;
		await build_and_check_output(input, "leak_multiple_interpolate", "123");
	});

	test("struct destroy frees string fields", async () => {
		const input = `
mv struct Named {
  var int id
  mv string name
}

var int id = 1
var Named n = Named(id, "Alice")
Console.write("\\{n.id}")
`;
		await build_and_check_output(input, "leak_struct_string_field", "1");
	});

	test("inner scope string is freed", async () => {
		const input = `
if 1 == 1 {
  var string s = 42.to_string()
  Console.write(s)
}
Console.write("done")
`;
		await build_and_check_output(input, "leak_scope_string", "42done");
	});

	test("bare string literal does not malloc", async () => {
		const input = `
var int x = 42
Console.write("ok")
`;
		await build_and_check_output(input, "leak_no_leak", "ok");
	});

	test("class interpolation frees malloc'd buffer", async () => {
		const input = `
mv struct Box {
  var int value
}

var Box b = Box(42)
Console.write("\\{b.value}")
`;
		await build_and_check_output(input, "leak_class_interpolate", "42");
	});

	test("multiple class instances free each allocation", async () => {
		const input = `
mv struct Box {
  var int value
}

var Box a = Box(1)
var Box b = Box(2)
var Box c = Box(3)
Console.write("\\{a.value}")
Console.write("\\{b.value}")
Console.write("\\{c.value}")
`;
		await build_and_check_output(input, "leak_multiple_class", "123");
	});

	test("bare string literal does not class malloc", async () => {
		const input = `
var int x = 42
Console.write("ok")
`;
		await build_and_check_output(input, "leak_class_no_leak", "ok");
	});

	test("array of strings from to_string frees each element", async () => {
		const input = `
var parts = Array(1.to_string(), 2.to_string(), 3.to_string())
Console.write("\\{parts.at(0)}")
Console.write("\\{parts.at(1)}")
Console.write("\\{parts.at(2)}")
`;
		await build_and_check_output(input, "leak_array_to_string", "123");
	});

	test("array of classes frees each element", async () => {
		const input = `
mv struct Box {
  var int value
}

var items = Array(Box(1), Box(2), Box(3))
Console.write("\\{items.at(0).value}")
Console.write("\\{items.at(1).value}")
Console.write("\\{items.at(2).value}")
`;
		await build_and_check_output(input, "leak_array_of_classes", "123");
	});

	test("array of classes with destroy frees each element", async () => {
		const input = `
mv struct Resource {
  var int handle

  func #destroy = (ref self) {
    self.handle = -1
  }
}

var items = Array(Resource(1), Resource(2))
Console.write("\\{items.at(0).handle}")
Console.write("\\{items.at(1).handle}")
`;
		await build_and_check_output(input, "leak_array_class_destroy", "12");
	});

	test("inner scope array of strings is freed", async () => {
		const input = `
if 1 == 1 {
  var parts = Array(42.to_string(), 99.to_string())
  Console.write("\\{parts.at(0)}")
}
Console.write("done")
`;
		await build_and_check_output(input, "leak_scope_array_strings", "42done");
	});

	test("inner scope array of classes is freed", async () => {
		const input = `
mv struct Box {
  var int value
}

if 1 == 1 {
  var items = Array(Box(10), Box(20))
  Console.write("\\{items.at(0).value}")
}
Console.write("done")
`;
		await build_and_check_output(input, "leak_scope_array_classes", "10done");
	});

	test("for-each over string array frees elements", async () => {
		const input = `
var parts = Array(1.to_string(), 2.to_string())
for s of parts {
  Console.write(s)
}
`;
		await build_and_check_output(input, "leak_foreach_string_array", "12");
	});

	test("for-each over class array frees elements", async () => {
		const input = `
mv struct Box {
  var int value
}

var items = Array(Box(1), Box(2))
for b of items {
  Console.write("\\{b.value}")
}
`;
		await build_and_check_output(input, "leak_foreach_class_array", "12");
	});

	test("break does not leak array string elements in loop", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "leak_break_array_strings", "0done");
	});

	test("continue does not leak array string elements in loop", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "leak_continue_array_strings", "02done");
	});

	test("struct field array of strings frees elements", async () => {
		const input = `
mv struct Container {
  var Array<string> items
}

var c = Container(Array("hello", "world"))
Console.write("\\{c.items.at(0)}\\{c.items.at(1)}")
`;
		await build_and_check_output(input, "leak_struct_field_string_array", "helloworld");
	});

	test("array of primitives does not heap allocate", async () => {
		const input = `
var nums = Array(1, 2, 3)
Console.write("\\{nums.at(0)}")
Console.write("\\{nums.at(1)}")
Console.write("\\{nums.at(2)}")
`;
		await build_and_check_output(input, "leak_array_primitives", "123");
	});

	// pop() relinquishes the element: the slot is zeroed so the container
	// won't free it, and the popped instance is freed by its own scope.
	test("popped class element is freed", async () => {
		const input = `
mv struct Animal { var char letter }
if true {
	var List<Animal> list = List<Animal>()
	list.push(mv Animal('A'))
	var Animal a = list.pop()
	Console.write("\\{a.letter}")
}
Console.write("done\\n")
`;
		await build_and_check_output(input, "leak_pop_element", "Adone\n");
	});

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

	test("bare class construction (not assigned) is freed", async () => {
		const input = `
mv struct Box {
  var int value
}

Box(42)
Console.write("done")
`;
		await build_and_check_output(input, "leak_bare_class", "done");
	});

	test("bare class construction with destroy (not assigned) is freed", async () => {
		const input = `
mv struct Resource {
  var int handle

  func #destroy = (ref self) {
    self.handle = -1
  }
}

Resource(7)
Console.write("done")
`;
		await build_and_check_output(input, "leak_bare_class_destroy", "done");
	});

	test("bare function call returning a class is freed", async () => {
		const input = `
mv struct Box {
  var int value
}

func make_box = (out Box) {
  return Box(42)
}

make_box()
Console.write("done")
`;
		await build_and_check_output(input, "leak_bare_func_class", "done");
	});

	test("bare method call with owned return is freed", async () => {
		const input = `
mv struct Box {
  var int value
}

var List<Box> list = List<Box>()
list.push(mv Box(1))
list.pop()
Console.write("done")
`;
		await build_and_check_output(input, "leak_bare_method_owned", "done");
	});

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
	test("container copy into a displaced slot is audit-clean", async () => {
		const input = `
var l1 = List<int>()
l1.push(1)
l1.push(2)
var l2 = List<int>()
l2.push(9)
l2 = l1.copy()
Console.write("\\{l2.length} \\{l1.length}")
`;
		await build_and_check_output(input, "leak_container_copy_displaced", "2 2");
	});

	test("container self-assignment copy is audit-clean", async () => {
		const input = `
var l = List<int>()
l.push(7)
l = l.copy()
Console.write("\\{l.length}")
`;
		await build_and_check_output(input, "leak_container_copy_self", "1");
	});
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
		test("boxed recursive tree stores, traverses, and frees completely", async () => {
			const input = `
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
`;
			await build_and_check_output(input, "recursive_destroy_leak", "15\n");
		});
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
