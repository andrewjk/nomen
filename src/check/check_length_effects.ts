import add_error from "../add_error.ts";
import type AssignmentNode from "../nodes/AssignmentNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type ForLoopNode from "../nodes/ForLoopNode.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type IfElseNode from "../nodes/IfElseNode.ts";
import type MatchNode from "../nodes/MatchNode.ts";
import type OperationNode from "../nodes/OperationNode.ts";
import type ReturnNode from "../nodes/ReturnNode.ts";
import type SwitchNode from "../nodes/SwitchNode.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import type WhileLoopNode from "../nodes/WhileLoopNode.ts";
import type CheckStatus from "./CheckStatus.ts";
import {
	expr_to_string,
	field_kind,
	is_never_negative,
	type LengthChange,
	readonly_int_fields_of,
} from "./utils/flow_bounds.ts";
import type QuickFix from "./utils/QuickFix.ts";

/**
 * Abstract state of one declared target (`self.length`) at a program point,
 * relative to its value on entry: `lo` is the minimum net change (−Infinity
 * when unknown), `eq` an expression the value is known to equal (from
 * `self.length = n`), and `snaps` the locals holding at least the target's
 * value plus an offset, as a minimum net change (`var idx = self.length -
 * 1`; `nonneg` when the local is known >= 0, so doubling it only grows it).
 * `max` holds upper bounds a branch condition proved on locals
 * (`if new_cap == 0`), so a literal store that can only raise the local
 * keeps its snapshot. `null` is an unreachable point.
 */
type Snap = { lo: number; nonneg: boolean };
type State = {
	lo: number;
	eq?: string;
	snaps: Map<string, Snap>;
	max?: Map<string, number>;
} | null;

interface Ctx {
	target: string;
	/** The target is declared so (`length >= 0`). */
	is_never_negative: boolean;
	exits: { lo: number; eq?: string }[];
	loops: { breaks: State[]; conts: State[] }[];
}

/**
 * Verify a function's declared length effects against its body: on every
 * path to every exit, the minimum net change of the target must meet the
 * declaration (`+= k`: at least k; `-= k`: at least −k), and a `= e`
 * declaration needs the target to equal `e` at every exit. Calls count
 * their own declared effects (stamped on the call node by
 * apply_length_effects); an undeclared `ref` call on the target's owner
 * makes the change unknown. Panicking paths need not meet it.
 */
export default function check_length_effects(func: FunctionNode, status: CheckStatus) {
	if (!func.has_body || func.is_foreign) return;
	check_readonly_writes(func, status);
	if (!func.length_effects?.length) return;
	for (const effect of func.length_effects) {
		const target = expr_to_string(effect.left_value);
		if (!target) continue;
		const ctx: Ctx = {
			target,
			is_never_negative: is_never_negative(target, status),
			exits: [],
			loops: [],
		};
		const end = walk_all(func.statements, { lo: 0, snaps: new Map() }, ctx);
		if (end) ctx.exits.push(end);

		const amount = expr_to_string(effect.right_value);
		const lit = amount !== undefined && /^\d+$/.test(amount) ? parseInt(amount, 10) : undefined;
		const spelled = `${target} ${effect.operator ?? "="} ${amount ?? "…"}`;
		if (effect.operator === undefined) {
			if (ctx.exits.some((x) => x.eq !== amount)) {
				add_error(
					status,
					"length_effect_not_met",
					`Length effect not met: '${spelled}' — some path to a return does not end with '${target} = ${amount}'`,
					effect.start,
				);
			}
			continue;
		}
		if (lit === undefined) {
			add_error(
				status,
				"length_effect_needs_integer",
				`Length effect '${spelled}' needs an integer literal amount`,
				effect.right_value.start,
			);
			continue;
		}
		const need = effect.operator === "-=" ? -lit : lit;
		const worst = Math.min(...ctx.exits.map((x) => x.lo));
		if (ctx.exits.length > 0 && worst < need) {
			add_error(
				status,
				"length_effect_not_met",
				`Length effect not met: '${spelled}' — ${describe(worst, target)} on some path`,
				effect.start,
			);
		}
	}
}

function describe(lo: number, target: string): string {
	if (lo === -Infinity) return `'${target}' may shrink by any amount`;
	if (lo < 0) return `'${target}' may shrink by ${-lo}`;
	return `'${target}' only grows by ${lo}`;
}

