import string_literal_length from "../../build_common/string_literal_length.ts";
import { is_float_type, is_int_type } from "../../built_in_types.ts";
import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import { lasting_constraint } from "./assigned_constraint.ts";
import { expr_to_string, find_struct } from "./flow_bounds.ts";
import { ungroup } from "./hoist_array_temp.ts";
import { type Before, highest, lowest } from "./overflow.ts";
import type_from_value_node from "./type_from_value_node.ts";

/** `>= 1` of a value, or of its length. */
export interface DeclaredTerm {
	op: "<" | "<=" | ">" | ">=" | "!=";
	limit: number;
	/** The limit as it was written. */
	text: string;
	of_length: boolean;
}

const FLIPPED: Record<string, DeclaredTerm["op"]> = {
	"<": ">",
	"<=": ">=",
	">": "<",
	">=": "<=",
	"!=": "!=",
};

/**
 * The comparisons with a number that hold for `node` because of how it was
 * declared: the constraint of the variable or field it reads, or what the
 * function it calls promises. Every write proves a constraint, so these hold at
 * every read, whatever else has been forgotten. For a value that may be null
 * they are about the value it has when it isn't.
 */
export function declared_terms(node: BaseNode, status: CheckStatus): DeclaredTerm[] {
	while (node.node_type === "grouped") node = (node as unknown as { value: BaseNode }).value;
	switch (node.node_type) {
		case "value": {
			const { value: name } = node as ValueNode;
			const literal = literal_terms(name);
			if (literal) return literal;
			const decl = status.values.findLast((v) => v.name === name);
			if (!decl) return [];
			return [...terms_about(decl.constraint, name), ...(decl.known_terms ?? [])];
		}
		case "access": {
			const { target, access } = node as AccessNode;
			if (access.node_type === "access_func") return promised(access);
			if (access.node_type !== "access_field") return [];
			const { name } = access as AccessFieldNode;
			const type = type_from_value_node(target, status);
			if (!type?.name || type.is_nullable || type.is_array) return [];
			const field = find_struct(type, status)?.fields.find((f) => f.name === name);
			return [...terms_about(field?.constraint, name), ...owner_terms(target, name, status)];
		}
		case "func_call":
		case "access_func":
			return promised(node);
		case "op": {
			const { op, left_value, right_value } = node as OperationNode;
			if (is_unwrap(node)) return declared_terms(unwrapped(node), status);
			if (op !== "??" && op !== "!!") return [];
			if (op === "!!" && !is_call(left_value)) return [];
			// Either side may be the value: keep what both promise.
			const left = declared_terms(left_value, status);
			const right = declared_terms(right_value, status);
			return [
				...left.filter((term) => right.some((other) => implies(other, term))),
				...right.filter((term) => left.some((other) => implies(other, term))),
			];
		}
	}
	return [];
}

/**
 * What the declarations that `owner` is part of say of its field `path`: with
 * `var P p: p.i >= 0`, that holds for `r.p.i`.
 */
function owner_terms(owner: BaseNode, path: string, status: CheckStatus): DeclaredTerm[] {
	const terms: DeclaredTerm[] = [];
	if (status.owner_constraints_in_doubt) return terms;
	for (let place = ungroup(owner); ;) {
		if (place.node_type === "value") {
			const { value: name } = place as ValueNode;
			const decl = status.values.findLast((v) => v.name === name);
			const constraint =
				decl?.constraint && decl.is_param && status.current_function
					? lasting_constraint(decl.constraint, status.current_function)
					: decl?.constraint;
			return [...terms, ...terms_about(constraint, `${name}.${path}`)];
		}
		if (place.node_type !== "access") return terms;
		const { target, access } = place as AccessNode;
		if (access.node_type !== "access_field") return terms;
		const type = type_from_value_node(target, status);
		if (!type?.name || type.is_nullable || type.is_array) return terms;
		const { name } = access as AccessFieldNode;
		const field = find_struct(type, status)?.fields.find((f) => f.name === name);
		path = `${name}.${path}`;
		terms.push(...terms_about(field?.constraint, path));
		place = ungroup(target);
	}
}

