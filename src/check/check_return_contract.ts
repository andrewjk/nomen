import add_error from "../add_error.ts";
import string_literal_length from "../build_common/string_literal_length.ts";
import type AccessNode from "../nodes/AccessNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import clone_node from "../nodes/clone_node.ts";
import { expression_to_source } from "../nodes/expression_to_source.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type OperationNode from "../nodes/OperationNode.ts";
import type ReturnNode from "../nodes/ReturnNode.ts";
import Type from "../nodes/Type.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import type CheckStatus from "./CheckStatus.ts";
import type StackValue from "./StackValue.ts";
import evaluate_const_condition from "./utils/evaluate_const_condition.ts";
import {
	declared_returned_field,
	expr_to_string,
	set_known_path_value,
} from "./utils/flow_bounds.ts";
import { overflow_note, parse_bound } from "./utils/overflow.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import value_facts from "./utils/value_facts.ts";

/**
 * Callers build facts on an `out` contract (`out int: out < xs.length`), so
 * every `return` has to prove it, as an argument has to prove its parameter's
 * constraint. Runs once the returned value has been checked and lifted.
 */
export default function check_return_contract(
	ret: ReturnNode,
	func: FunctionNode,
	status: CheckStatus,
): void {
	const contract = func.return_constraint;
	// `out == self.count` has its own, stricter check in check_return_node.
	if (!contract || !ret.value || declared_returned_field(func)) return;
	const value = returned_value(ret.value, func);
	if (!value) return;

	const type = type_from_value_node(value, status);
	const result = proves_contract(contract, value, type, status, (term) =>
		hidden_name(term, status),
	);
	if (result === true || (result === undefined && func.is_library)) return;
	const source = expression_to_source(contract);
	const about = `out${source ? `\n  ${source}` : ""}`;
	if (result === false) {
		add_error(
			status,
			"return_constraint_not_satisfied",
			`Return constraint not satisfied: ${about}`,
			value.start,
		);
	} else {
		add_error(
			status,
			"return_constraint_not_verified",
			`Return constraint cannot be verified: ${about}${overflow_note(value, status)}`,
			value.start,
		);
	}
}

/**
 * Whether `value` is sure to satisfy `contract`, which calls it `out`:
 * undefined when nothing decides it. `is_hidden` says whether a term names
 * something that a nearer declaration hides here.
 */
export function proves_contract(
	contract: BaseNode,
	value: BaseNode,
	type: Type,
	status: CheckStatus,
	is_hidden: (term: BaseNode) => boolean,
): boolean | undefined {
	const out = value_facts(value, type, "out", status);
	if (value.node_type === "value" && (value as ValueNode).value.startsWith('"')) {
		const length = string_literal_length((value as ValueNode).value);
		if (length !== undefined) set_known_path_value(out, "out.length", length);
	}

	const outer = status.values.length;
	const holds = (term: BaseNode): boolean | undefined => {
		if (term.node_type === "op" && (term as OperationNode).op === "&&") {
			const left = holds((term as OperationNode).left_value);
			const right = holds((term as OperationNode).right_value);
			if (left === false || right === false) return false;
			return left && right;
		}
		if (is_hidden(term)) return undefined;
		if (is_same_amount(term, value, status) || is_passed_on(term, value)) return true;
		status.values.push(out, ...field_facts(term, value, out, status));
		const result = evaluate_const_condition(term, status);
		status.values.length = outer;
		return result === "unsafe" ? false : result;
	};
	return holds(contract);
}

/**
 * The value a contract is about: the success value of a `T ! E` function, and
 * nothing for an error or a `null`.
 */
function returned_value(value: BaseNode, func: FunctionNode): BaseNode | undefined {
	if (value.node_type === "value" && (value as ValueNode).value === "null") return undefined;
	if (!func.returns_result || value.node_type !== "func_call") return value;
	const call = value as FunctionCallNode;
	if (!call.is_enum_shorthand) return value;
	return call.name.endsWith("_ok") ? call.params[0] : undefined;
}

/**
 * An entry of its own for each field of `out` that `term` names. A variable's
 * shared bounds may be about any of its fields, so `p.b < n` would otherwise
 * prove `out.a < n`.
 */
function field_facts(
	term: BaseNode,
	value: BaseNode,
	out: StackValue,
	status: CheckStatus,
): StackValue[] {
	if (value.node_type !== "value") return [];
	const found: StackValue[] = [];
	const visit = (node: BaseNode): void => {
		const path = expr_to_string(node);
		if (node.node_type !== "access" || !path?.startsWith("out.")) {
			child_nodes(node).forEach(visit);
			return;
		}
		const field = clone_node(node) as AccessNode;
		let root = field;
		while (root.target.node_type === "access") root = root.target as AccessNode;
		root.target = clone_node(value);
		const facts = value_facts(field, new Type("int"), path, status);
		found.push(facts);
		// The comparison rules look a field up by the variable `out` stands for.
		if (out.alias_of) found.push({ ...facts, name: out.alias_of + path.slice("out".length) });
	};
	visit(term);
	return found;
}

