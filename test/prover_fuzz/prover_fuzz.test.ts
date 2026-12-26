import { expect, test } from "vite-plus/test";

import build_and_check_output from "../build_and_check_output";
import type { Expr, Stmt, Unit } from "./ast";
import { print_program } from "./ast";
import { check_units, confirming_program, find_violation, shrink } from "./fuzz";
import { generate_inputs, generate_unit } from "./generate";
import { type Input, run_unit } from "./interpret";

// The fuzzer itself runs on demand (npm run fuzz:prover). These keep it
// honest: its interpreter must agree with compiled programs, and it must see
// a read that a guard doesn't cover.

const v = (name: string): Expr => ({ k: "var", name });
const n = (value: number): Expr => ({ k: "int", v: BigInt(value) });

function reading(guard_from: number, at: Expr, before: Stmt[] = []): Unit {
	return {
		id: 0,
		ints: [],
		lists: [],
		helpers: [],
		main: {
			name: "case_0",
			params: [
				{ name: "xs", type: "ref list" },
				{ name: "ys", type: "list" },
				...["a", "b", "c"].map((name) => ({ name, type: "int" as const })),
			],
			result: {},
			body: [
				{
					k: "if",
					cond: {
						k: "and",
						a: { k: "cmp", op: ">=", a: v("a"), b: n(guard_from) },
						b: { k: "cmp", op: "<", a: v("a"), b: { k: "len", list: "xs" } },
					},
					body: [...before, { k: "return", value: { k: "at", list: "xs", index: at } }],
				},
				{ k: "return", value: n(0) },
			],
		},
	};
}

test("a covered read has no violation, and an uncovered one is found", () => {
	const inputs = generate_inputs(1, 250);
	const minus_one: Expr = { k: "bin", op: "-", a: v("a"), b: n(1) };
	expect(find_violation(reading(0, v("a")), inputs)).toBeUndefined();
	expect(find_violation(reading(1, minus_one), inputs)).toBeUndefined();
	expect(find_violation(reading(0, minus_one), inputs)).toMatchObject({
		what: expect.stringContaining("reads index -1"),
	});
	expect(find_violation(reading(0, v("a"), [{ k: "clear", list: "xs" }]), inputs)).toMatchObject({
		what: expect.stringContaining("of a list of 0"),
	});
});

test("the checker's verdicts are pinned to the right function", () => {
	const minus_one: Expr = { k: "bin", op: "-", a: v("a"), b: n(1) };
	const units = [reading(0, v("a")), reading(0, minus_one), reading(1, minus_one)].map(
		(u, id): Unit => ({ ...u, id, main: { ...u.main, name: `case_${id}` } }),
	);
	expect(check_units(units)).toEqual(["accepted", "rejected", "accepted"]);
});

test("a finding shrinks to what matters", () => {
	// `find_violation` alone decides here: the checker rejects this one, so
	// nothing may be taken out.
	const unit = reading(0, v("b"));
	const input: Input = { xs: [1n], ys: [], ints: [0n, 5n, 0n] };
	const finding = { seed: 1, unit, input, what: "xs.at(b)" };
	expect(shrink(finding).unit).toEqual(unit);
	expect(confirming_program(finding, true)).toContain("xs.at_or_panic(b)");
});

test("the interpreter prints what the compiled program prints", async () => {
	const units: Unit[] = [];
	const calls: string[] = [];
	const expected: string[] = [];
	const values = (items: bigint[]) => items.map((x) => `.push(${x})`);
	for (let start = 1; units.length < 25; start += 60) {
		const batch = Array.from({ length: 60 }, (_, i) => generate_unit(start + i, start + i));
		check_units(batch).forEach((verdict, i) => {
			if (verdict !== "accepted" || units.length === 25) return;
			const unit = batch[i];
			// Without globals: they would carry over from one call to the next.
			if (unit.ints.length) return;
			const inputs = generate_inputs(start + i, 40).filter((x) => x.ints[0] > -(2n ** 62n));
			let used = 0;
			for (const input of inputs) {
				const outcome = run_unit(unit, input);
				if (outcome.k !== "ok" || outcome.reads === 0 || used === 3) continue;
				if (input.ints.some((x) => x < -(2n ** 62n))) continue;
				const id = `${unit.id}_${used++}`;
				calls.push(`var xs_${id} = List<int>()`, `var ys_${id} = List<int>()`);
				calls.push(...values(input.xs).map((push) => `xs_${id}${push}`));
				calls.push(...values(input.ys).map((push) => `ys_${id}${push}`));
				const args = `ref xs_${id}, ys_${id}, ${input.ints.join(", ")}`;
				calls.push(`const r_${id} = ${unit.main.name}(${args})`);
				calls.push(`Console.write_line("\\{r_${id}}")`);
				expected.push(String(outcome.value));
			}
			if (used) units.push(unit);
		});
	}
	const { source } = print_program(units, calls);
	await build_and_check_output(source, "prover_fuzz_interpreter", `${expected.join("\n")}\n`, true);
}, 180_000);