/** A literal is exactly its value, and a string's length is known. */
function literal_terms(text: string): DeclaredTerm[] | undefined {
	const length = text.startsWith('"') ? string_literal_length(text) : undefined;
	if (length === undefined && !/^[+-]?\d+(\.\d+)?$/.test(text)) return undefined;
	const limit = length ?? Number(text);
	if (Math.abs(limit) > Number.MAX_SAFE_INTEGER) return undefined;
	const term = { limit, text: String(length ?? text), of_length: length !== undefined };
	return [
		{ op: ">=", ...term },
		{ op: "<=", ...term },
	];
}

/**
 * Whether `node` is the success value of a `T ! E` function that has already
 * been checked not to have failed: `find(n)!`, or the read that `?? return`
 * leaves behind (parse/utils/lower_early_exits.ts).
 */
export function is_unwrap(node: BaseNode): boolean {
	if (node.node_type !== "op") return false;
	const { op, left_value, unchecked_ok } = node as OperationNode;
	if (op !== "p!" && !(op === "!!" && unchecked_ok)) return false;
	return is_call(left_value) || is_hidden_result(left_value);
}

/** The call an unwrap reads the result of, or the hidden variable holding it. */
export function unwrapped(node: BaseNode): BaseNode {
	return (node as OperationNode).left_value;
}

/** A `Result` that nothing can have written to since it was returned. */
function is_hidden_result(node: BaseNode): boolean {
	return node.node_type === "value" && (node as ValueNode).value.startsWith("__r_");
}

export function is_call(node: BaseNode): boolean {
	if (node.node_type === "access") return (node as AccessNode).access.node_type === "access_func";
	return node.node_type === "func_call" || node.node_type === "access_func";
}

function promised(call: BaseNode): DeclaredTerm[] {
	return terms_about((call as FunctionCallNode).return_contract, "_return");
}

/**
 * The parts of `constraint` that compare `name` (which may be a path, `p.i`),
 * or its length, with a number.
 */
export function terms_about(constraint: BaseNode | undefined, name: string): DeclaredTerm[] {
	while (constraint?.node_type === "grouped") {
		constraint = (constraint as unknown as { value: BaseNode }).value;
	}
	if (constraint?.node_type !== "op") return [];
	const { op, left_value, right_value } = constraint as OperationNode;
	if (op === "&&") return [...terms_about(left_value, name), ...terms_about(right_value, name)];
	if (!left_value || !right_value) return [];
	const on_right = subject(right_value, name);
	const found = subject(left_value, name) ?? on_right;
	if (!found) return [];
	const other = found === on_right ? left_value : right_value;
	const text = other.node_type === "value" ? (other as ValueNode).value : "";
	if (!/^[+-]?\d+(\.\d+)?$/.test(text)) return [];
	const limit = Number(text);
	if (Math.abs(limit) > Number.MAX_SAFE_INTEGER) return [];
	const term = (is: DeclaredTerm["op"]) => ({
		op: is,
		limit,
		text,
		of_length: found === "length",
	});
	if (op === "==") return [term("<="), term(">=")];
	if (!FLIPPED[op]) return [];
	return [term(found === on_right ? FLIPPED[op] : (op as DeclaredTerm["op"]))];
}

function subject(node: BaseNode, name: string): "value" | "length" | undefined {
	if (expr_to_string(node) === name) return "value";
	if (node.node_type !== "access") return undefined;
	const { target, access } = node as AccessNode;
	const is_length =
		access.node_type === "access_field" && (access as AccessFieldNode).name === "length";
	return is_length && subject(target, name) === "value" ? "length" : undefined;
}