function join(a: State, b: State): State {
	if (!a) return b && copy(b);
	if (!b) return copy(a);
	const snaps = new Map<string, Snap>();
	for (const [k, v] of a.snaps) {
		const w = b.snaps.get(k);
		if (w !== undefined) snaps.set(k, { lo: Math.min(v.lo, w.lo), nonneg: v.nonneg && w.nonneg });
	}
	return { lo: Math.min(a.lo, b.lo), eq: a.eq === b.eq ? a.eq : undefined, snaps };
}

function copy(s: State): State {
	return s && { lo: s.lo, eq: s.eq, snaps: new Map(s.snaps), max: s.max && new Map(s.max) };
}

function unknown(s: State): State {
	return s && { lo: -Infinity, snaps: s.snaps };
}

function walk_all(nodes: (BaseNode | undefined | null)[], st: State, ctx: Ctx): State {
	for (const n of nodes) {
		if (!st) return null;
		if (n) st = walk(n, st, ctx);
	}
	return st;
}

/** The body may run zero or one times (a short-circuit operand, a spawn). */
function maybe(n: BaseNode | undefined, st: State, ctx: Ctx): State {
	if (!n || !st) return st;
	return join(st, walk(n, copy(st), ctx));
}

/** A loop body may run any number of times. */
function loop(
	head: (BaseNode | undefined)[],
	body: BaseNode[],
	tail: BaseNode | undefined,
	st: State,
	ctx: Ctx,
): State {
	st = walk_all(head, st, ctx);
	if (!st) return null;
	const run = (entry: State) => {
		ctx.loops.push({ breaks: [], conts: [] });
		let end = walk_all(body, copy(entry), ctx);
		const frame = ctx.loops.pop()!;
		for (const c of frame.conts) end = join(end, c);
		if (tail) end = walk(tail, end, ctx);
		return { end, breaks: frame.breaks };
	};
	const exits_before = ctx.exits.length;
	let { end, breaks } = run(st);
	let after: State = st;
	// An iteration that may shrink compounds: every later point is unknown.
	if (end && end.lo < st.lo) {
		ctx.exits.length = exits_before;
		({ end, breaks } = run(unknown(st)));
		after = unknown(st);
	}
	after = join(after, end);
	for (const b of breaks) after = join(after, b);
	// Snapshots taken inside the loop body don't outlive it.
	if (after) for (const k of [...after.snaps.keys()]) if (!st.snaps.has(k)) after.snaps.delete(k);
	return after;
}

/** `base` + offset when `node` is the target, `target + c` or `target - c`. */
function target_offset(node: BaseNode, ctx: Ctx): number | undefined {
	const s = expr_to_string(node);
	if (s === ctx.target) return 0;
	if (node.node_type === "op") {
		const op = node as OperationNode;
		if ((op.op === "+" || op.op === "-") && expr_to_string(op.left_value) === ctx.target) {
			const r = expr_to_string(op.right_value);
			if (r !== undefined && /^\d+$/.test(r)) {
				return op.op === "+" ? parseInt(r, 10) : -parseInt(r, 10);
			}
		}
	}
	return undefined;
}

function walk(node: BaseNode, st: State, ctx: Ctx): State {
	st = walk_node(node, st, ctx);
	for (const { place, value } of swaps_in(node)) {
		if (!st) return null;
		const written = expr_to_string(place);
		if (written === ctx.target) {
			st = { lo: -Infinity, eq: expr_to_string(value), snaps: st.snaps };
		} else if (written && ctx.target.startsWith(`${written}.`)) st = unknown(st);
	}
	return st;
}

/** What `mv place swap value` in this statement or call leaves in each `place`. */
function swaps_in(node: BaseNode): { place: BaseNode; value: BaseNode }[] {
	if (node.node_type === "declare") {
		const { value: place, swap } = node as DeclarationNode;
		return place && swap ? [{ place, value: swap }] : [];
	}
	if (node.node_type === "assign") {
		const { right_value, swap } = node as AssignmentNode;
		return swap ? [{ place: right_value, value: swap }] : [];
	}
	const { params, swap_params } = node as Partial<FunctionCallNode>;
	return [...(swap_params ?? [])].map(([i, value]) => ({ place: params![i], value }));
}

