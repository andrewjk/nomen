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
