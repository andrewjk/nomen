import { get_built_in_type } from "../built_in_types.ts";
import AssignmentNode from "../nodes/AssignmentNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import ValueNode from "../nodes/ValueNode.ts";

/**
 * A file-scope `var int g = f()` is a slot that every function can name and a
 * store that `main` runs first. Split it into the two:
 *
 *     var int g = 0
 *     g = f()
 *
 * Returns what undoes the split (the AST is shared between builds).
 */
export function split_computed_globals(root: BaseNode): (() => void) | undefined {
	const block = root as unknown as { statements?: BaseNode[] };
	const statements = block.statements ?? [];
	const undo: (() => void)[] = [];
	const split = statements.flatMap((statement) => {
		if (statement.node_type !== "declare") return [statement];
		const decl = statement as DeclarationNode;
		const { type, value, allocations } = decl;
		if (decl.declaration !== "var" || !value || value.node_type === "value") return [decl];
		const kind = get_built_in_type(type.name)?.kind;
		if (type.is_array || type.is_view || !kind || kind === "string" || kind === "func") {
			return [decl];
		}
		const zero = type.is_nullable ? "null" : kind === "bool" ? "false" : "0";
		const store = new AssignmentNode(decl.start, new ValueNode(decl.start, decl.name, type), value);
		store.allocations = allocations;
		decl.value = new ValueNode(decl.start, zero, type);
		decl.allocations = undefined;
		undo.push(() => {
			decl.value = value;
			decl.allocations = allocations;
		});
		return [decl, store];
	});
	if (!undo.length) return undefined;
	block.statements = split;
	return () => {
		block.statements = statements;
		for (const restore of undo) restore();
	};
}
