import { get_built_in_type, is_int_type } from "../../built_in_types.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type CastNode from "../../nodes/CastNode.ts";
import OperationNode, { type Operator } from "../../nodes/OperationNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import { declared_terms, is_call, is_unwrap, unwrapped } from "./declared_facts.ts";
import {
	call_return_bounds,
	expr_to_string,
	field_at_path,
	string_to_node,
	declared_range,
	is_container_path,
} from "./flow_bounds.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * Integer arithmetic wraps (SPEC, "Integer Overflow"), so `i >= 0 && j >= 0`
 * says nothing about `i + j` until something keeps the sum in range. The prover
 * asks here before it carries a fact across a `+` or `-` that a wrap would
 * break: up, past the largest value of the type, or down, past the smallest.
 */

/** No array, string or Buffer in memory is longer than this. */
const LENGTH_MAX = 2 ** 48;
/** The furthest from zero a counter gets (see StackValue.is_counter). */
const COUNTER_MAX = 2 ** 61;
/** Sums are compared as doubles, so stay well inside 64 bits. */
const WORD_LIMIT = 2 ** 62;
/** Up to here a double holds every integer, so a product is exact. */
const EXACT = 2 ** 52;
/** The biggest step a counter may take and still never reach COUNTER_MAX. */
export const MAX_STEP = 2 ** 16;
const MAX_DEPTH = 4;

export type Direction = "up" | "down";

type Facts = Pick<
	StackValue,
	| "range_lower"
	| "range_upper"
	| "upper_bound_exprs"
	| "lower_bound_exprs"
	| "upper_bound_inclusive_exprs"
	| "lower_bound_inclusive_exprs"
> &
	Partial<Pick<StackValue, "type" | "is_counter" | "const_value" | "alias_of">>;

/** A variable's facts from before the assignment being checked cleared them. */
export type Before = { name: string; facts: Facts | undefined };

/** Whether `left op right` is sure not to wrap in the given direction. */
export function stays_in_range(
	direction: Direction,
	op: "+" | "-",
	left: BaseNode,
	right: BaseNode,
	status: CheckStatus,
	before?: Before,
	depth = 0,
): boolean {
	const ask = new Asker(status, before, depth);
	const up = direction === "up";
	const a = ask.limit(left, up);
	const b = ask.limit(right, op === "+" ? up : !up);
	// Moving by nothing, or the other way, can't pass this end.
	const heads_away = (n: number | undefined, sign: 1 | -1) =>
		n !== undefined && (up ? n * sign <= 0 : n * sign >= 0);
	if (heads_away(b, op === "+" ? 1 : -1)) return true;
	if (op === "+" && heads_away(a, 1)) return true;

	const range = ask.range_of(left, right);
	// `a - b` with `a >= 0` is at least `-b`, which any signed `b` leaves in range.
	if (op === "-" && !up && a !== undefined && a >= 0 && range.lower === -WORD_LIMIT) return true;
	if (a !== undefined && b !== undefined) {
		const end = op === "+" ? a + b : a - b;
		if (up ? end <= range.upper : end >= range.lower) return true;
	}

	// `i < n` leaves room for `i + 1`, whatever `n` is.
	const step = literal_of(right);
	if (step !== undefined && ask.room(left, up) >= Math.abs(step)) return true;
	const flipped = op === "+" ? literal_of(left) : undefined;
	if (flipped !== undefined && ask.room(right, up) >= Math.abs(flipped)) return true;

	// `a <= e - b` with both `e` and `b` non-negative: the sum is at most `e`.
	return up && op === "+" && (ask.leaves_room(left, right) || ask.leaves_room(right, left));
}

/**
 * Whether `node` has the value its arithmetic says, so that a comparison with
 * `i + 1` can be read as one about `i`. True for anything but a `+` or `-`.
 */
export function offset_stays_in_range(node: BaseNode, status: CheckStatus): boolean {
	node = ungroup(node);
	if (node.node_type !== "op") return true;
	const { op, left_value, right_value } = node as OperationNode;
	if (op !== "+" && op !== "-") return true;
	return (
		stays_in_range("up", op, left_value, right_value, status) &&
		stays_in_range("down", op, left_value, right_value, status)
	);
}

/**
 * The range of `c - v`, from that of `v`. The subtraction turns it round: the
 * bigger `v` is, the smaller the result, so none of the bounds of `v` can just
 * be shifted. The upper end is exclusive.
 */
