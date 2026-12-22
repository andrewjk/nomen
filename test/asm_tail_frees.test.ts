import { expect, test } from "vite-plus/test";

import { tail_frees_lines } from "../src/build_aarch64/asm_tail_calls";
import { validate_asm } from "../src/build_aarch64/lift_asm";
import { postprocess_macos } from "../src/build_common/postprocess_macos";
import { output_batch } from "./output_batch";

const EPILOGUE = ["ldr x19, [sp], #16", "ldp x29, x30, [sp], #16"];

const destroy = (free: string, after: string[] = []): string[] => [
	".p2align 2",
	"T_destroy:",
	"stp x29, x30, [sp, #-16]!",
	"str x19, [sp, #-16]!",
	"mov x29, sp",
	"mov x19, x0",
	"ldr x0, [x19, #8]",
	"cbz x0, Lskip",
	free,
	...after,
	"Lskip:",
	...EPILOGUE,
	"ret",
];

test("tail frees -- a free before the epilogue jumps, past a label too", () => {
	for (const name of ["_free", "_nomen_free", "_nomen_free_wrap"]) {
		const out = tail_frees_lines(destroy(`bl ${name}`));
		expect(out).toEqual([
			...destroy(`bl ${name}`).slice(0, 8),
			...EPILOGUE,
			`b ${name}`,
			"Lskip:",
			...EPILOGUE,
			"ret",
		]);
		expect(validate_asm(out.join("\n"))).toEqual([]);
	}
});

test("tail frees -- work after the free, or another callee, keeps the call", () => {
	for (const input of [
		destroy("bl _free", ["mov x0, #1"]),
		destroy("bl _free", ["ldr x0, [sp], #16"]),
		destroy("bl _malloc"),
	]) {
		expect(tail_frees_lines(input)).toBe(input);
	}
});

test("tail frees -- an audit build counts them", () => {
	const text = tail_frees_lines(destroy("bl _nomen_free")).join("\n");
	expect(postprocess_macos(text, true, "aarch64")).toContain("\nb _nomen_free_wrap\n");
});

const batch = output_batch("asm_tail_frees");
batch.test(
	"trees, lists and boxes free every node once",
	`
mv struct Tree {
	var value = 0
	mv Box<Tree>? left = null
	mv Box<Tree>? right = null
}
func grow = (int depth, out Tree) {
	var node = Tree()
	node.value = depth
	if depth > 0 {
		node.left = Box<Tree>(grow(depth - 1))
		node.right = Box<Tree>(grow(depth - 1))
	}
	return node
}
for depth of 0 .. 8 {
	const tree = grow(depth)
	Console.write("\\{tree.value} ")
}
Console.write("\\n")
`,
	"asm_tail_frees_trees",
	"0 1 2 3 4 5 6 7 \n",
);
