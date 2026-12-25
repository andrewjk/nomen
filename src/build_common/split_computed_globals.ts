import { get_built_in_type } from "../built_in_types.ts";
import fold_int_constant from "../check/utils/fold_int_constant.ts";
import AssignmentNode from "../nodes/AssignmentNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type GroupedNode from "../nodes/GroupedNode.ts";
import type OperationNode from "../nodes/OperationNode.ts";
import ValueNode from "../nodes/ValueNode.ts";

/**
 * A file-scope `var int g = f()` is a slot that every function can name and a
 * store that `main` runs first. Split it into the two:
 *
 *     var int g = 0
 *     g = f()
 *
 * A `const` is split too, unless the backend can compute it at build time.
 *
 * Returns what undoes the split (the AST is shared between builds).
 */
export function split_computed_globals(
	root: BaseNode,
	arch: string | undefined,
): (() => void) | undefined {
	const block = root as unknown as { statements?: BaseNode[] };
	const statements = block.statements ?? [];
	const undo: (() => void)[] = [];
	const constants = constants_of(statements);
	const ordered = in_order_of_use(statements, constants);
	const split = ordered.flatMap((statement) => {
		if (statement.node_type !== "declare") return [statement];
		const decl = statement as DeclarationNode;
		const { type, value, allocations, declaration } = decl;
		if (declaration !== "var" && declaration !== "const") return [decl];
		if (!value) return [decl];
		if (is_literal(value)) return [decl];
		const kind = get_built_in_type(type.name)?.kind;
		if (type.is_array || type.is_view || !kind || kind === "string" || kind === "func") {
			return [decl];
		}
		if (constants.has(decl.name)) {
			// C's constant expressions hold no other global, nor a division of
			// ints (it's a call that checks for zero).
			const folded = kind === "int" ? fold_int_constant(value) : undefined;
			if (folded !== undefined) {
				decl.value = new ValueNode(value.start, `${folded}`, type);
				undo.push(() => {
					decl.value = value;
				});
				return [decl];
			}
			if (arch !== "c" || is_constant(value, new Set())) return [decl];
		}
		const zero = type.is_nullable ? "null" : kind === "bool" ? "false" : "0";
		const store = new AssignmentNode(decl.start, new ValueNode(decl.start, decl.name, type), value);
		store.allocations = allocations;
		decl.value = new ValueNode(decl.start, zero, type);
		decl.allocations = undefined;
		decl.declaration = "var";
		undo.push(() => {
			decl.value = value;
			decl.allocations = allocations;
			decl.declaration = declaration;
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

/** The consts that can be computed at build time, each after those it uses. */
function constants_of(statements: BaseNode[]): Set<string> {
	const constants = new Set<string>();
	let left = statements.filter(
		(s): s is DeclarationNode =>
			s.node_type === "declare" && (s as DeclarationNode).declaration === "const",
	);
	for (let count = -1; count !== left.length;) {
		count = left.length;
		left = left.filter(({ name, value }) => {
			if (!value || !(is_literal(value) || is_constant(value, constants))) return true;
			constants.add(name);
			return false;
		});
	}
	return constants;
}

/** A const may use one declared below it, which then has to be stored first. */
function in_order_of_use(statements: BaseNode[], constants: Set<string>): BaseNode[] {
	const first = statements.findIndex((s) => s.node_type === "declare");
	const by_name = new Map<string, BaseNode>();
	for (const s of statements) {
		if (s.node_type !== "declare") continue;
		const { name, declaration } = s as DeclarationNode;
		if (declaration === "const" && constants.has(name)) by_name.set(name, s);
	}
	if (!by_name.size) return statements;
	const moved = [...constants].map((name) => by_name.get(name)!);
	const rest = (s: BaseNode) => !moved.includes(s);
	return [
		...statements.slice(0, first).filter(rest),
		...moved,
		...statements.slice(first).filter(rest),
	];
}

function is_literal(value: BaseNode): boolean {
	return (
		value.node_type === "value" &&
		/^(?:["'+\-\d]|(?:true|false|null)$)/.test((value as ValueNode).value)
	);
}

/** Whether both backends can compute `value`: arithmetic on numbers and `constants`. */
function is_constant(value: BaseNode, constants: Set<string>): boolean {
	if (value.node_type === "grouped") {
		return is_constant((value as GroupedNode).value, constants);
	}
	if (value.node_type === "value") {
		const text = (value as ValueNode).value;
		return /^[+-]?\d/.test(text) || constants.has(text);
	}
	if (value.node_type !== "op") return false;
	const { op, left_value, right_value, operator_func } = value as OperationNode;
	if (operator_func || !left_value || !right_value) return false;
	if (!["+", "-", "*", "/", "%", "<<", ">>", "&", "|", "^"].includes(op)) return false;
	const divides = op === "/" || op === "%";
	// (A zero divisor has no value to compute.)
	if (divides && !Number((right_value as ValueNode).value)) return false;
	return is_constant(left_value, constants) && is_constant(right_value, constants);
}
