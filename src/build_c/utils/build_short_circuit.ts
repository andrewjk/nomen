import collect_allocations from "../../build_common/collect_allocations.ts";
import { is_scalar_type } from "../../built_in_types.ts";
import { is_int_literal } from "../../int_literal.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type BranchNode from "../../nodes/BranchNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type GroupedNode from "../../nodes/GroupedNode.ts";
import type IfElseNode from "../../nodes/IfElseNode.ts";
import type LetNode from "../../nodes/LetNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import type RootNode from "../../nodes/RootNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import build_node from "../build_node.ts";
import type BuildStatus from "../BuildStatus.ts";
import { enter_c_scope, leave_c_scope } from "./c_scope.ts";
import emit_allocations from "./emit_allocations.ts";

// Operators that can't fail, so where they run can't be seen.
const SAFE_OPS = new Set("+ - * & | ^ == != < <= > >=".split(" "));
const SCALAR_OPS = new Set("+ - * / % & | ^ << >> == != < <= > >= && ||".split(" "));

/**
 * Build a condition's `a && f(i - 1)`, which the checker lowered to an `if` so
 * that `f`'s argument temp stays with it, as C's own operator:
 *
 *     (a && f((long long)(i - 1L)))
 *
 * A temp that a call could change the meaning of stays one, ahead of its operand:
 *
 *     (a && ({ long long _param_0 = g(i); f(_param_0); }))
 *
 * Joining the arms through a flag instead (build_flow_value_expr) hides the
 * test from clang, which then keeps the branches: a loop scanning a string
 * ran 4 times slower for it.
 *
 * Only for operands with nothing to clean up: scalars, and calls taking plain
 * names or scalars. Returns false, having built nothing, for any other.
 */
export default function build_short_circuit(node: BaseNode, status: BuildStatus): boolean {
	if (node.node_type !== "if") return false;
	const iff = node as IfElseNode;
	const right = right_operand(iff);
	if (!right || !is_plain(iff, status)) return false;
	status.code += "(";
	build_operand(iff.condition, status);
	status.code += ` ${iff.short_circuit} `;
	build_operand(right, status);
	status.code += ")";
	return true;
}

/** The arm holding `b`: one `let`, with `b`'s temps on it or inside it. */
function right_operand(iff: IfElseNode): LetNode | undefined {
	if (!iff.short_circuit || iff.lazy_scope) return undefined;
	const arm: BranchNode | undefined = iff.short_circuit === "&&" ? iff.if_branch : iff.else_branch;
	if (arm?.statements.length !== 1 || arm.statements[0].node_type !== "let") return undefined;
	return arm.statements[0] as LetNode;
}

function build_operand(node: BaseNode, status: BuildStatus): void {
	const value = node.node_type === "let" ? (node as LetNode).value : node;
	const temps = collect_allocations(node, { let_values: true }).filter(
		(a) => !status.emitted_allocations?.has(a),
	) as DeclarationNode[];
	if (temps.length === 0) {
		build_node(value, status);
		return;
	}
	const in_place = temps.filter((t) => can_build_in_place(t.value!, node, status));
	for (const t of in_place) {
		(status.emitted_allocations ??= new Set()).add(t);
		(status.in_place_temps ??= new Map()).set(t.name, t);
	}
	if (in_place.length === temps.length) {
		build_node(value, status);
	} else {
		const old_scoped_declarations = status.scoped_declarations;
		status.scoped_declarations = enter_c_scope(status);
		status.code += "({ ";
		emit_allocations(node, status);
		build_node(value, status);
		status.code += "; })";
		leave_c_scope(status);
		status.scoped_declarations = old_scoped_declarations;
	}
	for (const t of in_place) status.in_place_temps!.delete(t.name);
}

/**
 * Whether a temp's value is the same wherever in `operand` it is worked out:
 * arithmetic on literals and on locals that no call in `operand` can write. A
 * closure copies the scalars it captures, so only a `ref` argument or a
 * method's receiver can be written.
 */
function can_build_in_place(value: BaseNode, operand: BaseNode, status: BuildStatus): boolean {
	const names = new Set<string>();
	if (value.allocations?.length || !reads_locals(value, status, names)) return false;
	return !may_write(operand, names);
}