export function subtracted_range(
	c: number,
	v: { range_lower?: number; range_upper?: number },
): { range_lower?: number; range_upper?: number } {
	const known = (n: number | undefined): n is number => n !== undefined && Number.isFinite(n);
	return {
		range_lower: known(v.range_upper) ? c - v.range_upper + 1 : undefined,
		range_upper: known(v.range_lower) ? c - v.range_lower + 1 : undefined,
	};
}

/** Why a sum of two numbers that are both at least zero isn't itself, or a product isn't known. */
export function overflow_note(value: BaseNode, status: CheckStatus): string {
	value = ungroup(value);
	if (value.node_type !== "op") return "";
	const { op, left_value, right_value } = value as OperationNode;
	const products = [value, ungroup(left_value), ungroup(right_value)].filter(
		(n) => n.node_type === "op" && (n as OperationNode).op === "*",
	);
	if (products.some((n) => highest(n, status) === undefined)) {
		return `\n  The product may be too big for its type and wrap --> bound both parts from below and above, as in 'w >= 0 && w <= 10000'`;
	}
	if (op !== "+") return "";
	const ask = new Asker(status, undefined, 0);
	if (!((ask.limit(left_value, false) ?? -1) >= 0)) return "";
	if (!((ask.limit(right_value, false) ?? -1) >= 0)) return "";
	if (stays_in_range("up", op, left_value, right_value, status)) return "";
	return `\n  The sum may be too big for its type and wrap to a negative --> bound one part by what the other leaves, as in 'i < n - j'`;
}

/** Whether a constant result is one its operands' type can hold. */
export function result_fits(
	result: number,
	left: BaseNode,
	right: BaseNode,
	status: CheckStatus,
): boolean {
	const range = new Asker(status, undefined, 0).range_of(left, right);
	return result >= range.lower && result <= range.upper;
}

/**
 * Whether a variable holding `value` is a counter: it is near zero now, and
 * steps of up to MAX_STEP could not take it out of a 64-bit range in any
 * time a program runs for.
 */
export function starts_counter(
	type: StackValue["type"] | undefined,
	value: BaseNode,
	status: CheckStatus,
	before?: Before,
): boolean {
	if (!type || type.is_array || type.is_nullable) return false;
	if (get_built_in_type(type.name)?.bits !== 64) return false;
	value = ungroup(value);
	const ask = new Asker(status, before, 0);
	if (value.node_type === "value" && ask.facts_of(value)?.is_counter) return true;
	if (value.node_type === "op") {
		const { op, left_value, right_value } = value as OperationNode;
		const step = literal_of(right_value);
		if (
			(op === "+" || op === "-") &&
			step !== undefined &&
			Math.abs(step) <= MAX_STEP &&
			ask.facts_of(ungroup(left_value))?.is_counter
		) {
			return true;
		}
	}
	const upper = ask.limit(value, true);
	const lower = ask.limit(value, false);
	return (
		upper !== undefined &&
		lower !== undefined &&
		upper <= 2 * LENGTH_MAX &&
		lower >= -2 * LENGTH_MAX
	);
}

/**
 * Every `e` with `k < w` and `w <= e - taken` for some `w`: what a guard like
 * `w > xs.length - base` returning says of a `k` that counts up to `w`.
 */
export function room_through(k: BaseNode, taken: string, status: CheckStatus): string[] {
	const ask = new Asker(status, undefined, 0);
	const suffix = ` - ${taken}`;
	return (ask.facts_of(k)?.upper_bound_exprs ?? []).flatMap((name) => {
		const w = parse_bound(name);
		const facts = w && ask.facts_of(w);
		return [...(facts?.upper_bound_exprs ?? []), ...(facts?.upper_bound_inclusive_exprs ?? [])]
			.filter((expr) => expr.endsWith(suffix))
			.map((expr) => expr.slice(0, -suffix.length));
	});
}

/** The smallest value `node` can have, if known. */
export function lowest(node: BaseNode, status: CheckStatus, before?: Before): number | undefined {
	return new Asker(status, before, 0).limit(node, false);
}

/** The largest value `node` can have, if known. */
export function highest(node: BaseNode, status: CheckStatus, before?: Before): number | undefined {
	return new Asker(status, before, 0).limit(node, true);
}

/** Reads limits off the facts recorded in one status. */
class Asker {
	constructor(
		private status: CheckStatus,
		private before: Before | undefined,
		private depth: number,
	) {}

