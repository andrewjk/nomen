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

test("a string inside a function is reached on its own", () => {
	// main names f's string, not f: the string stays and f goes.
	const out = prune_unreachable_functions_lines([
		...fn("main", ["adr x0, Lstr_f"]),
		...fn("f", ["b Lend_f", 'Lstr_f: .asciz "x"']),
		".p2align 2",
		"Lend_f:",
		"ret",
	]);
	expect(labels(out)).toEqual(["main", "Lstr_f"]);
});

test("a reached function keeps its inline data and its tail", () => {
	const out = prune_unreachable_functions_lines([
		...fn("main", ["bl f"]),
		".p2align 2",
		"f:",
		"adr x0, Lstr_f",
		"b Lend_f",
		'Lstr_f: .asciz "x"',
		".p2align 2",
		"Lend_f:",
		"ret",
	]);
	expect(labels(out)).toEqual(["main", "f", "Lstr_f", "Lend_f"]);
});

test("code after a function's table falls into an aligned loop", () => {
	const out = prune_unreachable_functions_lines([
		...fn("main", ["bl f"]),
		".p2align 2",
		"f:",
		"b Lafter",
		"Ltab:",
		".quad 1",
		"Lafter:",
		"mov x0, #0",
		".p2align 4",
		"Lloop:",
		"subs x0, x0, #1",
		"b.ne Lloop",
		"ret",
	]);
	expect(labels(out)).toEqual(["main", "f", "Ltab", "Lafter", "Lloop"]);
});

test("constant arrays after a function are pruned apart from it", () => {
	const input = [
		...fn("main", ["bl parse", "adrp x0, KEEP@PAGE"]),
		...fn("parse", []),
		".quad 2",
		"DROP:",
		"\t.quad 7",
		"\t.quad 8",
		".quad 1",
		"KEEP:",
		"\t.quad 9",
		".quad 3",
		"DROP2: .space 24",
		...fn("unused", []),
	];
	const out = prune_unreachable_functions_lines(input);
	expect(labels(out)).toEqual(["main", "parse", "KEEP"]);
	// KEEP's length word stays in front of it.
	expect(out.slice(out.indexOf("KEEP:") - 1, out.indexOf("KEEP:") + 2)).toEqual([
		".quad 1",
		"KEEP:",
		"\t.quad 9",
	]);
	expect(out).not.toContain("\t.quad 7");
	expect(out).not.toContain("DROP2: .space 24");
});

test("a length word stays with the array above it", () => {
	// `.quad 1` may be KEEP's last word, not DROP's header: it stays.
	const out = prune_unreachable_functions_lines([
		...fn("main", ["adrp x0, KEEP@PAGE"]),
		".quad 2",
		"KEEP:",
		"\t.quad 7",
		".quad 1",
		"DROP:",
		"\t.quad 9",
	]);
	expect(out.slice(out.indexOf("KEEP:"))).toEqual(["KEEP:", "\t.quad 7", ".quad 1"]);
});

test("a program without main is unchanged", () => {
	const input = [...fn("f", []), ...fn("g", [])];
	expect(prune_unreachable_functions_lines(input)).toBe(input);
});
