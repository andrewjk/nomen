import type_from_value_node from "../../build_c/utils/type_from_value_node.ts";
import { is_int_literal, parse_int_literal_bigint } from "../../int_literal.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type ForLoopNode from "../../nodes/ForLoopNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import collect_var_refs from "./collect_var_refs.ts";

/**
 * Value ranges of a function's `int` locals, for picking cheaper divides.
 *
 * `seed = (seed * 1103515245 + 12345) % 2147483648` keeps `seed` in
 * [0, 2^31): the start is 42, and from any seed in that range the product
 * can't wrap and the sum stays non-negative. A signed `% 2^31` or `/ 65536`
 * of a value known non-negative is the unsigned one: an `and` or an `lsr`
 * instead of the four- and three-instruction signed fix-ups.
 *
 * Each local's range is the join of its initial value and every value
 * assigned to it, each evaluated with the ranges found so far, repeated to
 * a fixpoint. It is flow-insensitive: wherever the local is read, its value
 * is one of those, computed from other locals' values that are in their own
 * ranges. A bound that keeps moving is widened to the type's limit after a
 * few rounds, and an operation that may wrap gives the whole range.
 *
 * Only locals every write of which is seen take part: a `var`/`const` of
 * type `int` declared once, whose every reference the checker linked to
 * its declaration (ValueNode.decl_key), never passed `ref` or otherwise
 * address-taken, and written only by plain or compound assignments. A
 * function with a raw block (which may write anything) gets no ranges.
 */

type Range = [bigint, bigint];

const MIN = -(1n << 63n);
const MAX = (1n << 63n) - 1n;
const FULL: Range = [MIN, MAX];

/** Ranges by declaration token (DeclarationNode.decl_key). */
type Ranges = Map<object, Range>;

/** A local's range before any of its writes has one. */
const UNSETTLED: Range = [1n, 0n];

const cache = new WeakMap<BaseNode, Ranges>();

function fits(lo: bigint, hi: bigint): Range {
	return lo < MIN || hi > MAX ? FULL : [lo, hi];
}

function is_int(node: BaseNode): boolean {
	if ((node as any).int_compound) return true;
	const t = type_from_value_node(node);
	return !!t && t.name === "int" && !t.is_nullable && !t.is_array && !t.is_pointer;
}

/** Truncating division, as `sdiv` does. */
function tdiv(a: bigint, b: bigint): bigint {
	return a / b;
}

/** The range of int expression `node`, or null when nothing is known
 *  (`UNSETTLED` while a local's range is still unknown). */
