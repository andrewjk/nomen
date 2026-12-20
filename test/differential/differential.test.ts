/**
 * Differential testing of the aarch64 backend (see gen_program.ts).
 *
 * Each seed generates a program, builds it with the C backend (clang is the
 * reference) and with the aarch64 backend, runs both, and requires the same
 * output. On a mismatch the program is rebuilt with every optional assembly
 * pass off (NOMEN_ASM_SKIP=all, src/build.ts): if that run matches C, a
 * binary search over the pass pipeline names the first pass whose output
 * miscompiles the program.
 *
 * A few seeds run with the ordinary suite. For a deeper search:
 *
 *   NOMEN_DIFF_SEEDS=500 NOMEN_DIFF_START=1000 npx vp test test/differential
 */
import fs from "node:fs";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import { asm_pass_names } from "../../src/build.ts";
import build_and_check_output from "../build_and_check_output.ts";
import { generate_program } from "./gen_program.ts";

const COUNT = Number(process.env.NOMEN_DIFF_SEEDS ?? 6);
const START = Number(process.env.NOMEN_DIFF_START ?? 1);

function read_output(arch: "c" | "aarch64", name: string): string {
	return fs.readFileSync(path.resolve("test", "out", arch, name, "output.txt"), "utf8");
}

/** Build and run the aarch64 program with NOMEN_ASM_SKIP set to `skip`.
 *  The skip list goes into the source as a comment: the build cache keys on
 *  the source, not the environment. */
async function aarch64_output(src: string, name: string, skip: string): Promise<string> {
	const saved = process.env.NOMEN_ASM_SKIP;
	process.env.NOMEN_ASM_SKIP = skip;
	try {
		await build_and_check_output(`// skip: ${skip}\n${src}`, name, "", false, {
			arches: ["aarch64"],
		});
	} finally {
		if (saved === undefined) delete process.env.NOMEN_ASM_SKIP;
		else process.env.NOMEN_ASM_SKIP = saved;
	}
	return read_output("aarch64", name);
}

/** The first pass, in pipeline order, after which the program prints
 *  something other than `expected` (passes before it all run, it and every
 *  pass after it are skipped while searching). */
async function find_culprit(src: string, name: string, expected: string): Promise<string> {
	const passes = asm_pass_names();
	const wrong_with_first = async (k: number): Promise<boolean> =>
		(await aarch64_output(src, `${name}_bisect`, passes.slice(k).join(",") || "none")) !== expected;
	// wrong_with_first(0) is false (all skipped) and (passes.length) true.
	let lo = 0;
	let hi = passes.length;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (await wrong_with_first(mid)) hi = mid;
		else lo = mid;
	}
	return passes[hi - 1];
}

// Seeds that miscompiled in a way no small program reproduced: 5113 promoted
// an outer `int32` local as 8 bytes in a nested loop.
const PINNED = [5113];
const SEEDS = new Set([...Array.from({ length: COUNT }, (_, i) => START + i), ...PINNED]);

for (const seed of SEEDS) {
	test(`seed ${seed}: aarch64 prints what C prints`, async () => {
		const src = generate_program(seed);
		const name = `differential_${seed}`;
		// C first: its output is the reference (an empty expected prefix
		// accepts whatever it prints; the run still fails on a crash or leak).
		await build_and_check_output(src, name, "", false, { arches: ["c"] });
		const expected = read_output("c", name);
		const got = await aarch64_output(src, name, "");
		if (got === expected) return;

		const baseline = await aarch64_output(src, `${name}_nopasses`, "all");
		const culprit =
			baseline === expected
				? `the assembly pass ${await find_culprit(src, name, expected)}`
				: "aarch64 codegen (wrong even with every optional pass off)";
		fs.writeFileSync(path.resolve("test", "out", "aarch64", name, "program.nm"), src);
		expect.fail(
			`seed ${seed} miscompiles on aarch64 — ${culprit}.\n` +
				`program: test/out/aarch64/${name}/program.nm\n` +
				`expected (C):\n${expected}\ngot (aarch64):\n${got}`,
		);
		// A mismatch rebuilds the program once per bisection step.
	}, 600_000);
}