	facts_of(node: BaseNode): Facts | undefined {
		if (node.node_type === "value") {
			const name = (node as ValueNode).value;
			if (this.before?.facts && this.before.name === name) return this.before.facts;
			return this.status.values.findLast((v) => v.name === name);
		}
		if (node.node_type !== "access") return undefined;
		const path = expr_to_string(node, this.status);
		const base = path && this.status.values.findLast((v) => v.name === path.split(".")[0]);
		if (!base) return undefined;
		const entry = base.path_bounds?.get(path);
		return {
			type: field_at_path(path, this.status)?.type,
			range_lower: entry?.range_lower,
			range_upper: entry?.range_upper,
			upper_bound_exprs: entry?.upper,
			lower_bound_exprs: entry?.lower,
			upper_bound_inclusive_exprs: entry?.upper_inclusive,
			lower_bound_inclusive_exprs: entry?.lower_inclusive,
		};
	}

	/** The largest (`up`) or smallest value `node` can have, if known. */
	limit(node: BaseNode, up: boolean): number | undefined {
		if (this.depth > MAX_DEPTH) return undefined;
		node = ungroup(node);
		const literal = literal_of(node);
		if (literal !== undefined) return literal;
		if (is_unwrap(node)) return this.limit(unwrapped(node), up);
		if (node.node_type === "op") return this.op_limit(node as OperationNode, up);
		if (node.node_type === "cast") return this.cast_limit(node as CastNode, up);

		const known: number[] = [];
		const note = (n: number | undefined) => {
			if (n !== undefined && Number.isFinite(n)) known.push(n);
		};
		for (const { op, limit, of_length } of declared_terms(node, this.status)) {
			if (of_length || !Number.isInteger(limit) || op === "!=" || (op[0] === "<") !== up) continue;
			note(op.length === 2 ? limit : up ? limit - 1 : limit + 1);
		}
		note(this.path_limit(node, up));
		const facts = this.facts_of(node);
		if (facts) {
			if (typeof facts.const_value === "number") return facts.const_value;
			note(up ? minus_one(facts.range_upper) : facts.range_lower);
			if (facts.is_counter) note(up ? COUNTER_MAX : -COUNTER_MAX);
			const own = value_range(facts.type);
			if (own && (own.bits < 64 || (!up && own.lower === 0))) note(up ? own.upper : own.lower);
			if (facts.alias_of) this.note_exprs([facts.alias_of], 0, up, note);
			this.note_exprs(
				up ? facts.upper_bound_exprs : facts.lower_bound_exprs,
				up ? -1 : 1,
				up,
				note,
			);
			this.note_exprs(
				up ? facts.upper_bound_inclusive_exprs : facts.lower_bound_inclusive_exprs,
				0,
				up,
				note,
			);
		}
		const returned = call_return_bounds(node);
		if (returned) {
			this.note_exprs(up ? returned.upper : returned.lower, up ? -1 : 1, up, note);
			this.note_exprs(up ? returned.upper_inclusive : returned.lower_inclusive, 0, up, note);
		}
		if (!known.length) return undefined;
		return up ? Math.min(...known) : Math.max(...known);
	}

	private note_exprs(
		exprs: string[] | undefined,
		shift: number,
		up: boolean,
		note: (n: number | undefined) => void,
	): void {
		if (!exprs?.length) return;
		const deeper = new Asker(this.status, this.before, this.depth + 1);
		for (const expr of exprs) {
			const node = parse_bound(expr);
			const limit = node && deeper.limit(node, up);
			if (limit !== undefined) note(limit + shift);
		}
	}

	/** A cast between integer types keeps the value if the new type can hold it. */
	private cast_limit(node: CastNode, up: boolean): number | undefined {
		const to = is_int_type(node.target_type.name) && value_range(node.target_type);
		if (!to || node.target_type.is_nullable) return undefined;
		const from = type_from_value_node(node.value, this.status);
		const next = new Asker(this.status, this.before, this.depth + 1);
		const is_int = !!from && is_int_type(from.name) && !from.is_array;
		const lower = is_int ? next.limit(node.value, false) : undefined;
		const upper = is_int ? next.limit(node.value, true) : undefined;
		// (A 64-bit value of the other sign is a different number here.)
		const floor = lower ?? (is_int && value_range(from)?.lower === 0 ? 0 : undefined);
		const fits_below = floor !== undefined && floor >= to.lower;
		const fits_above = upper !== undefined && upper <= to.upper;
		if (fits_below && fits_above) return up ? upper : floor;
		if (to.bits < 64) return up ? to.upper : to.lower;
		return !up && to.lower === 0 ? 0 : undefined;
	}

