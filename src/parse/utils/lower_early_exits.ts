import add_error from "../../add_error.ts";
import { clone_type } from "../../check/utils/tuple_struct.ts";
import AssignmentNode from "../../nodes/AssignmentNode.ts";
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
	// Restart per pass: the temps are function-local, and a counter carried
	// across compiles makes the same source build to different C.
	exit_counter = 0;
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
		if (stmt.node_type === "declare" && coalesce_chain_exit((stmt as DeclarationNode).value)) {
			i += lower_chain_exit(statements, i, status);
			continue;
		}
		const whole_init =
			stmt.node_type === "declare" && is_early_exit_op((stmt as DeclarationNode).value);
		if (!whole_init) {
			i += hoist_nested_exits(statements, i, status);
			continue;
		}
		const decl = stmt as DeclarationNode;
		const op = decl.value as OperationNode;
		const exit = op.right_value as BranchNode;
		if (!decl.name) {
			add_error(
				status,
				"needs_named_binding",
				`'${op.op} ${exit_keyword(exit)}' needs a named binding`,
				op.start,
			);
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
			unwrap.unchecked_from_call = is_call_value(op.left_value);
			decl.value = unwrap;
			statements.splice(i, 0, temp_decl, match);
			i += 2;
		}
	}
}

/**
 * The operands of a `??` chain that ends in an early exit — `a ?? b ?? return
 * R` groups to the right (`a ?? (b ?? return R)`), so the exit sits nested
 * in the last `??`. Undefined for anything else (a plain `x ?? return` is the
 * single-binding form above).
 */
function coalesce_chain_exit(
	value: BaseNode | undefined,
): { operands: BaseNode[]; exit: BranchNode; start: number } | undefined {
	if (!value || value.node_type !== "op" || (value as OperationNode).op !== "??") return;
	if (is_early_exit_op(value)) return;
	const operands: BaseNode[] = [];
	let node: BaseNode = value;
	while (
		node.node_type === "op" &&
		(node as OperationNode).op === "??" &&
		!is_early_exit_op(node)
	) {
		operands.push((node as OperationNode).left_value);
		node = (node as OperationNode).right_value;
	}
	if (!is_early_exit_op(node)) return;
	operands.push((node as OperationNode).left_value);
	return {
		operands,
		exit: (node as OperationNode).right_value as BranchNode,
		start: value.start,
	};
}

/**
 * Lower a binding initialized with a `??` chain that ends in an early exit
 * into a hidden nullable that tries each operand in turn, then the guard:
 *
 *   const v = a ?? b ?? return R   →   var __c_N = a
 *                                      if __c_N == null { __c_N = b }
 *                                      if __c_N == null { return R }
 *                                      const v = __c_N   (a transfer for owners)
 *
 * A bare variable operand is copied into the hidden binding (the chain reads
 * it, it doesn't take it); see copy_early_exit_operand. Returns how many
 * statements were inserted before `i`.
 */
function lower_chain_exit(statements: BaseNode[], i: number, status: ParseStatus): number {
	const decl = statements[i] as DeclarationNode;
	const chain = coalesce_chain_exit(decl.value)!;
	const { operands, exit, start } = chain;
	if (!decl.name) {
		add_error(
			status,
			"needs_named_binding",
			`'?? ${exit_keyword(exit)}' needs a named binding`,
			start,
		);
		return 0;
	}
	const temp = `__c_${exit_counter++}`;
	const mark = (n: BaseNode) => {
		if (n.node_type === "value") (n as ValueNode).early_exit_copy = true;
		return n;
	};
	const temp_decl = new DeclarationNode(
		start,
		"private",
		"var",
		temp,
		undefined,
		mark(operands[0]),
	);
	// An annotated binding types the hidden nullable (`const int v = …` tries
	// `int?` operands).
	if (decl.type?.name) {
		const t = clone_type(decl.type);
		if (t.is_array) t.is_nullable_array = true;
		else t.is_nullable = true;
		temp_decl.type = t;
	}
	const is_null = () =>
		new OperationNode(start, "==", new ValueNode(start, temp), new ValueNode(start, "null"));
	const inserted: BaseNode[] = [temp_decl];
	for (const operand of operands.slice(1)) {
		const assign = new AssignmentNode(operand.start, new ValueNode(start, temp), mark(operand));
		inserted.push(new IfElseNode(start, is_null(), new BranchNode(start, [assign])));
	}
	const guard = new IfElseNode(start, is_null(), exit);
	guard.early_exit_binding = temp;
	inserted.push(guard);
	const read = new ValueNode(start, temp);
	read.early_exit_transfer = true;
	decl.value = read;
	statements.splice(i, 0, ...inserted);
	return inserted.length;
}

