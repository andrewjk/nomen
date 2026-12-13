import { afterEach, expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_reroot_carried_adds_enabled } from "../src/build_common/reroot_carried_adds";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

/**
 * Loop-carried integer add chains are re-rooted on the carried variable in
 * release builds (src/build_common/reroot_carried_adds.ts): the off-chain
 * sums move into prefix temps, leaving one add on the carried path.
 */

afterEach(() => set_reroot_carried_adds_enabled(true));

function compile(source: string, arch: "c" | "aarch64", optimize = true): string {
	const parsed = parse_raw(source, { arch });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch, optimize });
	expect(result.errors ?? []).toEqual([]);
	return result.code;
}

/** A program around one function body (`n` is an int parameter). */
function program(body: string, params = "int n"): string {
	return `
import System

func run = (${params}, out int) {
${body}
}

pub func main = (Init init) {
	Console.write("\\{run(init.argc)}\\n")
}
`;
}

const SPECTRAL = program(`
	var t = n * 7
	var acc = 0
	var j = 0
	while j < n; j += 1 {
		const s = n + j
		const t1 = t + s + 1
		const t2 = t1 + s + 2
		const t3 = t2 + s + 3
		acc = acc + t1 * 3 + t2 * 5 + t3 * 7
		t = t3 + s + 4
	}
	return acc + t
`);

/** Wrapping signed add in the C output (a regrouped sum). */
function wrap_add(left: string, right: string): string {
	return `((long long)((unsigned long long)${left} + (unsigned long long)${right}))`;
}

test("every link roots on the carried variable", () => {
	const code = compile(SPECTRAL, "c");
	expect(code).toContain(`long long _rr_1 = ${wrap_add("s", "1L")};`);
	expect(code).toContain(`long long t1 = ${wrap_add("t", "_rr_1")};`);
	expect(code).toContain(`long long _rr_2 = ${wrap_add(wrap_add("_rr_1", "s"), "2L")};`);
	expect(code).toContain(`long long t2 = ${wrap_add("t", "_rr_2")};`);
	expect(code).toContain(`long long t3 = ${wrap_add("t", "_rr_3")};`);
	expect(code).toContain(`t = ${wrap_add("t", "_rr_4")};`);
	// The prefix temp sits right before the link it serves.
	expect(code).toMatch(/_rr_1 = [^\n]*\nlong long t1 = /);
});

test("the kill switch and debug builds leave the chain alone", () => {
	set_reroot_carried_adds_enabled(false);
	expect(compile(SPECTRAL, "c")).not.toContain("_rr_");
	expect(compile(SPECTRAL, "c")).toContain("long long t1 = ((t + s) + 1L);");
	set_reroot_carried_adds_enabled(true);
	expect(compile(SPECTRAL, "c", false)).not.toContain("_rr_");
});

test("the aarch64 build takes the rewrite too", () => {
	const on = compile(SPECTRAL, "aarch64");
	set_reroot_carried_adds_enabled(false);
	const off = compile(SPECTRAL, "aarch64");
	expect(on).not.toEqual(off);
});

test("the shared AST is restored after the build", () => {
	for (const arch of ["c", "aarch64"] as const) {
		const parsed = parse_raw(SPECTRAL, { arch });
		expect(parsed.errors).toEqual([]);
		const first = build(parsed.root, { arch, optimize: true }).code;
		const second = build(parsed.root, { arch, optimize: true }).code;
		expect(second).toEqual(first);
		set_reroot_carried_adds_enabled(false);
		const off_after = build(parsed.root, { arch, optimize: true }).code;
		expect(off_after).toEqual(compile(SPECTRAL, arch));
		set_reroot_carried_adds_enabled(true);
	}
});

test("minus terms and groups regroup with their signs", () => {
	const code = compile(
		program(`
	var v = 100
	var k = 0
	while k < n; k += 1 {
		const a1 = v - n + 3
		const a2 = a1 - (k - n) + 2
		v = a2 + n
	}
	return v
`),
		"c",
	);
	expect(code).toContain(
		`long long _rr_1 = ${wrap_add("((long long)((unsigned long long)0L - (unsigned long long)n))", "3L")};`,
	);
	expect(code).toContain(`long long a1 = ${wrap_add("v", "_rr_1")};`);
	expect(code).toContain(`v = ${wrap_add("v", "_rr_3")};`);
});

test("unsigned chains regroup without casts", () => {
	const code = compile(
		program(
			`
	var uint v = 7
	var uint k = 0
	while k < n; k += 1 {
		const d1 = v + k + 1
		v = d1 + k + 9
	}
	return v
`,
			"uint n",
		)
			.replace("out int", "out uint")
			.replace("run(init.argc)", "run(init.argc as uint)"),
		"c",
	);
	expect(code).toContain("unsigned long long _rr_1 = (k + 1L);");
	expect(code).toContain("v = (v + _rr_2);");
});

