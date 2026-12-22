import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { drop_weak_guards_lines } from "../src/build_aarch64/asm_weak_guard";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("weak_handle");

// STRUCT_PLAN_3 Phase N N3 — WeakHandle<T>: a checked, generation-validated
// handle to a possibly-gone object. The registry is one process-wide
// (pointer, generation) slot table; the tracked type's `#destroy`
// invalidates every slot holding the pointer; `get` compares and returns
// NULL on mismatch. The handle owns NOTHING — the tracked instance must be
// owned elsewhere (a fresh temporary is rejected), and a handle binds once
// at its declaration (the creation is the marker).

const system = get_library(path.resolve("core"));

function check(source: string) {
	return parse(source, system, undefined, { allow_internal: true }).errors;
}

const widget = `
mv struct Cell {
	var int id
	func #destroy = (ref self) {
		Console.write_line("destroying")
	}
}
`;

// WeakHandle tracks a BOXED instance (`WeakHandle<Box<Cell>>`): the box is
// the stable-address heap handle, so the registry's (pointer, generation)
// slot has a sound subject. Tracking an inline mv struct's storage (the
// N3 value-T lowering) is future work — see FOLLOWUP.md.

describe("WeakHandle: runtime", () => {
	batch.test(
		"a live handle reads the instance (both backends)",
		`
import System
${widget}
pub func main = () {
	var Box<Cell> a = Box<Cell>(Cell(5))
	var WeakHandle<Box<Cell>> h = WeakHandle<Box<Cell>>(a)
	var Box<Cell>? live = h.get()
	if live != null {
		Console.write_line("alive")
	} else {
		Console.write_line("gone")
	}
}
`,
		"weak_handle_alive",
		"alive\n",
		{ raw: true },
	);

	// Reassigning the owner destroys the displaced instance at the
	// reassignment on both backends (no live borrow of it), so the handle
	// reads null from there on. The C backend used to defer that destroy to
	// scope exit and kept reading the dead instance.
	batch.test(
		"a handle invalidates when its owner is reassigned (both backends)",
		`
import System
${widget}
pub func main = () {
	var a = Box<Cell>(Cell(5))
	var h = WeakHandle<Box<Cell>>(a)
	var Box<Cell>? now = h.get()
	if now != null {
		Console.write_line("alive")
	}
	a = Box<Cell>(Cell(a.id + 4))
	var Box<Cell>? after = h.get()
	if after != null {
		Console.write_line("stale")
	} else {
		Console.write_line("gone")
	}
	Console.write_line("\\{a.id}")
}
`,
		"weak_handle_invalidate",
		"alive\ndestroying\ngone\n9\ndestroying\n",
		{ raw: true },
	);

	batch.test(
		"a handle in a child→parent field shape reads through the registry",
		`
import System
${widget}
mv struct Parent {
	var int marker
}
pub func main = () {
	var Box<Cell> child = Box<Cell>(Cell(2))
	var Parent p = Parent(7)
	var WeakHandle<Box<Cell>> h = WeakHandle<Box<Cell>>(child)
	var Box<Cell>? live = h.get()
	if live != null {
		Console.write_line("\\{p.marker}")
	}
}
`,
		"weak_handle_field_shape",
		"7\n",
		{ raw: true },
	);

	test("aarch64 destroys skip the registry until a handle exists, then invalidate", async () => {
		const input = `
import System
${widget}
pub func main = () {
	var Box<Cell> a = Box<Cell>(Cell(1))
	a = Box<Cell>(Cell(2))
	var WeakHandle<Box<Cell>> h = WeakHandle<Box<Cell>>(a)
	a = Box<Cell>(Cell(3))
	var Box<Cell>? after = h.get()
	if after != null {
		Console.write_line("stale")
	} else {
		Console.write_line("gone")
	}
}
`;
		const parsed = parse_raw(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const built = build(parsed.root, { arch: "aarch64", audit: true });
		// The registry's empty-table test is inline: the invalidate call is
		// branched over while no handle was ever made. (Box<Cell>'s destroy
		// is frameless, so its frame is set up only around the call, and
		// headerless, so the guard may branch straight to Cell_destroy.)
		expect(built.code).toMatch(
			/ldr x9, \[x9\]\ncbz x9, ([\w.]+)\n(?:stp x29, x30, \[sp, #-16\]!\nstr x0, \[sp, #-16\]!\n)?bl ___nomen_weak_invalidate\n(?:ldr x0, \[sp\], #16\nldp x29, x30, \[sp\], #16\n)?(?:\.Lnoweak_\w+:\n)?(?:\1:|b \1\n)/,
		);
		// The first destroy runs with an empty registry, the second
		// invalidates the live handle.
		await check_output(
			"weak_handle_guarded_destroy_a64",
			built,
			"destroying\ndestroying\ngone\ndestroying\n",
			{ arch: "aarch64", audit: true },
		);
	});
});

describe("WeakHandle: errors", () => {
	test("a fresh temporary has no owner and is rejected", () => {
		const input = `
import System
${widget}
var WeakHandle<Box<Cell>> h = WeakHandle<Box<Cell>>(Box<Cell>(Cell(5)))
`;
		const messages = check(input).map((e) => e.message);
		expect(messages.some((m) => m.includes("bind it to a variable first"))).toBe(true);
	});

	test("a non-class tracked type is rejected", () => {
		const input = `
import System
struct P {
	var int x
}
var P p = P(1)
var WeakHandle<P> h = WeakHandle<P>(p)
`;
		const messages = check(input).map((e) => e.message);
		expect(messages.some((m) => m.includes("tracks a heap-resident instance"))).toBe(true);
	});

	test("a handle is not re-pointed (binds once at the declaration)", () => {
		const input = `
import System
${widget}
var Box<Cell> a = Box<Cell>(Cell(5))
var WeakHandle<Box<Cell>> h = WeakHandle<Box<Cell>>(a)
h = WeakHandle<Box<Cell>>(a)
`;
		const messages = check(input).map((e) => e.message);
		expect(messages.some((m) => m.includes("a handle is not re-pointed"))).toBe(true);
	});

	test("the construction expects exactly one argument", () => {
		const input = `
import System
${widget}
var Box<Cell> a = Box<Cell>(Cell(5))
var WeakHandle<Box<Cell>> h = WeakHandle<Box<Cell>>(a, a)
`;
		const messages = check(input).map((e) => e.message);
		expect(messages.some((m) => m.includes("exactly one argument"))).toBe(true);
	});
});

describe("WeakHandle: the destroy hook", () => {
	const code_of = (main: string, arch: "c" | "aarch64"): string => {
		const parsed = parse_raw(`import System\n${widget}\npub func main = () {\n${main}\n}\n`, {
			arch,
		});
		expect(parsed.errors).toEqual([]);
		return build(parsed.root, { arch, optimize: true }).code;
	};
	const c_code = (main: string): string => code_of(main, "c");

	test("a program that never makes a handle doesn't invalidate on destroy", () => {
		const code = c_code(`	var Box<Cell> a = Box<Cell>(Cell(5))\n	Console.write_line("\\{a.id}")`);
		expect(code).not.toContain("__nomen_weak_invalidate(self);");
	});

	test("one that makes a handle does", () => {
		const code = c_code(
			`	var Box<Cell> a = Box<Cell>(Cell(5))\n	var h = WeakHandle<Box<Cell>>(a)\n	Console.write_line("\\{a.id}")`,
		);
		expect(code).toContain("__nomen_weak_invalidate(self);");
	});

	test("aarch64 destroys look for a handle only in a program that makes one", () => {
		const own = `	var Box<Cell> a = Box<Cell>(Cell(5))\n`;
		const show = `	Console.write_line("\\{a.id}")`;
		expect(code_of(own + show, "aarch64")).not.toContain("___nomen_weak_slots");
		const made = code_of(`${own}	var h = WeakHandle<Box<Cell>>(a)\n${show}`, "aarch64");
		expect(made).toContain("___nomen_weak_slots");
	});

	test("a destroy left as a jump is called at its target", () => {
		const guard = (name: string): string[] => [
			"adrp x9, ___nomen_weak_slots@PAGE",
			"add x9, x9, ___nomen_weak_slots@PAGEOFF",
			"ldr x9, [x9]",
			`cbz x9, .Lnoweak_${name}`,
			"bl ___nomen_weak_invalidate",
			`.Lnoweak_${name}:`,
		];
		const out = drop_weak_guards_lines([
			"Box_A_destroy:",
			...guard("Box_A_destroy"),
			"b A_destroy",
			"Box_B_destroy:",
			...guard("Box_B_destroy"),
			"add x0, x0, #8",
			"b B_destroy",
			"C_destroy:",
			"mov x19, x0",
			...guard("C_destroy"),
			"b D_destroy",
			"f:",
			"bl Box_A_destroy",
			"bl Box_B_destroy",
			"bl C_destroy",
			"ret",
		]);
		expect(out.join("\n")).not.toContain("weak");
		expect(out.slice(out.indexOf("f:"))).toEqual([
			"f:",
			"bl A_destroy",
			"bl Box_B_destroy",
			"bl C_destroy",
			"ret",
		]);
	});
});
