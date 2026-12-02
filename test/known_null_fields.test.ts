import { expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// A field write right after `var x = T()` displaces the default `null`
// (stamp_known_null_field_writes), so the aarch64 field store skips its
// "destroy the previous value" block. Any other statement naming `x`, or a
// second write to the same field, keeps the reclaim.

const tree = `
import System
mv struct Node {
	mv Box<Node>? left = null
	mv Box<Node>? right = null
}
func count = (ref Box<Node>? n, out int) {
	if n == null {
		return 0
	}
	var c = 1
	if n.left != null {
		c = c + count(ref n.left)
	}
	if n.right != null {
		c = c + count(ref n.right)
	}
	return c
}
func peek = (ref Node n, out int) {
	if n.left == null {
		return 0
	}
	return 1
}
`;

function body_of(code: string, name: string): string {
	const start = code.indexOf(`\n${name}:`);
	expect(start).toBeGreaterThan(-1);
	return code.slice(start, code.indexOf("\nret\n", start));
}

function skips(code: string, name: string): number {
	return (body_of(code, name).match(/\.Lskip_fd_\d+:/g) ?? []).length;
}

test("writes to a fresh default struct skip the displaced reclaim", () => {
	const input = `${tree}
func fresh = (out Node) {
	var n = Node()
	n.left = Box<Node>(Node())
	n.right = Box<Node>(Node())
	return n
}
func twice = (out Node) {
	var n = Node()
	n.left = Box<Node>(Node())
	n.left = Box<Node>(Node())
	return n
}
func named = (out Node) {
	var n = Node()
	const p = peek(ref n)
	n.left = Box<Node>(Node())
	return n
}
pub func main = () {
	var a = Box<Node>(fresh())
	var b = Box<Node>(twice())
	var c = Box<Node>(named())
	Console.write_line("\\{count(ref a)} \\{count(ref b)} \\{count(ref c)}")
}
`;
	const parsed = parse_raw(input, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const built = build(parsed.root, { arch: "aarch64" });
	expect(skips(built.code, "fresh")).toBe(0);
	// The second write displaces the first box: it must still reclaim.
	expect(skips(built.code, "twice")).toBe(1);
	// A statement naming `n` in between ends the proof.
	expect(skips(built.code, "named")).toBe(1);
});

test("behavioral: fresh and rewritten nodes (both backends)", async () => {
	const input = `${tree}
func fresh = (out Node) {
	var n = Node()
	n.left = Box<Node>(Node())
	n.right = Box<Node>(Node())
	return n
}
func twice = (out Node) {
	var n = Node()
	n.left = Box<Node>(Node())
	var inner = Node()
	inner.left = Box<Node>(Node())
	n.left = Box<Node>(mv inner)
	return n
}
pub func main = () {
	var a = Box<Node>(fresh())
	var b = Box<Node>(twice())
	Console.write_line("\\{count(ref a)} \\{count(ref b)}")
}
`;
	// fresh: root + 2 children = 3. twice: root + inner + inner's child = 3
	// (the rewrite reclaimed the first left box).
	await build_and_check_output(input, "known_null_fields", "3 3\n", true);
});
