import add_error from "../../add_error.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { invalidate_string_borrows_of, invalidate_view_borrows_of } from "./borrow.ts";

/*
 * `moved_variables` holds a key for each moved variable or field: its name and
 * which of `values` it is, so that a variable declared later with the same name
 * has nothing to do with it. A partial move is of `root.field`
 * (utils/partial_moves.ts).
 */

export function move_key(name: string, status: CheckStatus): string {
	const dot = name.indexOf(".");
	const root = dot < 0 ? name : name.slice(0, dot);
	return `${status.values.findLastIndex((v) => v.name === root)}:${name}`;
}

/** The name in a key, and the place in `values` of the variable it's about. */
export function moved_from_key(key: string): { name: string; index: number } {
	const colon = key.indexOf(":");
	return { name: key.slice(colon + 1), index: Number(key.slice(0, colon)) };
}

/** Whether `name`, a variable or `root.field`, has been moved. */
export function is_moved(name: string, status: CheckStatus): boolean {
	return !!status.moved_variables?.size && status.moved_variables.has(move_key(name, status));
}

export function record_move(name: string, status: CheckStatus): void {
	(status.moved_variables ??= new Set()).add(move_key(name, status));
}

/** `name` has a new value. */
export function forget_move(name: string, status: CheckStatus): void {
	status.moved_variables?.delete(move_key(name, status));
}

/** The variables declared from `base` on are out of scope. */
export function forget_moves_from(base: number, status: CheckStatus): void {
	for (const key of status.moved_variables ?? []) {
		if (moved_from_key(key).index >= base) status.moved_variables!.delete(key);
	}
}

/**
 * The moves in `scoped` of variables declared before `scope_base` (the enclosing
 * scope's `values` length when the clone was taken), so visible outside it.
 */
export function outer_scope_moved(
	scoped: CheckStatus,
	scope_base: number,
): Set<string> | undefined {
	const outer = [...(scoped.moved_variables ?? [])].filter((key) => {
		const { index } = moved_from_key(key);
		return index >= 0 && index < scope_base;
	});
	return outer.length ? new Set(outer) : undefined;
}

/**
 * Branch-local move reconciliation: the arm clones start from the parent's
 * moved set, so at merge a name stays moved only when EVERY contributing
 * (fall-through) arm ends with it moved — both-moved ⇒ moved. A move on one
 * path only stays branch-local (the conservative posture: single-path facts
 * never reject), and a re-initialization on every path un-moves in the
 * parent (the assignment deleted the name from each arm's set). An
 * `undefined` set is the lazily-empty set; an empty intersection collapses
 * back to `undefined`.
 */
export function intersect_moved_variables(
	sets: Array<Set<string> | undefined>,
): Set<string> | undefined {
	let merged: Set<string> | undefined;
	for (const set of sets) {
		if (merged === undefined) {
			merged = set ? new Set(set) : new Set();
			continue;
		}
		if (!set) {
			return undefined;
		}
		for (const name of merged) {
			if (!set.has(name)) merged.delete(name);
		}
	}
	return merged && merged.size > 0 ? merged : undefined;
}

/**
 * Loop-body move reconciliation: the body may run before the post-loop
 * code, so any name still moved at the body's end joins the enclosing
 * scope's moved set — a use after the loop is rejected unless the body
 * re-initializes the name on the iterations that run. A body-local
 * re-initialization cannot un-move a name the parent had moved (zero
 * iterations leave it moved), so this is a one-way union, never a copy-back.
 */
/**
 * `mv name`: it can't be used again, and neither can a view of it. Its memory
 * is the new owner's now, which can free it without `name` being mentioned.
 */
export function move_variable(name: string, status: CheckStatus): void {
	record_move(name, status);
	invalidate_view_borrows_of(status, name);
	invalidate_string_borrows_of(status, name);
}

export function persist_moved_variables(status: CheckStatus, moved: Set<string> | undefined): void {
	if (!moved?.size) return;
	if (!status.moved_variables) status.moved_variables = new Set();
	for (const name of moved) status.moved_variables.add(name);
}

