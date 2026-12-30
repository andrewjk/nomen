import add_error from "../add_error.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { structs_named } from "../build_common/structs_named.ts";
import type AccessNode from "../nodes/AccessNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type NestedBlockNode from "../nodes/NestedBlockNode.ts";
import Type from "../nodes/Type.ts";
import type { WithInfo } from "../parse/parse_with.ts";
import type CheckStatus from "./CheckStatus.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";

/**
 * Validate a lowered `with` block (parse_with) before its statements are
 * checked:
 *  - the target is a `Mutex` (no binding) or a `Locked<T>` (with a binding);
 *  - the binding's type is the Locked's `T` (inferred when not written);
 *  - the target isn't already held by an enclosing `with` (self-deadlock).
 * A misuse reports one error and drops the synthesized statements it would
 * otherwise cascade through. When that drops a written binding, the body is
 * dropped too: every use of the name would report "Unknown value" (the
 * body's own errors surface once the `with` is fixed).
 */
export default function check_with_block(
	block: NestedBlockNode,
	info: WithInfo,
	status: CheckStatus,
): void {
	const hold = block.statements[0] as DeclarationNode;
	if (!hold?.name?.startsWith("__with_hold_")) return;
	const has_binding = info.binding !== undefined;
	const binding = has_binding ? (block.statements[1] as DeclarationNode) : undefined;
	const target = (hold.value as AccessNode).target;

	// Drop the synthesized statements a misuse would cascade through.
	const drop = (count: number) => block.statements.splice(0, count);
	if (status.with_targets?.includes(info.target_text)) {
		add_error(
			status,
			"lock_already_held",
			`'${info.target_text}' is already held by an enclosing 'with' — taking it again would deadlock`,
			info.target_start,
		);
		block.statements.splice(0, 1);
		return;
	}

	const t = place_type(target, status);
	if (!t?.name) return; // unknown name: the hold's own check reports it
	const name = mono_type_name(t);
	const is_mutex = name === "Mutex";
	const is_locked = name === "Locked" || name.startsWith("Locked_");
	if (!is_mutex && !is_locked) {
		add_error(
			status,
			"with_needs_lock",
			`'with' takes a Mutex or a Locked<T>, but '${info.target_text}' is a ${t.name}`,
			info.target_start,
		);
		if (has_binding) block.statements.length = 0;
		else drop(1);
		return;
	}
	if (is_mutex) {
		if (binding) {
			add_error(
				status,
				"mutex_guards_no_value",
				`A Mutex guards no value to bind — hold a Locked<T> to work on a value ('with(${info.target_text}) { … }' just locks)`,
				info.binding_start ?? info.target_start,
			);
			block.statements.length = 0;
		}
		return;
	}
	if (!binding) {
		add_error(
			status,
			"locked_needs_binding",
			`'with' on a Locked<T> needs a binding for its value: 'with(${info.target_text}) (ref value) { … }'`,
			info.target_start,
		);
		return;
	}

	const struct = structs_named(status.structs, name).at(0);
	const element = struct?.source_type_args?.[0] ?? t.type_args?.[0];
	if (!element?.name) return;
	const element_name = mono_type_name(element);
	// A written type (`(ref List<int> q)`) the declaration check compares
	// against the slot's own type ("Type mismatch in declaration").
	if (binding.type?.name && !binding.type.is_pointer && binding.type_start !== undefined) return;
	// Name the element type by its mono (`List_int`): the slot-load restamp
	// in check_declaration_node keeps only the name.
	binding.type = new Type(element_name);
}

/**
 * The type of a `with` target — a variable or a field path (parse_with
 * enforces the shape) — read structurally: the target isn't checked yet,
 * so an access chain carries no stamped type.
 */
function place_type(node: BaseNode, status: CheckStatus): Type | undefined {
	if (node.node_type !== "access") return type_from_value_node(node, status);
	const access = node as AccessNode;
	const owner = place_type(access.target, status);
	if (!owner?.name) return undefined;
	const owner_name = mono_type_name(owner);
	const struct =
		structs_named(status.structs, owner_name).at(0) ??
		structs_named(status.structs, owner.name).at(0);
	const field = struct?.fields.find((f) => f.name === access.access.name);
	return field?.type;
}
