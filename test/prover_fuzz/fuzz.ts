import path from "node:path";

import { get_library } from "../../src/lib";
import parse from "../../src/parse";
import { print_program, print_unit, type Stmt, type Unit } from "./ast";
import { generate_inputs, generate_unit } from "./generate";
import { type Input, run_unit } from "./interpret";

/** Interpreting uses exceptions for control flow; their stacks are never read. */
Error.stackTraceLimit = 0;

const library = get_library(path.resolve(import.meta.dirname, "../../core"));
const BATCH = 60;
const INPUTS = 250;
const RETRIES = 2;

export interface Finding {
	seed: number;
	unit: Unit;
	/** The arguments that break it; none when the checker itself crashed. */
	input?: Input;
	what: string;
}

export interface Tally {
	units: number;
	accepted: number;
	/** Accepted units in which some input reached a read. */
	reached: number;
	findings: Finding[];
}

export type Verdict = "accepted" | "rejected" | { crash: string };

export type Checker = (units: Unit[]) => Verdict[];
let other_checker: Checker | undefined;

/** Check with something else than `parse` (compiler/fast/dev/fuzz.ts). */
export function set_checker(checker: Checker): void {
	other_checker = checker;
}

/** What the checker says of each unit, checked together as one program. */
export function check_units(units: Unit[]): Verdict[] {
	if (other_checker) return other_checker(units);
	const { source, lines } = print_program(units);
	let errors: { line?: number; message: string }[];
	try {
		errors = parse(source, library, undefined, { arch: "c", skip_dead_library: true }).errors;
	} catch (e) {
		if (units.length === 1) return [{ crash: String(e) }];
		// One unit crashes the checker: halve the batch until it is alone.
		const half = units.length >> 1;
		return [...check_units(units.slice(0, half)), ...check_units(units.slice(half))];
	}
	const verdicts = units.map((): Verdict => "accepted");
	for (const e of errors) {
		const i = lines.findIndex(([a, b]) => e.line !== undefined && e.line >= a && e.line <= b);
		if (i < 0) throw new Error(`an error outside every unit: ${e.message} (line ${e.line})`);
		verdicts[i] = "rejected";
	}
	return verdicts;
}

const accepts = (unit: Unit): boolean => check_units([unit])[0] === "accepted";
const crashes = (unit: Unit): string | undefined => {
	const verdict = check_units([unit])[0];
	return typeof verdict === "object" ? verdict.crash : undefined;
};

/** The first input that breaks a unit the checker accepted, if any. */
export function find_violation(
	unit: Unit,
	inputs: Input[],
): { input: Input; what: string } | "never read" | undefined {
	let reads = 0;
	for (const input of inputs) {
		const outcome = run_unit(unit, input);
		if (outcome.k === "violation") return { input, what: outcome.violation.what };
		if (outcome.k === "ok") reads += outcome.reads;
	}
	return reads === 0 ? "never read" : undefined;
}

/** Check and run the units of `seeds`; report each accepted one that breaks. */
export function fuzz_batch(seeds: number[]): Tally {
	const units = seeds.map((seed, i) => generate_unit(seed, i));
	const verdicts = check_units(units);
	// A function with two reads is rejected for either. Give each rejected one
	// more chances with a statement taken out: what is left is often provable.
	for (let round = 0; round < RETRIES; round++) {
		const again = units.flatMap((unit, i) => {
			if (verdicts[i] !== "rejected") return [];
			const options = [...without_one(unit)];
			return options.length ? [{ i, unit: options[(seeds[i] + round) % options.length] }] : [];
		});
		if (again.length === 0) break;
		const retried = check_units(again.map((x) => x.unit));
		again.forEach(({ i, unit }, j) => {
			if (retried[j] === "rejected") return;
			units[i] = unit;
			verdicts[i] = retried[j];
		});
	}
	const tally: Tally = { units: units.length, accepted: 0, reached: 0, findings: [] };
	units.forEach((unit, i) => {
		const verdict = verdicts[i];
		if (verdict === "rejected") return;
		if (verdict !== "accepted") {
			tally.findings.push({ seed: seeds[i], unit, what: `the checker crashed: ${verdict.crash}` });
			return;
		}
		tally.accepted++;
		const found = find_violation(unit, generate_inputs(seeds[i], INPUTS));
		if (found === "never read") return;
		tally.reached++;
		// An error elsewhere could have hidden this unit's own: check it alone.
		if (found && accepts(unit)) {
			tally.findings.push({ seed: seeds[i], unit, ...found });
		}
	});
	return tally;
}