	private op_limit(node: OperationNode, up: boolean): number | undefined {
		const { op, left_value: a, right_value: b } = node;
		if (!a || !b) return undefined;
		const next = new Asker(this.status, this.before, this.depth + 1);
		if (op === "??" || (op === "!!" && is_call(a))) {
			// Either side may be the value.
			const l = next.limit(a, up);
			const r = next.limit(b, up);
			if (l === undefined || r === undefined) return undefined;
			return up ? Math.max(l, r) : Math.min(l, r);
		}
		if (op === "+" || op === "-") {
			for (const direction of ["up", "down"] as const) {
				if (!stays_in_range(direction, op, a, b, this.status, this.before, this.depth + 1)) {
					return undefined;
				}
			}
			const l = next.limit(a, up);
			const r = next.limit(b, op === "+" ? up : !up);
			if (l === undefined || r === undefined) return undefined;
			return op === "+" ? l + r : l - r;
		}
		if (op === "*") {
			const ends = [a, b].map((n) => [next.limit(n, false), next.limit(n, true)]);
			const corners = ends[0].flatMap((x) =>
				ends[1].map((y) => (x === undefined || y === undefined ? NaN : x * y)),
			);
			const range = this.range_of(a, b);
			const fits = corners.every(
				(n) => Math.abs(n) <= EXACT && n >= range.lower && n <= range.upper,
			);
			return fits ? (up ? Math.max(...corners) : Math.min(...corners)) : undefined;
		}
		const divisor = literal_of(b);
		if (op === "/" && divisor !== undefined && divisor >= 1) {
			const l = next.limit(a, up);
			return l === undefined ? undefined : Math.trunc(l / divisor);
		}
		if (op === "%") {
			// The remainder takes the dividend's sign and is nearer zero than it.
			const lower = next.limit(a, false);
			if (!up) return lower !== undefined && lower >= 0 ? 0 : undefined;
			const size = next.limit(b, true);
			const positive = next.limit(b, false);
			const dividend = next.limit(a, true);
			if (size !== undefined && positive !== undefined && positive >= 0) return size;
			return dividend !== undefined && dividend >= 0 ? dividend : undefined;
		}
		if (op === "&") {
			const mask = literal_of(b) ?? literal_of(a);
			if (mask !== undefined && mask >= 0) return up ? mask : 0;
		}
		return undefined;
	}

	/** What a field's constraint says, and that `xs.length` is a length in memory. */
	private path_limit(node: BaseNode, up: boolean): number | undefined {
		if (node.node_type !== "access") return undefined;
		const path = expr_to_string(node, this.status);
		const dot = path?.lastIndexOf(".") ?? -1;
		if (!path || dot < 0) return undefined;
		const { lower, upper } = declared_range(path, this.status);
		if (!up) return lower;
		// A program's own struct may keep any number in a field called `length`.
		const is_length =
			MEMORY_FIELDS.has(path.slice(dot + 1)) && is_container_path(path.slice(0, dot), this.status);
		return is_length ? Math.min(upper ?? LENGTH_MAX, LENGTH_MAX) : upper;
	}

	/** How far `node` can step in one direction because something lies beyond it. */
	room(node: BaseNode, up: boolean): number {
		node = ungroup(node);
		const facts = this.facts_of(node);
		if (!facts || this.depth > MAX_DEPTH) return 0;
		const next = new Asker(this.status, this.before, this.depth + 1);
		let best = 0;
		const consider = (exprs: string[] | undefined, own: number) => {
			for (const expr of exprs ?? []) {
				const bound = parse_bound(expr);
				if (!bound || !this.same_type(facts, bound)) continue;
				let beyond = own;
				if (bound.node_type === "op") {
					// `n - 2` is two below `n`, unless it wrapped itself.
					const { op, left_value, right_value } = bound as OperationNode;
					const k = literal_of(right_value);
					const inward = op === (up ? "-" : "+");
					if (k !== undefined && inward) {
						const wraps = up ? "down" : "up";
						if (
							stays_in_range(
								wraps,
								op as "+" | "-",
								left_value,
								right_value,
								this.status,
								this.before,
								this.depth + 1,
							)
						) {
							beyond += k;
						}
					}
				} else {
					beyond += next.room(bound, up);
				}
				best = Math.max(best, beyond);
			}
		};
		consider(up ? facts.upper_bound_exprs : facts.lower_bound_exprs, 1);
		consider(up ? facts.upper_bound_inclusive_exprs : facts.lower_bound_inclusive_exprs, 0);
		return best;
	}

