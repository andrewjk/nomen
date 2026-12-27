import type AssignmentNode from "../../nodes/AssignmentNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type BlockNode from "../../nodes/BlockNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import clone_node from "../../nodes/clone_node.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type ForLoopNode from "../../nodes/ForLoopNode.ts";
import OperationNode, { type Operator } from "../../nodes/OperationNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type WhileLoopNode from "../../nodes/WhileLoopNode.ts";
import type CompileError from "../../types/CompileError.ts";
import check_block_node from "../check_block_node.ts";
import check_node from "../check_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import clone_status from "./clone_status.ts";
import evaluate_const_condition from "./evaluate_const_condition.ts";
import {
	apply_bounds,
	type ExactPath,
	expr_to_string,
	known_path_value,
	known_type_length,
	set_known_path_value,
	string_to_node,
} from "./flow_bounds.ts";
import isolated_status from "./isolated_status.ts";
import proves_linearly from "./linear_proof.ts";
import { apply_nulled, nulled_since } from "./loop_facts.ts";
import { exit_kind } from "./moved_variables.ts";
import narrow_condition from "./narrow_condition.ts";
import { parse_bound } from "./overflow.ts";

/**
 * Facts every pass of a loop keeps (docs/LOOP_FACTS.md, "Induction").
 *
 * The body is checked with every fact the loop could change forgotten
 * (`widen_loop_entry`). Some of those facts do hold each time round: two arrays
 * of the same length swapped, or a count that is only lowered while it is
 * positive. When the check fails to prove an access, the facts it forgot are
 * tried again: assume them, check a COPY of the body, and keep those that are
 * proved again on every way back to the top. A fact that is true on entry and
 * survives each pass is true on every pass, so an access the copy proves with
 * only those facts is safe, and its error is dropped.
 *
 * The body's own check stands as it is (its code is generated without the
 * extra facts); only its errors change.
 */
export interface LoopTrial {
	/** The loop before its body was checked. */
	loop: ForLoopNode | WhileLoopNode;
	/** The facts that held before the loop. */
	before: StackValue[];
	/** The status the body is checked from. */
	entry: CheckStatus;
	/** Where the body's own errors start. */
	first_error: number;
	/** The facts every pass keeps, once worked out. */
	kept?: KeptFacts;
	/** Facts that hold for the values the body stores, and held before the loop. */
	stored?: Fact[];
}

/** A value stored in a variable by a loop's body, and the bounds known of it. */
export interface LoopStore {
	name: string;
	/** `< xs.length`, each an operator and what it compares with. */
	bounds: [Operator, string][];
	range_lower?: number;
}

/** One forgotten fact, as the comparison it states. */
type Fact = { text: string; condition: OperationNode };

/** Loops deeper than this inside a trial aren't tried again themselves. */
const MAX_DEPTH = 2;
/** Facts only drop out, so few rounds settle it; past this, give up. */
const MAX_ROUNDS = 6;

const CODES = new Set<string>([
	"parameter_constraint_not_verified",
	"parameter_constraint_not_satisfied",
	"return_constraint_not_verified",
	"return_constraint_not_satisfied",
	"constraint_not_verified",
	"constraint_not_satisfied",
]);

/** The facts in `status`, copied shallowly: forgetting must not reach them. */
export function snapshot_facts(status: CheckStatus): StackValue[] {
	return status.values.map((v) =>
		v.path_bounds
			? { ...v, path_bounds: new Map([...v.path_bounds].map(([k, b]) => [k, { ...b }])) }
			: { ...v },
	);
}

/**
 * Before the loop's own check, once `status` has been widened: what a trial
 * needs. Undefined where one can't run: the body declares functions or types
 * (checking a copy would declare them twice) or a name that hides an outer one.
 */
export function prepare_trial(
	loop: ForLoopNode | WhileLoopNode,
	before: StackValue[],
	status: CheckStatus,
): LoopTrial | undefined {
	if ((status.loop_trial_depth ?? 0) >= MAX_DEPTH) return undefined;
	const outer = new Set(status.values.map((v) => v.name));
	const plain = (node: BaseNode): boolean => {
		if (["func", "struct", "enum", "bitset", "trait", "async_block"].includes(node.node_type)) {
			return false;
		}
		if (node.node_type === "declare" && outer.has((node as DeclarationNode).name)) return false;
		return child_nodes(node).every(plain);
	};
	if (!loop.statements.every(plain)) return undefined;
	return {
		loop: clone_node(loop) as ForLoopNode | WhileLoopNode,
		before,
		entry: clone_status(status),
		first_error: status.errors.length,
	};
}

