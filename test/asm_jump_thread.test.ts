import { expect, test } from "vite-plus/test";

import { drop_dead_labels_lines } from "../src/build_aarch64/asm_dead_labels";
import { thread_jumps_lines } from "../src/build_aarch64/asm_jump_thread";

function run(lines: string[]): string[] {
	return thread_jumps_lines(lines).filter((l) => l.trim() !== "");
}

test("a branch to a lone `b X` goes to X", () => {
	const out = run([
		"b.lt Lelse",
		"add x0, x0, #1",
		"b Lend",
		"Lelse:",
		"b L.exit",
		"Lend:",
		"ret",
		"L.exit:",
		"ret",
	]);
	expect(out[0]).toBe("b.lt L.exit");
});

test("the whole if/else chain collapses with the label drop", () => {
	const lines = [
		"L.w:",
		"cmp x0, #57",
		"b.gt Lelse",
		"add x24, x24, #1",
		"b Lend",
		"Lelse:",
		"b L.end",
		"Lend:",
		"b L.w",
		"L.end:",
		"ret",
	];
	const out = thread_jumps_lines(drop_dead_labels_lines(thread_jumps_lines(lines))).filter(
		(l) => l.trim() !== "",
	);
	expect(out).toEqual([
		"L.w:",
		"cmp x0, #57",
		"b.gt L.end",
		"add x24, x24, #1",
		"b L.w",
		"L.end:",
		"ret",
	]);
});

test("cbz/cbnz thread, tbz does not", () => {
	const out = run(["cbz x1, La", "tbz x1, #3, La", "ret", "La:", "b Lb", "Lb:", "ret"]);
	expect(out[0]).toBe("cbz x1, Lb");
	expect(out[1]).toBe("tbz x1, #3, La");
});

test("a jump cycle stops threading", () => {
	const lines = ["b La", "La:", "b Lb", "Lb:", "b La"];
	const out = run(lines);
	expect(out).toContain("La:");
	expect(out).toContain("Lb:");
});

test("code after an unconditional branch goes up to the next label or directive", () => {
	expect(run(["b L1", "mov x0, #1", "add x0, x0, #2", "L1:", "ret"])).toEqual(["L1:", "ret"]);
	expect(run(["ret", "mov x0, #1", ".p2align 2", "f:", "ret"])).toEqual([
		"ret",
		".p2align 2",
		"f:",
		"ret",
	]);
});

test("a computed branch keeps the code after a b", () => {
	const lines = ["br x9", "b L1", "b L2", "L1:", "ret", "L2:", "ret"];
	expect(run(lines)).toEqual(lines);
});

test("a jump to the next label goes", () => {
	expect(run(["b L1", "L0:", "L1:", "ret"])).toEqual(["L0:", "L1:", "ret"]);
});

test("data and symbol assignments after a ret stay", () => {
	const lines = ["ret", "solar_mass: .double 39.4", "alias = target", "mov x0, #1"];
	expect(run(lines)).toEqual(lines);
});
