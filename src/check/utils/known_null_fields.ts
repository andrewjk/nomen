import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type AssignmentNode from "../../nodes/AssignmentNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes, is_ast_node } from "../../nodes/child_nodes.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";

/**
 * Known-null field writes. In
 *
 *     var node = TreeNode()
 *     node.left = Box<TreeNode>(mv left)
 *
 * the store displaces a field the default constructor just set to `null`,
 * so the field-store path's "destroy the previous value" block (load, null
 * test, destroy + free) is dead. This pass stamps `displaced_is_null` on
 * such assignments; the aarch64 field-store path skips the reclaim for
 * them (clang already folds the C backend's `if (node.left)` away).
 *
 * The proof is per statement list: a `var`/`const` binding initialized by
 * a zero-argument constructor of a non-generic struct with no custom
 * `#init` (the synthesized bodiless one is fine), whose field is nullable and defaults to `null` (or has no
 * default). Following sibling statements keep the fact while they are
 * plain `x.f = rhs` writes whose rhs never names `x` (each such write ends
 * the fact for its own field) or never name `x` at all; the first other
 * statement that names `x` — or any raw block, which may — ends the scan.
 * A value struct local can't change unless a statement names it.
 */

/** The stamp the backends consult. */
export interface KnownNullStamp {
	displaced_is_null?: boolean;
}

export function stamp_known_null_field_writes(root: BaseNode): number {
	const structs = new Map<string, StructNode>();
	const collect = (node: BaseNode): void => {
		if (node.node_type === "struct") {
			const s = node as StructNode;
			// Only structs default_null_fields can answer non-empty for: a
			// struct with no null-defaulted nullable field (or a class, or a
			// custom #init) never yields a fact, so it needn't be looked up.
			if (!s.type_params?.length && !s.is_generic && yields_null_fields(s)) {
				structs.set(s.name, s);
			}
		}
		for (const child of child_nodes(node)) collect(child);
	};
	collect(root);
	if (structs.size === 0) return 0;

	let count = 0;
	const seen = new Set<BaseNode>();
	const visit = (node: BaseNode): void => {
		if (seen.has(node)) return;
		seen.add(node);
		for (const key in node) {
			if (key === "parent" || key === "scope") continue;
			const value = (node as unknown as Record<string, unknown>)[key];
			// Only lists holding a declaration can start a fact.
			if (
				Array.isArray(value) &&
				value.some((v) => is_ast_node(v) && (v as BaseNode).node_type === "declare")
			) {
				count += scan_list(value.filter(is_ast_node), structs);
			}
		}
		for (const child of child_nodes(node)) visit(child);
	};
	visit(root);
	return count;
}

function scan_list(list: BaseNode[], structs: Map<string, StructNode>): number {
	let count = 0;
	for (let i = 0; i < list.length; i++) {
		const decl = list[i];
		if (decl.node_type !== "declare") continue;
		const d = decl as DeclarationNode;
		if (d.declaration !== "var" && d.declaration !== "const") continue;
		const known = default_null_fields(d.value, structs);
		if (!known || known.size === 0) continue;
		const name = d.name;
		for (let k = i + 1; k < list.length && known.size > 0; k++) {
			const stmt = list[k];
			const field = plain_field_write(stmt, name);
			if (field !== undefined) {
				if (known.has(field)) {
					(stmt as unknown as KnownNullStamp).displaced_is_null = true;
					known.delete(field);
					count++;
				}
				continue;
			}
			if (names(stmt, name)) break;
		}
	}
	return count;
}

/** The nullable, null-defaulted fields of a zero-argument constructor call. */
function default_null_fields(
	value: BaseNode | undefined,
	structs: Map<string, StructNode>,
): Set<string> | undefined {
	if (!value || value.node_type !== "func_call") return undefined;
	const call = value as FunctionCallNode;
	if ((call.params?.length ?? 0) > 0 || call.type_args?.length) return undefined;
	const s = structs.get(call.name);
	if (!s || s.is_class) return undefined;
	// The checker synthesizes a bodiless `#init` for every struct; a body is
	// user code that may set fields.
	if (s.functions?.some((f) => f.name === "#init" && f.has_body)) return undefined;
	const out = new Set<string>();
	for (const f of s.fields ?? []) {
		if (!f.type?.is_nullable) continue;
		if (f.value === undefined || is_null_literal(f.value)) out.add(f.name);
	}
	return out;
}

/** Whether default_null_fields can return a non-empty set for `s`. */
function yields_null_fields(s: StructNode): boolean {
	if (s.is_class) return false;
	if (s.functions?.some((f) => f.name === "#init" && f.has_body)) return false;
	return (s.fields ?? []).some(
		(f) => f.type?.is_nullable && (f.value === undefined || is_null_literal(f.value)),
	);
}

function is_null_literal(node: BaseNode): boolean {
	return node.node_type === "value" && (node as ValueNode).value === "null";
}

/** `name.field = rhs` with no compound operator and an rhs that never names
 *  `name`: the field written, else undefined. */
function plain_field_write(stmt: BaseNode, name: string): string | undefined {
	if (stmt.node_type !== "assign") return undefined;
	const a = stmt as AssignmentNode;
	if (a.operator || a.swap) return undefined;
	if (a.left_value.node_type !== "access") return undefined;
	const access = a.left_value as AccessNode;
	if (access.target.node_type !== "value" || (access.target as ValueNode).value !== name) {
		return undefined;
	}
	if (access.access.node_type !== "access_field") return undefined;
	if (names(a.right_value, name)) return undefined;
	return (access.access as AccessFieldNode).name;
}

/** Whether `node`'s subtree names `name` (a raw block counts: its text may). */
function names(node: BaseNode, name: string): boolean {
	if (node.node_type === "raw") return true;
	if (node.node_type === "value" && (node as ValueNode).value === name) return true;
	for (const child of child_nodes(node)) if (names(child, name)) return true;
	return false;
}
