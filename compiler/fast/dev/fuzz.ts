/// <reference types="node" />
/**
 * dev/fuzz.sh [--minutes N] [--seed N] [--units N]: the prover fuzzer (test/prover_fuzz) with nomenf as the checker.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { print_program, type Unit } from "../../../test/prover_fuzz/ast";
import { set_checker, type Verdict } from "../../../test/prover_fuzz/fuzz";

const build = path.resolve(import.meta.dirname, "../build");
const dir = path.join(build, "fz", String(process.pid));
fs.mkdirSync(dir, { recursive: true });
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
const file = path.join(dir, "x.nm");

set_checker((units: Unit[]): Verdict[] => {
	const verdicts = units.map((): Verdict => "accepted");
	// (It only goes on to code when there are no errors, so take out what has one until there are none.)
	let left = units.map((_, i) => i);
	while (left.length) {
		const { source, lines } = print_program(left.map((i) => units[i]));
		fs.writeFileSync(file, source);
		const run = spawnSync("./nomenf", ["target", file, "-o", path.join(dir, "x"), "--unproven"], {
			cwd: build,
			encoding: "utf8",
		});
		const crashed = run.signal ?? (run.status !== 0 && run.status !== 1 ? run.status : undefined);
		if (crashed !== undefined && crashed !== null) {
			if (left.length > 1) {
				const half = left.length >> 1;
				for (const part of [left.slice(0, half), left.slice(half)]) {
					check_part(part);
				}
				return verdicts;
			}
			verdicts[left[0]] = { crash: `${crashed}: ${run.stderr.slice(0, 200)}` };
			return verdicts;
		}
		const bad = new Set<number>();
		const at = [
			...run.stdout
				.replace(/^Warning: .*\n File: .*$/gm, "")
				.matchAll(/^Unproven .*?:(\d+):\d+ /gm),
			...run.stdout.replace(/^Warning: .*\n File: .*$/gm, "").matchAll(/^ File: .*?:(\d+):\d+$/gm),
		];
		for (const [, line] of at) {
			const i = lines.findIndex(([a, b]) => Number(line) >= a && Number(line) <= b);
			if (i < 0)
				throw new Error(
					`an error outside every unit, at ${line}: ${run.stdout
						.split("\n")
						.filter((l) => l.includes(`:${line}:`))
						.join("\n")}`,
				);
			bad.add(left[i]);
		}
		for (const i of bad) verdicts[i] = "rejected";
		if (run.status === 0) return verdicts;
		if (bad.size === 0) throw new Error(`no place: ${run.stdout.slice(0, 600)}`);
		left = left.filter((i) => !bad.has(i));
	}
	return verdicts;

	function check_part(part: number[]): void {
		const said = check(part.map((i) => units[i]));
		part.forEach((i, j) => (verdicts[i] = said[j]));
	}
});

const check = (units: Unit[]): Verdict[] => check_units(units);

import { check_units } from "../../../test/prover_fuzz/fuzz";
await import("../../../test/prover_fuzz/run");