/** After the loop's own check: drop the errors a kept fact disproves. */
export function settle_trial(trial: LoopTrial | undefined, status: CheckStatus): void {
	if (!trial) return;
	const unproven = (e: CompileError) => CODES.has(e.code) && !e.instantiated;
	if (!status.errors.slice(trial.first_error).some(unproven)) return;
	const starts = new Set<number>();
	const named = new Map<number, Set<string>>();
	const visit = (node: BaseNode): void => {
		starts.add(node.start);
		if (node.node_type === "value" || node.node_type === "op" || node.node_type === "access") {
			const names = named.get(node.start) ?? new Set();
			collect_names(node, names);
			named.set(node.start, names);
		}
		for (const child of child_nodes(node)) visit(child);
	};
	visit(trial.loop);

	const { settled, errors, trusting } = kept_facts(trial);
	if (!trusting) return;
	// Changing the list a `for` loop is over is an error of its own; that its
	// next element isn't there either adds nothing.
	const list_changed = status.errors
		.slice(trial.first_error)
		.some((e) => e.code === "mutated_while_iterating");
	const own = status.errors.splice(trial.first_error);
	for (const error of own) {
		if (!unproven(error) || !starts.has(error.start)) {
			status.errors.push(error);
			continue;
		}
		const at = errors.some((e) => CODES.has(e.code) && e.start === error.start);
		if (settled && !at) continue;
		const hidden = trusting.some((e) => CODES.has(e.code) && e.start === error.start);
		if (!hidden && list_changed) continue;
		if (!hidden && !error.message.includes(NOTE)) {
			error.message += `\n  ${loop_note(error.start, named, changed_names(trial.loop))}`;
		}
		status.errors.push(error);
	}
}

/** Note what is known of the value just stored in `target`, if a loop is on. */
export function record_loop_store(target: StackValue, status: CheckStatus): void {
	if (!status.loop_stores || !INTEGERS.test(target.type.name) || target.type.is_array) return;
	const all = (op: Operator, exprs: string[] | undefined): [Operator, string][] =>
		(exprs ?? []).map((e) => [op, e]);
	status.loop_stores.push({
		name: target.name,
		bounds: [
			...all("<", target.upper_bound_exprs),
			...all("<=", target.upper_bound_inclusive_exprs),
			...all("<=", target.alias_of ? [target.alias_of] : undefined),
			...all(">", target.lower_bound_exprs),
			...all(">=", target.lower_bound_inclusive_exprs),
		],
		range_lower: target.range_lower,
	});
}

/**
 * After the body's check: what is known of a value it stores in a variable from
 * outside (`found = i`) may be true of the start value too (`var found = -1`,
 * which is below any length). No fact from before the loop says so, but the
 * trial can check it like the others.
 */
export function note_stores(
	trial: LoopTrial | undefined,
	body: CheckStatus,
	status: CheckStatus,
): void {
	const stores = body.loop_stores ?? [];
	// A loop inside another: they are values of the outer body too.
	status.loop_stores?.push(...stores);
	if (!trial || !stores.length) return;
	const is_outer = (name: string): boolean => {
		const i = trial.entry.values.findLastIndex((v) => v.name === name);
		return i >= 0 && i < status.values.length && status.values[i].name === name;
	};
	const before = { ...trial.entry, values: trial.before.slice() };
	const found = new Map<string, Fact>();
	const add = (name: string, op: Operator, bound: string): void => {
		const value = parse_bound(bound);
		const text = `${name} ${op} ${bound}`;
		if (!value || found.has(text)) return;
		const names = new Set<string>();
		collect_names(value, names);
		if (names.has(name) || ![...names].every((n) => /^-?\d/.test(n) || is_outer(n))) return;
		const condition = new OperationNode(0, op, string_to_node(name), value);
		if (is_proved(condition, before)) found.set(text, { text, condition });
	};
	for (const name of new Set(stores.map((s) => s.name))) {
		if (!is_outer(name)) continue;
		const own = stores.filter((s) => s.name === name);
		for (const [op, bound] of own.flatMap((s) => s.bounds)) add(name, op, bound);
		const start = trial.before.findLast((v) => v.name === name)?.range_lower;
		const lowest = Math.min(...[start, ...own.map((s) => s.range_lower)].map((n) => n ?? NaN));
		if (Number.isSafeInteger(lowest)) add(name, ">=", String(lowest));
	}
	trial.stored = [...found.values()];
}

