import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// Return-side NRVO with field uses (check/utils/nrvo_fields.ts): on aarch64
// a returned binding that is only written/read through its fields, possibly
// declared once per branch, constructs in the caller's sret buffer and the
// returns copy nothing.

function function_asm(input: string, name: string): string {
	const parsed = parse_raw(input, { arch: "aarch64" });
	const result = build(parsed.root, { arch: "aarch64" });
	expect(result.errors ?? []).toEqual([]);
	const code = result.code ?? "";
	const start = code.indexOf(`\n${name}:\n`);
	expect(start).toBeGreaterThanOrEqual(0);
	return code.slice(start, code.indexOf("\nret\n", start));
}

describe("NRVO with field uses", () => {
	test("a tree builder writes its node in the caller's buffer", async () => {
		const input = `
import System

mv struct Node {
	var value = 0
	var leaf = false
	mv Box<Node>? left = null
	mv Box<Node>? right = null
}

func make = (int depth, out Node) {
	if depth <= 0 {
		var node = Node()
		node.value = 1
		node.leaf = true
		return node
	}
	var node = Node()
	node.left = Box<Node>(make(depth - 1))
	node.right = Box<Node>(make(depth - 1))
	return node
}

func sum = (ref Box<Node>? node, out int) {
	if node == null {
		return 0
	}
	if node.leaf {
		return node.value
	}
	return sum(ref node.left) + sum(ref node.right)
}

pub func main = (Init init) {
	var tree = Box<Node>(make(4))
	Console.write("\\{sum(ref tree)}")
}
`;
		await build_and_check_output(input, "nrvo_fields_tree", "16", true);
		// No frame-local Node: every field store goes through the sret pointer.
		const asm = function_asm(input, "make");
		expect(asm).not.toMatch(/add x\d+, x29, #\d+\nstr xzr, \[x\d+\]\n/);
		expect(asm).not.toMatch(/ldr x3, \[x0, #\d+\]\nstr x3, \[x8, #\d+\]/);
	});

	test("field reads see the earlier field writes", async () => {
		const input = `
import System

struct Pair {
	var a = 0
	var b = 0
}

func make = (int n, out Pair) {
	var p = Pair()
	p.a = n
	p.b = p.a * 2
	return p
}

pub func main = (Init init) {
	const p = make(3)
	Console.write("\\{p.a} \\{p.b}")
}
`;
		await build_and_check_output(input, "nrvo_fields_reads", "3 6", true);
	});

	test("a struct parameter keeps the copying return", async () => {
		const input = `
import System

struct Pair {
	var a = 0
	var b = 0
}

func swap = (Pair q, out Pair) {
	var p = Pair()
	p.a = q.b
	p.b = q.a
	return p
}

pub func main = (Init init) {
	var p = Pair()
	p.a = 1
	p.b = 2
	p = swap(p)
	Console.write("\\{p.a} \\{p.b}")
}
`;
		await build_and_check_output(input, "nrvo_fields_alias", "2 1", true);
	});

	test("a shadowing declaration keeps the copying return", async () => {
		const input = `
import System

struct Pair {
	var a = 0
	var b = 0
}

func make = (bool inner, out Pair) {
	var p = Pair()
	p.a = 5
	if inner {
		var p = Pair()
		p.b = 7
		return p
	}
	p.b = 9
	return p
}

pub func main = (Init init) {
	const x = make(true)
	const y = make(false)
	Console.write("\\{x.a}\\{x.b} \\{y.a}\\{y.b}")
}
`;
		await build_and_check_output(input, "nrvo_fields_shadow", "07 59", true);
	});

	test("a loop that may skip the return keeps the copying return", async () => {
		const input = `
import System

mv struct Holder {
	var n = 0
	mv Box<Holder>? next = null
}

func make = (int limit, out Holder) {
	var i = 0
	while i < 5; i += 1 {
		var h = Holder()
		h.n = i
		if i < limit {
			continue
		}
		return h
	}
	var h = Holder()
	h.n = 99
	return h
}

pub func main = (Init init) {
	const a = make(2)
	const b = make(9)
	Console.write("\\{a.n} \\{b.n}")
}
`;
		await build_and_check_output(input, "nrvo_fields_loop", "2 99", true);
	});
});
