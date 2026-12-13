import { expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// `Box<T>(make_t(...))` builds the call's sret result straight into the fresh
// box slot: no `_param_N` stack temp, no copy into the box.

const TREE = `
import System

mv struct TreeNode {
	mv Box<TreeNode>? left = null
	mv Box<TreeNode>? right = null
}

func create_tree = (int depth, out TreeNode) {
	var node = TreeNode()
	if depth > 1 {
		node.left = Box<TreeNode>(create_tree(depth - 1))
		node.right = Box<TreeNode>(create_tree(depth - 1))
	}
	return node
}

func count = (ref Box<TreeNode>? node, out int) {
	if node == null {
		return 0
	}
	return 1 + count(ref node.left) + count(ref node.right)
}

pub func main = () {
	var boxed = Box<TreeNode>(create_tree(4))
	Console.write("\\{count(ref boxed)} ")
	var root = create_tree(3)
	root.left = Box<TreeNode>(create_tree(2))
	var other = Box<TreeNode>(mv root)
	Console.write("\\{count(ref other)}")
}
`;

test("the call's result is built into the box slot (aarch64)", () => {
	const parsed = parse_raw(TREE, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "aarch64" }).code;
	const start = code.indexOf("\ncreate_tree:\n");
	const body = code.slice(start, code.indexOf("\nret", start));
	const lines = body.split("\n").map((l) => l.trim());
	const calls = lines.flatMap((l, i) => (l === "bl create_tree" ? [i] : []));
	expect(calls.length).toBe(2);
	for (const at of calls) {
		// malloc, x8 = box + __value (the headerless wrapper's payload is at
		// offset 0: no vt word to zero, no offset to add), then the call
		const window = lines.slice(at - 8, at);
		expect(window).toContain("bl _malloc");
		expect(window).not.toContain("str xzr, [x0]");
		expect(window.some((l) => /^(mov x8, x0|ldr x8, \[x29, #\d+\])$/.test(l))).toBe(true);
		// no payload copy after the call
		const after = lines.slice(at + 1, at + 8);
		expect(after.some((l) => /^ldr x9, \[x1, #0\]$/.test(l))).toBe(false);
	}
});

test("behavioral: in-place boxed calls build the same trees (both backends)", async () => {
	await build_and_check_output(TREE, "box_call_in_place", "15 7", true);
});

test("behavioral: a boxed call result with owned strings frees once", async () => {
	await build_and_check_output(
		`
import System

mv struct Rec {
	mv string name
	var int n
}

func make_rec = (string base, int n, out Rec) {
	return Rec(base + "-\\{n}", n)
}

pub func main = () {
	var a = Box<Rec>(make_rec("a", 1))
	var b = Box<Rec>(make_rec(a.name, 2))
	Console.write("\\{a.name} \\{b.name} \\{a.n + b.n}")
}
`,
		"box_call_in_place_strings",
		"a-1 a-1-2 3",
		true,
	);
});