export function seeds_from(start: number, count = BATCH): number[] {
	return Array.from({ length: count }, (_, i) => start + i);
}

/** The unit with one helper, or one of its outermost statements, taken out. */
function* without_one(unit: Unit): Generator<Unit> {
	const text = print_unit({ ...unit, helpers: [] });
	const unused = unit.helpers.filter((h) => !text.includes(`${h.name}(`));
	if (unused.length) {
		yield { ...unit, helpers: unit.helpers.filter((h) => !unused.includes(h)) };
		return;
	}
	const { body } = unit.main;
	for (let i = 1; i < body.length - 1; i++) {
		const s = body[i];
		if (s.k === "var" || s.k === "new") continue;
		yield { ...unit, main: { ...unit.main, body: body.filter((_, j) => j !== i) } };
	}
}

/** Every unit with one part of `unit` taken out or simplified. */
function* smaller(unit: Unit): Generator<Unit> {
	for (let i = 0; i < unit.helpers.length; i++) {
		yield { ...unit, helpers: unit.helpers.filter((_, j) => j !== i) };
	}
	for (const body of smaller_blocks(unit.main.body)) {
		yield { ...unit, main: { ...unit.main, body } };
	}
	if (unit.lists.length) yield { ...unit, lists: [] };
	if (unit.ints.length) yield { ...unit, ints: [] };
}

function* smaller_blocks(body: Stmt[]): Generator<Stmt[]> {
	for (let i = 0; i < body.length; i++) {
		const before = body.slice(0, i);
		const after = body.slice(i + 1);
		const s = body[i];
		if (s.k !== "return") yield [...before, ...after];
		if (s.k === "if") {
			yield [...before, ...s.body, ...after];
			for (const inner of smaller_blocks(s.body))
				yield [...before, { ...s, body: inner }, ...after];
			if (s.cond.k === "and" || s.cond.k === "or") {
				yield [...before, { ...s, cond: s.cond.a }, ...after];
				yield [...before, { ...s, cond: s.cond.b }, ...after];
			}
		}
		if (s.k === "while" || s.k === "for") {
			for (const inner of smaller_blocks(s.body))
				yield [...before, { ...s, body: inner }, ...after];
		}
	}
}

/** Take parts out of a finding while the checker still accepts what breaks. */
export function shrink(finding: Finding): Finding {
	if (!finding.input) return shrink_crash(finding);
	const inputs = [finding.input, ...generate_inputs(finding.seed, INPUTS)];
	let best = finding;
	for (let progress = true; progress;) {
		progress = false;
		const candidates: { unit: Unit; found: { input: Input; what: string } }[] = [];
		for (const unit of smaller(best.unit)) {
			try {
				const found = find_violation(unit, inputs);
				if (found && found !== "never read") candidates.push({ unit, found });
			} catch {
				// It uses a name whose declaration was taken out.
			}
		}
		if (candidates.length === 0) break;
		for (const { unit, found } of candidates) {
			if (!accepts(unit)) continue;
			best = { ...best, unit, ...found };
			progress = true;
			break;
		}
	}
	return best;
}

function shrink_crash(finding: Finding): Finding {
	let best = finding;
	for (let progress = true; progress;) {
		progress = false;
		for (const unit of smaller(best.unit)) {
			const crash = crashes(unit);
			if (!crash) continue;
			best = { ...best, unit, what: `the checker crashed: ${crash}` };
			progress = true;
			break;
		}
	}
	return best;
}

/** A program that shows the finding when run: the failing read panics
 *  (`at_or_panic`) instead of reading past the list. */
export function confirming_program(f: Finding, safe: boolean): string {
	if (!f.input) return print_program([f.unit]).source;
	const list = (name: string, items: bigint[]) => [
		`var ${name} = List<int>()`,
		...items.map((v) => `${name}.push(${v})`),
	];
	// `-9223372036854775808` isn't a literal the tokenizer reads.
	const value = (v: bigint) => (v === -(2n ** 63n) ? "-9223372036854775807 - 1" : String(v));
	const { source } = print_program(
		[f.unit],
		[
			...list("xs", f.input.xs),
			...list("ys", f.input.ys),
			`const result = ${f.unit.main.name}(ref xs, ys, ${f.input.ints.map(value).join(", ")})`,
			`Console.write_line("\\{result}")`,
		],
	);
	return safe ? source.replaceAll(".at(", ".at_or_panic(") : source;
}