/**
 * After the loop, and after what it changes is forgotten: the facts about stored
 * values that every pass keeps and that hold at every way out.
 */
export function keep_stored_facts(trial: LoopTrial | undefined, status: CheckStatus): void {
	if (!trial?.stored?.length) return;
	const { settled, facts, exits } = kept_facts(trial);
	const conditions = trial.loop.node_type === "while" ? 1 : 0;
	if (!settled || !exits || exits.length < breaks_of(trial.loop) + conditions) return;
	for (const fact of trial.stored) {
		if (!facts.some((f) => f.text === fact.text)) continue;
		if (exits.every((exit) => is_proved(fact.condition, exit))) {
			apply_bounds(fact.condition, status);
		}
	}
}

/** How many `break`s leave `loop` itself. */
function breaks_of(loop: BaseNode): number {
	let count = 0;
	const visit = (node: BaseNode): void => {
		if (node.node_type === "break") count++;
		if (node.node_type !== "for" && node.node_type !== "while") child_nodes(node).forEach(visit);
	};
	child_nodes(loop).forEach(visit);
	return count;
}

interface KeptFacts {
	/** Whether `facts` was proved again from itself alone. */
	settled: boolean;
	facts: Fact[];
	/** The errors left with `facts` assumed. */
	errors: CompileError[];
	/** The errors left when every fact from before the loop is assumed. */
	trusting?: CompileError[];
	/** With `facts` assumed: the state at each `break`, and once the condition has run. */
	exits?: CheckStatus[];
}

function kept_facts(trial: LoopTrial): KeptFacts {
	if (trial.kept) return trial.kept;
	const out: KeptFacts = { settled: false, facts: forgotten_facts(trial), errors: [] };
	const texts = new Set(out.facts.map((f) => f.text));
	out.facts.push(...(trial.stored ?? []).filter((f) => !texts.has(f.text)));
	for (let round = 0; out.facts.length && round < MAX_ROUNDS && !out.settled; round++) {
		const result = run_trial(trial, out.facts);
		out.errors = result.errors;
		out.trusting ??= result.errors;
		out.exits = result.exits;
		out.settled = result.kept.length === out.facts.length;
		out.facts = result.kept;
	}
	return (trial.kept = out);
}

/**
 * After the loop: an exact field value (a Buffer's `cap`) that every pass
 * leaves as it was, though the body replaces its owner on some path
 * (`if full { buf = Buffer<int>(); buf.alloc_int(8) }`). A `break` could leave
 * in between, so a loop with one keeps nothing.
 */
export function keep_reset_paths(
	trial: LoopTrial | undefined,
	before: ExactPath[],
	status: CheckStatus,
): void {
	if (!trial) return;
	const lost = before.filter((e) => known_path_value(e.path, status) !== e.value);
	if (!lost.length) return;
	const replaced = new Set<string>();
	let breaks = false;
	const visit = (node: BaseNode, nested: boolean): void => {
		if (node.node_type === "break" && !nested) breaks = true;
		if (node.node_type === "assign") {
			const target = expr_to_string((node as AssignmentNode).left_value);
			if (target) replaced.add(target);
		}
		const inner = nested || node.node_type === "for" || node.node_type === "while";
		for (const child of child_nodes(node)) visit(child, inner);
	};
	for (const child of child_nodes(trial.loop)) visit(child, false);
	if (breaks) return;
	for (const e of lost) {
		const owner = e.path.slice(0, e.path.lastIndexOf("."));
		if (!replaced.has(owner)) continue;
		if (status.values.findLast((v) => v.name === e.decl.name) !== e.decl) continue;
		const { settled, facts } = kept_facts(trial);
		if (!settled) return;
		const holds = (text: string) => facts.some((f) => f.text === text);
		if (holds(`${e.path} >= ${e.value}`) && holds(`${e.path} < ${e.value + 1}`)) {
			set_known_path_value(e.decl, e.path, e.value);
		}
	}
}

