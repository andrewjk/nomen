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
import { apply_nulled, nulled_since } from "./loop_facts.ts";
import { exit_kind } from "./moved_variables.ts";
import narrow_condition from "./narrow_condition.ts";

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

interface KeptFacts {
	/** Whether `facts` was proved again from itself alone. */
	settled: boolean;
	facts: Fact[];
	/** The errors left with `facts` assumed. */
	errors: CompileError[];
	/** The errors left when every fact from before the loop is assumed. */
	trusting?: CompileError[];
}

function kept_facts(trial: LoopTrial): KeptFacts {
	if (trial.kept) return trial.kept;
	const out: KeptFacts = { settled: false, facts: forgotten_facts(trial), errors: [] };
	for (let round = 0; out.facts.length && round < MAX_ROUNDS && !out.settled; round++) {
		const result = run_trial(trial, out.facts);
		out.errors = result.errors;
		out.trusting ??= result.errors;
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
): { errors: CompileError[]; kept: Fact[]; ends: CheckStatus[] } {
	const loop = clone_node(trial.loop) as ForLoopNode | WhileLoopNode;
	const status = isolated(trial.entry);
	const base = status.values.length;
	for (const fact of facts) apply_bounds(fact.condition, status);

	if (loop.node_type === "while") {
		const condition = (loop as WhileLoopNode).condition;
		check_node(condition, status);
		status.allocations.length = 0;
		narrow_condition((loop as WhileLoopNode).condition, status, true, { is_loop: true });
	}
	check_block_node(loop as unknown as BlockNode, status);

	const ends = [...status.loop_continues!];
	if (exit_kind(loop) === undefined) ends.push(status);
	let kept = facts;
	for (const end of ends) {
		end.values.length = base;
		if (loop.update) check_node(clone_node(loop.update), end);
		kept = kept.filter((f) => evaluate_const_condition(f.condition, end) === true);
	}
	return { errors: status.errors, kept, ends };
}

/**
 * A copy of `status` whose check leaves no trace. It runs after the loop's
 * own check, so whatever that declares program-wide (a generic's instance)
 * already exists.
 */
function isolated(status: CheckStatus): CheckStatus {
	const copy = clone_status(status);
	const set = <T>(s: Set<T> | undefined) => s && new Set(s);
	copy.stack = status.stack.slice();
	copy.errors = [];
	copy.warnings = [];
	copy.allocations = [];
	copy.var_name_counter = { ...status.var_name_counter };
	copy.reported_capture_errors = set(status.reported_capture_errors);
	copy.reported_scope_errors = set(status.reported_scope_errors);
	copy.mutated_local_names = set(status.mutated_local_names);
	copy.invalidated_view_structs = set(status.invalidated_view_structs);
	copy.invalidated_view_fields =
		status.invalidated_view_fields &&
		new Map([...status.invalidated_view_fields].map(([k, v]) => [k, new Set(v)]));
	copy.hoisted_element_borrows =
		status.hoisted_element_borrows && new Map(status.hoisted_element_borrows);
	copy.hoisted_element_copies =
		status.hoisted_element_copies && new Map(status.hoisted_element_copies);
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
		const value = bound_to_node(String(right));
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
	return out;
}

const INTEGERS = /^u?int(8|16|32|64)?$/;

/** `n`, `xs.length`, `4`, `n - d`: a recorded bound, as the node it came from. */
function bound_to_node(expr: string): BaseNode | undefined {
	const leaf = /^(-?\d+|[A-Za-z_]\w*(\.\w+)*)$/;
	if (leaf.test(expr)) return string_to_node(expr);
	const parts = /^(\S+) ([+-]) (\S+)$/.exec(expr);
	if (!parts || !leaf.test(parts[1]) || !leaf.test(parts[3])) return undefined;
	return new OperationNode(
		0,
		parts[2] as Operator,
		string_to_node(parts[1]),
		string_to_node(parts[3]),
	);
}