function eval_range(node: BaseNode, ranges: Ranges): Range | null {
	if (node.node_type === "value") {
		const v = node as ValueNode;
		if (v.const_int !== undefined) return fits(v.const_int, v.const_int);
		if (typeof v.value === "string" && is_int_literal(v.value)) {
			const n = parse_int_literal_bigint(v.value);
			return n === null || n === undefined ? null : fits(n, n);
		}
		const d = v.decl_key;
		return (d && ranges.get(d)) || null;
	}
	if (node.node_type === "grouped") return eval_range((node as any).value, ranges);
	// A range loop's item: from its start upwards.
	if ((node.node_type as string) === "range_item") {
		const a = eval_range((node as any).value, ranges);
		return a && a !== UNSETTLED ? [a[0], MAX] : a;
	}
	if (node.node_type !== "op" || !is_int(node)) return null;
	const op = node as OperationNode;
	if (op.op === "u-") {
		const a = eval_range(op.left_value ?? op.right_value, ranges);
		if (!a || a === UNSETTLED) return a;
		return fits(-a[1], -a[0]);
	}
	if (!op.left_value || !op.right_value) return null;
	const a = eval_range(op.left_value, ranges);
	const b = eval_range(op.right_value, ranges);
	if (a === UNSETTLED || b === UNSETTLED) return a && b ? UNSETTLED : null;
	if (!a || !b) {
		// A non-negative mask bounds the result whatever the other side.
		if (op.op === "&") {
			const m = a ?? b;
			if (m && m[0] >= 0n) return [0n, m[1]];
		}
		if (op.op === "%" && b && b[0] === b[1] && b[0] > 0n) return [1n - b[0], b[0] - 1n];
		return null;
	}
	switch (op.op) {
		case "+":
			return fits(a[0] + b[0], a[1] + b[1]);
		case "-":
			return fits(a[0] - b[1], a[1] - b[0]);
		case "*": {
			const p = [a[0] * b[0], a[0] * b[1], a[1] * b[0], a[1] * b[1]];
			let lo = p[0];
			let hi = p[0];
			for (const x of p) {
				if (x < lo) lo = x;
				if (x > hi) hi = x;
			}
			return fits(lo, hi);
		}
		case "/": {
			if (b[0] !== b[1] || b[0] === 0n) return null;
			const d = b[0];
			// MIN / -1 wraps.
			if (d === -1n && a[0] === MIN) return FULL;
			const x = tdiv(a[0], d);
			const y = tdiv(a[1], d);
			return x <= y ? [x, y] : [y, x];
		}
		case "%": {
			if (b[0] !== b[1] || b[0] === 0n) return null;
			const m = (b[0] < 0n ? -b[0] : b[0]) - 1n;
			if (a[0] >= 0n) return [0n, a[1] < m ? a[1] : m];
			if (a[1] <= 0n) return [a[0] > -m ? a[0] : -m, 0n];
			return [-m, m];
		}
		case "&":
			if (a[0] >= 0n && b[0] >= 0n) return [0n, a[1] < b[1] ? a[1] : b[1]];
			if (a[0] >= 0n) return [0n, a[1]];
			if (b[0] >= 0n) return [0n, b[1]];
			return null;
		case ">>": {
			if (b[0] !== b[1] || b[0] < 0n || b[0] > 63n) return null;
			return [a[0] >> b[0], a[1] >> b[0]];
		}
		default:
			return null;
	}
}

function walk(node: BaseNode, visit: (n: BaseNode) => void): void {
	visit(node);
	for (const c of child_nodes(node)) walk(c, visit);
}

