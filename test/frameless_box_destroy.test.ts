import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { parse_raw } from "./parse_with_imports";

// A class whose auto destroy only invalidates weak handles and destroys one
// embedded value (`Box<T>`) runs frameless: the weak guard first, a frame only
// around `__nomen_weak_invalidate`, then a tail call into the payload destroy.
// The wrapper is headerless (the payload sits at offset 0), so self passes
// through unadjusted and jump threading points the guard straight at the
// payload destroy.

test("Box<T> destroy is a frameless tail call into T_destroy", () => {
	const parsed = parse_raw(
		`
import System

mv struct TreeNode {
	mv Box<TreeNode>? left = null
	mv Box<TreeNode>? right = null
}

pub func main = () {
	var t = TreeNode()
	t.left = Box(TreeNode())
}
`,
		{ arch: "aarch64" },
	);
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "aarch64" }).code;
	const start = code.indexOf("\nBox_TreeNode_destroy:\n");
	expect(start).toBeGreaterThan(-1);
	const body = code.slice(start + 1, code.indexOf("\n.p2align", start + 1)).split("\n");
	expect(body).toEqual([
		"Box_TreeNode_destroy:",
		"adrp x9, ___nomen_weak_slots@PAGE",
		"add x9, x9, ___nomen_weak_slots@PAGEOFF",
		"ldr x9, [x9]",
		"cbz x9, TreeNode_destroy",
		"stp x29, x30, [sp, #-16]!",
		"str x0, [sp, #-16]!",
		"bl ___nomen_weak_invalidate",
		"ldr x0, [sp], #16",
		"ldp x29, x30, [sp], #16",
		".Lnoweak_Box_TreeNode_destroy:",
		"b TreeNode_destroy",
	]);
});
