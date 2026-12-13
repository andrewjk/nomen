import { expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// A struct's destroy frees each owned Box child with a plain `free`: a Box
// wrapper is always malloc'd (by its constructor or a clone), never the
// shared empty-string buffer or a returned literal, so the `nomen_free`
// checks every other free goes through can't fire for it. Audit builds
// still count it through the free wrapper.

const TREE = `
import System

mv struct Node {
	var int value = 0
	mv Box<Node>? left = null
	mv Box<Node>? right = null
}

func make = (int depth, out Node) {
	var node = Node()
	node.value = depth
	if depth > 0 {
		node.left = Box<Node>(make(depth - 1))
		node.right = Box<Node>(make(depth - 1))
	}
	return node
}

func sum = (ref Box<Node>? node, out int) {
	if node == null {
		return 0
	}
	return node.value + sum(ref node.left) + sum(ref node.right)
}

pub func main = () {
	var total = 0
	var i = 0
	while i < 20; i += 1 {
		var root = Box<Node>(make(6))
		total += sum(ref root)
		root.left = Box<Node>(make(2))
		root.right = null
		total += sum(ref root)
	}
	Console.write("\\{total}")
}
`;

function destroy_body(code: string, label: string): string {
	const start = code.indexOf(`\n${label}:\n`);
	expect(start).toBeGreaterThan(-1);
	return code.slice(start, code.indexOf(".p2align", start));
}

test("a Box child is freed directly (aarch64)", () => {
	const parsed = parse_raw(TREE, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const plain = destroy_body(build(parsed.root, { arch: "aarch64" }).code, "Node_destroy");
	expect(plain.match(/bl _free\b/g)?.length).toBe(2);
	expect(plain).not.toContain("_nomen_free");
	expect(plain).not.toContain("_nomen_heap_free");
	const audited = destroy_body(
		build(parse_raw(TREE, { arch: "aarch64" }).root, { arch: "aarch64", audit: true }).code,
		"Node_destroy",
	);
	expect(audited.match(/bl _nomen_free_wrap\b/g)?.length).toBe(2);
});

test("a Box child is freed directly (C)", () => {
	const parsed = parse_raw(TREE, { arch: "c" });
	expect(parsed.errors).toEqual([]);
	const plain = build(parsed.root, { arch: "c" }).code;
	const body = plain.slice(plain.indexOf("void Node_destroy("));
	expect(body.slice(0, body.indexOf("\n}\n"))).toContain("(free)(self->left);");
	const audited = build(parse_raw(TREE, { arch: "c" }).root, { arch: "c", audit: true }).code;
	const abody = audited.slice(audited.indexOf("void Node_destroy("));
	expect(abody.slice(0, abody.indexOf("\n}\n"))).toContain("nomen_free_wrap(self->left);");
});

// Trees built, walked, partly replaced (the old subtree destroyed and its
// boxes freed) and dropped, in audit builds (every box freed exactly once)
// and plain ones (the direct free path itself).
test("boxed trees free cleanly", async () => {
	await build_and_check_output(TREE, "box_heap_free", "2600", true);
	await build_and_check_output(TREE, "box_heap_free_plain", "2600", true, { audit: false });
});
