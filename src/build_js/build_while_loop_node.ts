import type BaseNode from "../nodes/BaseNode.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type NestedBlockNode from "../nodes/NestedBlockNode.ts";
import type WhileLoopNode from "../nodes/WhileLoopNode.ts";
import { emit, emit_loop_body, expr, stmt } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { stamped_type, wrap_for_type, wrap_int_expression } from "./types.ts";

/** Emit a while loop. The optional `; update` clause runs after each body
 *  iteration — including on `continue`, so it lowers to a `for (; cond;
 *  update)` loop rather than a `while` with the update appended to the body
 *  (JS `continue` would otherwise skip it and spin forever). */
export default function build_while_loop_node(node: WhileLoopNode, status: BuildStatus): void {
	const condition = expr(node.condition, status);
	if (node.update) {
		// The update must be emitted as an expression; Nomen updates are
		// assignments (`i += 1`), which render as `left op right`.
		const update = update_expression(node.update, status);
		emit(status, `for (; ${condition}; ${update}) {`);
	} else {
		emit(status, `while (${condition}) {`);
	}
	status.indent += 1;
	// The header runs this loop's own update, `continue` included.
	(status.loop_updates ??= []).push(undefined);
	emit_loop_body(status, undefined, () => {
		for (const statement of node.statements) stmt(statement, status);
	});
	status.loop_updates.pop();
	status.indent -= 1;
	emit(status, "}");
}

/** The `; update` clause as a JS expression (no trailing semicolon). */
export function update_expression(node: BaseNode | undefined, status: BuildStatus): string {
	if (!node) return "";
	if (node.node_type === "block") {
		// Temporaries are inlined here, so the block holds just the update.
		const inner = (node as NestedBlockNode).statements[0];
		const discarded = inner.node_type === "declare" ? (inner as DeclarationNode).value : inner;
		return update_expression(discarded, status);
	}
	if (node.node_type === "assign") {
		const assign = node as unknown as {
			left_value: Parameters<typeof expr>[0];
			right_value: Parameters<typeof expr>[0];
			operator?: string;
		};
		// Like a statement assignment (build_assignment_node), the stored
		// value wraps at the target's width: a `uint8` counter stepping past
		// 255 must come back to 0, or the loop never meets its bound.
		const left = expr(assign.left_value, status);
		const right = expr(assign.right_value, status);
		const target = stamped_type(assign.left_value);
		const operator = assign.operator ?? "=";
		if (operator !== "=" && operator.endsWith("=")) {
			const combined = `(${left} ${operator.slice(0, -1)} ${right})`;
			return `${left} = ${wrap_int_expression(combined, target?.name)}`;
		}
		return `${left} = ${wrap_for_type(right, target)}`;
	}
	return expr(node, status);
}
