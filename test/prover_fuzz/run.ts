/**
 * npm run fuzz:prover [-- --minutes 5] [--seed N] [--units N]
 *
 * Looks for wrong proofs: generates functions that guard an index and read,
 * keeps the ones `nomen check` accepts, and runs each on arguments chosen to
 * break it (generate.ts, interpret.ts). Prints the smallest program for each
 * finding, and exits 1 if there are any. The same seed and number of units
 * always give the same functions, so `--seed N --units 1` replays a finding.
 */
import fs from "node:fs";
import path from "node:path";

import { confirming_program, type Finding, fuzz_batch, seeds_from, shrink } from "./fuzz";

const OUT = path.resolve("test", "out", "prover_fuzz");
/** Shrinking a finding can take a few seconds; past this many, only count. */
const MAX_SHRUNK = 25;

function usage(message: string): never {
	console.error(`${message}\nusage: npm run fuzz:prover -- [--minutes N] [--seed N] [--units N]`);
	process.exit(2);
}

const options: Record<string, number> = {};
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 2) {
	const name = args[i].replace(/^--/, "");
	const value = Number(args[i + 1]);
	if (!["minutes", "seed", "units"].includes(name)) usage(`unknown option ${args[i]}`);
	if (!(value > 0)) usage(`${args[i]} needs a positive number`);
	options[name] = value;
}
const start = Math.floor(options.seed ?? Math.random() * 1e9);
const limit = options.units ?? Infinity;
const deadline =
	options.minutes || !options.units
		? performance.now() + (options.minutes ?? 5) * 60_000
		: Infinity;

const total = { units: 0, accepted: 0, reached: 0 };
const findings: Finding[] = [];
console.log(`seed ${start}`);
while (total.units < limit && performance.now() < deadline) {
	const batch = fuzz_batch(seeds_from(start + total.units, Math.min(60, limit - total.units)));
	total.units += batch.units;
	total.accepted += batch.accepted;
	total.reached += batch.reached;
	findings.push(...batch.findings);
}
console.log(
	`${total.units} functions; ${total.accepted} accepted, ${total.reached} of them read a list when run; ` +
		`${findings.length} finding(s)`,
);

fs.rmSync(OUT, { recursive: true, force: true });
const seen = new Set<string>();
for (const finding of findings.slice(0, MAX_SHRUNK)) {
	const small = shrink(finding);
	const program = confirming_program(small, false);
	// The same fault found twice usually shrinks to the same text, apart from
	// numbers and names.
	const shape = program.replace(/\b[a-z]+_?\d+\b/g, "x").replace(/\d+/g, "0");
	if (seen.has(shape)) continue;
	seen.add(shape);
	const dir = path.join(OUT, `seed_${small.seed}`);
	fs.mkdirSync(dir, { recursive: true });
	const file = path.join(dir, "main.nm");
	fs.writeFileSync(file, `// ${small.what}\n${program}`);
	console.log(
		`\n---- seed ${small.seed}: ${small.what}\n${path.relative(".", file)}\n\n${program}`,
	);
}
if (findings.length > MAX_SHRUNK) {
	console.log(`${findings.length - MAX_SHRUNK} more, from seed ${findings[MAX_SHRUNK].seed} on`);
}
process.exit(findings.length ? 1 : 0);
