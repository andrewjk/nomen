import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Swapping two owners through a `mv` temporary: `const t = mv a` used to
// drop `a` from scope-exit cleanup, so the following `a = mv b` freed the
// buffer `t` had just taken (a double free on both backends) and `a`'s new
// value was never freed. The donor now keeps a run-time moved state instead
// (a cleared array, a dropped string buffer, a flagged struct), and the
// audit run checks every buffer is freed exactly once.
const SOURCE = `

func arrays = (int n, out int) {
	if n < 1 {
		return 0
	}
	var prev = Array<int>.with(1, n)
	var curr = Array<int>.with(2, n)
	for i of 0..5 {
		const t = mv prev
		prev = mv curr
		curr = mv t
	}
	return prev.at_or(0, -1) * 10 + curr.at_or(0, -1)
}

func lists = (out int) {
	var p = List<int>()
	p.push(1)
	var q = List<int>()
	q.push(2)
	const t = mv p
	p = mv q
	q = mv t
	return p.at_or(0, -1) * 10 + q.at_or(0, -1)
}

func strings = (out string) {
	var a = "a".copy()
	var b = "b".copy()
	for i of 0..3 {
		const t = mv a
		a = mv b
		b = mv t
	}
	return a + b
}

func maybe = (bool flip, out int) {
	var prev = Array<int>.with(1, 3)
	var curr = Array<int>.with(2, 3)
	if flip {
		const t = mv prev
		prev = mv curr
		curr = mv t
	}
	return prev.at_or(0, -1) * 10 + curr.at_or(0, -1)
}

Console.write_line("\\{arrays(4)} \\{lists()} \\{strings()} \\{maybe(true)} \\{maybe(false)}")
`;

test("swapping owners through a mv temporary frees each buffer once", async () => {
	await build_and_check_output(SOURCE, "mv_swap", "21 21 ba 21 12\n");
});
