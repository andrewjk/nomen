import add_error from "../../add_error.ts";
import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import { expression_to_source } from "../../nodes/expression_to_source.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import type ReturnNode from "../../nodes/ReturnNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { find_struct } from "./flow_bounds.ts";
import reaches_end from "./reaches_end.ts";
import type_name from "./type_name.ts";
import { wrapped_type_arg } from "./wrapped_args.ts";

/*
 * Every read of a constrained field takes its constraint as a fact, so a value
 * that no code ever set can't be allowed to have one. These are the ways to get
 * such a value.
 */

/** `var P[3] ps`: each element's fields start at zero. */
export function check_unset_array(decl: DeclarationNode, status: CheckStatus): void {
	if (decl.value || !decl.type?.is_array) return;
	// (A field without a value has to be given one where its struct is made.)
	const scope = (decl.scope as BaseNode | undefined)?.node_type;
	if (scope === "struct" || scope === "trait" || scope === "enum") return;
	const field = constrained_field(decl.type, status, true);
	if (!field) return;
	add_error(
		status,
		"constraint_not_satisfied",
		`Constraint not satisfied: ${field.name}\n  ${expression_to_source(field.constraint!)}\n  The elements of '${decl.name}' start with every field zero --> give it a value`,
		decl.start,
	);
}

/** `var P p`, then `p.m = 4`: the other fields hold whatever was in memory. */
export function check_unset_field_write(
	target: BaseNode | undefined,
	name: string,
	type: Type | undefined,
	status: CheckStatus,
): void {
	if (target?.node_type !== "access" || !type || type.is_array) return;
	add_error(
		status,
		"variable_not_initialized",
		`Variable '${name}' is not initialized: setting one field leaves the others with no value --> make it with '${type_name(type)}(…)'`,
		target.start,
	);
}

/** `ps.get(key)` gives a zeroed `P` when the key is missing. */
export function check_zero_result(func: FunctionNode, start: number, status: CheckStatus): void {
	if (!func.returns_type_param_zero || !returns_zero(func)) return;
	const field = constrained_field(func.return_type, status, true);
	if (!field) return;
	const gives = wrapped_type_arg(func.return_type.name)
		? "a zero"
		: `a '${type_name(func.return_type)}' with every field zero`;
	add_error(
		status,
		"constraint_not_satisfied",
		`Constraint not satisfied: ${field.name}\n  ${expression_to_source(field.constraint!)}\n  '${func.name}' gives ${gives} when there is nothing to find --> use '${func.name}_or' with a fallback`,
		start,
	);
}

/** A path that runs off the end returns whatever was in memory. */
export function check_returns_on_every_path(func: FunctionNode, status: CheckStatus): void {
	if (!func.has_body || func.is_arrow_body || func.unit_result) return;
	// (Native code for other targets only: the backend has its own version.)
	if (!func.statements.length) return;
	const returns = func.return_type?.name;
	if (!returns || returns === "void" || returns === "?") return;
	if (func.name === "#init" || func.name === "#destroy") return;
	// (A `let` gives a function that doesn't declare one a type too.)
	if (func.return_type_start === undefined && !func.statements.some(returns_value)) return;
	if (!reaches_end(func.statements)) return;
	add_error(
		status,
		"missing_return",
		`Missing return: some path through the function ends without one`,
		func.start,
	);
}

function returns_value(node: BaseNode): boolean {
	if (node.node_type === "return") return !!(node as ReturnNode).value;
	return node.node_type !== "func" && child_nodes(node).some(returns_value);
}

/**
 * The first field in a value of `type` that has a constraint; with `if_zero`,
 * one that a zero in every field doesn't satisfy.
 */
function constrained_field(
	type: Type,
	status: CheckStatus,
	if_zero: boolean,
	seen: string[] = [],
): DeclarationNode | undefined {
	if (type.is_ref || type.is_view || !type.name) return undefined;
	if (type.is_nullable && if_zero) return undefined;
	const struct = find_struct(type.is_array ? element_of(type) : type, status);
	if (!struct || seen.includes(struct.name)) return undefined;
	for (const field of struct.fields) {
		if (field.constraint && !(if_zero && holds_of_zero(field, struct.fields))) return field;
		const inner =
			field.type && constrained_field(field.type, status, if_zero, [...seen, struct.name]);
		if (inner) return inner;
	}
	return undefined;
}

function element_of(type: Type): Type {
	return Object.assign(Object.create(Object.getPrototypeOf(type)) as Type, type, {
		is_array: false,
	});
}

function holds_of_zero(field: DeclarationNode, siblings: DeclarationNode[]): boolean {
	if (field.type?.is_nullable) return true;
	const names = new Set(siblings.map((f) => f.name));
	return zero_value(field.constraint!, names) === true;
}

/** What an expression over fields comes to when each of them is zero. */
function zero_value(node: BaseNode, fields: Set<string>): number | boolean | undefined {
	switch (node.node_type) {
		case "grouped":
			return zero_value((node as unknown as { value: BaseNode }).value, fields);
		case "value": {
			const { value } = node as ValueNode;
			if (fields.has(value)) return 0;
			if (value === "true" || value === "false") return value === "true";
			return /^[+-]?\d+(\.\d+)?$/.test(value) ? Number(value) : undefined;
		}
		case "access": {
			const { target, access } = node as AccessNode;
			const is_length =
				access.node_type === "access_field" && (access as AccessFieldNode).name === "length";
			return is_length && zero_value(target, fields) === 0 ? 0 : undefined;
		}
		case "op": {
			const { op, left_value, right_value } = node as OperationNode;
			const l = left_value && zero_value(left_value, fields);
			const r = right_value && zero_value(right_value, fields);
			if (op === "&&") return l === true && r === true;
			if (op === "||") return l === true || r === true;
			if (typeof l !== "number" || typeof r !== "number") return undefined;
			switch (op) {
				case "+":
					return l + r;
				case "-":
					return l - r;
				case "*":
					return l * r;
				case "<":
					return l < r;
				case "<=":
					return l <= r;
				case ">":
					return l > r;
				case ">=":
					return l >= r;
				case "==":
					return l === r;
				case "!=":
					return l !== r;
			}
		}
	}
	return undefined;
}

const zero_returns = new WeakMap<FunctionNode, boolean>();

/** Whether the body has the library's `return 0` for a type parameter. */
function returns_zero(func: FunctionNode): boolean {
	const known = zero_returns.get(func);
	if (known !== undefined) return known;
	const is_zero = (node: BaseNode): boolean => {
		if (node.node_type === "return") {
			const { value } = node as ReturnNode;
			return value?.node_type === "value" && (value as ValueNode).value === "0";
		}
		return child_nodes(node).some(is_zero);
	};
	const found = func.statements.some(is_zero);
	zero_returns.set(func, found);
	return found;
}