/**
 * A variable that a pass ends with null is null when the next one starts,
 * though the body was checked as if it weren't. Check a copy that starts with
 * it null, and report what that finds.
 */
export function check_null_entry(
	trial: LoopTrial | undefined,
	body: CheckStatus,
	status: CheckStatus,
): void {
	if (!trial) return;
	const { loop, entry } = trial;
	const falls_through = exit_kind(loop) === undefined || !!loop.update;
	let ends = [...(body.loop_continues ?? []), ...(falls_through ? [body] : [])];
	let errors: CompileError[] = [];
	for (;;) {
		// Each round adds a name or path to `entry`, so this ends.
		const nulled = nulled_since(entry, ends);
		if (!nulled.names.size && !nulled.paths.size) break;
		apply_nulled(nulled, entry);
		({ errors, ends } = run_trial(trial, []));
	}
	for (const error of errors) {
		if (error.code !== "variable_may_be_null") continue;
		if (status.errors.some((e) => e.code === error.code && e.start === error.start)) continue;
		status.errors.push(error);
	}
}

/** Why an access that a first pass would prove isn't proved. */
function loop_note(start: number, named: Map<number, Set<string>>, changed: Set<string>): string {
	const name = [...(named.get(start) ?? [])].find((n) => changed.has(n));
	const subject = name ? `'${name}'` : "A value this rests on";
	return `${subject} ${NOTE}, so what was known before the loop may not hold here --> check it in the loop condition, or guard this access`;
}

const NOTE = "changes in this loop";

/** The variables a loop assigns or passes by `ref`. */
function changed_names(loop: BaseNode): Set<string> {
	const out = new Set<string>();
	const visit = (node: BaseNode): void => {
		if (node.node_type === "assign") collect_names((node as AssignmentNode).left_value, out);
		const call = node as { ref_param_indices?: number[]; params?: BaseNode[] };
		for (const i of call.ref_param_indices ?? []) {
			if (call.params?.[i]) collect_names(call.params[i], out);
		}
		for (const child of child_nodes(node)) visit(child);
	};
	visit(loop);
	return out;
}

function collect_names(node: BaseNode, names: Set<string>): void {
	if (node.node_type === "value") names.add(String((node as ValueNode).value));
	for (const child of child_nodes(node)) collect_names(child, names);
}

/** Check a copy of the loop with `facts` assumed at the top of its body. */
function run_trial(
	trial: LoopTrial,
	facts: Fact[],
): { errors: CompileError[]; kept: Fact[]; ends: CheckStatus[]; exits: CheckStatus[] } {
	const loop = clone_node(trial.loop) as ForLoopNode | WhileLoopNode;
	const status = isolated(trial.entry);
	const base = status.values.length;
	for (const fact of facts) apply_bounds(fact.condition, status);
	const exits: CheckStatus[] = [];
	status.loop_breaks = [];

	if (loop.node_type === "while") {
		const condition = (loop as WhileLoopNode).condition;
		check_node(condition, status);
		status.allocations.length = 0;
		exits.push(clone_status(status));
		narrow_condition((loop as WhileLoopNode).condition, status, true, { is_loop: true });
	}
	check_block_node(loop as unknown as BlockNode, status);

	const ends = [...status.loop_continues!];
	if (exit_kind(loop) === undefined) ends.push(status);
	let kept = facts;
	for (const end of ends) {
		end.values.length = base;
		if (loop.update) check_node(clone_node(loop.update), end);
		kept = kept.filter((f) => is_proved(f.condition, end));
	}
	const breaks = status.loop_breaks;
	for (const end of breaks) end.values.length = base;
	return { errors: status.errors, kept, ends, exits: [...breaks, ...exits] };
}

function is_proved(condition: OperationNode, status: CheckStatus): boolean {
	return evaluate_const_condition(condition, status) === true || proves_linearly(condition, status);
}

