import add_error from "../../add_error.ts";
import { clone_type } from "../../check/utils/tuple_struct.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import BranchNode from "../../nodes/BranchNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import IfElseNode from "../../nodes/IfElseNode.ts";
import MatchNode from "../../nodes/MatchNode.ts";
import OperationNode from "../../nodes/OperationNode.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type ParseStatus from "../ParseStatus.ts";

/**
 * True for the early-exit coalesce `x ?? return` / `r !! return` (also
 * `break` / `continue`): the operation's right side is the exit branch the
 * parser built in place of a fallback value.
 */
export function is_early_exit_op(node: BaseNode | undefined): boolean {
	return (
		!!node &&
		node.node_type === "op" &&
		((node as OperationNode).op === "??" || (node as OperationNode).op === "!!") &&
		(node as OperationNode).right_value.node_type === "branch" &&
		!!((node as OperationNode).right_value as BranchNode).is_early_exit
	);
}

let exit_counter = 0;

/**
 * Lower every binding initialized with an early-exit coalesce into the
 * guard it stands for. Runs once after parsing, so the rest of the
 * compiler only ever sees ordinary statements:
 *
 *   const v = x ?? return R        →   const v = x
 *   <rest>                             if v == null { return R }
 *                                      <rest>          (v narrowed non-null)
 *
 *   const v = r !! return R        →   const __r_N = r
 *                                      match __r_N {
 *                                          case .fail { return R }
 *                                          case _ {}
 *                                      }
 *                                      const v = __r_N !! <unchecked>
 *
 * A result has no flow narrowing, so its unwrap is stamped `unchecked_ok`:
 * the guard proved the ok case, and the backends read the payload without
 * a fallback arm.
 */
export default function lower_early_exits(root: BaseNode, status: ParseStatus) {
	const visit = (node: BaseNode) => {
		const statements = (node as unknown as { statements?: BaseNode[] }).statements;
		if (Array.isArray(statements)) lower_statements(statements, status);
		for (const child of child_nodes(node)) visit(child);
	};
	visit(root);
}

function lower_statements(statements: BaseNode[], status: ParseStatus) {
	for (let i = 0; i < statements.length; i++) {
		const stmt = statements[i];
		if (stmt.node_type !== "declare") continue;
		const decl = stmt as DeclarationNode;
		if (!is_early_exit_op(decl.value)) continue;
		const op = decl.value as OperationNode;
		const exit = op.right_value as BranchNode;
		if (!decl.name) {
			add_error(status, `'${op.op} ${exit_keyword(exit)}' needs a named binding`, op.start);
			continue;
		}
		if (op.op === "??") {
			decl.value = op.left_value;
			// An annotated binding holds the nullable until the guard
			// narrows it (`const int v = f() ?? return` binds an `int?`).
			if (decl.type?.name) {
				const t = clone_type(decl.type);
				if (t.is_array) t.is_nullable_array = true;
				else t.is_nullable = true;
				decl.type = t;
			}
			const cond = new OperationNode(
				op.start,
				"==",
				new ValueNode(op.start, decl.name),
				new ValueNode(op.start, "null"),
			);
			const guard = new IfElseNode(op.start, cond, exit);
			guard.early_exit_binding = decl.name;
			statements.splice(i + 1, 0, guard);
			i++;
		} else {
			// Bind the result once, exit on its fail case, then unwrap the
			// ok payload unchecked (the guard proved it).
			const temp = `__r_${exit_counter++}`;
			const temp_decl = new DeclarationNode(decl.start, decl.visibility, "const", temp);
			temp_decl.value = op.left_value;
			const match = new MatchNode(op.start, new ValueNode(op.start, temp), [
				{ match_value: new ValueNode(op.start, ".fail"), branch: exit, params: [] },
			]);
			match.else_branch = new BranchNode(op.start);
			match.from_early_exit = true;
			const unwrap = new OperationNode(
				op.start,
				"!!",
				new ValueNode(op.start, temp),
				new ValueNode(op.start, "0"),
			);
			unwrap.unchecked_ok = true;
			decl.value = unwrap;
			statements.splice(i, 0, temp_decl, match);
			i += 2;
		}
	}
}

function exit_keyword(exit: BranchNode): string {
	return exit.statements[0]?.node_type ?? "return";
}
