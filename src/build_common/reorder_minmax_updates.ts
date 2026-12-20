import { ALL_INT_TYPES } from "../built_in_types.ts";
import { is_int_literal } from "../int_literal.ts";
import type AssignmentNode from "../nodes/AssignmentNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type IfElseNode from "../nodes/IfElseNode.ts";
import type OperationNode from "../nodes/OperationNode.ts";
import type Type from "../nodes/Type.ts";
import type ValueNode from "../nodes/ValueNode.ts";

/**
 * Min/max update reordering — a release-mode AST pre-pass for both
 * native backends.
 *
 * The edit-distance cell
 *
 *     var best = prev.at(i) + 1
 *     const insertion = curr.at(i - 1) + 1      // last iteration's store
 *     if insertion < best { best = insertion }
 *     const substitution = prev.at(i - 1) + cost
 *     if substitution < best { best = substitution }
 *     curr.set(i, best)
 *
 * applies the candidate that depends on the previous iteration (it reads
 * `curr`, which the loop writes) first, so both selects sit on the
 * loop-carried chain. clang keeps that order. min is associative and
 * commutative, so the pass moves the carried update last:
 *
 *     const substitution = prev.at(i - 1) + cost
 *     if substitution < best { best = substitution }
 *     const insertion = curr.at(i - 1) + 1
 *     if insertion < best { best = insertion }
 *
 * leaving one compare-and-select on the chain. Any dynamic-programming
 * recurrence that takes a min or max over neighbouring cells (edit
 * distance, LCS-style alignments, DTW) has this shape; clang and GCC keep
 * the source order (the levenshtein benchmark: about 1.7x on the C backend).
 *
 * Shape: a run of two or more consecutive top-level statement pairs of a
 * loop body, each
 *
 *     const|var a = <expr>
 *     if a < m { m = a }          (or <=, or the mirrored `m > a`)
 *
 * on the same `m`, all minimums or all maximums.
 *
 * Soundness (the reordered run leaves every name with the value it had):
 * - Integers only: `m` and every candidate have one integer type, so the
 *   comparisons are one total order and min(min(m, a), b) ==
 *   min(min(m, b), a) exactly (ties pick equal values). Floats never
 *   match: NaN and -0.0 make float min order-dependent.
 * - The candidates' initializers (and their hoisted `allocations`) are
 *   pure: identifiers, integer literals, `+ - * & | ^` and comparisons
 *   without operator functions, groups, and `.at(i)` on a string or an
 *   array, whose index contract was discharged at compile time (SPEC: an
 *   unproven `.at` is a compile error), so it cannot panic. Nothing in the
 *   run writes memory, so the reads see the same values in either order.
 * - No candidate's initializer names `m` or a name another pair in the run
 *   declares, so each computes the same value wherever it runs. Each
 *   declaration still precedes its own `if`, and every name the run
 *   declares is declared after it.
 *
 * Profitability: within a run, pairs whose candidate reads an array the
 * loop body writes (a receiver of any method call other than `.at`, an
 * assignment target, or a call argument) move after those that don't,
 * keeping their relative order. A run with nothing to move is left alone.
 *
 * The rewrite is undone after the build (the AST is shared between
 * builds); every build re-runs it deterministically.
 *
 * Kill-switch: `set_reorder_minmax_updates_enabled` (default ON).
 */

let reorder_on = true;

/** Kill-switch for A/B tests (default: ON). */
export function set_reorder_minmax_updates_enabled(enabled: boolean): void {
	reorder_on = enabled;
}

const INT_NAMES = new Set(ALL_INT_TYPES);
const PURE_OPS = new Set(["+", "-", "*", "&", "|", "^", "<", "<=", ">", ">=", "==", "!="]);
const BACK_REFS = ["parent", "scope", "resolved_function", "closure_decl", "unwrap_source"];

function kids(node: BaseNode): BaseNode[] {
	return child_nodes(node, BACK_REFS);
}

interface Update {
	/** The declaration and the `if`, adjacent in the body. */
	decl: DeclarationNode;
	cond: IfElseNode;
	target: string;
	dir: "min" | "max";
	/** Names the initializer (and its allocations) read. */
	reads: Set<string>;
	/** Names the pair declares (the candidate and its allocations). */
	defines: Set<string>;
	/** Array receivers the initializer indexes. */
	indexed: Set<string>;
}