/** Collects the locals `node` reads; false if it does anything else. */
function reads_locals(node: BaseNode, status: BuildStatus, names: Set<string>): boolean {
	if (node.allocations?.length) return false;
	switch (node.node_type) {
		case "grouped":
			return reads_locals((node as GroupedNode).value, status, names);
		case "op": {
			const op = node as OperationNode;
			return (
				SAFE_OPS.has(op.op) &&
				reads_locals(op.left_value, status, names) &&
				reads_locals(op.right_value, status, names)
			);
		}
		case "value": {
			const { value, type, decl_key } = node as ValueNode;
			if (is_int_literal(value)) return true;
			if (!is_plain_scalar(type)) return false;
			const is_local =
				(!!decl_key || !!status.current_function?.params.some((p) => p.name === value)) &&
				!status.function_ref_params?.has(value) &&
				!status.closure_env?.has(value) &&
				!root_names(status.root).has(value);
			if (is_local) names.add(value);
			return is_local;
		}
	}
	return false;
}

function may_write(node: BaseNode, names: Set<string>): boolean {
	if (node.node_type === "func_call" || node.node_type === "access_func") {
		if ((node as FunctionCallNode).ref_param_indices?.length) return true;
	}
	if (node.node_type === "access") {
		const { access, target } = node as AccessNode;
		if (
			access.node_type === "access_func" &&
			target.node_type === "value" &&
			names.has((target as ValueNode).value)
		) {
			return true;
		}
	}
	return child_nodes(node).some((c) => may_write(c, names));
}

const root_name_sets = new WeakMap<BaseNode, Set<string>>();

/** The file-scope variables, which any function can write. */
function root_names(root: BaseNode): Set<string> {
	let names = root_name_sets.get(root);
	if (!names) {
		names = new Set();
		for (const s of (root as RootNode).statements) {
			if (s.node_type === "declare") names.add((s as DeclarationNode).name);
		}
		root_name_sets.set(root, names);
	}
	return names;
}

function is_plain_scalar(type: Type | undefined): boolean {
	return (
		!!type &&
		is_scalar_type(type.name) &&
		!type.is_array &&
		!type.is_nullable &&
		!type.is_ref &&
		!type.is_view &&
		!type.is_pointer
	);
}

/** Whether `node` and its temps are scalars, reading only names and fields. */
function is_plain(node: BaseNode, status: BuildStatus): boolean {
	const temps = node.allocations ?? [];
	if (
		!temps.every((t) => {
			const decl = t as DeclarationNode;
			return (
				t.node_type === "declare" &&
				is_plain_scalar(decl.type) &&
				!decl.swap &&
				!!decl.value &&
				is_plain(decl.value, status)
			);
		})
	) {
		return false;
	}
	switch (node.node_type) {
		case "value":
			return is_plain_name(node as ValueNode);
		case "let":
			return is_plain((node as LetNode).value, status);
		case "grouped":
			return is_plain((node as GroupedNode).value, status);
		case "op": {
			const op = node as OperationNode;
			return (
				SCALAR_OPS.has(op.op) &&
				is_plain_scalar(op.type) &&
				is_plain(op.left_value, status) &&
				is_plain(op.right_value, status)
			);
		}
		case "if": {
			const right = right_operand(node as IfElseNode);
			return !!right && is_plain((node as IfElseNode).condition, status) && is_plain(right, status);
		}
		case "func_call": {
			const call = node as FunctionCallNode;
			return is_plain_scalar(call.type) && call.params.every((p) => is_plain(p, status));
		}
		case "access": {
			const access = node as AccessNode;
			if (!is_plain(access.target, status)) return false;
			if (access.access.node_type === "access_field") return true;
			if (access.access.node_type !== "access_func") return false;
			const call = access.access as AccessFunctionCallNode;
			return (
				is_plain_scalar(call.type) &&
				!call.swap_params?.size &&
				call.params.every((p) => is_plain(p, status))
			);
		}
	}
	return false;
}

function is_plain_name(value: ValueNode): boolean {
	return !(
		value.is_moved ||
		value.unwrap_source ||
		value.takes_temp ||
		value.is_owned_chain_temp ||
		value.moves_payload ||
		value.is_case_move
	);
}
