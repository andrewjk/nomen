import { expect, test } from "vite-plus/test";

import { prune_unreachable_functions_lines } from "../src/build_aarch64/asm_prune_functions";

const fn = (name: string, body: string[]): string[] => [
	".p2align 2",
	`${name}:`,
	"stp x29, x30, [sp, #-16]!",
	"mov x29, sp",
	...body,
	"ldp x29, x30, [sp], #16",
	"ret",
];

const labels = (out: string[]): string[] =>
	out.filter((l) => /^[\w.$]+:/.test(l)).map((l) => l.replace(/:.*/, ""));

test("functions main can't reach are dropped", () => {
	const out = prune_unreachable_functions_lines([
		...fn("main", ["bl used"]),
		...fn("used", ["bl helper"]),
		...fn("helper", []),
		...fn("unused", ["bl helper"]),
	]);
	expect(labels(out)).toEqual(["main", "used", "helper"]);
});

test("a recursive function nothing else calls is dropped", () => {
	const out = prune_unreachable_functions_lines([...fn("main", []), ...fn("loop", ["bl loop"])]);
	expect(labels(out)).toEqual(["main"]);
});

test("a unit that falls through keeps the next one", () => {
	const out = prune_unreachable_functions_lines([
		...fn("main", ["bl f"]),
		".p2align 2",
		"f:",
		"mov x0, #1",
		".p2align 2",
		"g:",
		"add x0, x0, #1",
		"ret",
	]);
	expect(labels(out)).toEqual(["main", "f", "g"]);
});

test("data references and companion names are roots", () => {
	const out = prune_unreachable_functions_lines(
		[
			...fn("main", []),
			...fn("vtable_fn", []),
			...fn("callback", []),
			...fn("unused", []),
			".data",
			"table: .quad vtable_fn",
		],
		"void go(void) { callback(); }",
	);
	expect(labels(out)).toEqual(["main", "vtable_fn", "callback", "table"]);
});

test("internal labels keep their function", () => {
	const out = prune_unreachable_functions_lines([
		...fn("main", ["adr x0, Lstr_f"]),
		...fn("f", ["b Lend_f", 'Lstr_f: .asciz "x"']),
		".p2align 2",
		"Lend_f:",
		"ret",
	]);
	expect(labels(out)).toEqual(["main", "f", "Lstr_f", "Lend_f"]);
});

test("a program without main is unchanged", () => {
	const input = [...fn("f", []), ...fn("g", [])];
	expect(prune_unreachable_functions_lines(input)).toBe(input);
});