/**
 * Reorder every qualifying run under `root`. Returns the undo function
 * restoring the original statement order.
 */
export function reorder_minmax_updates(root: BaseNode): () => void {
	if (!reorder_on) return () => {};
	const undo: (() => void)[] = [];
	const seen = new Set<BaseNode>();
	const visit = (node: BaseNode): void => {
		if (seen.has(node)) return;
		seen.add(node);
		if (node.node_type === "for" || node.node_type === "while") {
			const body = (node as { statements?: BaseNode[] }).statements;
			if (Array.isArray(body)) reorder_body(body, undo);
		}
		for (const c of kids(node)) visit(c);
	};
	visit(root);
	return () => {
		for (let i = undo.length - 1; i >= 0; i--) undo[i]();
	};
}

function reorder_body(body: BaseNode[], undo: (() => void)[]): void {
	let written: Set<string> | null = null;
	for (let i = 0; i + 3 < body.length;) {
		const run: Update[] = [];
		let j = i;
		while (j + 1 < body.length) {
			const u = as_update(body[j], body[j + 1]);
			if (!u) break;
			if (run.length > 0 && (u.target !== run[0].target || u.dir !== run[0].dir)) break;
			run.push(u);
			j += 2;
		}
		if (run.length < 2) {
			i += 1;
			continue;
		}
		written ??= written_names(body);
		apply_run(body, i, run, written, undo);
		i = j;
	}
}

function apply_run(
	body: BaseNode[],
	at: number,
	run: Update[],
	written: Set<string>,
	undo: (() => void)[],
): void {
	// Independence: no initializer reads the target or another pair's names.
	for (const u of run) {
		if (u.reads.has(u.target)) return;
		for (const other of run) {
			if (other === u) continue;
			for (const name of other.defines) {
				if (u.reads.has(name)) return;
			}
			if (other.defines.has(u.target)) return;
		}
	}
	const carried = (u: Update): boolean => [...u.indexed].some((r) => written.has(r));
	const order = [...run.filter((u) => !carried(u)), ...run.filter(carried)];
	if (order.every((u, k) => u === run[k])) return;
	const original = body.slice(at, at + run.length * 2);
	const next = order.flatMap((u) => [u.decl, u.cond]);
	body.splice(at, next.length, ...next);
	undo.push(() => {
		body.splice(at, original.length, ...original);
	});
}

function int_type(t: Type | undefined): string | null {
	if (!t || !INT_NAMES.has(t.name)) return null;
	if (t.storage_kind || t.is_nullable || t.is_ref) return null;
	return t.name;
}

function plain_name(n: BaseNode | undefined): string | null {
	if (!n || n.node_type !== "value") return null;
	const v = n as ValueNode;
	if (typeof v.value !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(v.value)) return null;
	if (v.qualifier || v.resolved_function || v.unwrap_source || v.type_args) return null;
	return v.value;
}

