import type ArrayValuesNode from "../../nodes/ArrayValuesNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type WhileLoopNode from "../../nodes/WhileLoopNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import scope_lazy_value, { take_allocations } from "./scope_lazy_value.ts";

/**
 * A checked `while` condition whose temporaries can't simply be assigned again
 * on every check (an array, a nullable, a branch's string): the condition goes
 * in a scope of its own with them, so each check builds and frees its own.
 * Others stay with the loop, which the backends re-evaluate in place.
 */
export default function scope_loop_condition(loop: WhileLoopNode, status: CheckStatus): void {
	const temps = take_allocations(loop.condition, status.allocations.length, status);
	if (!temps.length) return;
	const constant = temps.filter(is_constant_array);
	const varying = temps.filter((temp) => !constant.includes(temp));
	if (varying.some(needs_scope)) {
		loop.condition = scope_lazy_value(loop.condition, varying, new Type("bool"));
		if (constant.length) loop.condition.allocations = constant;
	} else {
		loop.condition.allocations = temps;
	}
}

function needs_scope(temp: BaseNode): boolean {
	const decl = temp as DeclarationNode;
	return (
		decl.type.is_array ||
		!!decl.type.is_nullable ||
		decl.value?.node_type === "if" ||
		decl.value?.node_type === "match" ||
		decl.value?.node_type === "switch"
	);
}

/** `[1, 2, 3]`: the same on every check, so it is built once. */
function is_constant_array(temp: BaseNode): boolean {
	const value = (temp as DeclarationNode).value;
	return (
		value?.node_type === "array" &&
		(value as ArrayValuesNode).values.every(
			(v) => v.node_type === "value" && !/^[A-Za-z_]/.test(String((v as ValueNode).value)),
		)
	);
}
