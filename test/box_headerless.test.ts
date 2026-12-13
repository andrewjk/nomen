import { expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// The compiler-generated `Box<T>` wrapper is headerless: `__value` sits at
// offset 0 and the wrapper is exactly as large as `T` (the payload keeps its
// own header). The wrapper's vtable word was never read — a Box conforms to
// nothing and is never a trait object — and dropping it keeps a boxed node in
// its own malloc size class (a 48-byte merkletrees node took 64 bytes).

const NODE = `
import System

mv struct Node {
	var int hash = 0
	var int value = 0
	mv Box<Node>? left = null
	mv Box<Node>? right = null
	var bool has_hash = false
	var bool has_value = false
}

pub func main = () {
	var n = Box<Node>(Node())
	n.value = 2
	Console.write("\\{n.value}")
}
`;

test("a boxed node allocates exactly its payload (both backends)", () => {
	const a64 = parse_raw(NODE, { arch: "aarch64" });
	expect(a64.errors).toEqual([]);
	const asm = build(a64.root, { arch: "aarch64" }).code;
	// Node is 48 bytes (header, two ints, two pointers, two flags, padded):
	// the box is malloc(48), not 56.
	expect(asm).toContain("mov x0, #48\nbl _malloc");
	expect(asm).not.toContain("mov x0, #56");
	const c = parse_raw(NODE, { arch: "c" });
	expect(c.errors).toEqual([]);
	const built = build(c.root, { arch: "c" });
	const typedef = /typedef struct Box_Node\n\{\n([^}]*)\}/.exec(built.headers + built.code);
	expect(typedef).not.toBeNull();
	expect(typedef![1]).toBe("struct Node __value;\n");
});

// Every shape that reaches into a box: field reads and writes through a
// `ref` box (the recursive hash), nested boxes, small and string payloads
// (`Box<bool>`, `Box<string>`), a trait method on a boxed conformer, a List
// of boxes and its deep copy (each wrapper cloned), a weak handle, and
// reassigning a box field (the old box is destroyed and freed). The audit
// build checks every box is freed exactly once.
test("headerless boxes: access, methods, containers, clones and weak handles", async () => {
	const input = `
import System

trait Shape {
	func area = (self, out int)
}

struct Sq: Shape {
	var int side
	func area = (self, out int) {
		return self.side * self.side
	}
}

mv struct Node {
	var int hash = 0
	var int value = 0
	mv Box<Node>? left = null
	mv Box<Node>? right = null
	var bool has_hash = false
	var bool has_value = false
}

func make = (int depth, out Node) {
	var node = Node()
	if depth > 0 {
		node.left = Box<Node>(make(depth - 1))
		node.right = Box<Node>(make(depth - 1))
	} else {
		node.value = 1
		node.has_value = true
	}
	return node
}

func cal_hash = (ref Box<Node>? node) {
	if node == null {
		return
	}
	if node.has_hash {
		return
	}
	if node.has_value {
		node.hash = node.value
		node.has_hash = true
		return
	}
	cal_hash(ref node.left)
	cal_hash(ref node.right)
	var l = 0
	if node.left != null {
		l = node.left.hash
	}
	var r = 0
	if node.right != null {
		r = node.right.hash
	}
	node.hash = l + r
	node.has_hash = true
}

pub func main = () {
	var tree = Box<Node>(make(4))
	cal_hash(ref tree)
	Console.write("\\{tree.hash} \\{tree.left.hash} ")

	var flag = Box<bool>(true)
	var label = Box<string>("leaf" + 7.to_string())
	Console.write("\\{flag} \\{label} ")

	var sq = Box<Sq>(Sq(5))
	Console.write("\\{sq.area()} \\{sq.side} ")

	var tags = List<Box<string>>()
	tags.push(Box<string>("a"))
	tags.push(Box<string>("b"))
	var twin = tags.copy()
	var k = 0
	while k < tags.length; k += 1 {
		tags.set(k, Box<string>("z"))
	}
	var t = 0
	while t < twin.length && t < tags.length; t += 1 {
		Console.write("\\{tags.at(t)}\\{twin.at(t)}")
	}
	Console.write(" ")

	var boxes = List<Box<Node>>()
	var i = 0
	while i < 3; i += 1 {
		boxes.push(Box<Node>(make(i)))
	}
	var total = 0
	var j = 0
	while j < boxes.length; j += 1 {
		total += boxes.at(j).value
	}
	Console.write("\\{boxes.length} \\{total} ")

	var held = Box<Node>(make(1))
	var h = WeakHandle<Box<Node>>(held)
	var Box<Node>? live = h.get()
	if live != null {
		Console.write("live ")
	}
	held = Box<Node>(make(0))
	var Box<Node>? gone = h.get()
	if gone == null {
		Console.write("dead ")
	}

	tree.left = Box<Node>(make(1))
	tree.has_hash = false
	tree.left.has_hash = false
	cal_hash(ref tree)
	Console.write("\\{tree.hash}")
}
`;
	await build_and_check_output(
		input,
		"box_headerless",
		"16 8 true leaf7 25 5 zazb 3 1 live dead 10",
		true,
	);
});