/** Whether the returned call promises `term` itself: `return find(xs)`. */
function is_passed_on(term: BaseNode, value: BaseNode): boolean {
	const wanted = expression_to_source(term);
	const promised = (contract: BaseNode | undefined): boolean => {
		if (contract?.node_type !== "op") return false;
		const { op, left_value, right_value } = contract as OperationNode;
		if (op === "&&") return promised(left_value) || promised(right_value);
		return !!wanted && expression_to_source(contract).replace(/\b_return\b/g, "out") === wanted;
	};
	return promised(returned_call(value).return_contract);
}

function returned_call(value: BaseNode): FunctionCallNode {
	const call = value.node_type === "access" ? (value as AccessNode).access : value;
	return call as FunctionCallNode;
}

/** The contract means the parameters, not a local that hides one. */
function hidden_name(term: BaseNode, status: CheckStatus): boolean {
	if (term.node_type === "value") {
		const name = (term as ValueNode).value;
		if (name === "out" || !/^[A-Za-z_]\w*$/.test(name)) return false;
		const found = status.values.findLast((v) => v.name === name);
		return !!found && !found.is_param && status.values.some((v) => v.name === name && v.is_param);
	}
	return child_nodes(term).some((child) => hidden_name(child, status));
}

/** A sum of paths and a number: `xs.length + ys.length + 1`. */
type Sum = Map<string, number>;

/**
 * `out.length == xs.length * 2` for a returned `xs + xs`: both sides add up to
 * the same, which the comparison rules don't look at.
 */
function is_same_amount(term: BaseNode, value: BaseNode, status: CheckStatus): boolean {
	const { op, left_value, right_value } = term as OperationNode;
	if (term.node_type !== "op" || !["==", "<=", ">="].includes(op)) return false;
	const rights = sums_of(right_value, value, status);
	return sums_of(left_value, value, status).some((l) => rights.some((r) => same_sum(l, r)));
}

/** Every way `node` is known to add up, with `out` standing for `value`. */
function sums_of(node: BaseNode, value: BaseNode, status: CheckStatus): Sum[] {
	while (node.node_type === "grouped") node = (node as unknown as { value: BaseNode }).value;
	if (node.node_type === "value") {
		const text = (node as ValueNode).value;
		if (text === "out") return node === value ? [] : sums_of(value, value, status);
		if (/^-?\d+$/.test(text)) return [new Map([["", Number(text)]])];
	}
	if (node.node_type === "op") {
		const { op, left_value, right_value } = node as OperationNode;
		if (op !== "+" && op !== "-" && op !== "*") return [];
		const rights = sums_of(right_value, value, status);
		return sums_of(left_value, value, status).flatMap((l) =>
			rights.flatMap((r) => combine(op, l, r) ?? []),
		);
	}
	if (node.node_type === "access") {
		const { target, access } = node as AccessNode;
		const of_out = target.node_type === "value" && (target as ValueNode).value === "out";
		if (of_out && access.node_type === "access_field") {
			return field_sums((access as unknown as { name: string }).name, value, status);
		}
	}
	const path = expr_to_string(node, status);
	return path ? [new Map([[path, 1]])] : [];
}

/** What field `name` of the returned value is known to equal. */
function field_sums(name: string, value: BaseNode, status: CheckStatus): Sum[] {
	const out: Sum[] = [];
	const terms = (contract: BaseNode | undefined): void => {
		if (contract?.node_type !== "op") return;
		const { op, left_value, right_value } = contract as OperationNode;
		if (op === "&&") {
			terms(left_value);
			terms(right_value);
		} else if (op === "==" && expr_to_string(left_value) === `_return.${name}`) {
			out.push(...sums_of(right_value, value, status));
		}
	};
	terms(returned_call(value).return_contract);
	const path = expr_to_string(value, status);
	if (!path) return out;
	out.push(new Map([[`${path}.${name}`, 1]]));
	const decl = status.values.findLast((v) => v.name === path.split(".")[0]);
	const facts = decl?.path_bounds?.get(`${path}.${name}`);
	for (const equal of facts?.upper_inclusive ?? []) {
		const bound = facts!.lower_inclusive?.includes(equal) ? parse_bound(equal) : undefined;
		if (bound) out.push(...sums_of(bound, value, status));
	}
	return out;
}

function combine(op: "+" | "-" | "*", left: Sum, right: Sum): Sum | undefined {
	if (op === "*") {
		const constant = (sum: Sum) => (sum.size === 1 ? sum.get("") : undefined);
		const by = constant(right) ?? constant(left);
		if (by === undefined) return undefined;
		const scaled = constant(right) !== undefined ? left : right;
		return new Map([...scaled].map(([path, n]) => [path, n * by]));
	}
	const out = new Map(left);
	for (const [path, n] of right) out.set(path, (out.get(path) ?? 0) + (op === "+" ? n : -n));
	return out;
}

function same_sum(a: Sum, b: Sum): boolean {
	return [...a.keys(), ...b.keys()].every((path) => (a.get(path) ?? 0) === (b.get(path) ?? 0));
}