function as_update(a: BaseNode, b: BaseNode): Update | null {
	if (a.node_type !== "declare" || b.node_type !== "if") return null;
	const decl = a as DeclarationNode;
	const cond = b as IfElseNode;
	if (decl.declaration !== "const" && decl.declaration !== "var") return null;
	if (decl.is_ref_binding || decl.is_view_keyword || !decl.value) return null;
	const type_name = int_type(decl.type);
	if (!type_name || typeof decl.name !== "string") return null;

	if (cond.else_branch || !cond.if_branch) return null;
	const stmts = cond.if_branch.statements;
	if (stmts.length !== 1 || stmts[0].node_type !== "assign") return null;
	const assign = stmts[0] as AssignmentNode;
	if (assign.operator || assign.swap) return null;
	const target = plain_name(assign.left_value);
	if (!target || target === decl.name || plain_name(assign.right_value) !== decl.name) return null;
	if (int_type((assign.left_value as ValueNode).type) !== type_name) return null;

	if (!cond.condition || cond.condition.node_type !== "op") return null;
	const cmp = cond.condition as OperationNode;
	if (cmp.operator_func || (cmp as { allocations?: unknown[] }).allocations?.length) return null;
	const left = plain_name(cmp.left_value);
	const right = plain_name(cmp.right_value);
	const less = cmp.op === "<" || cmp.op === "<=";
	if (!less && cmp.op !== ">" && cmp.op !== ">=") return null;
	let dir: "min" | "max";
	if (left === decl.name && right === target) {
		dir = less ? "min" : "max";
	} else if (left === target && right === decl.name) {
		dir = less ? "max" : "min";
	} else {
		return null;
	}
	if (int_type((cmp.left_value as ValueNode).type) !== type_name) return null;
	if (int_type((cmp.right_value as ValueNode).type) !== type_name) return null;

	const reads = new Set<string>();
	const indexed = new Set<string>();
	const defines = new Set<string>([decl.name]);
	const allocs = (decl as { allocations?: BaseNode[] }).allocations ?? [];
	for (const alloc of allocs) {
		if (alloc.node_type !== "declare") return null;
		const ad = alloc as DeclarationNode;
		if (ad.declaration !== "const" || !ad.value || typeof ad.name !== "string") return null;
		if (!pure(ad.value, reads, indexed)) return null;
		defines.add(ad.name);
	}
	if (!pure(decl.value, reads, indexed)) return null;
	return { decl, cond, target, dir, reads, defines, indexed };
}

/** Whether `node` is a pure expression; collects the names it reads and
 *  the array receivers it indexes. */
function pure(node: BaseNode | undefined, reads: Set<string>, indexed: Set<string>): boolean {
	if (!node) return false;
	if ((node as { allocations?: unknown[] }).allocations?.length) return false;
	switch (node.node_type) {
		case "value": {
			const v = node as ValueNode;
			if (typeof v.value !== "string") return false;
			if (is_int_literal(v.value)) return true;
			const name = plain_name(v);
			if (!name) return false;
			reads.add(name);
			return true;
		}
		case "grouped":
			return pure((node as { value?: BaseNode }).value, reads, indexed);
		case "op": {
			const op = node as OperationNode;
			if (!PURE_OPS.has(op.op) || op.operator_func) return false;
			return pure(op.left_value, reads, indexed) && pure(op.right_value, reads, indexed);
		}
		case "access": {
			const acc = node as { target?: BaseNode; access?: BaseNode };
			const receiver = plain_name(acc.target);
			const call = acc.access as
				| { node_type: string; name?: string; params?: BaseNode[]; is_static?: boolean }
				| undefined;
			if (!receiver || !call || call.node_type !== "access_func") return false;
			if (call.name !== "at" || call.is_static || call.params?.length !== 1) return false;
			const rt = (acc.target as ValueNode).type;
			const indexable =
				rt?.storage_kind === "heap_array" ||
				rt?.storage_kind === "stack_array" ||
				(rt?.name === "string" && !rt.storage_kind && !rt.is_nullable);
			if (!indexable) return false;
			reads.add(receiver);
			indexed.add(receiver);
			return pure(call.params[0], reads, indexed);
		}
		default:
			return false;
	}
}

/** Names the loop body may write: method-call receivers other than `.at`,
 *  assignment targets' roots, and call arguments. Over-approximate — it
 *  only decides which pairs move, never whether moving is sound. */
function written_names(body: BaseNode[]): Set<string> {
	const out = new Set<string>();
	const roots = (n: BaseNode | undefined): void => {
		if (!n) return;
		const name = plain_name(n);
		if (name) out.add(name);
		for (const c of kids(n)) roots(c);
	};
	const seen = new Set<BaseNode>();
	const walk = (n: BaseNode): void => {
		if (seen.has(n)) return;
		seen.add(n);
		if (n.node_type === "access") {
			const acc = n as { target?: BaseNode; access?: { node_type: string; name?: string } };
			if (acc.access?.node_type === "access_func" && acc.access.name !== "at") {
				const name = plain_name(acc.target);
				if (name) out.add(name);
			}
		}
		if (n.node_type === "assign") roots((n as AssignmentNode).left_value);
		if (n.node_type === "func_call" || n.node_type === "access_func") {
			for (const p of (n as { params?: BaseNode[] }).params ?? []) roots(p);
		}
		for (const c of kids(n)) walk(c);
	};
	for (const s of body) walk(s);
	return out;
}