function walk_node(node: BaseNode, st: State, ctx: Ctx): State {
	if (!st) return null;
	switch (node.node_type) {
		case "func":
			// A nested function or lambda runs on its own schedule.
			return st;
		case "return": {
			st = walk_all([(node as ReturnNode).value], st, ctx);
			if (st) ctx.exits.push({ lo: st.lo, eq: st.eq });
			return null;
		}
		case "panic":
		case "todo":
			return null;
		case "break": {
			ctx.loops.at(-1)?.breaks.push(copy(st));
			return null;
		}
		case "continue": {
			ctx.loops.at(-1)?.conts.push(copy(st));
			return null;
		}
		case "if": {
			const n = node as IfElseNode;
			st = walk(n.condition, st, ctx);
			if (!st) return null;
			const a = n.if_branch ? walk(n.if_branch, with_max(n.condition, st), ctx) : copy(st);
			const b = n.else_branch ? walk(n.else_branch, copy(st), ctx) : copy(st);
			return join(a, b);
		}
		case "switch": {
			const n = node as SwitchNode;
			let out: State = null;
			for (const c of n.cases) {
				st = walk(c.condition, st, ctx);
				if (!st) return out;
				out = join(out, walk(c.branch, copy(st), ctx));
			}
			return join(out, n.else_branch ? walk(n.else_branch, copy(st), ctx) : copy(st));
		}
		case "match": {
			const n = node as MatchNode;
			st = walk(n.value, st, ctx);
			if (!st) return null;
			// Arms are exhaustive (the checker requires it), so the
			// scrutinee's state flows only through them.
			let out: State = null;
			for (const c of n.cases) {
				const entry = c.guard ? walk(c.guard, copy(st), ctx) : copy(st);
				out = join(out, walk(c.branch, entry, ctx));
			}
			if (n.else_branch) out = join(out, walk(n.else_branch, copy(st), ctx));
			if (n.cases.length === 0 && !n.else_branch) out = st;
			return out;
		}
		case "while": {
			const n = node as WhileLoopNode;
			return loop([n.condition], n.statements, n.update, st, ctx);
		}
		case "for": {
			const n = node as ForLoopNode;
			return loop([n.list], n.statements, n.update, st, ctx);
		}
		case "async_block":
		case "spawn":
			return maybe({ ...node, node_type: "block" } as BaseNode, st, ctx);
		case "op": {
			const n = node as OperationNode;
			if (n.op === "&&" || n.op === "||" || n.op === "??") {
				st = walk(n.left_value, st, ctx);
				return maybe(n.right_value, st, ctx);
			}
			break;
		}
		case "declare": {
			const n = node as DeclarationNode;
			const value = (n as unknown as { value?: BaseNode }).value;
			st = walk_all([value], st, ctx);
			if (!st) return null;
			const name = (n as unknown as { name?: string }).name;
			if (name) {
				const off = value ? target_offset(value, ctx) : undefined;
				if (off !== undefined && st.lo !== -Infinity) {
					st.snaps.set(name, { lo: st.lo + off, nonneg: off >= 0 && ctx.is_never_negative });
				} else {
					st.snaps.delete(name);
				}
				st.max?.delete(name);
			}
			return st;
		}
		case "assign": {
			const n = node as AssignmentNode;
			st = walk(n.right_value, st, ctx);
			if (!st) return null;
			const lhs = expr_to_string(n.left_value);
			if (lhs === ctx.target) return assign_target(n, st, ctx);
			if (lhs !== undefined) {
				if (!keeps_snapshot(n, lhs, st)) st.snaps.delete(lhs);
				st.max?.delete(lhs);
				// Replacing an owner of the target (`self.items = …`).
				if (ctx.target.startsWith(`${lhs}.`)) return unknown(st);
			}
			return st;
		}
	}

	st = walk_all(child_nodes(node), st, ctx);
	const changes = (node as { length_changes?: LengthChange[] }).length_changes;
	if (st && changes) st = apply_changes(changes, st, ctx);
	return st;
}

/**
 * The if-branch state, with the upper bound its condition proves on a
 * snapshot local (`x == c`, `x <= c`, `x < c`).
 */