function exit_keyword(exit: BranchNode): string {
	return exit.statements[0]?.node_type ?? "return";
}

/**
 * Hoist each early-exit coalesce nested inside statement `statements[i]`
 * (an assignment `x = f() ?? return`, an argument `g(f() ?? return)`, a
 * return value, an operand) into a hidden binding and its guard just before
 * the statement, and read the binding in its place:
 *
 *   x = f() ?? return R       →   const __e_N = f()
 *                                 if __e_N == null { return R }
 *                                 x = __e_N        (a transfer for owners)
 *
 * `!!` binds the result and guards its fail case, as the binding form does.
 * Hoisting moves the left side's evaluation ahead of the rest of the
 * statement, so it is refused (the exit stays, and the checker names the
 * binding spelling) wherever that could change what runs: after another
 * call in the same statement, in a conditionally evaluated position (`&&`,
 * `||`, a `??` fallback, `?.`), in a loop header, or inside a closure.
 * Returns how many statements were inserted before `i`.
 */
function hoist_nested_exits(statements: BaseNode[], i: number, status: ParseStatus): number {
	const stmt = statements[i];
	if (!HOIST_ROOTS.has(stmt.node_type)) {
		if (stmt.node_type === "for" || stmt.node_type === "while") {
			const header = (n: BaseNode) => {
				if (is_early_exit_op(n))
					(n as OperationNode).early_exit_refusal = "a loop header runs per iteration";
				if (n.node_type === "branch" || n.node_type === "func") return;
				for (const kid of child_nodes(n)) header(kid);
			};
			for (const kid of child_nodes(stmt)) header(kid);
		}
		return 0;
	}
	let inserted = 0;
	for (;;) {
		const found = find_hoistable_exit(stmt);
		if (!found) return inserted;
		const { op, parent } = found;
		const exit = op.right_value as BranchNode;
		let replacement: BaseNode;
		const hoisted: BaseNode[] = [];
		if (op.op === "??") {
			const temp = `__e_${exit_counter++}`;
			const temp_decl = new DeclarationNode(op.start, "private", "const", temp);
			temp_decl.value = op.left_value;
			const cond = new OperationNode(
				op.start,
				"==",
				new ValueNode(op.start, temp),
				new ValueNode(op.start, "null"),
			);
			const guard = new IfElseNode(op.start, cond, exit);
			guard.early_exit_binding = temp;
			hoisted.push(temp_decl, guard);
			const read = new ValueNode(op.start, temp);
			// The whole right side of a plain assignment takes the value as
			// the rvalue it was: an owner transfers out of the hidden binding.
			read.early_exit_transfer =
				stmt.node_type === "assign" &&
				(stmt as AssignmentNode).right_value === op &&
				!(stmt as AssignmentNode).operator;
			replacement = read;
		} else {
			const temp = `__r_${exit_counter++}`;
			const temp_decl = new DeclarationNode(op.start, "private", "const", temp);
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
			unwrap.unchecked_from_call = is_call_value(op.left_value);
			hoisted.push(temp_decl, match);
			replacement = unwrap;
		}
		replacement.is_moved = op.is_moved;
		if (!replace_child(parent, op, replacement)) return inserted;
		statements.splice(i + inserted, 0, ...hoisted);
		inserted += hoisted.length;
	}
}

/**
 * Statements whose expressions run once, in order, before anything else in
 * them: an exit nested in one hoists ahead of it. Loops (whose headers run
 * per iteration) and declarations of functions or types are not among them.
 */