/** A copy of `status` to check the loop's copy in, one trial deeper. */
function isolated(status: CheckStatus): CheckStatus {
	const copy = isolated_status(status);
	copy.loop_stores = undefined;
	copy.loop_exit_moves = { base: copy.values.length, broke: new Set(), continued: new Set() };
	copy.loop_trial_depth = (status.loop_trial_depth ?? 0) + 1;
	copy.loop_continues = [];
	return copy;
}

/** The facts from before the loop that the body's status no longer proves. */
function forgotten_facts(trial: LoopTrial): Fact[] {
	const out: Fact[] = [];
	const seen = new Set<string>();
	const add = (left: string, op: Operator, right: string | number | undefined) => {
		if (right === undefined || (typeof right === "number" && !Number.isFinite(right))) return;
		const key = `${left} ${op} ${right}`;
		if (seen.has(key)) return;
		seen.add(key);
		const value = parse_bound(String(right));
		if (!value) return;
		const condition = new OperationNode(0, op, string_to_node(left), value);
		if (evaluate_const_condition(condition, trial.entry) !== true)
			out.push({ text: key, condition });
	};
	const add_range = (left: string, lower?: number, upper?: number) => {
		add(left, ">=", lower);
		// A start of 3 that only falls to 0 still never goes below it.
		if (lower !== undefined && lower > 0) add(left, ">=", 0);
		add(left, "<", upper);
	};
	for (const v of trial.before) {
		// A shadowed name's facts belong to a variable the body can't see.
		if (trial.before.findLast((o) => o.name === v.name) !== v) continue;
		if (/^\w+$/.test(v.name) && !v.type?.is_array && v.type?.name) {
			if (typeof v.const_value === "number") {
				add_range(v.name, v.const_value, v.const_value + 1);
			}
			if (INTEGERS.test(v.type.name)) {
				add_range(v.name, v.range_lower, v.range_upper);
				// `var hi = xs.length`: still true as a bound once `hi` only falls.
				add(v.name, "<=", v.alias_of);
				add(v.name, ">=", v.alias_of);
				for (const e of v.lower_bound_exprs ?? []) add(v.name, ">", e);
				for (const e of v.lower_bound_inclusive_exprs ?? []) add(v.name, ">=", e);
				for (const e of v.upper_bound_exprs ?? []) add(v.name, "<", e);
				for (const e of v.upper_bound_inclusive_exprs ?? []) add(v.name, "<=", e);
			}
		}
		const length = known_type_length(v);
		if (length !== undefined) add_range(`${v.name}.length`, length, length + 1);
		for (const [path, b] of v.path_bounds ?? []) {
			add_range(path, b.range_lower, b.range_upper);
			for (const e of b.lower ?? []) add(path, ">", e);
			for (const e of b.lower_inclusive ?? []) add(path, ">=", e);
			for (const e of b.upper ?? []) add(path, "<", e);
			for (const e of b.upper_inclusive ?? []) add(path, "<=", e);
		}
	}
	// `a = (a + 1) % xs.length` keeps `a` in range, if it starts there.
	const start = { ...trial.entry, values: trial.before };
	for (const [name, divisor] of remainders(trial.loop, trial.entry)) {
		for (const [op, right] of [
			["<", divisor],
			[">=", "0"],
		] as const) {
			const value = parse_bound(right);
			const holds = value && new OperationNode(0, op, string_to_node(name), value);
			if (holds && is_proved(holds, start)) add(name, op, right);
		}
	}
	return out;
}

/** Each variable the loop sets to a remainder, and what it divides by. */
function remainders(loop: BaseNode, status: CheckStatus): [string, string][] {
	const out: [string, string][] = [];
	const visit = (node: BaseNode): void => {
		if (node.node_type === "assign") {
			const { left_value, right_value, operator } = node as AssignmentNode;
			const value = right_value as OperationNode;
			if (!operator && left_value.node_type === "value" && value?.node_type === "op") {
				const divisor = value.op === "%" && expr_to_string(value.right_value, status);
				if (divisor) out.push([(left_value as ValueNode).value, divisor]);
			}
		}
		for (const child of child_nodes(node)) visit(child);
	};
	visit(loop);
	return out;
}

const INTEGERS = /^u?int(8|16|32|64)?$/;