function analyse(func: BaseNode): Ranges {
	const decls: DeclarationNode[] = [];
	const by_name = new Map<string, number>();
	const writes = new Map<object, BaseNode[]>();
	const excluded = new Set<string>();
	// Every reference's token, by name: a local takes part only when all of
	// them are its own.
	const keys = new Map<string, Set<object | undefined>>();
	let raw = false;
	// Range loop items, `for v of a..b`: v ≥ a wherever it is read.
	const items: { name: string; key: object; from: BaseNode }[] = [];
	const item_nodes = new Set<BaseNode>();
	walk(func, (n) => {
		switch (n.node_type) {
			case "for": {
				const f = n as ForLoopNode;
				by_name.set(f.item.value, (by_name.get(f.item.value) ?? 0) + 1);
				item_nodes.add(f.item);
				if (f.item_key && f.list?.node_type === "range" && is_int(f.item)) {
					items.push({ name: f.item.value, key: f.item_key, from: (f.list as any).left_value });
				}
				break;
			}
			case "raw":
				raw = true;
				break;
			case "declare": {
				const d = n as DeclarationNode;
				by_name.set(d.name, (by_name.get(d.name) ?? 0) + 1);
				const t = d.type;
				if (
					(d.declaration === "var" || d.declaration === "const") &&
					d.decl_key &&
					t?.name === "int" &&
					!t.is_nullable &&
					!t.is_array &&
					!t.is_pointer &&
					!t.is_ref
				) {
					decls.push(d);
				}
				break;
			}
			case "value": {
				const v = n as ValueNode;
				if (typeof v.value !== "string" || item_nodes.has(v)) break;
				let set = keys.get(v.value);
				if (!set) keys.set(v.value, (set = new Set()));
				set.add(v.decl_key);
				break;
			}
			case "assign": {
				const a = n as any;
				const left = a.left_value as BaseNode;
				if (a.swap || left?.node_type !== "value" || !(left as ValueNode).decl_key) {
					for (const side of [a.left_value, a.right_value, a.swap]) {
						if (!side) continue;
						walk(side, (m) => {
							if (m.node_type === "value") excluded.add((m as ValueNode).value);
						});
					}
					break;
				}
				const k = (left as ValueNode).decl_key!;
				// `x op= y` reads as `x = x op y`.
				const rhs: BaseNode = a.operator
					? ({
							node_type: "op",
							op: a.operator.slice(0, -1),
							left_value: left,
							right_value: a.right_value,
							int_compound: true,
						} as unknown as BaseNode)
					: a.right_value;
				const list = writes.get(k) ?? [];
				list.push(rhs);
				writes.set(k, list);
				break;
			}
		}
	});
	const ranges: Ranges = new Map();
	if (raw) return ranges;
	const refs = collect_var_refs(func);
	const sources = new Map<object, BaseNode[]>();
	const takes_part = (name: string, k: object): boolean => {
		if (by_name.get(name) !== 1 || excluded.has(name)) return false;
		if (refs.get(name)?.address_taken) return false;
		const seen = keys.get(name);
		return !seen || [...seen].every((x) => x === k);
	};
	for (const it of items) {
		if (!takes_part(it.name, it.key)) continue;
		ranges.set(it.key, UNSETTLED);
		const from = { node_type: "range_item", value: it.from } as unknown as BaseNode;
		sources.set(it.key, [from, ...(writes.get(it.key) ?? [])]);
	}
	for (const d of decls) {
		const k = d.decl_key!;
		if (!takes_part(d.name, k)) continue;
		ranges.set(k, UNSETTLED);
		// No initializer starts it at zero.
		const init: BaseNode[] = d.value
			? [d.value]
			: [{ node_type: "value", value: "0" } as unknown as BaseNode];
		sources.set(k, [...init, ...(writes.get(k) ?? [])]);
	}
	for (let round = 0; round < 16; round++) {
		let changed = false;
		for (const [k, list] of sources) {
			let r: Range | undefined;
			let unknown = false;
			for (const s of list) {
				const x = eval_range(s, ranges);
				if (!x) {
					unknown = true;
					break;
				}
				if (x === UNSETTLED) continue;
				r = r ? [x[0] < r[0] ? x[0] : r[0], x[1] > r[1] ? x[1] : r[1]] : x;
			}
			if (unknown) r = FULL;
			if (!r) continue;
			const old = ranges.get(k);
			if (old && old !== UNSETTLED) {
				// Widen a bound still moving after a few rounds.
				if (round >= 4) {
					if (r[0] < old[0]) r = [MIN, r[1]];
					if (r[1] > old[1]) r = [r[0], MAX];
				}
				r = [r[0] < old[0] ? r[0] : old[0], r[1] > old[1] ? r[1] : old[1]];
				if (r[0] === old[0] && r[1] === old[1]) continue;
			}
			ranges.set(k, r);
			changed = true;
		}
		if (changed) continue;
		// A local still unknown has a write the others never settle: it
		// could hold anything.
		let open = false;
		for (const [k, r] of ranges) {
			if (r !== UNSETTLED) continue;
			ranges.set(k, FULL);
			open = true;
		}
		if (!open) return ranges;
	}
	return new Map();
}

/** The range `node` (an int expression in `func`) is known to lie in. */
export function int_range(node: BaseNode, func: FunctionNode | undefined): Range | null {
	if (!func) return null;
	let ranges = cache.get(func);
	if (!ranges) {
		ranges = analyse(func);
		cache.set(func, ranges);
	}
	const range = eval_range(node, ranges);
	return range === UNSETTLED ? null : range;
}

/** Whether int expression `node` is known non-negative in `func`. */
export function int_nonneg(node: BaseNode, func: FunctionNode | undefined): boolean {
	const r = int_range(node, func);
	return !!r && r[0] >= 0n;
}