const HOIST_ROOTS = new Set([
	"assign",
	"declare",
	"return",
	"access",
	"func_call",
	"if",
	"switch",
	"match",
]);

/**
 * The first early-exit op inside `stmt` (in source order) that can be
 * hoisted ahead of it, with its parent. Undefined when there is none or the
 * first one cannot be (see hoist_nested_exits); a refused exit is left for
 * the checker's error.
 */
function find_hoistable_exit(stmt: BaseNode): { op: OperationNode; parent: BaseNode } | undefined {
	let found: { op: OperationNode; parent: BaseNode; path: BaseNode[] } | undefined;
	let refused = false;
	const walk = (node: BaseNode, parent: BaseNode | undefined, path: BaseNode[]) => {
		if (found || refused) return;
		if (is_early_exit_op(node)) {
			const lazy = path.find((p, k) => is_conditional_edge(p, path[k + 1] ?? node));
			if (!parent || lazy) {
				(node as OperationNode).early_exit_refusal = !parent
					? "its value is discarded"
					: "it is evaluated only conditionally";
				refused = true;
				return;
			}
			found = { op: node as OperationNode, parent, path };
			return;
		}
		// Nested statement lists are lowered on their own; closures and
		// spawned bodies run elsewhere.
		if (
			node !== stmt &&
			(node.node_type === "branch" ||
				node.node_type === "block" ||
				node.node_type === "func" ||
				node.node_type === "spawn" ||
				node.node_type === "async_block")
		) {
			return;
		}
		const kids = child_nodes(node).sort((a, b) => a.start - b.start);
		for (const kid of kids) walk(kid, node, [...path, node]);
	};
	walk(stmt, undefined, []);
	if (!found) return undefined;
	const { op, parent, path } = found as { op: OperationNode; parent: BaseNode; path: BaseNode[] };
	// Anything that runs before the exit's left side in the statement would
	// run after it once hoisted: refuse when such a call exists.
	const ancestors = new Set(path);
	let earlier_call = false;
	const scan = (node: BaseNode) => {
		if (earlier_call || node === op) return;
		if (
			!ancestors.has(node) &&
			node.start < op.start &&
			(node.node_type === "func_call" || node.node_type === "access_func")
		) {
			earlier_call = true;
			return;
		}
		if (node !== stmt && (node.node_type === "func" || node.node_type === "branch")) return;
		for (const kid of child_nodes(node)) scan(kid);
	};
	scan(stmt);
	if (earlier_call) {
		op.early_exit_refusal = "another call in the statement runs before it";
		return undefined;
	}
	return { op, parent };
}

/** Whether `child` is evaluated only conditionally under `node`. */
function is_conditional_edge(node: BaseNode, child: BaseNode): boolean {
	if (node.node_type === "op") {
		const o = node as OperationNode;
		const lazy = o.op === "&&" || o.op === "||" || o.op === "??" || o.op === "!!";
		return lazy && o.right_value === child;
	}
	if (node.node_type === "null_access") return true;
	if (node.node_type === "for" || node.node_type === "while") return true;
	return false;
}

/** Replace `old` with `next` among `parent`'s direct node fields. */
function replace_child(parent: BaseNode, old: BaseNode, next: BaseNode): boolean {
	const fields = parent as unknown as Record<string, unknown>;
	for (const key in fields) {
		if (key === "parent" || key === "scope") continue;
		const value = fields[key];
		if (value === old) {
			fields[key] = next;
			return true;
		}
		if (Array.isArray(value)) {
			const k = value.indexOf(old);
			if (k >= 0) {
				value[k] = next;
				return true;
			}
		}
	}
	return false;
}

/**
 * Whether `node` is a call (a free function or a method), whose Result is a
 * fresh value: an unwrap of it moves the ok payload out to the binding.
 */
function is_call_value(node: BaseNode | undefined): boolean {
	return (
		node?.node_type === "func_call" ||
		(node?.node_type === "access" &&
			(node as unknown as { access?: { node_type: string } }).access?.node_type === "access_func")
	);
}
