import { expect, test } from "vite-plus/test";

import build from "../src/build";
import {
	inline_tiny_leaf_calls,
	set_leaf_body_tidy_enabled,
} from "../src/build_aarch64/asm_leaf_call_inline";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("leaf_call_inline");

// A `bl` to a tiny straight-line leaf (a synthesized default constructor
// such as binarytrees' TreeNode_init) becomes the callee's body
// (asm_leaf_call_inline.ts). The callee keeps its definition.

function lines(asm: string): string[] {
	return asm.split("\n").filter((l) => l.trim() !== "");
}

function program(callee: string[], prologue: string[] = ["str x19, [sp, #-16]!"]): string {
	return [
		"Thing_init:",
		"stp x29, x30, [sp, #-16]!",
		...prologue,
		"mov x29, sp",
		...callee,
		".return_Thing_init:",
		...(prologue.length ? ["ldr x19, [sp], #16"] : []),
		"ldp x29, x30, [sp], #16",
		"ret",
		"main:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		"add x0, x29, #16",
		"bl Thing_init",
		"ldr x0, [x0, #8]",
		"ldp x29, x30, [sp], #16",
		"ret",
	].join("\n");
}

test("a straight-line constructor replaces its call", () => {
	const out = lines(
		inline_tiny_leaf_calls(
			program(["str xzr, [x0]", "mov x9, #1", "str x9, [x0]", "mov x1, #0", "str x1, [x0, #8]"]),
		),
	);
	expect(out).not.toContain("bl Thing_init");
	const main = out.slice(out.indexOf("main:"));
	expect(main).toContain("mov x9, #1");
	// The zero store uses the zero register (paired with its neighbour).
	expect(main).toContain("stp x9, xzr, [x0]");
	// The definition stays.
	expect(out).toContain("Thing_init:");
});

test("a parked self (x19) becomes x0 at the call site", () => {
	const out = lines(
		inline_tiny_leaf_calls(
			program(["mov x9, #1", "str x9, [x19]"], ["str x19, [sp, #-16]!", "mov x19, x0"]),
		),
	);
	const main = out.slice(out.indexOf("main:"));
	expect(main).toContain("str x9, [x0]");
	expect(main.join("\n")).not.toContain("x19");
});

test("code after a branch to the return label isn't copied", () => {
	// `#raw { … b .return_X }` followed by a Nomen `return 0`.
	const out = lines(
		inline_tiny_leaf_calls(
			program(["add x0, x0, #1", "b .return_Thing_init", "mov x0, #0", "b .return_Thing_init"], []),
		),
	);
	expect(out).not.toContain("bl Thing_init");
	const main = out.slice(out.indexOf("main:"));
	expect(main).toContain("add x0, x0, #1");
	expect(main).not.toContain("mov x0, #0");
});

test("a parked self is refused when the body writes x0", () => {
	const asm = program(["mov x0, #1", "str x0, [x19]"], ["str x19, [sp, #-16]!", "mov x19, x0"]);
	expect(inline_tiny_leaf_calls(asm)).toBe(asm);
});

test("a body that calls, branches or touches the frame keeps the call", () => {
	for (const body of [
		["bl _malloc"],
		["cbz x0, .L1", ".L1:"],
		["ldr x1, [x29, #16]"],
		["str x1, [x29, #16]", "ldr x2, [x29, #16]"],
		["mov x20, x1"],
		["fmov d8, x1"],
	]) {
		const asm = program(body);
		expect(inline_tiny_leaf_calls(asm)).toBe(asm);
	}
});

test("stores into the callee's own frame are dropped when nothing reads it", () => {
	const out = lines(
		inline_tiny_leaf_calls(
			program(["str x1, [x29, #16]", "mov x9, #1", "str x9, [x0]"], ["sub sp, sp, #16"]),
		),
	);
	const main = out.slice(out.indexOf("main:"));
	expect(main).not.toContain("bl Thing_init");
	expect(main.join("\n")).not.toContain("[x29, #16]");
	expect(main).toContain("str x9, [x0]");
});