export function compare(value: number, op: DeclaredTerm["op"], limit: number): boolean {
	switch (op) {
		case "<":
			return value < limit;
		case "<=":
			return value <= limit;
		case ">":
			return value > limit;
		case ">=":
			return value >= limit;
		case "!=":
			return value !== limit;
	}
}

/** Whether any number that `known` holds for is one that `wanted` holds for. */
export function implies(
	known: Pick<DeclaredTerm, "op" | "limit" | "of_length">,
	wanted: Pick<DeclaredTerm, "op" | "limit" | "of_length">,
): boolean {
	if (known.of_length !== wanted.of_length) return false;
	if (known.op === "!=") return wanted.op === "!=" && known.limit === wanted.limit;
	const is_floor = known.op[0] === ">";
	if (wanted.op !== "!=" && is_floor !== (wanted.op[0] === ">")) return false;
	// The limit itself is the hardest value for `wanted`, if `known` allows it.
	if (known.op.length === 2) return compare(known.limit, wanted.op, wanted.limit);
	return is_floor ? known.limit >= wanted.limit : known.limit <= wanted.limit;
}

/** What the scope is sure of about an integer `value`. */
export function limits_of(
	value: BaseNode,
	status: CheckStatus,
	before?: Before,
): { lower?: number; upper?: number } {
	const safe = (n: number | undefined) => (Number.isSafeInteger(n) ? n : undefined);
	return {
		lower: safe(lowest(value, status, before)),
		upper: safe(highest(value, status, before)),
	};
}

/**
 * Add what is sure of `value` to `entry`, which holds the same value: a
 * variable just set to it, or the entry a constraint is evaluated against.
 */
export function add_declared_facts(
	entry: StackValue,
	value: BaseNode,
	limits: { lower?: number; upper?: number },
	status: CheckStatus,
): void {
	const { type } = entry;
	if (!type?.name || type.is_array) return;
	const push = (list: string[] | undefined, text: string) =>
		list?.includes(text) ? list : [...(list ?? []), text];
	if (is_int_type(type.name)) {
		const { lower = 0, upper = 0 } = limits;
		const is_nonzero =
			lower > 0 ||
			upper < 0 ||
			declared_terms(value, status).some((t) => t.op === "!=" && t.limit === 0);
		if (is_nonzero) entry.nonzero_exprs = push(entry.nonzero_exprs, entry.name);
		return;
	}
	const terms =
		is_float_type(type.name) || type.name === "string" ? declared_terms(value, status) : [];
	for (const { op, text, limit, of_length } of terms) {
		if (of_length !== (type.name === "string") || op === "!=") continue;
		if (of_length) {
			const path = `${entry.name}.length`;
			const facts = { ...entry.path_bounds?.get(path) };
			if (op[0] === ">") {
				const least = op === ">" ? limit + 1 : limit;
				facts.range_lower = Math.max(facts.range_lower ?? 0, least);
				facts.lower_inclusive = push(facts.lower_inclusive, String(least));
			} else {
				const most = op === "<" ? limit - 1 : limit;
				facts.range_upper = Math.min(facts.range_upper ?? Infinity, most + 1);
				facts.upper_inclusive = push(facts.upper_inclusive, String(most));
			}
			const { range_lower: lower, range_upper } = facts;
			if (entry.known_length) {
				entry.known_length = { lower, upper: range_upper && range_upper - 1 };
			}
			entry.path_bounds = new Map(entry.path_bounds ?? []).set(path, facts);
			continue;
		}
		if (op === ">") entry.lower_bound_exprs = push(entry.lower_bound_exprs, text);
		if (op === ">=")
			entry.lower_bound_inclusive_exprs = push(entry.lower_bound_inclusive_exprs, text);
		if (op === "<") entry.upper_bound_exprs = push(entry.upper_bound_exprs, text);
		if (op === "<=")
			entry.upper_bound_inclusive_exprs = push(entry.upper_bound_inclusive_exprs, text);
	}
}
