import type AssignmentNode from "../nodes/AssignmentNode.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import { emit, expr, next_temp } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { js_name } from "./names.ts";
import { copy_for_owner, stamped_type, wrap_for_type, wrap_int_expression } from "./types.ts";

/** Emit an assignment (plain, compound, or `x = y swap z`). */
export default function build_assignment_node(node: AssignmentNode, status: BuildStatus): void {
	const left = expr(node.left_value, status);
	const raw_right = expr(node.right_value, status);
	// Value-struct assignment copies (the displaced binding must stay
	// independent), as does an owning element read. `mv` transfers keep the
	// reference.
	const right = copy_for_owner(
		raw_right,
		node.right_value,
		stamped_type(node.right_value)?.name,
		status,
	);

	// `a = b swap c`: `a` takes `b`'s value, then `b` is revalidated with
	// `c`. The RHS is read once into a temp (the sides may alias).
	if (node.swap) {
		const temp = next_temp(status, "swap");
		emit(status, "{");
		status.indent += 1;
		emit(status, `const ${temp} = ${right};`);
		emit(status, `${left} = ${temp};`);
		emit(status, `${right} = ${expr(node.swap, status)};`);
		status.indent -= 1;
		emit(status, "}");
		return;
	}

	const operator = node.operator ?? "=";
	// A Map value borrow is not a JS lvalue: store through the map.
	const slot =
		node.left_value.node_type === "value"
			? status.slot_aliases?.get((node.left_value as ValueNode).value)
			: undefined;
	const store = (target: string, v: string): string =>
		slot?.write ? `${slot.write(v)};` : `${target} = ${v};`;
	if (operator !== "=" && operator.endsWith("=")) {
		// Compound assignment: the arithmetic wraps at the target's width.
		const base_op = operator.slice(0, -1);
		const target = stamped_type(node.left_value)?.name;
		const combined = wrap_int_expression(`(${left} ${base_op} ${right})`, target);
		emit(status, store(left, combined));
	} else {
		// A func binding's stamped type is its RETURN type (`func (out int) f`
		// reads as `int`), so a function value assigned to it must not be
		// int-wrapped.
		const is_func_value =
			node.right_value.node_type === "func" || stamped_type(node.right_value)?.name === "func";
		emit(
			status,
			store(left, is_func_value ? right : wrap_for_type(right, stamped_type(node.left_value))),
		);
	}
	write_back_ref_param(node, status);
}

/** A `ref` parameter is a local bound from its box: after every assignment
 *  the box receives the new value (the caller copies it out at the call). */
function write_back_ref_param(node: AssignmentNode, status: BuildStatus): void {
	if (node.left_value.node_type !== "value") return;
	const name = js_name((node.left_value as ValueNode).value);
	if (!status.ref_params?.has(name)) return;
	emit(status, `__ref_${name}.v = ${name};`);
}