const REFUSED: [string, string][] = [
	[
		"a call in the window may write the carried variable",
		program(`
	var v = 1
	var k = 0
	while k < n; k += 1 {
		const e1 = v + k + 1
		bump(ref v)
		v = e1 + k + 2
	}
	return v
`).replace("func run", "func bump = (ref int x) {\n\tx = x + 1000\n}\n\nfunc run"),
	],
	[
		"the carried variable is written in the window",
		program(`
	var v = 5
	var k = 0
	while k < n; k += 1 {
		const g1 = v + k + 1
		v = v * 2
		v = g1 + k + 2
	}
	return v
`),
	],
	[
		"an off-chain term depends on the carried variable",
		program(`
	var v = 3
	var k = 0
	while k < n; k += 1 {
		const w = v * 2
		const f1 = v + k + 1
		v = f1 + w + 2
	}
	return v
`),
	],
	[
		"a link is a var",
		program(`
	var v = 3
	var k = 0
	while k < n; k += 1 {
		var h1 = v + k + 1
		v = h1 + k + 2
	}
	return v
`),
	],
	[
		"the chain is narrower than 64 bits",
		program(`
	var int32 v = 3
	var int32 k = 0
	while k < 5; k += 1 {
		const m1 = v + k + 1
		v = m1 + k + 2
	}
	return n + v
`),
	],
	[
		"the carried variable is the loop's induction variable",
		program(`
	var v = 0
	while v < n {
		const p1 = v + n + 1
		v = p1 + n + 2
	}
	return v
`),
	],
	[
		"a lambda captures the carried variable",
		program(`
	var v = 3
	var func (out int) peek = () => v
	var k = 0
	while k < n; k += 1 {
		const q1 = v + k + 1
		v = q1 + k + 2
	}
	return v + peek()
`),
	],
	[
		"a single carried add has nothing to take off the path",
		program(`
	var v = 3
	var k = 0
	while k < n; k += 1 {
		const r1 = v + k
		v = r1 * 2
	}
	return v
`),
	],
];

for (const [name, source] of REFUSED) {
	test(`left alone: ${name}`, () => {
		const parsed = parse_raw(source, { arch: "c" });
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "c", optimize: true }).code;
		expect(code).not.toContain("_rr_");
	});
}

test("left alone: a loop at file scope (its variables are globals)", () => {
	const parsed = parse_raw(
		`
import System

var total = 0
var i = 0
var s = 3
while i < 4; i += 1 {
	const t1 = total + s + 1
	total = t1 + s + 2
}

pub func main = () {
	Console.write("\\{total}\\n")
}
`,
		{ arch: "c" },
	);
	expect(parsed.errors).toEqual([]);
	expect(build(parsed.root, { arch: "c", optimize: true }).code).not.toContain("_rr_");
});

test("behavioral: re-rooted chains compute the same values", async () => {
	await build_and_check_output(
		`
// Spectral-norm's shape: the carried \`t\` advances through three consts.
func chain = (int n, int i, out int) {
	var t = i * 7
	var acc = 0
	var j = 0
	while j < n; j += 1 {
		const s = i + j
		const t1 = t + s + 1
		const t2 = t1 + s + 2
		const t3 = t2 + s + 3
		acc = acc + t1 * 3 + t2 * 5 + t3 * 7
		t = t3 + s + 4
	}
	return acc + t
}

// Minus and grouping: signs distribute through the regrouped prefix sums.
func signs = (int n, int x, int y, out int) {
	var v = 100
	var k = 0
	while k < n; k += 1 {
		const a1 = v - x + 3
		const a2 = a1 - (y - k) + 2
		v = a2 + x - 1
	}
	return v
}

// Wrapping: the regrouped prefix sums overflow where the source's did not;
// the results must still be the wrapped values.
func wrap = (int n, int big, out int) {
	var v = 0 - big
	var k = 0
	while k < n; k += 1 {
		const b1 = v + big + 5
		const b2 = b1 + big - 3
		v = b2 - big - big
	}
	return v
}

// \`continue\` inside the window skips the update, as before.
func skips = (int n, out int) {
	var v = 0
	var k = 0
	while k < n; k += 1 {
		const c1 = v + k + 1
		if k % 3 == 0 {
			continue
		}
		v = c1 + k + 2
	}
	return v
}

// Unsigned chains regroup too.
func unsigned = (uint n, out uint) {
	var uint v = 7
	var uint k = 0
	while k < n; k += 1 {
		const d1 = v + k + 1
		v = d1 + k + 9
	}
	return v
}

// Left alone: a call in the window writes \`v\` through a \`ref\` parameter.
func bump = (ref int x) {
	x = x + 1000
}

func by_ref = (int n, out int) {
	var v = 1
	var k = 0
	while k < n; k += 1 {
		const e1 = v + k + 1
		bump(ref v)
		v = e1 + k + 2
	}
	return v
}

// Left alone: an off-chain term depends on the carried variable.
func tainted = (int n, out int) {
	var v = 3
	var k = 0
	while k < n; k += 1 {
		const w = v * 2
		const f1 = v + k + 1
		v = f1 + w + 2
	}
	return v
}

// Left alone: \`v\` is written in the window.
func rewritten = (int n, out int) {
	var v = 5
	var k = 0
	while k < n; k += 1 {
		const g1 = v + k + 1
		v = v * 2
		v = g1 + k + 2
	}
	return v
}

Console.write("\\{chain(1000, 3)} \\{chain(5, 0)} \\{chain(0, 9)}\\n")
Console.write("\\{signs(10, 4, 9)} \\{signs(1, -50, 20)}\\n")
Console.write("\\{wrap(3, 4611686018427387904)} \\{wrap(4, 9223372036854775807)}\\n")
Console.write("\\{skips(10)} \\{unsigned(20)}\\n")
Console.write("\\{by_ref(4)} \\{tainted(5)} \\{rewritten(4)}\\n")
`,
		"reroot_carried_adds",
		"10154335021 2830 63\n" +
			"95 84\n" +
			"-4611686018427387898 -9223372036854775799\n" +
			"72 587\n" +
			"25 1150 29\n",
		false,
		{ optimize: true },
	);
});