function with_max(cond: BaseNode, st: State): State {
	const out = copy(st);
	if (!out || cond.node_type !== "op") return out;
	const op = cond as OperationNode;
	const name = expr_to_string(op.left_value);
	const r = expr_to_string(op.right_value);
	if (!name || !out.snaps.has(name) || r === undefined || !/^-?\d+$/.test(r)) return out;
	const c = parseInt(r, 10);
	const max = op.op === "==" || op.op === "<=" ? c : op.op === "<" ? c - 1 : undefined;
	if (max === undefined) return out;
	(out.max ??= new Map()).set(name, max);
	return out;
}

/**
 * Whether a store to snapshot local `lhs` can only raise it, so it still
 * holds at least the snapshot: `x += c` (c >= 0), `x *= c` / `x = x * c`
 * (c >= 1, x >= 0), or a literal at least the branch-proved maximum of x.
 */
function keeps_snapshot(n: AssignmentNode, lhs: string, st: State): boolean {
	const snap = st?.snaps.get(lhs);
	if (!snap) return false;
	const lit = (node: BaseNode) => {
		const v = expr_to_string(node);
		return v !== undefined && /^\d+$/.test(v) ? parseInt(v, 10) : undefined;
	};
	const k = lit(n.right_value);
	if (n.operator === "+=") return k !== undefined;
	if (n.operator === "*=") return k !== undefined && k >= 1 && snap.nonneg;
	if (n.operator !== undefined) return false;
	if (k !== undefined) {
		const max = st?.max?.get(lhs);
		return max !== undefined && k >= max;
	}
	const rhs = n.right_value;
	if (rhs.node_type === "op" && (rhs as OperationNode).op === "*") {
		const op = rhs as OperationNode;
		const c = lit(op.right_value);
		return expr_to_string(op.left_value) === lhs && c !== undefined && c >= 1 && snap.nonneg;
	}
	return false;
}

function assign_target(n: AssignmentNode, st: State, ctx: Ctx): State {
	if (!st) return null;
	const rhs = n.right_value;
	if (n.operator === "+=" || n.operator === "-=") {
		const r = expr_to_string(rhs);
		if (r === undefined || !/^\d+$/.test(r)) return unknown(st);
		const k = parseInt(r, 10) * (n.operator === "-=" ? -1 : 1);
		return { lo: st.lo + k, snaps: st.snaps };
	}
	if (n.operator !== undefined) return unknown(st);
	const eq = expr_to_string(rhs);
	const off = target_offset(rhs, ctx);
	if (off !== undefined) return { lo: st.lo + off, snaps: st.snaps };
	if (rhs.node_type === "value") {
		const snap = st.snaps.get((rhs as ValueNode).value);
		if (snap !== undefined) return { lo: snap.lo, eq, snaps: st.snaps };
	}
	return { lo: -Infinity, eq, snaps: st.snaps };
}

function apply_changes(changes: LengthChange[], st: State, ctx: Ctx): State {
	if (!st) return null;
	for (const c of changes) {
		if (c.under) {
			if (ctx.target.startsWith(`${c.path}.`) && !c.kept?.includes(ctx.target)) st = unknown(st);
			continue;
		}
		if (c.path !== ctx.target) continue;
		if (c.set !== undefined) st = { lo: -Infinity, eq: c.set, snaps: st!.snaps };
		else if (c.k !== undefined) st = { lo: st!.lo + c.k, snaps: st!.snaps };
		else st = unknown(st);
	}
	return st;
}

/**
 * A function that changes a readonly field of a `ref` parameter (or of
 * `ref self`) must declare it in its signature (`out: self.size = 0`,
 * `out: p.count += 1`), so a caller can keep its facts on readonly fields
 * across any undeclared call without looking at the callee's body. A
 * change is a store to the field, a store replacing the value that holds
 * it (`self.buf = Buffer<int>()` changes `self.buf.cap`), or a call that
 * declares a change to it. Raw blocks are trusted.
 */