test("a string self (x19, x20) becomes x0, x1, and a body may write x0 last", () => {
	const callee = [
		"string_slice:",
		"stp x29, x30, [sp, #-16]!",
		"stp x19, x20, [sp, #-16]!",
		"mov x19, x0",
		"mov x20, x1",
		"sub sp, sp, #16",
		"mov x29, sp",
		"str x2, [x29, #0]",
		"add x0, x19, x2",
		"str x3, [x29, #8]",
		"sub x1, x3, x2",
		".return_string_slice:",
		"add sp, sp, #16",
		"ldp x19, x20, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	];
	const caller = [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		"bl string_slice",
		"ldp x29, x30, [sp], #16",
		"ret",
	];
	const out = lines(inline_tiny_leaf_calls([...callee, ...caller].join("\n")));
	expect(out.slice(out.indexOf("f:"))).toEqual([
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		"add x0, x0, x2",
		"sub x1, x3, x2",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
	// Reading the parked length after the body overwrote x1 keeps the call.
	const late = callee.map((l) => (l === "sub x1, x3, x2" ? "mov x1, #0\nadd x0, x20, x2" : l));
	const asm = [...late, ...caller].join("\n");
	expect(inline_tiny_leaf_calls(asm)).toBe(asm);
});

test("a body over the size limit keeps the call", () => {
	// (Byte stores: word stores would pair into stp and fit.)
	const body = Array.from({ length: 11 }, (_, k) => `strb wzr, [x0, #${k}]`);
	const asm = program(body);
	expect(inline_tiny_leaf_calls(asm)).toBe(asm);
});

test("a zero register still read later is kept", () => {
	const out = lines(
		inline_tiny_leaf_calls(program(["mov x1, #0", "str x1, [x0]", "add x0, x0, x1"])),
	);
	const main = out.slice(out.indexOf("main:"));
	expect(main).toContain("mov x1, #0");
	expect(main).toContain("str x1, [x0]");
});

test("binarytrees-shaped default constructors inline", () => {
	const parsed = parse_with_imports(
		`
mv struct Node {
	mv Box<Node>? left = null
	mv Box<Node>? right = null
}

func make = (int depth, out Node) {
	var node = Node()
	if depth > 0 {
		node.left = Box<Node>(make(depth - 1))
		node.right = Box<Node>(make(depth - 1))
	}
	return node
}

const n = make(3)
Console.write("\\{n.left != null}")
`,
		{ arch: "aarch64" },
	);
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", optimize: true });
	expect(result.errors ?? []).toEqual([]);
	expect(result.code).not.toContain("bl Node_init");
	expect(result.code).toContain("Node_init:");
});

batch.test(
	"behavioral: inlined constructors build the same trees (both backends)",
	`
mv struct Node {
	mv Box<Node>? left = null
	mv Box<Node>? right = null
}

func make = (int depth, out Node) {
	var node = Node()
	if depth > 0 {
		node.left = Box<Node>(make(depth - 1))
		node.right = Box<Node>(make(depth - 1))
	}
	return node
}

func count = (ref Box<Node>? node, out int) {
	if node == null {
		return 0
	}
	var sum = 1
	if node.left != null {
		sum = sum + count(ref node.left)
	}
	if node.right != null {
		sum = sum + count(ref node.right)
	}
	return sum
}

func count_tree = (mv Node node, out int) {
	var boxed = Box<Node>(mv node)
	return count(ref boxed)
}

var total = 0
var i = 0
while i < 5; i += 1 {
	total += count_tree(make(4))
}
Console.write("\\{count_tree(make(6))} \\{total}")
`,
	"leaf_call_inline",
	"127 155",
);

test("a constructor over the limit until its zero stores fold still inlines", () => {
	// Twelve body lines; `mov x1, #0` + store pairs (byte stores included)
	// fold to `xzr` stores, leaving seven.
	const callee = [
		"str xzr, [x0]",
		"mov x1, #0",
		"str x1, [x0, #8]",
		"mov x1, #0",
		"str x1, [x0, #16]",
		"mov x1, #0",
		"strb w1, [x0, #40]",
		"mov x1, #0",
		"strb w1, [x0, #41]",
		"mov x1, #0",
		"str x1, [x0, #24]",
		"mov x1, #0",
		"str x1, [x0, #32]",
	];
	const out = lines(inline_tiny_leaf_calls(program(callee, [])));
	const main = out.slice(out.indexOf("main:"));
	expect(main).not.toContain("bl Thing_init");
	expect(main).toContain("strb wzr, [x0, #41]");
	expect(main).toContain("stp xzr, xzr, [x0, #24]");
});

test("a frameless leaf replaces its call", () => {
	const asm = [
		"Thing_init:",
		"// no stack needed",
		"str xzr, [x0]",
		"mov x9, #1",
		"str x9, [x0, #8]",
		"ret",
		"main:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		"add x0, x29, #16",
		"bl Thing_init",
		"ldp x29, x30, [sp], #16",
		"ret",
	].join("\n");
	const out = lines(inline_tiny_leaf_calls(asm));
	const main = out.slice(out.indexOf("main:"));
	expect(main).not.toContain("bl Thing_init");
	expect(main).toContain("str x9, [x0, #8]");
});

test("a frameless function with a branch keeps its call", () => {
	const asm = [
		"Thing_init:",
		"cbz x0, 1f",
		"str xzr, [x0]",
		"1:",
		"ret",
		"main:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		"bl Thing_init",
		"ldp x29, x30, [sp], #16",
		"ret",
	].join("\n");
	expect(lines(inline_tiny_leaf_calls(asm))).toContain("bl Thing_init");
});

test("repeated constants and adjacent word stores are tidied", () => {
	// JsonNode_init's shape: a stamp, three zero fields and three -1 fields
	// — fourteen lines, six once the zeros fold, the repeated -1 loads go
	// (`ldr =imm` and `mov #imm` alike) and the word stores pair.
	const callee = [
		"mov x9, #1",
		"str x9, [x0]",
		"mov x1, #0",
		"str x1, [x0, #8]",
		"mov x1, #0",
		"str x1, [x0, #16]",
		"mov x1, #0",
		"str x1, [x0, #24]",
		"ldr x1, =-1",
		"str x1, [x0, #32]",
		"ldr x1, =-1",
		"str x1, [x0, #40]",
		"mov x1, #-1",
		"str x1, [x0, #48]",
	];
	const out = lines(inline_tiny_leaf_calls(program(callee, [])));
	const main = out.slice(out.indexOf("main:"));
	expect(main).toEqual([
		"main:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		"add x0, x29, #16",
		"mov x9, #1",
		"stp x9, xzr, [x0]",
		"stp xzr, xzr, [x0, #16]",
		"ldr x1, =-1",
		"stp x1, x1, [x0, #32]",
		"str x1, [x0, #48]",
		"ldr x0, [x0, #8]",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
});

test("tidying keeps a constant move once anything else may have written it", () => {
	const callee = [
		"mov x1, #-1",
		"str x1, [x0], #8",
		"mov x1, #-1",
		"strb w1, [x0]",
		"add x1, x1, #1",
		"mov x1, #-1",
		"strh w1, [x0, #2]",
		"mov w1, #-1",
		"strh w1, [x0, #4]",
	];
	const out = lines(inline_tiny_leaf_calls(program(callee, [])));
	const main = out.slice(out.indexOf("main:"));
	expect(main).not.toContain("bl Thing_init");
	// The writeback store, the add and the narrower move each keep the next.
	expect(main.filter((l) => /^mov [xw]1, #-1$/.test(l))).toHaveLength(4);
});

test("store pairing needs the same base, consecutive words and an stp offset", () => {
	const callee = [
		"str x1, [x0, #8]",
		"str x2, [x3, #16]",
		"str x1, [x0, #32]",
		"str x2, [x0, #48]",
		"str x1, [x0, #504]",
		"str x2, [x0, #512]",
		"str x1, [x0, #-520]",
		"str x2, [x0, #-512]",
		"str w1, [x0, #64]",
		"str w2, [x0, #68]",
	];
	const out = lines(inline_tiny_leaf_calls(program(callee, [])));
	const main = out.slice(out.indexOf("main:"));
	expect(main).not.toContain("bl Thing_init");
	expect(main.filter((l) => /^stp x[12], /.test(l))).toEqual(["stp x1, x2, [x0, #504]"]);
});

test("the tidy kill switch leaves a spliced body as it was", () => {
	set_leaf_body_tidy_enabled(false);
	try {
		const out = lines(
			inline_tiny_leaf_calls(
				program(["mov x1, #-1", "str x1, [x0]", "mov x1, #-1", "str x1, [x0, #8]"], []),
			),
		);
		const main = out.slice(out.indexOf("main:"));
		expect(main.filter((l) => l === "mov x1, #-1")).toHaveLength(2);
		expect(main).toContain("str x1, [x0, #8]");
	} finally {
		set_leaf_body_tidy_enabled(true);
	}
});
