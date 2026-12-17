import add_error from "../add_error.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import clone_node from "../nodes/clone_node.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import NestedBlockNode from "../nodes/NestedBlockNode.ts";
import Type from "../nodes/Type.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import parse_expression from "./parse_expression.ts";
import parse_statement from "./parse_statement.ts";
import parse_type from "./parse_type.ts";
import type ParseStatus from "./ParseStatus.ts";
import accept from "./utils/accept.ts";
import add_to_parent from "./utils/add_to_parent.ts";
import consume_name from "./utils/consume_name.ts";
import expect from "./utils/expect.ts";
import get_index from "./utils/get_index.ts";
import peek_current from "./utils/peek_current.ts";

/**
 * What a `with` block lowered from: the checker validates the target's type
 * (a `Mutex`, or a `Locked<T>` with a binding) and rejects a nested `with`
 * on the same target before it checks the block.
 */
export interface WithInfo {
	/** The target as written (`jobs`, `self.queue`), to spot nested holds. */
	target_text: string;
	target_start: number;
	/** The `(ref name)` binding, when one was written. */
	binding?: string;
	binding_start?: number;
}

/**
 * `with(target) { … }` / `with(target) (ref [T] name) { … }` — the
 * critical-section form. Lowered here into a plain nested block:
 *
 *   {
 *       const __with_hold_N = target.hold()   // lock; the guard's #destroy unlocks
 *       ref [T] name = target.slot()          // the value's own slot (Locked<T> only)
 *       …body…
 *   }
 *
 * so every later pass (checker, all backends) sees an ordinary block, and
 * the guard's scope-exit destroy releases the lock on every way out. `with`
 * is contextual — only a statement-start `with(` followed by `{` or `(` is a
 * block; anything else stays a call to a function named `with`.
 */
export default function parse_with(status: ParseStatus): void {
	const start = get_index(status);
	accept("with", status);
	accept("(", status);
	const target_tokens_start = status.i;
	const target = parse_expression(status);
	const target_tokens_end = status.i;
	expect(")", status);

	const next = peek_current(status);
	if (next !== "{" && next !== "(") {
		// Not a block: a call to a function named `with`.
		const call = new FunctionCallNode(start, "with");
		if (target) call.params.push(target);
		add_to_parent(call, "Function call", status);
		return;
	}
	if (!target) return;

	const target_text = status.tokens
		.slice(target_tokens_start, target_tokens_end)
		.map((t) => t.value)
		.join("");
	if (!is_place(target)) {
		add_error(
			status,
			"with_needs_variable",
			`'with' takes a variable or field ('with(jobs)', 'with(self.jobs)'), not an expression`,
			target.start,
		);
	}

	const info: WithInfo = { target_text, target_start: target.start };
	const block = new NestedBlockNode(start);
	(block as NestedBlockNode & { with_info?: WithInfo }).with_info = info;

	const hold_name = `__with_hold_${start}`;
	const hold_call = new AccessFunctionCallNode(target.start, "hold");
	hold_call.synthesized_access = true;
	const hold = new DeclarationNode(
		start,
		"private",
		"const",
		hold_name,
		new Type(""),
		new AccessNode(target.start, target, hold_call),
	);
	hold.keyword_text = "const";
	block.statements.push(hold);

	if (accept("(", status)) {
		const ref_start = get_index(status);
		expect("ref", status);
		const type_start = get_index(status);
		let type = parse_type(status);
		let name: string;
		let name_start: number;
		let typed = true;
		if (peek_current(status) === ")") {
			// `(ref name)`: what parsed as a type was the name.
			name = type.name;
			name_start = type_start;
			type = new Type("");
			typed = false;
		} else {
			name_start = get_index(status);
			name = consume_name(status);
		}
		expect(")", status);
		info.binding = name;
		info.binding_start = name_start;
		const slot_call = new AccessFunctionCallNode(target.start, "slot");
		slot_call.synthesized_access = true;
		slot_call.is_with_slot = true;
		const binding = new DeclarationNode(
			ref_start,
			"private",
			"var",
			name,
			type,
			new AccessNode(target.start, clone_node(target), slot_call),
		);
		binding.keyword_start = ref_start;
		binding.keyword_text = "ref";
		binding.is_ref_binding = true;
		binding.name_start = name_start;
		if (typed) binding.type_start = type_start;
		block.statements.push(binding);
	}

	if (!expect("{", status)) return;
	// Register the block in its parent BEFORE pushing it on the stack, so
	// statements inside attach to the block itself.
	add_to_parent(block, "With block", status);
	status.stack.push(block);
	parse_statement(status);
	expect("}", status);
	status.stack.pop();
}

/** A variable or a field path on one (`jobs`, `self.state.jobs`): safe to
 *  evaluate twice (the lowering reads it for the lock and the slot). */
function is_place(node: BaseNode): boolean {
	if (node.node_type === "value") {
		return /^[A-Za-z_]\w*$/.test((node as ValueNode).value);
	}
	if (node.node_type === "access") {
		const access = node as AccessNode;
		return access.access.node_type === "access_field" && is_place(access.target);
	}
	return false;
}