/**
 * Branch merge: a name is moved after the branches when ANY path that
 * reaches the code after them moved it — a later use can't be proven to see
 * a live value, so it is rejected. (Scope exit is separate: a runtime owns
 * flag keeps the destroy of a conditionally moved value honest.) A name every
 * path re-initializes is in no set, so it is live again.
 */
export function union_moved_variables(
	sets: Array<Set<string> | undefined>,
): Set<string> | undefined {
	const merged = new Set<string>();
	for (const set of sets) {
		for (const name of set ?? []) merged.add(name);
	}
	return merged.size > 0 ? merged : undefined;
}

/**
 * The moves a loop body makes on paths that leave it early, which the
 * body's own end state never sees: `break` paths reach the code after the
 * loop, `continue` paths reach the next iteration.
 */
export interface LoopExitMoves {
	/** The loop body's `values` base: names declared before it are outer. */
	base: number;
	broke: Set<string>;
	continued: Set<string>;
}

/** How a block that always exits leaves: its first top-level exit statement. */
export function exit_kind(block: { statements: BaseNode[] }): string | undefined {
	for (const s of block.statements) {
		if (["return", "break", "continue", "panic", "todo"].includes(s.node_type)) {
			return s.node_type;
		}
		if (s.node_type === "block") {
			const inner = exit_kind(s as unknown as { statements: BaseNode[] });
			if (inner) return inner;
		}
	}
	return undefined;
}

/**
 * A branch arm that always exits contributes nothing to the merge after the
 * branches — but one that leaves by `break` or `continue` carries its moves
 * to the enclosing loop.
 */
export function record_loop_exit_moves(
	arm_status: CheckStatus,
	block: { statements: BaseNode[] } | undefined,
): void {
	const loop = arm_status.loop_exit_moves;
	if (!loop || !block) return;
	const kind = exit_kind(block);
	if (kind !== "break" && kind !== "continue") return;
	const target = kind === "break" ? loop.broke : loop.continued;
	for (const name of outer_scope_moved(arm_status, loop.base) ?? []) target.add(name);
}

/** Links out of the tree (or back up it) that the walk must not follow. */
const SKIPPED_KEYS = new Set(["scope", "type", "resolved_function", "parent", "unwrap_source"]);

/** Where `name` is moved in `body` (else where it is first named). */
function move_site(body: unknown, name: string): number | undefined {
	let first: number | undefined;
	let moved: number | undefined;
	const seen = new Set<object>();
	const walk = (value: unknown): void => {
		if (moved !== undefined || !value || typeof value !== "object" || seen.has(value)) return;
		seen.add(value);
		if (Array.isArray(value)) {
			for (const item of value) walk(item);
			return;
		}
		const node = value as BaseNode & { value?: unknown };
		if (node.node_type === "value" && node.value === name) {
			first ??= node.start;
			if (node.is_moved) moved = node.start;
		}
		for (const key of Object.keys(value)) {
			if (!SKIPPED_KEYS.has(key)) walk((value as Record<string, unknown>)[key]);
		}
	};
	walk(body);
	return moved ?? first;
}

/**
 * Loop reconciliation. A name the body moves and leaves moved would be
 * moved (or used) again on the next iteration, which the single pass over
 * the body can't see: reject it at the move, unless the body always leaves
 * the loop. Every move the body makes on any path out of it (its end, a
 * `break`, a `continue`) then joins the enclosing scope's moved set.
 */
export function reconcile_loop_moves(
	status: CheckStatus,
	body_status: CheckStatus,
	body: { statements: BaseNode[] },
	body_base: number,
): void {
	const exits = body_status.loop_exit_moves;
	const at_end = outer_scope_moved(body_status, body_base);
	const body_kind = exit_kind(body);
	const repeats = new Set<string>(exits?.continued);
	if (body_kind === undefined || body_kind === "continue") {
		for (const name of at_end ?? []) repeats.add(name);
	}
	for (const key of repeats) {
		if (status.moved_variables?.has(key)) continue;
		const { name } = moved_from_key(key);
		add_error(
			status,
			"moved_inside_loop",
			`Variable '${name}' is moved inside a loop — the next iteration would use it after mv`,
			move_site(body, name) ?? 0,
		);
	}
	persist_moved_variables(status, at_end);
	persist_moved_variables(status, exits?.broke);
	persist_moved_variables(status, exits?.continued);
}