	/** A bound of a wider type leaves no room: an `int32` may be at its own end. */
	private same_type(facts: Facts, bound: BaseNode): boolean {
		const own = value_range(facts.type);
		if (!own) return !facts.type?.name;
		const leaf = bound.node_type === "op" ? (bound as OperationNode).left_value : bound;
		const type = this.facts_of(leaf)?.type;
		const is_path = leaf.node_type === "access";
		const other = is_path && !type?.name ? value_range_of("int") : value_range(type);
		return !!other && other.bits === own.bits && (other.lower === 0) === (own.lower === 0);
	}

	/** Whether a fact says `a <= e - b` with nothing negative on the right. */
	leaves_room(a: BaseNode, b: BaseNode): boolean {
		const taken = expr_to_string(ungroup(b), this.status);
		const facts = this.facts_of(ungroup(a));
		if (!taken || !facts || !((this.limit(b, false) ?? -1) >= 0)) return false;
		const exprs = [
			...(facts.upper_bound_exprs ?? []),
			...(facts.upper_bound_inclusive_exprs ?? []),
		];
		const suffix = ` - ${taken}`;
		const wholes = exprs
			.filter((expr) => expr.endsWith(suffix))
			.map((expr) => expr.slice(0, -suffix.length));
		return [...wholes, ...room_through(ungroup(a), taken, this.status)].some((expr) => {
			const whole = parse_bound(expr);
			return !!whole && (this.limit(whole, false) ?? -1) >= 0;
		});
	}

	/** The range the result has to stay in, from the narrower of the operands. */
	range_of(left: BaseNode, right: BaseNode): { lower: number; upper: number } {
		const range = { lower: -WORD_LIMIT, upper: WORD_LIMIT };
		for (const node of [ungroup(left), ungroup(right)]) {
			const own = value_range(this.facts_of(node)?.type);
			if (!own) continue;
			range.upper = Math.min(range.upper, own.upper);
			range.lower = Math.max(range.lower, own.lower);
		}
		return range;
	}
}

const MEMORY_FIELDS = new Set(["length", "cap", "count"]);

export function value_range(type: StackValue["type"] | undefined) {
	return type && !type.is_array ? value_range_of(type.name) : undefined;
}

function value_range_of(name: string): { bits: number; lower: number; upper: number } | undefined {
	const info = get_built_in_type(name);
	const bits = info?.kind === "char" ? 8 : info?.bits;
	if (!info || !bits) return undefined;
	if (bits === 64) return { bits, lower: info.signed ? -WORD_LIMIT : 0, upper: WORD_LIMIT };
	return info.signed
		? { bits, lower: -(2 ** (bits - 1)), upper: 2 ** (bits - 1) - 1 }
		: { bits, lower: 0, upper: 2 ** bits - 1 };
}

/** `n`, `xs.length`, `4`, `n - d`: a recorded bound, as the node it came from. */
export function parse_bound(expr: string): BaseNode | undefined {
	const leaf = /^(-?\d+|[A-Za-z_]\w*(\.\w+)*)$/;
	if (leaf.test(expr)) return string_to_node(expr);
	const parts = /^(\S+) ([+*-]) (\S+)$/.exec(expr);
	if (!parts || !leaf.test(parts[1]) || !leaf.test(parts[3])) return undefined;
	return new OperationNode(
		0,
		parts[2] as Operator,
		string_to_node(parts[1]),
		string_to_node(parts[3]),
	);
}

function minus_one(n: number | undefined): number | undefined {
	return n === undefined ? undefined : n - 1;
}

function literal_of(node: BaseNode): number | undefined {
	node = ungroup(node);
	if (node.node_type !== "value") return undefined;
	const value = (node as ValueNode).value;
	return /^[+-]?\d+$/.test(value) ? Number(value) : undefined;
}

function ungroup(node: BaseNode): BaseNode {
	while (node.node_type === "grouped") node = (node as unknown as { value: BaseNode }).value;
	return node;
}