function check_readonly_writes(func: FunctionNode, status: CheckStatus) {
	if (func.name.startsWith("#")) return;
	const roots = new Set(
		func.params.filter((p) => p.name && (p.is_ref || p.type?.is_ref)).map((p) => p.name!),
	);
	if (roots.size === 0) return;
	const declared = new Set(
		(func.length_effects ?? []).map((e) => expr_to_string(e.left_value)).filter((t) => !!t),
	);
	const reported = new Set<string>();
	const report = (path: string, at: number) => {
		if (declared.has(path) || reported.has(path)) return;
		const parts = path.split(".");
		if (!roots.has(parts[0]) || parts.length !== 2) return;
		reported.add(path);
		add_error(
			status,
			"changes_readonly_field",
			`'${func.name}' changes readonly field '${path}' without declaring it --> add 'out: ${path} = …' (or '+= k' / '-= k') to its signature`,
			at,
			declare_effect_quick_fix(func, path, status),
		);
	};
	const visit = (node: BaseNode | undefined | null) => {
		if (!node || node.node_type === "func" || node.node_type === "raw") return;
		if (node.node_type === "assign") {
			const lhs = expr_to_string((node as AssignmentNode).left_value);
			// A write from outside the field's struct is already an error.
			const right = (node as AssignmentNode).right_value?.start ?? node.start;
			const illegal = status.errors.some(
				(e) =>
					e.message.startsWith("Cannot assign to readonly") &&
					e.start >= node.start &&
					e.start <= right,
			);
			if (lhs && !illegal && roots.has(lhs.split(".")[0])) {
				if (field_kind(lhs, status) === "readonly") report(lhs, node.start);
				for (const f of readonly_int_fields_of(lhs, status)) report(f, node.start);
			}
		}
		for (const { place } of swaps_in(node)) {
			const path = expr_to_string(place);
			const is_reported = status.errors.some(
				(e) => e.start === place.start && e.code === "cannot_assign_readonly",
			);
			if (path && !is_reported && field_kind(path, status) === "readonly") {
				report(path, node.start);
			}
		}
		for (const c of (node as { length_changes?: LengthChange[] }).length_changes ?? []) {
			if (!c.under && field_kind(c.path, status) === "readonly") report(c.path, node.start);
		}
		for (const child of child_nodes(node)) visit(child);
	};
	for (const stmt of func.statements ?? []) visit(stmt);
}

/**
 * The declaration the body actually meets for `target`, worked out by the
 * same walk the body check uses: `= e` when every path ends with the field
 * set to `e` (a literal, or an expression over the parameters), otherwise
 * `+= k` / `-= k` from the smallest net change. Undefined when the change
 * can't be pinned down (a store of a local, or an unknown call).
 */
export function infer_effect(
	func: FunctionNode,
	target: string,
	status: CheckStatus,
): string | undefined {
	const ctx: Ctx = {
		target,
		is_never_negative: is_never_negative(target, status),
		exits: [],
		loops: [],
	};
	const end = walk_all(func.statements, { lo: 0, snaps: new Map() }, ctx);
	if (end) ctx.exits.push(end);
	if (ctx.exits.length === 0) return undefined;
	const eq = ctx.exits[0].eq;
	const names = new Set(func.params.map((p) => p.name).filter((n) => !!n));
	if (
		eq !== undefined &&
		ctx.exits.every((x) => x.eq === eq) &&
		[...eq.matchAll(/[A-Za-z_]\w*/g)].every((m) => names.has(m[0]))
	) {
		return `= ${eq}`;
	}
	const lo = Math.min(...ctx.exits.map((x) => x.lo));
	if (lo === -Infinity) return undefined;
	return lo < 0 ? `-= ${-lo}` : `+= ${lo}`;
}

/**
 * The quick fix for an undeclared readonly change: add the inferred
 * effect to the signature's `out` slot (` && …` after a contract, `: …`
 * after a bare return type, or a new `, out: …` before the `)`).
 */
function declare_effect_quick_fix(
	func: FunctionNode,
	path: string,
	status: CheckStatus,
): QuickFix | undefined {
	const effect = infer_effect(func, path, status);
	if (effect === undefined) return undefined;
	const term = `${path} ${effect}`;
	const title = `Declare \`out: ${term}\``;
	if (func.out_end !== undefined) {
		return {
			title,
			changes_signature: true,
			insert_offset: func.out_end,
			insert_text: func.out_has_contract ? ` && ${term}` : `: ${term}`,
		};
	}
	if (func.params_end === undefined) return undefined;
	return {
		title,
		changes_signature: true,
		insert_offset: func.params_end,
		insert_text: `, out: ${term}`,
	};
}
