import add_error from "../add_error.ts";
import NamedTypeNode from "../nodes/NamedTypeNode.ts";
import parse_type from "./parse_type.ts";
import type ParseStatus from "./ParseStatus.ts";
import accept from "./utils/accept.ts";
import add_to_parent from "./utils/add_to_parent.ts";
import consume_name from "./utils/consume_name.ts";
import expect from "./utils/expect.ts";
import get_index from "./utils/get_index.ts";
import parse_constraint from "./utils/parse_constraint.ts";

/**
 * Whether the token at `at` starts `type Name = ...`. `type` is otherwise an
 * ordinary name (`type = 5`, `type.size()`).
 */
export function starts_named_type(status: ParseStatus, at: number): boolean {
	return (
		status.tokens[at]?.value === "type" &&
		/^[A-Za-z_]\w*$/.test(status.tokens[at + 1]?.value ?? "") &&
		status.tokens[at + 2]?.value === "="
	);
}

/** `type Month = uint8: self >= 1 && self <= 12`, after any visibility. */
export default function parse_named_type(
	visibility: "pub" | "private" | "internal",
	status: ParseStatus,
): void {
	const start = get_index(status);
	accept(visibility, status);
	accept("type", status);
	const name_start = get_index(status);
	const name = consume_name(status);
	expect("=", status);
	const base_start = get_index(status);
	const base = parse_type(status);
	base.start ??= base_start;
	const node = new NamedTypeNode(start, visibility, name, name_start, base);
	if (accept(":", status)) {
		const errors = status.errors.length;
		node.constraint = parse_constraint(status);
		// (Reported already: nothing should assume it has no constraint.)
		if (!node.constraint && status.errors.length > errors) return;
	}
	if (!node.constraint) {
		add_error(
			status,
			"named_type_needs_constraint",
			`Named type '${name}' needs a constraint --> write 'type ${name} = ${base.name}: self >= ...', or use '${base.name}' itself`,
			name_start,
		);
		return;
	}
	const inside = status.stack.some(
		(n) => n.node_type === "func" || n.node_type === "struct" || n.node_type === "trait",
	);
	if (inside || status.stack.some((n) => n.node_type === "enum" || n.node_type === "extend")) {
		add_error(
			status,
			"cannot_appear_here",
			`A named type can only be declared at the top level of a file: ${name}`,
			start,
		);
		return;
	}
	add_to_parent(node, "Named type", status);
}
