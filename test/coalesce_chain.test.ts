import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// `??` groups to the right: `a ?? b ?? c` is `a ?? (b ?? c)`, so each
// nullable is tried in turn. The fallback of a `??` must not be null, so a
// chain ends in a non-null value.

test("a ?? chain tries each nullable in turn", async () => {
	await build_and_check_output(
		`import System

func num = (int i, out int?) {
	if i > 0 {
		return i * 10
	}
	return null
}

func pick = (int i, out string?) {
	if i > 0 {
		return "v\\{i}"
	}
	return null
}

pub func main = () {
	const a = num(0) ?? num(3) ?? -1
	const b = num(0) ?? num(0) ?? num(0) ?? -1
	const c = pick(0) ?? pick(0) ?? pick(4) ?? "z"
	const d = pick(0) ?? pick(0) ?? "d"
	Console.write_line("\\{a} \\{b} \\{c} \\{d}")
}
`,
		"coalesce_chain",
		"30 -1 v4 d",
		true,
		{ audit: true, js: true },
	);
});

test("a ?? fallback may not be null", () => {
	const parsed = parse_with_imports(`func num = (int i, out int?) {
	if i > 0 {
		return i
	}
	return null
}
func f = (int? p, out int) {
	const a = num(0) ?? num(1)
	const b = num(0) ?? p
	const c = num(0) ?? null
	return 0
}`);
	expect(parsed.errors.map((e) => e.message)).toEqual([
		"the '??' fallback may be null — end the chain with a non-null fallback ('a ?? b ?? default')",
		"the '??' fallback may be null — end the chain with a non-null fallback ('a ?? b ?? default')",
		"the '??' fallback may be null — end the chain with a non-null fallback ('a ?? b ?? default')",
	]);
});

test("a narrowed nullable is a valid fallback", () => {
	const parsed = parse_with_imports(`func num = (int i, out int?) {
	if i > 0 {
		return i
	}
	return null
}
func f = (int? p, out int) {
	if p != null {
		return num(0) ?? p
	}
	return 0
}`);
	expect(parsed.errors).toEqual([]);
});

test("a binding's ?? chain may end in an early exit", async () => {
	await build_and_check_output(
		`import System

func num = (int i, out int?) {
	if i > 0 {
		return i * 10
	}
	return null
}

func pick = (int i, out string?) {
	if i > 0 {
		return "v\\{i}"
	}
	return null
}

func calls = (int x, int y, out string) {
	const s = pick(x) ?? pick(y) ?? return "none"
	return s + "!"
}

func vars = (string? a, string? b, out string) {
	const s = a ?? b ?? return "none"
	return s + "?"
}

func ints = (int x, int y, int z, out int) {
	const int n = num(x) ?? num(y) ?? num(z) ?? return -1
	return n + 1
}

func loop_sum = (out int) {
	var total = 0
	for i of 0..4 {
		const n = num(i - 2) ?? num(i - 1) ?? continue
		total += n
	}
	return total
}

pub func main = () {
	const a = pick(0)
	const b = pick(5)
	Console.write_line("\\{calls(1, 0)} \\{calls(0, 2)} \\{calls(0, 0)}")
	Console.write_line("\\{vars(a, b)} \\{vars(b, a)} \\{vars(a, a)} \\{b ?? "-"}")
	Console.write_line("\\{ints(1, 0, 0)} \\{ints(0, 0, 3)} \\{ints(0, 0, 0)} \\{loop_sum()}")
}
`,
		"coalesce_chain_exit",
		"v1! v2! none\nv5? v5? none v5\n11 31 -1 20\n",
		true,
		{ audit: true, js: true },
	);
});
