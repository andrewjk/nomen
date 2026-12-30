import add_error from "../../add_error.ts";
import {
	layout_align_of_name,
	layout_field_offset_of_name,
	layout_size_of_name,
	type LayoutTables,
	type LayoutTarget,
} from "../../build_common/layout.ts";
import { is_fixed_array } from "../../build_common/layout.ts";
import { mono_type_name } from "../../build_common/mono_name.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import { get_built_in_type } from "../../built_in_types.ts";
import { is_int_type } from "../../built_in_types.ts";
import default_platform from "../../default_platform.ts";
import AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import AssignmentNode from "../../nodes/AssignmentNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { is_ast_node } from "../../nodes/child_nodes.ts";
import clone_node, { clone_type } from "../../nodes/clone_node.ts";
import type EnumCaseDeclNode from "../../nodes/EnumCaseDeclNode.ts";
import type EnumNode from "../../nodes/EnumNode.ts";
import FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import GroupedNode from "../../nodes/GroupedNode.ts";
import IfElseNode from "../../nodes/IfElseNode.ts";
import type IndexNode from "../../nodes/IndexNode.ts";
import NestedBlockNode from "../../nodes/NestedBlockNode.ts";
import OperationNode from "../../nodes/OperationNode.ts";
import ParameterNode from "../../nodes/ParameterNode.ts";
import PragmaForNode from "../../nodes/PragmaForNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type AttributeMeta from "../../types/AttributeMeta.ts";
import type CheckStatus from "../CheckStatus.ts";
import { constraint_on_write } from "./assigned_constraint.ts";
import { substitute_constraint } from "./flow_bounds.ts";
import { distribute_member, fold_member_pragmas, type PragmaConsts } from "./pragma.ts";
import resolve_declared_type, {
	type DeclaredTypeNode,
	is_visible,
	resolve_declared_enum,
	resolve_declared_struct,
} from "./resolve_declared_type.ts";
import { WRAPPED } from "./wrapped_args.ts";

/** The fold consts for generated code's member pragmas (the main fold ran
 *  at check() start, before any generation existed). */
function status_consts(status: CheckStatus): PragmaConsts {
	return {
		arch: status.arch ?? "c",
		platform: status.platform ?? default_platform(),
	};
}

/** Fold the member pragmas of GENERATED types inside an expansion — their
 *  bodies did not exist at check() start, so the main fold never saw
 *  them. */
function fold_generated_member_pragmas(statements: BaseNode[], status: CheckStatus): void {
	for (const stmt of statements) {
		if (stmt.node_type === "struct" || stmt.node_type === "trait" || stmt.node_type === "enum") {
			fold_member_pragmas(stmt as unknown as MemberHost, status_consts(status), status);
		}
	}
}

/** Bind `Self` inside a GENERATED type's members: the `#{field.name}`-spliced
 *  struct's own name substitutes for `Self`, so its methods can reflect on
 *  themselves (`META.info(#self).name`) exactly like a trait default does.
 *  Called from check_struct_node/check_trait_node AFTER the type is
 *  registered — the comptime chains resolve against the registry. The
 *  expansion stamps `is_comptime_generated`; this runs before the member
 *  walk checks the bodies. */
export function bind_comptime_self(
	host: MemberHost & { name: string; is_comptime_generated?: boolean },
	status: CheckStatus,
): void {
	if (!host.is_comptime_generated || !host.name) return;
	const substitution = new Map<string, string>([["#self", host.name]]);
	for (const member of host.functions) {
		// The method bodies parsed while the generated type's name was still
		// the splice path — retype `self` now that the name is known.
		for (const param of member.params) {
			if (param.is_self_param) param.type = new Type(host.name);
		}
		substitute_pragma_iterables(member.statements ?? [], substitution);
		rewrite_meta_name_chains(member.statements ?? [], status, substitution);
	}
	for (const pragma of host.member_pragmas ?? []) {
		if (pragma.node_type === "pragma_for") {
			substitute_pragma_iterables([(pragma as PragmaForNode).iterable], substitution);
		}
	}
}

/**
 * Compile-time field reflection — `#for field of META.info(T).fields` —
 * docs/COMPTIME.md stage 2 (R2–R6, R8).
 *
 * The phase contract (R2): expansion happens at CHECK time and produces
 * ordinary AST before the arm is checked — one freshly-scoped block per
 * field (the R8 hygiene: per-iteration scope instead of name suffixes, so
 * unrolled locals cannot collide). Concrete `T` expands when the checker
 * reaches the node; `T` still in `status.type_params` defers (R3) — the
 * node survives into the specialization, which is re-checked from
 * scratch, and unrolls there. A `T` that neither defers nor resolves is a
 * compile error, never a silent drop.
 *
 * The binding is comptime (R4): it exists only during expansion and is
 * erased here — `<b>.name` / `<b>.type.name` rewrite to string literals,
 * `<b>.get(obj)` to an ordinary field access, `<b>.set(obj, v)` to an
 * ordinary assignment (R5 — methods on the binding, so no lvalue plumbing
 * is needed). Comptime string concat folds literals eagerly (R6), and an
 * `if` whose condition became comptime-constant folds to its live arm
 * (the same shape the monomorphizer's fold_substituted_constant_ifs
 * applies to substituted `T_*` conditions).
 */

/** One comptime binding value. `kind: "field"` is a struct-field entry
 *  (`.name`/`.type.*`/`.get`/`.set` members); `"int"` and `"string"` are
 *  VALUE bindings from the non-struct iterables (`#for i of 0..16`,
 *  `#for w of ["a", "b"]`) — no members, referenced as `#<binding>` in
 *  expressions and `#{<binding>}` in name templates. */
interface ComptimeField {
	kind: "field" | "int" | "string" | "case" | "type";
	name: string;
	type_name: string;
	index: number;
	/** The type-argument expression the loop reflects over, as written
	 *  (e.g. `T` in a generic body, `Sample` in a concrete one) — lets
	 *  `META.info(T).name` resolve to the same type. */
	type_argument: string;
	/** Attributes declared above the field (`@Name("x")` — stage 3). */
	attrs?: AttributeMeta[];
	/** The field's declared type — the root of comptime type expressions
	 *  (`field.type.name`, `.arg_count`, `.args[i]`, recursively). */
	type_value?: Type;
	/** The field's type exactly as declared — what `#{field.type}` copies. */
	declared_type?: Type;
	/** What a write to the field has to keep, and the names in it that mean the struct's fields. */
	constraint?: BaseNode;
	sibling_names?: string[];
	/** The folded value for value bindings (int/string kinds). */
	int_value?: number;
	string_value?: string;
	/** Source-case payload params for case bindings (`META.info(E).cases`)
	 *  — the deep payload splices resolve `#{c.params[i]}` against these. */
	case_params?: { name: string; type: Type }[];
}

type ComptimeValue =
	| { kind: "bool"; value: boolean }
	| { kind: "string"; value: string }
	| { kind: "int"; value: number };

/** One active `#for` binding: the loop's binding name plus its comptime
 *  value. Nested loops stack — an arm may reference an enclosing loop's
 *  binding, so the rewrite walks the stack innermost-first. */
interface ComptimeBinding {
	binding: string;
	field: ComptimeField;
}

type IterableResolution =
	| { struct: StructNode }
	| { enum_node: EnumNode }
	| { type_names: string[] }
	| { deferred: true }
	| { error: string; start: number };

/** A type body that can receive generated members (StructNode/TraitNode
 *  shape — the expansion and the member fold only need these). */
export interface MemberHost {
	fields: import("../../nodes/DeclarationNode.ts").default[];
	functions: import("../../nodes/FunctionNode.ts").default[];
	member_pragmas?: BaseNode[];
}

/**
 * Resolve a `#{field.name}` comptime name splice: the stored template is
 * either a bare dotted path (`field.name`) or a template of literal text
 * with `#{path}` markers (`get_#{field.name}`, `#{field.name}_handler`,
 * `pre_#{field.name}_post`). Each dotted path is rebuilt as an expression
 * over its binding, run through the ordinary substitution rewrite, and must
 * fold to a comptime string; the pieces concatenate into the member's real
 * name. A path may root at ANY active binding — nested loops stack, and the
 * innermost binding whose name matches folds the path.
 */
export function resolve_comptime_name(
	template: string,
	bindings: ComptimeBinding[],
	status: CheckStatus,
	start: number,
): string | undefined {
	const fold_path = (path: string): string | undefined => {
		const segments = path.split(".");
		const matched = bindings.findLast((b) => b.binding === segments[0]) ?? bindings.at(-1);
		if (!matched) {
			add_error(
				status,
				"invalid_comptime_path",
				`'#${path}' must be a dotted path over an active '#for' binding`,
				start,
			);
			return undefined;
		}
		const binding = matched.binding;
		const field = matched.field;
		if (segments.length === 1 && segments[0] === binding) {
			// The binding itself — a VALUE binding (range index, table
			// string) stringifies into the name. Field bindings have no
			// single value; they fold via `.name`.
			if (field.kind === "int" && field.int_value !== undefined) {
				return String(field.int_value);
			}
			if (field.kind === "string" && field.string_value !== undefined) {
				return field.string_value;
			}
			if (field.kind === "type") {
				return field.type_name;
			}
			add_error(
				status,
				"comptime_binding_has_no_value",
				`'#${path}' has no single value — field bindings fold via .name`,
				start,
			);
			return undefined;
		}
		if (segments.length < 2 || segments[0] !== binding) {
			add_error(
				status,
				"invalid_comptime_path",
				bindings.length === 1
					? `'#${path}' must be a dotted path over the '#for' binding ('${binding}.name')`
					: `'#${path}' must be a dotted path over an active '#for' binding (${bindings
							.map((b) => `'${b.binding}.name'`)
							.join(" or ")})`,
				start,
			);
			return undefined;
		}
		let expr: BaseNode = new ValueNode(start, segments[0]);
		for (let i = 1; i < segments.length; i++) {
			expr = new AccessNode(start, expr, new AccessFieldNode(start, segments[i]));
		}
		const rewritten = rewrite(expr, false, bindings, status);
		const text = literal_string(rewritten);
		if (text === undefined) {
			add_error(
				status,
				"name_not_comptime_string",
				`'#${path}' must fold to a comptime string`,
				start,
			);
			return undefined;
		}
		return text;
	};
	if (!template.includes("#{")) return fold_path(template);
	let out = "";
	let last = 0;
	for (const m of template.matchAll(/#\{([^}]+)\}/g)) {
		out += template.slice(last, m.index);
		const piece = fold_path(m[1]);
		if (piece === undefined) return undefined;
		out += piece;
		last = m.index + m[0].length;
	}
	out += template.slice(last);
	return out;
}

/** The binding stack a loop's expansion resolves against: the enclosing
 *  bindings stamped by the outer rewrite, then the loop's own (innermost). */
function loop_bindings(
	loop: { binding: string; outer_bindings?: { binding: string; field: unknown }[] },
	field: ComptimeField,
): ComptimeBinding[] {
	const outer = (loop.outer_bindings ?? []) as { binding: string; field: ComptimeField }[];
	return [...outer, { binding: loop.binding, field }];
}

/**
 * Expand a type body's `#for` member loops — `#for field of
 * META.info(T).fields { <members> }` inside a struct/trait body (the
 * stage-3 gap). Runs at the type's own check, BEFORE its members are
 * processed: each iteration clones the arm's members, resolves `#`-spliced
 * names through the binding, rewrites comptime uses (defaults, bodies),
 * and appends the members to `fields`/`functions`. Concrete `T` only —
 * struct-scope reflection cannot defer (there is no specialization to
 * re-check a type body), so an unbound type parameter is a compile error.
 * `#if` member pragmas were already folded at the start of check; a
 * leftover pragma of any other kind is left untouched for its own pass.
 */
/**
 * The host display name for a type-body loop diagnostic: `struct
 * 'Holder<T>'` — the generic spelling, so the "cannot defer" error names
 * the type and the parameter that never binds there.
 */
function host_display(host: { name?: string; type_params?: string[] }): string {
	const params = host.type_params ?? [];
	const name = host.name ?? "type";
	return params.length ? `${name}<${params.join(", ")}>` : name;
}

export function expand_struct_member_pragmas(host: MemberHost, status: CheckStatus): void {
	const pragmas = host.member_pragmas ?? [];
	if (pragmas.length === 0) return;
	const host_typed = host as MemberHost & { name?: string; type_params?: string[] };
	const display = host_display(host_typed);
	const kept: BaseNode[] = [];
	for (const pragma of pragmas) {
		if (pragma.node_type !== "pragma_for") {
			kept.push(pragma);
			continue;
		}
		const loop = pragma as PragmaForNode;
		const resolved = resolve_meta_iterable(loop.iterable, status);
		if ("error" in resolved) {
			// A loop over the HOST's own type parameter looks like deferral
			// (R3), but a type body is checked once — no specialization ever
			// re-expands it, and the "unknown type" wording would not say
			// which parameter of which type failed to bind.
			const head = iterable_type_argument(loop.iterable);
			if (head && (host_typed.type_params ?? []).includes(head)) {
				add_error(
					status,
					"for_cannot_defer_body_scope",
					`'#for' at '${display}' body scope cannot defer — '${head}' is the host's own type parameter and binds only per specialization; reflect over a concrete type`,
					loop.iterable.start,
				);
			} else {
				add_error(status, "comptime_resolve_failed", resolved.error, resolved.start);
			}
			continue;
		}
		if ("deferred" in resolved) {
			add_error(
				status,
				"for_cannot_defer_body_scope",
				`'#for' at struct/trait-body scope ('${display}') cannot defer — reflect over a concrete type, not a type parameter`,
				loop.iterable.start,
			);
			continue;
		}
		const type_argument = iterable_type_argument(loop.iterable);
		for (const field of reflected_items(resolved, type_argument, status)) {
			const bindings = loop_bindings(loop, field);
			for (const arm of loop.block.statements ?? []) {
				const cloned = clone_node(arm);
				for (const member of rewrite_statement(cloned, bindings, status)) {
					distribute_member(member, host, status);
					// A generated METHOD may reflect on the conformer it lands
					// on (`META.info(#self).name`) — bind `Self` to the host's
					// name now, before the walk checks the body.
					if (member.node_type === "func") {
						const self_substitution = new Map<string, string>([
							["#self", (host as unknown as { name: string }).name],
						]);
						const generated_body = (member as unknown as { statements?: BaseNode[] }).statements;
						substitute_pragma_iterables(generated_body ?? [], self_substitution);
						rewrite_meta_name_chains(generated_body ?? [], status, self_substitution);
					}
					fold_generated_member_pragmas([member], status);
					if (member.node_type === "struct" || member.node_type === "trait") {
						(member as unknown as { is_comptime_generated?: boolean }).is_comptime_generated = true;
					}
				}
			}
		}
	}
	host.member_pragmas = kept;
}

function unwrap_grouped(node: BaseNode | undefined): BaseNode {
	let current = node as BaseNode;
	while (current && current.node_type === "grouped") {
		current = (current as GroupedNode).value;
	}
	return current;
}

/**
 * Recognize `META.info(T).fields` / `META.info(E).cases` structurally and
 * resolve the struct/enum. Deferred when the head is an unbound type
 * parameter (R3); an error when it names nothing.
 */
function resolve_meta_iterable(node: BaseNode, status: CheckStatus): IterableResolution {
	const fields_access = unwrap_grouped(node);
	// `META.types_with("entity")` — every non-generic struct carrying the
	// attribute, in registration order (whole-program knowledge at check
	// time; the set re-computes on a specialization re-check).
	if (
		fields_access.node_type === "access" &&
		(fields_access as AccessNode).access.node_type === "access_func" &&
		((fields_access as AccessNode).access as AccessFunctionCallNode).name === "types_with" &&
		unwrap_grouped((fields_access as AccessNode).target).node_type === "value" &&
		(unwrap_grouped((fields_access as AccessNode).target) as ValueNode).value === "META"
	) {
		const args = ((fields_access as AccessNode).access as AccessFunctionCallNode).params ?? [];
		const arg = unwrap_grouped(args[0]);
		const text = arg?.node_type === "value" ? (arg as ValueNode).value : "";
		if (args.length !== 1 || !text.startsWith('"')) {
			return {
				error: 'META.types_with takes an attribute name string — META.types_with("entity")',
				start: fields_access.start,
			};
		}
		const attr_name = text.substring(1, text.length - 1);
		// `status.structs` carries each struct more than once (gather and
		// check both register it) — dedupe by name, first occurrence wins
		// (registration order).
		// A struct in a function body may carry a scope-unique emission name
		// (`f_Star`): it matches under the name it was written with, and only
		// where that name can be used.
		const seen = new Set<string>();
		const matches: string[] = [];
		for (const s of status.structs) {
			if (s.is_generic || s.is_simple_type || s.name.startsWith("_")) continue;
			if (!(s.attrs ?? []).some((a) => a.name === attr_name)) continue;
			const local = s as DeclaredTypeNode;
			if (!is_visible(local, status)) continue;
			const name = local.emission_scope ? (local.source_name ?? s.name) : s.name;
			if (seen.has(name)) continue;
			seen.add(name);
			matches.push(name);
		}
		return { type_names: matches };
	}
	const member =
		fields_access.node_type === "access" &&
		(fields_access as AccessNode).access.node_type === "access_field"
			? ((fields_access as AccessNode).access as AccessFieldNode).name
			: "";
	if (
		fields_access.node_type !== "access" ||
		(fields_access as AccessNode).access.node_type !== "access_field" ||
		!["fields", "cases"].includes(member)
	) {
		return {
			error:
				"#for iterates META.info(T).fields / META.info(E).cases — other iterables are not comptime values",
			start: node.start,
		};
	}
	const info_call = unwrap_grouped((fields_access as AccessNode).target);
	if (
		info_call.node_type !== "access" ||
		(info_call as AccessNode).target.node_type !== "value" ||
		((info_call as AccessNode).target as ValueNode).value !== "META" ||
		(info_call as AccessNode).access.node_type !== "access_func" ||
		((info_call as AccessNode).access as AccessFunctionCallNode).name !== "info"
	) {
		return {
			error: "#for iterates META.info(T).fields — other iterables are not comptime values",
			start: node.start,
		};
	}
	const args = ((info_call as AccessNode).access as AccessFunctionCallNode).params ?? [];
	const type_arg = unwrap_grouped(args[0]);
	if (
		args.length !== 1 ||
		type_arg.node_type !== "value" ||
		(type_arg as ValueNode).value.startsWith('"')
	) {
		return {
			error: "META.info takes a type name — META.info(T) where T is a struct type",
			start: info_call.start,
		};
	}
	const type_name = (type_arg as ValueNode).value;

	if (status.type_params.includes(type_name)) {
		// R3: inside a generic body the parameter is unbound — defer, the
		// specialization re-checks the cloned body and expands there.
		return { deferred: true };
	}
	if (member === "cases") {
		const enum_node = resolve_declared_enum(type_name, status) as EnumNode | undefined;
		if (!enum_node || enum_node.is_generic) {
			return {
				error: `META.info: unknown enum '${type_name}' — .cases reflects over enum types`,
				start: info_call.start,
			};
		}
		return { enum_node };
	}
	const declared = resolve_declared_struct(type_name, status);
	if (!declared) {
		return {
			error: `META.info: unknown type '${type_name}' — reflection is over struct types`,
			start: info_call.start,
		};
	}
	const struct = declared as StructNode;
	if (struct.type_params.length > 0 || struct.is_generic) {
		return {
			error: `META.info: '${type_name}' is generic — reflect over a concrete instantiation`,
			start: info_call.start,
		};
	}
	return { struct };
}

/**
 * Expand a `#for` node into per-field iteration blocks, or return null to
 * defer (R3). Each iteration deep-clones the arm (clone_node preserves
 * prototypes and checker stamps), rewrites the binding's comptime uses
 * into ordinary AST, stamps `spawn_of` (R7), and wraps the result in a
 * fresh block scope (R8). Returns [] on error (the pragma is consumed —
 * downstream never sees a node it doesn't know).
 *
 * `mono_context` (the specialized type's display name, `'Holder<Drawable>'`)
 * is set only by the monomorphization clone hook — clones are never
 * re-checked, so a resolve failure there is final, and the message names
 * the substitution site instead of pointing into the generic's source.
 */
export function expand_pragma_for(
	node: PragmaForNode,
	status: CheckStatus,
	mono_context?: string,
): BaseNode[] | null {
	const expand = (fields: ComptimeField[]): BaseNode[] =>
		fields.map((field) => {
			const bindings = loop_bindings(node, field);
			const rewritten: BaseNode[] = [];
			for (const stmt of node.block.statements ?? []) {
				rewritten.push(...rewrite_statement(clone_node(stmt), bindings, status));
			}
			for (const s of rewritten) {
				// R7: point diagnostics from generated code at the `#for`.
				s.spawn_of = node.start;
				// Stamped so the type's own check binds `#self` and types its
				// methods' `self` with the generated name.
				if (s.node_type === "struct" || s.node_type === "trait") {
					(s as unknown as { is_comptime_generated?: boolean }).is_comptime_generated = true;
				}
			}
			// Generated types carry member pragmas that the check()-start fold
			// never saw — fold them now (stage 3/6).
			fold_generated_member_pragmas(rewritten, status);
			return new NestedBlockNode(node.block.start, rewritten);
		});

	const iterable_node = unwrap_grouped(node.iterable);
	if (iterable_node.node_type === "array") {
		// Table iterables: `#for w of ["get", "post", "delete"]` — every
		// entry folds to a comptime string; the binding is a string VALUE
		// (`#w` in expressions, `#{w}` in name templates).
		const entries: string[] = [];
		for (const v of (iterable_node as import("../../nodes/ArrayValuesNode.ts").default).values) {
			const folded = evaluate_comptime(v);
			if (!folded || folded.kind !== "string") {
				add_error(
					status,
					"for_over_table",
					`#for over a table needs comptime string entries — #for w of ["a", "b"]`,
					iterable_node.start,
				);
				return [];
			}
			entries.push(folded.value);
		}
		return expand(
			entries.map((entry, index) => ({
				kind: "string",
				name: node.binding,
				type_name: "string",
				index,
				type_argument: "",
				string_value: entry,
			})),
		);
	}
	if (iterable_node.node_type === "range") {
		// Range iterables: `#for i of 0..16` — bounds fold comptime (literals
		// and comptime arithmetic), exclusive end, matching the runtime
		// range-for semantics. The binding is an int VALUE: `#i` in
		// expressions, `#{i}` in name templates.
		const range = iterable_node as import("../../nodes/RangeNode.ts").default;
		const start_v = evaluate_comptime(range.left_value);
		const end_v = evaluate_comptime(range.right_value);
		if (!start_v || start_v.kind !== "int" || !end_v || end_v.kind !== "int") {
			add_error(
				status,
				"for_over_range",
				`#for over a range needs comptime int bounds — #for i of 0..16`,
				range.start,
			);
			return [];
		}
		const values: ComptimeField[] = [];
		for (let i = start_v.value; i < end_v.value; i++) {
			values.push({
				kind: "int",
				name: node.binding,
				type_name: "int",
				index: i,
				type_argument: "",
				int_value: i,
			});
		}
		return expand(values);
	}
	const resolved = resolve_meta_iterable(node.iterable, status);
	if ("error" in resolved) {
		add_error(
			status,
			"for_specialization_failed",
			mono_context
				? `'#for' in the ${mono_context} specialization: ${resolved.error}`
				: resolved.error,
			resolved.start,
		);
		return [];
	}
	if ("deferred" in resolved) return null;
	return expand(reflected_items(resolved, iterable_type_argument(node.iterable), status));
}

/**
 * The binding values of a `META` iterable, one per iteration:
 *
 * - `META.types_with("entity")` — a TYPE per match: `.name` folds to its name
 *   and `META.info(#t)` reflects over it (the marker rewrites to the type-name
 *   word before the enclosing body is checked).
 * - `META.info(E).cases` — a CASE each, with its payload params.
 * - `META.info(T).fields` — a FIELD each, with its attributes and type.
 */
function reflected_items(
	resolved: { struct: StructNode } | { enum_node: EnumNode } | { type_names: string[] },
	type_argument: string,
	status: CheckStatus,
): ComptimeField[] {
	if ("type_names" in resolved) {
		return resolved.type_names.map((type_name, index) => ({
			kind: "type",
			name: type_name,
			type_name,
			index,
			type_argument: type_name,
		}));
	}
	if ("enum_node" in resolved) {
		return resolved.enum_node.cases.map((c, index) => ({
			kind: "case",
			name: c.name,
			type_name: "enum",
			index,
			type_argument,
			case_params: c.params.map((p) => ({ name: p.name, type: p.type })),
		}));
	}
	const typed_fields = resolved.struct.fields.filter((f) => f.type && f.type.name);
	return typed_fields.map((f, index) => {
		// A mono-NAMED field type (Buffer<T> re-routed to Buffer_Feature)
		// carries no type_args — the backend's spelling dispatch relies on
		// name-only monos, so the args are recovered HERE for reflection
		// (the struct's source_type_args), keeping the AST pristine.
		const raw_type = f.type as Type;
		let reflect_type: Type = raw_type;
		if (!raw_type.type_args?.length && raw_type.name) {
			const mono = structs_named(status.structs, raw_type.name).at(-1);
			const source_args = (mono as unknown as { source_type_args?: Type[] } | undefined)
				?.source_type_args;
			if (source_args?.length) {
				const synthesized = new Type(raw_type.name);
				synthesized.type_args = source_args.map((arg) => arg);
				synthesized.is_ref = raw_type.is_ref;
				synthesized.is_view = raw_type.is_view;
				synthesized.is_nullable = raw_type.is_nullable;
				reflect_type = synthesized;
			}
		}
		return {
			kind: "field",
			name: f.name,
			type_name: raw_type.name,
			index,
			type_argument,
			attrs: (f as unknown as { attrs?: AttributeMeta[] }).attrs,
			type_value: reflect_type,
			declared_type: raw_type,
			constraint: constraint_on_write(f.name, resolved.struct.fields),
			sibling_names: resolved.struct.fields.map((sibling) => sibling.name),
		};
	});
}

/** The type name a `#for`'s iterable reflects over, as written in source. */
function iterable_type_argument(iterable: BaseNode): string {
	const fields_access = unwrap_grouped(iterable);
	if (fields_access.node_type !== "access") return "";
	const info_call = unwrap_grouped((fields_access as AccessNode).target);
	if (info_call.node_type !== "access") return "";
	const args = ((info_call as AccessNode).access as AccessFunctionCallNode).params ?? [];
	const arg = unwrap_grouped(args[0]);
	return arg && arg.node_type === "value" ? (arg as ValueNode).value : "";
}

/**
 * Rename a pragma iterable's type-parameter references through a
 * monomorphization substitution map (`T` -> `Pt`), so a `#for` that
 * deferred inside a generic body resolves once the specialization binds
 * the parameter. Only ValueNodes inside pragma_for ITERABLES are touched —
 * a blanket rename would corrupt ordinary runtime values named `T`.
 */
export function substitute_pragma_iterables(
	statements: BaseNode[],
	substitution: Map<string, string>,
): void {
	const visit = (node: BaseNode): void => {
		if (node.node_type === "pragma_for") {
			const loop = node as PragmaForNode;
			const rename = (n: BaseNode): BaseNode => {
				if (n.node_type === "value") {
					const value = (n as ValueNode).value;
					if (substitution.has(value)) return new ValueNode(n.start, substitution.get(value)!);
					return n;
				}
				for (const key in n) {
					if (key === "parent" || key === "scope") continue;
					const child = (n as unknown as Record<string, unknown>)[key];
					if (Array.isArray(child)) {
						(n as unknown as Record<string, unknown>)[key] = child.map((c) =>
							is_ast_node(c) ? rename(c as BaseNode) : c,
						);
					} else if (is_ast_node(child)) {
						(n as unknown as Record<string, unknown>)[key] = rename(child as BaseNode);
					}
				}
				return n;
			};
			loop.iterable = rename(loop.iterable);
			// Descend into nested pragmas inside the arm too.
			for (const stmt of loop.block.statements ?? []) visit(stmt);
			return;
		}
		for (const key in node) {
			if (key === "parent" || key === "scope") continue;
			const child = (node as unknown as Record<string, unknown>)[key];
			if (Array.isArray(child)) {
				for (const c of child) if (is_ast_node(c)) visit(c as BaseNode);
			} else if (is_ast_node(child)) {
				visit(child as BaseNode);
			}
		}
	};
	for (const stmt of statements) visit(stmt);
}

const DECLARATION_NODE_TYPES = new Set(["func", "struct", "enum", "bitset", "trait", "extend"]);

/**
 * Whether a `#for`'s arm holds only declarations (functions, types,
 * `extend`s, or further such loops). A body-scope loop like that generates
 * declarations exactly as a file-scope one does — it has no runtime
 * statements and so no iteration locals to keep apart — so the body's
 * gather expands it early and flat (see check_block_node): the generated
 * functions and types are the body's own, and an `extend` it generates is
 * merged before the walk.
 */
export function generates_declarations_only(loop: PragmaForNode): boolean {
	const statements = loop.block.statements ?? [];
	return (
		statements.length > 0 &&
		statements.every(
			(stmt) =>
				DECLARATION_NODE_TYPES.has(stmt.node_type) ||
				(stmt.node_type === "pragma_for" && generates_declarations_only(stmt as PragmaForNode)),
		)
	);
}

/**
 * Expand every FILE-SCOPE `#for` in place, before the gather's extension
 * merge and the statement walk.
 *
 * File-scope arms generate declarations, so their expansion has to run
 * earlier than body loops: `extend struct #{t.name}` is merged into its
 * target by `apply_extensions`, which runs before the walk — a loop that
 * only expanded when the walk reached it would leave the target already
 * checked, and its generated methods would never be checked or emitted.
 *
 * Each expansion's flat statement list goes to `on_generated` so the caller
 * can register the generated declarations in expansion order (same
 * duplicate-name tracker as hand-written declarations). That ordering
 * matters: a later loop's `META.types_with("x")` must see an earlier loop's
 * generated types, exactly as it would if each loop expanded at its
 * statement position. Nested file-scope loops are expanded in order too.
 */
export function expand_file_scope_pragmas(
	block: { statements: BaseNode[] },
	status: CheckStatus,
	on_generated: (statements: BaseNode[]) => void,
	declarations_only = false,
): void {
	for (let i = 0; i < block.statements.length; i++) {
		const stmt = block.statements[i];
		if (stmt.node_type !== "pragma_for") continue;
		if (declarations_only && !generates_declarations_only(stmt as PragmaForNode)) continue;
		const iterations = expand_pragma_for(stmt as PragmaForNode, status);
		if (iterations === null) continue; // deferred: unreachable at file scope
		const flat: BaseNode[] = [];
		for (const iteration of iterations) {
			if (iteration.node_type === "block") {
				flat.push(...((iteration as NestedBlockNode).statements ?? []));
			} else {
				flat.push(iteration);
			}
		}
		block.statements.splice(i, 1, ...flat);
		on_generated(flat);
		i--; // a nested `#for` may now sit at this index
	}
}

/**
 * Expand every `#for` in a statement list in place — the mono-clone hook.
 * Used where a cloned body will NOT be re-checked (monomorphized struct
 * methods are stamped `checked = true`), mirroring how the substituted
 * `T_*` condition arms are folded there instead of re-checked. A loop that
 * still defers here NEVER will (the substitution did not rename its
 * iterable's head) — a compile error naming the substitution site
 * (`mono_context`), never a silent drop. Deferred loops whose parameter
 * still doesn't resolve produce a compile error.
 */
export function expand_pragma_fors_in_list(
	statements: BaseNode[],
	status: CheckStatus,
	mono_context?: string,
): void {
	for (let i = 0; i < statements.length; i++) {
		const stmt = statements[i];
		if (stmt.node_type !== "pragma_for") {
			// Descend: arms and bodies can carry their own loops.
			for (const key in stmt) {
				if (key === "parent" || key === "scope") continue;
				const child = (stmt as unknown as Record<string, unknown>)[key];
				if (Array.isArray(child) && child.every(is_ast_node) && key === "statements") {
					expand_pragma_fors_in_list(child as BaseNode[], status, mono_context);
				} else if (is_ast_node(child)) {
					expand_pragma_fors_in_list([child as BaseNode], status, mono_context);
				}
			}
			continue;
		}
		const iterations = expand_pragma_for(stmt as PragmaForNode, status, mono_context);
		if (iterations === null) {
			// This runs on a specialization's finished clone — a loop that
			// still defers here never will (the substitution did not rename
			// its iterable's head). That is a compile error, never a silent
			// drop.
			add_error(
				status,
				"for_specialization_cannot_defer",
				mono_context
					? `'#for' in the ${mono_context} specialization cannot defer — its iterable still names an unbound type parameter; reflect over a concrete type`
					: "'#for' cannot defer — reflect over a concrete type",
				stmt.start,
			);
			continue;
		}
		statements.splice(i, 1, ...iterations);
		i += iterations.length - 1;
	}
}

/**
 * Rewrite one arm statement into its comptime-substituted form. Returns a
 * LIST because a comptime `if` folds to zero-or-more statements (the
 * substitutions happen inside `rewrite`; the comptime-constant `if` fold
 * matches the monomorphizer's substituted-condition precedent).
 */
function rewrite_statement(
	stmt: BaseNode,
	bindings: ComptimeBinding[],
	status: CheckStatus,
): BaseNode[] {
	// A comptime-constant `if` folds to its live arm — but the condition is
	// substituted and evaluated FIRST, so a dead arm never surfaces comptime
	// errors (e.g. an `.attr` that only exists on the taken side). The
	// comptime analogue of the monomorphizer's substituted-condition fold,
	// with the dead-arm skip the runtime `if` path can't do.
	if (stmt.node_type === "if") {
		const if_else = stmt as IfElseNode;
		if_else.condition = rewrite(if_else.condition, false, bindings, status);
		const folded = evaluate_comptime(if_else.condition);
		if (folded && folded.kind === "bool") {
			const arm = folded.value
				? (if_else.if_branch ?? { statements: [] as BaseNode[] })
				: (if_else.else_branch ?? { statements: [] as BaseNode[] });
			const out: BaseNode[] = [];
			for (const inner of arm.statements ?? []) {
				out.push(...rewrite_statement(inner, bindings, status));
			}
			return out;
		}
	}
	const replaced = rewrite(stmt, true, bindings, status);
	if (replaced !== stmt) return [replaced];
	return [stmt];
}

/**
 * The comptime substitution walk. Mutates freshly-cloned nodes in place;
 * returns a replacement node when the whole node rewrites (a `field.*`
 * chain becomes a literal/access/assignment). Statement-position is
 * tracked so `field.set(obj, v)` is only accepted where an assignment is
 * legal. `bindings` is the ACTIVE binding stack — the loop being expanded
 * innermost, plus every enclosing loop's binding (stamped on a nested
 * `#for` by its outer rewrite) — and each lookup walks it innermost-first.
 */
function rewrite(
	node: BaseNode,
	statement_position: boolean,
	bindings: ComptimeBinding[],
	status: CheckStatus,
): BaseNode {
	// A `#`-spliced comptime NAME or TYPE resolves here, on ANY carrier —
	// declarations, methods, and types — so a member nested one level
	// deeper than the arm (a field of a `#for`-generated struct) resolves
	// too, not just top-level arm statements. The folded string replaces
	// the parser's empty-placeholder name/type before checking.
	const comptime_named = node as unknown as { comptime_name?: string };
	if (comptime_named.comptime_name !== undefined) {
		const name = resolve_comptime_name(comptime_named.comptime_name, bindings, status, node.start);
		(node as unknown as { name: string }).name = name ?? "";
		// The body's `self` parameters were typed at parse time, before the
		// spliced name existed (they carry an empty type). Retype them now, so
		// the methods check against the real receiver.
		for (const func of (node as unknown as { functions?: FunctionNode[] }).functions ?? []) {
			for (const param of func.params) {
				if (param.is_self_param && !param.type?.name) param.type = new Type(name ?? "");
			}
		}
	}
	const comptime_typed = node as unknown as { comptime_type_template?: string; type?: Type };
	if (comptime_typed.comptime_type_template !== undefined) {
		const type_name = resolve_comptime_name(
			comptime_typed.comptime_type_template,
			bindings,
			status,
			node.start,
		);
		comptime_typed.type = new Type(type_name ?? "");
	}
	splice_types(node, bindings, status);
	if (node.node_type === "enum") {
		// Payloads are plain records, which the generic descent passes over.
		for (const c of (node as EnumNode).cases) {
			for (const param of c.params) splice_types(param, bindings, status);
		}
	}
	// A nested `#for` — a member loop inside a generated type's body, or a
	// body loop inside this arm. Its ITERABLE may reference an enclosing
	// binding (`META.info(#t).fields`) — rewrite it — but its arm body
	// belongs to the loop's OWN expansion (at the generated type's check,
	// or when the walk reaches the spliced block): resolving the inner
	// templates here would fold them against THIS loop's binding (the
	// "`#f.name` must be a dotted path over the `#for` binding" failure).
	// Stamp the enclosing stack so the inner expansion folds outer
	// references too.
	if (node.node_type === "pragma_for") {
		const loop = node as PragmaForNode;
		loop.iterable = rewrite(loop.iterable, false, bindings, status);
		loop.outer_bindings = bindings.map((b) => ({ binding: b.binding, field: b.field }));
		return node;
	}
	// Comptime TYPE expressions rooted at a field binding — `field.type`,
	// `.name`, `.arg_count`, `.args[i]`, recursively (`.args[0].args[0]`).
	// Resolved before the generic descent, whose bare `.type` link would
	// error. Binding members (`.name` of the FIELD, `.get`, `.is_struct`)
	// are separate, below.
	const field_binding = bindings.findLast((b) => b.field.kind === "field");
	if (field_binding && (node.node_type === "index" || node.node_type === "access")) {
		const resolved = resolve_type_member(node, bindings);
		if (resolved) {
			if (resolved.kind === "error") {
				add_error(
					status,
					"comptime_resolve_failed",
					resolved.error,
					resolved.error_start ?? node.start,
				);
				return node;
			}
			if (resolved.kind === "string") return comptime_string(node.start, resolved.value ?? "");
			if (resolved.kind === "int") {
				const literal = new ValueNode(node.start, String(resolved.int ?? 0));
				literal.type = new Type("int", true);
				return literal;
			}
			if (resolved.kind === "type") {
				// `args[i]` (at any depth) denotes a TYPE — usable by name in
				// comparisons (`args[0] == "Feature"`); a bare `field.type`
				// has no value form at all.
				const base = unwrap_grouped(node);
				const is_base =
					base.node_type === "access" &&
					(base as AccessNode).access.node_type === "access_field" &&
					((base as AccessNode).access as AccessFieldNode).name === "type";
				if (!is_base) {
					return comptime_string(node.start, resolved.type?.name ?? "");
				}
				add_error(
					status,
					"invalid_for_type_member",
					`#for: '${field_binding.binding}.type' is only valid as .name, .arg_count or .args[i]`,
					node.start,
				);
				return node;
			}
			add_error(
				status,
				"for_type_args_needs_index",
				`#for: '${field_binding.binding}.type.args' must be indexed — args[0]`,
				node.start,
			);
			return node;
		}
	}
	if (node.node_type === "access") {
		const access = node as AccessNode;
		const target = unwrap_grouped(access.target);
		// `META.info(T).name` in expression position — the reflected type's
		// own name as a comptime string (R6). Only the SAME type the loop
		// reflects over resolves here; any other META use is a check error
		// downstream (META is not a runtime value).
		if (
			access.access.node_type === "access_field" &&
			((access.access as AccessFieldNode).name === "name" ||
				(access.access as AccessFieldNode).name === "field_count") &&
			target.node_type === "access" &&
			(target as AccessNode).access.node_type === "access_func" &&
			((target as AccessNode).access as AccessFunctionCallNode).name === "info" &&
			unwrap_grouped((target as AccessNode).target).node_type === "value" &&
			(unwrap_grouped((target as AccessNode).target) as ValueNode).value === "META"
		) {
			const args = ((target as AccessNode).access as AccessFunctionCallNode).params ?? [];
			const arg = unwrap_grouped(args[0]);
			const matched =
				args.length === 1 && arg.node_type === "value"
					? bindings.findLast((b) => (arg as ValueNode).value === b.field.type_argument)
					: undefined;
			if (matched) {
				if ((access.access as AccessFieldNode).name === "name") {
					return comptime_string(node.start, matched.field.type_name);
				}
				const count = structs_named(status.structs, matched.field.type_name)
					.at(-1)
					?.fields.filter((f) => f.type && f.type.name).length;
				const literal = new ValueNode(node.start, String(count ?? 0));
				literal.type = new Type("int", true);
				return literal;
			}
		}
		if (target.node_type === "value") {
			const matched = bindings.findLast((b) => (target as ValueNode).value === b.binding);
			if (matched) {
				if (matched.field.kind === "int" || matched.field.kind === "string") {
					add_error(
						status,
						"comptime_value_has_no_members",
						`'#${matched.binding}' is the comptime value — value bindings have no members`,
						access.access.start,
					);
					return node;
				}
				return rewrite_binding_access(node, access, statement_position, bindings, matched, status);
			}
		}
	}
	if (node.node_type === "value") {
		const value = (node as ValueNode).value;
		if (is_spliced_name(value)) {
			(node as ValueNode).value = resolve_comptime_name(value, bindings, status, node.start) ?? "";
			return node;
		}
		const marked = bindings.findLast((b) => value === "#" + b.binding);
		if (marked && marked.field.kind === "type") {
			// `META.info(#t)` / `#t` — the type binding folds to the plain
			// type-name word the rest of the comptime machinery expects.
			return new ValueNode(node.start, marked.field.type_name);
		}
		if (marked && (marked.field.kind === "int" || marked.field.kind === "string")) {
			// A comptime VALUE binding in expression position (`#i`) — folds
			// to its literal.
			if (marked.field.kind === "int") {
				const literal = new ValueNode(node.start, String(marked.field.int_value ?? 0));
				literal.type = new Type("int", true);
				return literal;
			}
			return comptime_string(node.start, marked.field.string_value ?? "");
		}
		const bare = bindings.findLast((b) => value === b.binding);
		if (bare) {
			if (bare.field.kind === "int" || bare.field.kind === "string" || bare.field.kind === "type") {
				add_error(
					status,
					"comptime_value_in_name",
					`'#${bare.binding}' is the comptime value — use '#${bare.binding}' in expressions and '#{${bare.binding}}' in names`,
					node.start,
				);
				return node;
			}
			add_error(
				status,
				"for_binding_used_bare",
				`#for binding '${bare.binding}' used without .name, .get or .set`,
				node.start,
			);
			return node;
		}
	}

	// Comptime string concatenation (R6): `"a" + "b"` (post-substitution —
	// `META.info(T).name` already rewrote to a literal) folds to one
	// literal. Runtime concat (any non-literal operand) is left alone.
	if (node.node_type === "op") {
		const op = node as OperationNode;
		op.left_value = rewrite(op.left_value, false, bindings, status);
		op.right_value = rewrite(op.right_value, false, bindings, status);
		if (op.op === "+") {
			const left = literal_string(op.left_value);
			const right = literal_string(op.right_value);
			if (left !== undefined && right !== undefined) {
				return comptime_string(node.start, left + right);
			}
		}
		return node;
	}

	// Comptime string interpolation (the evaluator's expression form):
	// `"decode_\{field.name}"` parses as the runtime
	// `_string_interpolate_N` call; when the rewritten pattern and parts
	// are all comptime literals the call folds to ONE literal — composing
	// with the `+` fold above (an interpolated string concatenates as a
	// literal) and with comptime `if` conditions (a folded condition kills
	// the dead arm). Format specs and runtime operands keep the runtime
	// call (evaluate_comptime refused it), and the generic descent below
	// has already-staged params to re-walk harmlessly.
	if (node.node_type === "func_call") {
		const call = node as FunctionCallNode;
		if (is_spliced_name(call.name)) {
			call.name = resolve_comptime_name(call.name, bindings, status, node.start) ?? "";
		}
		if (/^_string_interpolate_\d+$/.test(call.name)) {
			for (let i = 0; i < call.params.length; i++) {
				call.params[i] = rewrite(call.params[i], false, bindings, status);
			}
			const folded = evaluate_comptime(call);
			if (folded && folded.kind === "string") {
				return comptime_string(node.start, folded.value);
			}
		}
	}

	// Comptime-constant `if` folding happens at statement level
	// (rewrite_statement); here we only descend. Statement lists keep
	// statement position for their elements so `field.set` stays legal
	// inside nested bodies.
	for (const key in node) {
		if (key === "parent" || key === "scope") continue;
		const value = (node as unknown as Record<string, unknown>)[key];
		if (Array.isArray(value)) {
			if (value.every(is_ast_node)) {
				const is_statement_list = key === "statements";
				const out: BaseNode[] = [];
				for (const item of value as BaseNode[]) {
					if (is_statement_list) {
						out.push(...rewrite_statement(item, bindings, status));
					} else {
						out.push(rewrite(item, false, bindings, status));
					}
				}
				(node as unknown as Record<string, unknown>)[key] = out;
			}
		} else if (is_ast_node(value)) {
			(node as unknown as Record<string, unknown>)[key] = rewrite(value, false, bindings, status);
		}
	}
	return node;
}

/** A name holding an unresolved `#{...}` splice (a string literal may contain
 *  one as text). */
function is_spliced_name(name: string): boolean {
	return name.includes("#{") && !name.startsWith('"');
}

/** Resolve the `#{...}` splices in every type `node` itself carries: a
 *  declaration's or parameter's type, a return type, a cast's target, a call's
 *  or a trait's type arguments. The clone being rewritten owns its types. */
function splice_types(node: BaseNode, bindings: ComptimeBinding[], status: CheckStatus): void {
	const visit = (value: unknown): unknown => {
		if (value instanceof Type) return splice_type(value, bindings, status, node.start);
		return Array.isArray(value) ? value.map(visit) : value;
	};
	const slots = node as unknown as Record<string, unknown>;
	for (const key in slots) {
		if (key === "parent" || key === "scope") continue;
		const value = slots[key];
		if (value instanceof Type || (Array.isArray(value) && !value.some(is_ast_node))) {
			slots[key] = visit(value);
		}
	}
}

/**
 * One type with its splices resolved, at any depth (`List<#{f.type}>`,
 * `[int, #{t.name}]`). `#{field.type.name}` — any name splice — replaces the
 * NAME; `#{field.type}` on its own replaces the whole type, so `int?` and
 * `List<int>` fields keep their `?` and arguments.
 */
function splice_type(
	type: Type,
	bindings: ComptimeBinding[],
	status: CheckStatus,
	node_start: number,
): Type {
	const start = type.start ?? node_start;
	const nested = (t: Type): Type => splice_type(t, bindings, status, node_start);
	type.type_args = type.type_args?.map(nested);
	type.tuple_types = type.tuple_types?.map(nested);
	if (type.elem) type.elem = nested(type.elem);
	for (const c of type.enum_cases ?? []) c.types = c.types.map(nested);
	if (type.func_return_type) type.func_return_type = nested(type.func_return_type);
	type.func_params = type.func_params?.map(
		(p) => rewrite(p, false, bindings, status) as ParameterNode,
	);
	if (type.case_enum && is_spliced_name(type.case_enum)) {
		type.case_enum = resolve_comptime_name(type.case_enum, bindings, status, start) ?? "";
	}
	if (!is_spliced_name(type.name)) return type;

	const whole = /^#\{(\w+)\.type\}$/.exec(type.name);
	const declared = whole && bindings.findLast((b) => b.binding === whole[1])?.field.declared_type;
	if (!declared) {
		type.name = resolve_comptime_name(type.name, bindings, status, start) ?? "";
		return type;
	}
	if (type.type_args?.length || (type.is_array && declared.is_array)) {
		add_error(
			status,
			"invalid_comptime_path",
			`'${type.name}' is the field's whole type — it takes no type arguments, and an array field can't be nested in another array this way`,
			start,
		);
		type.name = "";
		return type;
	}
	const copy = clone_type(declared);
	copy.qualifier = declared.qualifier;
	copy.is_nullable_array = declared.is_nullable_array || type.is_nullable_array;
	copy.start = type.start;
	copy.is_return_type = type.is_return_type;
	if (type.is_nullable) copy.is_nullable = true;
	if (type.is_ref) copy.is_ref = true;
	if (type.is_pointer) copy.is_pointer = true;
	if (type.storage_kind) copy.storage_kind = type.storage_kind;
	if (type.length) copy.length = type.length;
	return copy;
}

/** Classify a type name for the comptime predicates: a plain struct (not a
 *  builtin, not generic/container), and a container (generic spelling or a
 *  monomorphized System container). */
function classify_type_name(
	name: string,
	status: CheckStatus,
): { is_struct: boolean; is_container: boolean; generic_name: string } {
	const declared = resolve_declared_struct(name, status) as StructNode | undefined;
	const is_builtin = !!get_built_in_type(name);
	const generic_spelling = !!declared && declared.type_params.length > 0;
	// A MONO is a container when its CANONICAL generic is a System library
	// struct (`StableList_float` -> StableList, `Buffer_uint64` -> Buffer).
	// The old suffix-only test (`source_type_args` present) classified any
	// instantiation as a container — including a USER generic's mono, so
	// `Holder<StableList<Leaf>>` (name `Holder_StableList_Leaf`) dispatched
	// into the reflection-driven list encoder instead of the struct walker.
	const source_type_args = (declared as unknown as { source_type_args?: Type[] }).source_type_args;
	let mono_container = false;
	let generic_name = "";
	if (declared && source_type_args?.length) {
		const suffix = source_type_args.map((arg) => mono_type_name(arg)).join("_");
		if (declared.name.endsWith(suffix)) {
			const canonical_name = declared.name.slice(0, declared.name.length - suffix.length - 1);
			const canonical = structs_named(status.structs, canonical_name).find(
				(s) => s.type_params.length > 0,
			);
			mono_container = !!canonical?.is_library;
			if (canonical) generic_name = canonical_name;
		} else {
			// The name doesn't decompose into `<canonical>_<args>` (not
			// expected); keep the conservative container reading.
			mono_container = true;
		}
	}
	return {
		// (Nor is an element of a named type one, nor an array: its struct is only how it is stored.)
		is_struct:
			!!declared &&
			!is_builtin &&
			!generic_spelling &&
			!mono_container &&
			!WRAPPED.get(declared.name)?.named_type &&
			!WRAPPED.get(declared.name)?.is_array,
		is_container: generic_spelling || mono_container,
		generic_name,
	};
}

/**
 * Whether a type name is a hashable scalar — an int type, `bool` or `char`:
 * the types whose value casts to `uint` for hashing. This is the hardcoded
 * derive's `is_hashable_scalar` rule lifted into comptime, exposed as
 * `field.is_scalar` / `META.is_scalar(T)` so library code (the `Hashable`
 * default body) can make the cast-vs-`.hash()` dispatch the old checker
 * synthesis made.
 */
function is_scalar_type_name(name: string): boolean {
	return is_int_type(name) || name === "bool" || name === "char";
}

/**
 * Resolve a comptime TYPE expression rooted at an active FIELD binding:
 *
 *   field.type                -> { type }
 *   field.type.name           -> { string }   (the type's name)
 *   field.type.arg_count      -> { int }      (number of type arguments)
 *   field.type.args           -> { list }     (indexable only)
 *   field.type.args[i]        -> { type }     (the i-th argument)
 *   ...recursively: field.type.args[0].args[0], .name, .arg_count
 *
 * The base is whichever ACTIVE binding the path roots at (innermost first —
 * a nested loop's binding shadows an enclosing one). Returns undefined for
 * expressions not rooted at a binding (ordinary user expressions fall
 * through untouched). Structural problems come back as `error` (with the
 * offending start) for the caller to report.
 */
function resolve_type_member(
	node: BaseNode,
	bindings: ComptimeBinding[],
):
	| { kind: "type"; type?: Type }
	| { kind: "list"; items: Type[]; name?: string }
	| { kind: "string"; value: string }
	| { kind: "int"; int: number }
	| { kind: "error"; error: string; error_start?: number }
	| undefined {
	const n = unwrap_grouped(node);
	if (!n) return undefined;
	if (n.node_type === "index") {
		const index = n as IndexNode;
		const target = resolve_type_member(index.target, bindings);
		if (!target) return undefined;
		if (target.kind === "error") return target;
		if (target.kind !== "list") {
			return { kind: "error", error: "only '.args' can be indexed", error_start: n.start };
		}
		const folded = evaluate_comptime(index.index);
		if (!folded || folded.kind !== "int") {
			const owner = bindings.findLast((b) => b.field.kind === "field");
			return {
				kind: "error",
				error: `#for: '${owner?.binding ?? "field"}.type.args[...]' needs a comptime int index`,
				error_start: index.index?.start ?? n.start,
			};
		}
		const items = target.items ?? [];
		const at = folded.value;
		if (at < 0 || at >= items.length) {
			const owner = bindings.findLast((b) => b.field.kind === "field");
			return {
				kind: "error",
				error: `#for: '${owner?.binding ?? "field"}.type.args[${at}]' out of range — type '${
					target.name ?? "?"
				}' has ${items.length} argument(s)`,
				error_start: n.start,
			};
		}
		return { kind: "type", type: items[at] };
	}
	if (n.node_type !== "access") return undefined;
	const access = n as AccessNode;
	if (access.access.node_type !== "access_field") return undefined;
	const member = (access.access as AccessFieldNode).name;
	const target = unwrap_grouped(access.target);
	if (target.node_type === "value") {
		const matched = bindings.findLast((b) => (target as ValueNode).value === b.binding);
		if (matched) {
			// The base: `<binding>.type` (a field-kind binding only — value
			// bindings have no `.type` expression).
			if (member !== "type") return undefined;
			if (matched.field.kind !== "field") return undefined;
			return { kind: "type", type: matched.field.type_value };
		}
	}
	const inner = resolve_type_member(access.target, bindings);
	if (!inner) return undefined;
	if (inner.kind === "error") return inner;
	if (inner.kind !== "type") return undefined;
	const t = inner.type as Type | undefined;
	if (member === "name") return { kind: "string", value: t?.name ?? "" };
	if (member === "arg_count") return { kind: "int", int: (t?.type_args ?? []).length };
	if (member === "args") return { kind: "list", items: t?.type_args ?? [], name: t?.name };
	return undefined;
}

function rewrite_binding_access(
	node: BaseNode,
	access: AccessNode,
	statement_position: boolean,
	bindings: ComptimeBinding[],
	matched: ComptimeBinding,
	status: CheckStatus,
): BaseNode {
	const binding = matched.binding;
	const field = matched.field;
	if (field.kind === "case" && access.access.node_type === "access_field") {
		// Case bindings expose their NAME — everything else is an error
		// pointing at the spelling that works.
		const wanted = (access.access as AccessFieldNode).name;
		if (wanted === "name") {
			return comptime_string(node.start, field.name);
		}
		if (wanted === "param_count") {
			// A comptime int: the case's payload arity (the deep payload
			// splices index `#{c.params[i]}` within it).
			const literal = new ValueNode(node.start, String(field.case_params?.length ?? 0));
			literal.type = new Type("int", true);
			return literal;
		}
		add_error(
			status,
			"unknown_case_binding_member",
			`case bindings expose .name, .param_count and .params[i] — '#${binding}.${wanted}' is not a case member`,
			access.access.start,
		);
		return node;
	}
	if (field.kind === "type" && access.access.node_type === "access_field") {
		// Type bindings expose their NAME; reflection goes through
		// `META.info(#t)`.
		const wanted = (access.access as AccessFieldNode).name;
		if (wanted === "name") {
			return comptime_string(node.start, field.type_name);
		}
		add_error(
			status,
			"unknown_type_binding_member",
			`type bindings expose .name — reflect with META.info(#${binding}) instead of '#${binding}.${wanted}'`,
			access.access.start,
		);
		return node;
	}
	if (field.kind === "int" || field.kind === "string") {
		add_error(
			status,
			"comptime_value_has_no_members",
			`'#${binding}' is the comptime value — value bindings have no members`,
			access.access.start,
		);
		return node;
	}
	if (access.access.node_type === "access_func") {
		const call = access.access as AccessFunctionCallNode;
		const args = call.params ?? [];
		if (call.name === "has_attr" && args.length === 1) {
			// field.has_attr("Name") -> a comptime bool literal — folds in a
			// comptime `if`, gating the corresponding .attr use.
			const name = attr_arg_name(args[0], status, binding, call.name);
			if (name === undefined) return node;
			const present = (field.attrs ?? []).some((a) => a.name === name);
			const literal = new ValueNode(node.start, present ? "true" : "false");
			literal.type = new Type("bool", true);
			return literal;
		}
		if (call.name === "attr" && args.length === 1) {
			// field.attr("Name") -> the attribute's first value as a
			// comptime string (string content; int/bool literal text).
			const name = attr_arg_name(args[0], status, binding, call.name);
			if (name === undefined) return node;
			const meta = (field.attrs ?? []).find((a) => a.name === name);
			if (!meta || meta.values.length === 0) {
				add_error(
					status,
					"for_field_no_attribute",
					`#for: field has no '@${name}' attribute — guard with ${binding}.has_attr("${name}")`,
					node.start,
				);
				return node;
			}
			return comptime_string(node.start, meta.values[0].text);
		}
		if (call.name === "get" && args.length === 1) {
			// field.get(obj) -> obj.<field> — an ordinary field access. The
			// argument is re-walked: it may itself use the binding
			// (`field.get(field.get(inner))`) or fold comptime strings.
			const arg = rewrite(clone_node(unwrap_grouped(args[0])), false, bindings, status);
			return new AccessNode(node.start, arg, new AccessFieldNode(access.access.start, field.name));
		}
		if (call.name === "copy" && args.length === 1) {
			// field.copy(obj) -> obj.<field>, or a deep copy of one that owns something.
			const arg = rewrite(clone_node(unwrap_grouped(args[0])), false, bindings, status);
			const read = new AccessNode(
				node.start,
				arg,
				new AccessFieldNode(access.access.start, field.name),
			);
			const type = resolve_declared_struct(field.type_name, status) as StructNode | undefined;
			if (!type?.is_owning && !type?.functions.some((f) => f.name === "copy")) return read;
			return new AccessNode(node.start, read, new AccessFunctionCallNode(node.start, "copy"));
		}
		if (call.name === "accepts" && args.length === 2) {
			// field.accepts(obj, v) -> the field's constraint, about `v`: whether
			// `field.set(obj, v)` would keep it. `v` may be named more than once.
			const [target, value] = args.map((arg) =>
				rewrite(clone_node(unwrap_grouped(arg)), false, bindings, status),
			);
			if (target.node_type !== "value" || value.node_type !== "value") {
				add_error(
					status,
					"unknown_for_binding_member",
					`#for: '${binding}.accepts(obj, value)' takes two variables — store the value in one first`,
					node.start,
				);
				return node;
			}
			if (!field.constraint) {
				const literal = new ValueNode(node.start, "true");
				literal.type = new Type("bool", true);
				return literal;
			}
			const names = new Map<string, BaseNode>();
			for (const name of field.sibling_names ?? []) {
				const sibling = new AccessFieldNode(node.start, name);
				names.set(name, new AccessNode(node.start, clone_node(target), sibling));
			}
			names.set(field.name, value);
			const about = substitute_constraint(clone_node(field.constraint), "out", names);
			return new GroupedNode(node.start, clone_node(about));
		}
		if (call.name === "set" && args.length === 2) {
			if (!statement_position) {
				add_error(
					status,
					"for_set_not_statement",
					`#for: '${binding}.set(obj, value)' must be a statement — assign through .set at statement level`,
					node.start,
				);
				return node;
			}
			// field.set(obj, v) -> obj.<field> = v — an ordinary assignment,
			// so no lvalue plumbing is needed (R5). The value expression is
			// re-walked: a binding use inside it (`field.set(c, field.get(d))`
			// or a comptime concat) must rewrite too, not just the statement's
			// top level.
			const target = clone_node(unwrap_grouped(args[0]));
			const value = rewrite(clone_node(unwrap_grouped(args[1])), false, bindings, status);
			// (A call keeps `mv` as an argument position, an assignment on its value.)
			if (call.move_param_indices?.includes(1)) value.is_moved = true;
			return new AssignmentNode(
				node.start,
				new AccessNode(node.start, target, new AccessFieldNode(access.access.start, field.name)),
				value,
			);
		}
		add_error(
			status,
			"unknown_for_binding_member",
			`#for binding '${binding}' supports .name, .get(obj), .copy(obj), .set(obj, value) and .accepts(obj, value) — not '.${call.name}'`,
			access.access.start,
		);
		return node;
	}
	const field_name = (access.access as AccessFieldNode).name;
	if (field_name === "name") {
		return comptime_string(node.start, field.name);
	}
	if (field_name === "is_struct") {
		// comptime bool: the field's type is a NON-builtin, non-generic
		// struct — a value the reflective decoder recurses into. Built-ins
		// (string/int/…) and container instantiations (StableList<float>,
		// StableList_Feature — source_type_args marks the mono) are false,
		// so scalar and struct branches never double-fire.
		// An array of structs is named by its element, but isn't one.
		const is_struct =
			!field.declared_type?.is_array && classify_type_name(field.type_name, status).is_struct;
		const literal = new ValueNode(node.start, is_struct ? "true" : "false");
		literal.type = new Type("bool", true);
		return literal;
	}
	if (field_name === "is_scalar") {
		// comptime bool: the field's type is an int/bool/char — a value the
		// hash combine casts to uint (the lifted is_hashable_scalar rule).
		const literal = new ValueNode(
			node.start,
			is_scalar_type_name(field.type_name) ? "true" : "false",
		);
		literal.type = new Type("bool", true);
		return literal;
	}
	if (field_name === "is_nullable") {
		// comptime bool: the field's type is nullable (`int? n`, `string? s`)
		// — the `Hashable` default hashes the null case apart from any value.
		const literal = new ValueNode(node.start, field.type_value?.is_nullable ? "true" : "false");
		literal.type = new Type("bool", true);
		return literal;
	}
	// comptime bool: the field is an `Array<T>` (not a fixed `T[N]`). Its
	// `.type.name` is the element's name, so a dispatch on names has to ask
	// this first.
	if (field_name === "is_array") {
		const type = field.declared_type;
		return comptime_bool(node.start, !!type?.is_array && !is_fixed_array(type));
	}
	// comptime int: how many arrays deep the field is (2 for `Array<Array<T>>`).
	if (field_name === "array_depth") {
		let depth = 0;
		for (let type = field.declared_type; type?.is_array; type = type.elem) {
			if (is_fixed_array(type)) break;
			depth += 1;
		}
		const literal = new ValueNode(node.start, String(depth));
		literal.type = new Type("int", true);
		return literal;
	}
	// comptime bool: the field has a constraint, so what changes it in place has
	// to be checked (`field.accepts`) before it is stored.
	if (field_name === "is_constrained") return comptime_bool(node.start, !!field.constraint);
	if (field_name === "type") {
		add_error(
			status,
			"invalid_for_type_member",
			`#for: '${binding}.type' is only valid as '${binding}.type.name', '${binding}.type.arg_count' or '${binding}.type.args[i]'`,
			access.access.start,
		);
		return node;
	}
	add_error(
		status,
		"unknown_for_binding_member",
		`#for binding '${binding}' supports .name, .type.name, .type.arg_count, .type.args[i], .is_struct, .is_scalar, .is_array, .array_depth, .is_nullable, .is_constrained, .get(obj), .copy(obj), .set(obj, value) and .accepts(obj, value) — not '.${field_name}'`,
		access.access.start,
	);
	return node;
}

function comptime_bool(start: number, value: boolean): ValueNode {
	return new ValueNode(start, value ? "true" : "false", new Type("bool", true));
}

/** A comptime string literal node: a checked-shape static string value. */
function comptime_string(start: number, text: string): ValueNode {
	const value = new ValueNode(start, `"${text}"`);
	value.type = new Type("string", true);
	return value;
}

/** The (string-literal) argument of an attr/has_attr call, or an error. */
function attr_arg_name(
	arg: BaseNode | undefined,
	status: CheckStatus,
	binding: string,
	method: string,
): string | undefined {
	const value = unwrap_grouped(arg);
	if (!value || value.node_type !== "value") {
		add_error(
			status,
			"for_attr_needs_name",
			`#for: '${binding}.${method}' takes an attribute name string`,
			arg?.start ?? 0,
		);
		return undefined;
	}
	const text = (value as ValueNode).value;
	if (text.length < 2 || !text.startsWith('"')) {
		add_error(
			status,
			"for_attr_needs_name",
			`#for: '${binding}.${method}' takes an attribute name string`,
			value.start,
		);
		return undefined;
	}
	return text.substring(1, text.length - 1);
}

function literal_string(node: BaseNode): string | undefined {
	const value = unwrap_grouped(node);
	if (value.node_type !== "value") return undefined;
	const text = (value as ValueNode).value;
	if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
		return text.substring(1, text.length - 1);
	}
	return undefined;
}

/**
 * Rewrite generic-construction calls (`T()`) through a specialization
 * substitution map — the second half of the feature (the declaration pass
 * leaves `T()` deferred: an unresolved call inside a generic body is
 * silently skipped while `status.type_params` is non-empty).
 *
 * A struct target becomes an ordinary constructor call (`T()` -> `Item()`);
 * a scalar target becomes its zero literal (`int` -> `0`, `float` -> `0.0`,
 * `bool` -> `false`, `string` -> `""`) — a call has no scalar form. Names
 * not in the map are untouched, so ordinary calls and enum shorthands pass
 * through. Unchecked bodies (a `#for` arm that deferred as a whole) are
 * covered too: any call whose name is a substituted type parameter can only
 * be the generic construct — types are not callable otherwise.
 *
 * With a `status`, a struct target whose constructor REQUIRES arguments
 * (fields without defaults) gets reflection-driven default construction
 * (COMPTIME.md stage 4 residual): the call synthesizes a zero value
 * per required parameter, recursively — a scalar parameter becomes its
 * zero literal, a nullable one `null`, a struct parameter a nested
 * constructor call built the same way (`Pair(0, 0)`, `Outer(Inner(0))`).
 * A shape the walk can't synthesize (variadic init, an enum/func/array
 * parameter, a cycle) leaves the call untouched, so the constructor's own
 * "Parameters missing" error surfaces — loud, never silently wrong.
 */
export function substitute_generic_constructs(
	statements: BaseNode[],
	substitution: Map<string, string>,
	status?: CheckStatus,
): void {
	const scalar_zero: Record<string, string> = {
		int: "0",
		int8: "0",
		int16: "0",
		int32: "0",
		int64: "0",
		uint: "0",
		uint8: "0",
		uint16: "0",
		uint32: "0",
		uint64: "0",
		float: "0.0",
		float32: "0.0",
		float64: "0.0",
		bool: "false",
		string: '""',
	};
	const zero_literal = (target: string, start: number): ValueNode | undefined => {
		const text = scalar_zero[target];
		if (text === undefined) return undefined;
		const literal = new ValueNode(start, text);
		literal.type = new Type(target, true);
		return literal;
	};

	// The zero-value EXPRESSION for a required constructor parameter's type.
	// `seen` is the per-path cycle guard: a value struct cannot contain
	// itself (infinite size), but a synthesized recursion must never walk
	// in circles — an impossible shape just fails the synthesis.
	const zero_expr_for_type = (
		t: Type | undefined,
		start: number,
		seen: Set<string>,
	): BaseNode | undefined => {
		if (!t?.name) return undefined;
		const scalar = scalar_zero[t.name];
		if (scalar !== undefined) {
			const literal = new ValueNode(start, scalar);
			literal.type = new Type(t.name, true);
			return literal;
		}
		if (t.is_nullable) {
			const literal = new ValueNode(start, "null");
			literal.type = new Type("null", true);
			return literal;
		}
		if (seen.has(t.name)) return undefined;
		const struct = structs_named(status!.structs, t.name).at(-1);
		if (!struct || struct.is_generic) return undefined;
		const init = struct.functions.find((f) => f.name === "#init");
		if (!init || init.params.some((p) => p.is_variadic)) return undefined;
		const required = init.params.filter(
			(p) => !p.is_self_param && !p.default_value && !p.is_variadic,
		);
		const call = new FunctionCallNode(start, t.name);
		if (required.length > 0) {
			const inner_seen = new Set(seen);
			inner_seen.add(t.name);
			for (const param of required) {
				const expr = zero_expr_for_type(param.type, start, inner_seen);
				if (!expr) return undefined;
				call.params.push(expr);
			}
		}
		return call;
	};

	// Zero-value ARGUMENTS for a `T()` whose target's constructor requires
	// them (`given` = arguments the call already carries). Returns [] when
	// nothing is missing, undefined when the shape is out of scope.
	const zero_args_for = (target: string, start: number, given: number): BaseNode[] | undefined => {
		if (!status) return undefined;
		const struct = structs_named(status.structs, target).at(-1);
		if (!struct || struct.is_generic) return undefined;
		const init = struct.functions.find((f) => f.name === "#init");
		if (!init || init.params.some((p) => p.is_variadic)) return undefined;
		const required = init.params.filter(
			(p) => !p.is_self_param && !p.default_value && !p.is_variadic,
		);
		if (given >= required.length) return [];
		const args: BaseNode[] = [];
		for (let i = given; i < required.length; i++) {
			const expr = zero_expr_for_type(required[i].type, start, new Set([target]));
			if (!expr) return undefined;
			args.push(expr);
		}
		return args;
	};

	const visit = (node: BaseNode): BaseNode => {
		// Recurse first so nested lists (arms, bodies) are processed.
		for (const key in node) {
			if (key === "parent" || key === "scope") continue;
			const value = (node as unknown as Record<string, unknown>)[key];
			if (Array.isArray(value)) {
				if (value.every(is_ast_node)) {
					(node as unknown as Record<string, unknown>)[key] = (value as BaseNode[]).map((c) =>
						visit(c),
					);
				}
			} else if (is_ast_node(value)) {
				(node as unknown as Record<string, unknown>)[key] = visit(value as BaseNode);
			}
		}
		if (node.node_type !== "func_call") return node;
		const call = node as FunctionCallNode;
		if (call.is_enum_shorthand) return node;
		const target = substitution.get(call.name);
		if (target === undefined) return node;
		const zero = zero_literal(target, node.start);
		if (zero) return zero;
		call.name = target;
		// The bound struct's constructor needs arguments the call doesn't
		// carry — synthesize the zero-value tail (default construction).
		const zero_args = zero_args_for(target, node.start, call.params.length);
		if (zero_args?.length) call.params.push(...zero_args);
		return node;
	};

	const fold_statement = (stmt: BaseNode): BaseNode[] => {
		const replaced = visit(stmt);
		return replaced === stmt ? [stmt] : [replaced];
	};

	for (let i = 0; i < statements.length; i++) {
		const stmt = statements[i];
		// Statement lists inside statements are handled by visit's array case;
		// a constructor statement (`T()` alone) may be replaced entirely.
		if (stmt.node_type === "func_call") {
			const replacement = fold_statement(stmt);
			if (replacement[0] !== stmt) statements.splice(i, 1, ...replacement);
			else visit(stmt);
			continue;
		}
		visit(stmt);
	}
}

/**
 * Map every source offset inside a `spawn_of`-stamped subtree to the
 * `#for` that generated it (two-location diagnostics, R7 follow-up): an
 * error raised anywhere in generated code decorates with a
 * "spawned by `#for` at <position>" note instead of leaving the reader to
 * recognize the arm by eye. Only a loop's top-level generated statements
 * carry `spawn_of`, so the walk covers each stamped statement's whole
 * subtree; inner nodes inherit their statement's loop.
 */
export function collect_spawned_starts(root: BaseNode): Map<number, number> {
	const map = new Map<number, number>();
	const walk = (node: BaseNode, loop_start: number | undefined): void => {
		const own = (node as { spawn_of?: number }).spawn_of;
		const active = own ?? loop_start;
		if (active !== undefined) map.set(node.start, active);
		for (const key in node) {
			if (key === "parent" || key === "scope") continue;
			const value = (node as unknown as Record<string, unknown>)[key];
			if (Array.isArray(value)) {
				for (const item of value) if (is_ast_node(item)) walk(item as BaseNode, active);
			} else if (is_ast_node(value)) {
				walk(value as BaseNode, active);
			}
		}
	};
	walk(root, undefined);
	return map;
}

/** A comptime int literal node: a checked-shape static int value. */
function comptime_int(start: number, value: number): ValueNode {
	const literal = new ValueNode(start, String(value));
	literal.type = new Type("int", true);
	return literal;
}

/** The ABI a layout query answers for: the C target's one divergence from
 *  the native model (fixed stack-array fields are inline C arrays) keys off
 *  status.arch (defaulting "c", matching the #if fold consts and the default
 *  build target); every other target gets the aarch64 model. */
function layout_target(status: CheckStatus): LayoutTarget {
	return (status.arch ?? "c") === "c" ? "c" : "aarch64";
}

/**
 * Fold `META.size_of(T)` / `META.align_of(T)` / `META.offset_of(T, "field")`
 * into a comptime int literal — layout introspection over the shared layout
 * model (build_common/layout.ts, the same walk the aarch64 backend lays out
 * with and the C typedef emission mirrors).
 *
 * The type argument is a bare type-name word (`META.size_of(Point)`) or a
 * quoted string — the latter is what a folded comptime string arrives as
 * (`META.offset_of(Pair, field.name)` inside a `#for` arm, where `field.name`
 * rewrote to a literal when the arm expanded). An argument that is not a
 * literal yet is left for the pass that sees it folded. An unbound type
 * parameter is skipped (the specialization's pass re-folds with the bound
 * name — the predicate posture); a name that resolves to nothing is skipped
 * too; a GENERIC spelling is a compile error (no concrete layout — the
 * META.info posture).
 */
function rewrite_meta_layout(
	node: BaseNode,
	predicate: "size_of" | "align_of" | "offset_of",
	args: BaseNode[],
	status: CheckStatus,
	substitution?: Map<string, string>,
): BaseNode {
	const tables: LayoutTables = {
		structs: status.structs,
		enums: status.enums,
		traits: status.traits,
		bitsets: status.bitsets,
	};
	const expected_args = predicate === "offset_of" ? 2 : 1;
	if (args.length !== expected_args) {
		add_error(
			status,
			"meta_offset_of_takes_type",
			predicate === "offset_of"
				? `META.offset_of takes a type and a field name — META.offset_of(T, "field")`
				: `META.${predicate} takes a type name — META.${predicate}(T)`,
			node.start,
		);
		return node;
	}
	const type_arg = unwrap_grouped(args[0]);
	if (type_arg.node_type !== "value") return node;
	let type_name = (type_arg as ValueNode).value;
	if (type_name.length >= 2 && type_name.startsWith('"') && type_name.endsWith('"')) {
		type_name = type_name.substring(1, type_name.length - 1);
	}
	if (!type_name) {
		add_error(
			status,
			"meta_takes_type",
			`META.${predicate} takes a type name — META.${predicate}(T)`,
			node.start,
		);
		return node;
	}
	if (substitution?.has(type_name)) type_name = substitution.get(type_name)!;
	// An unbound type parameter has no binding yet — defer; the
	// specialization's re-check reaches the cloned body with it bound.
	if (status.type_params.includes(type_name)) return node;
	const declared = resolve_declared_type(type_name, status);
	if (declared) {
		const shape = declared as unknown as { is_generic?: boolean; type_params?: unknown[] };
		if (shape.is_generic || (shape.type_params?.length ?? 0) > 0) {
			add_error(
				status,
				"meta_generic_reflect",
				`META.${predicate}: '${type_name}' is generic — reflect over a concrete instantiation`,
				node.start,
			);
			return node;
		}
	} else if (!get_built_in_type(type_name)) {
		// A name that resolves to nothing is skipped, like the comptime
		// predicates: a deferred generic body scanned from the outside names
		// no type yet, and the downstream check reports the unknown use.
		return node;
	}
	if (predicate === "offset_of") {
		const field_arg = unwrap_grouped(args[1]);
		if (field_arg.node_type !== "value") return node;
		const text = (field_arg as ValueNode).value;
		const field_name =
			text.length >= 2 && text.startsWith('"') && text.endsWith('"')
				? text.substring(1, text.length - 1)
				: "";
		if (!field_name) {
			add_error(
				status,
				"meta_offset_of_takes_field",
				`META.offset_of takes a field name string — META.offset_of(T, "field")`,
				node.start,
			);
			return node;
		}
		const offset = layout_field_offset_of_name(
			type_name,
			field_name,
			tables,
			layout_target(status),
		);
		if (offset === undefined) {
			add_error(
				status,
				"meta_offset_of_type",
				`META.offset_of: type '${type_name}' has no field '${field_name}'`,
				node.start,
			);
			return node;
		}
		return comptime_int(node.start, offset);
	}
	const value =
		predicate === "size_of"
			? layout_size_of_name(type_name, tables, layout_target(status))
			: layout_align_of_name(type_name, tables);
	if (value === undefined) return node;
	return comptime_int(node.start, value);
}

/**
 * Rewrite `META.info(T).name` chains — in ANY statement position, not just
 * `#for` arms — into the reflected type's name as a comptime string
 * literal (R6). Runs per block before the statement walk, so re-checked
 * specialization clones resolve too. `T` still in `status.type_params`
 * (declaration-time generic bodies) is skipped — the specialization's own
 * pass handles it. `substitution` renames type parameters first (the
 * mono-method clones that are stamped checked without a re-check).
 * Mutates in place; idempotent.
 */
export function rewrite_meta_name_chains(
	statements: BaseNode[],
	status: CheckStatus,
	substitution?: Map<string, string>,
): void {
	const visit = (node: BaseNode): BaseNode => {
		const n = unwrap_grouped(node);
		// META.name(T) / META.is_struct(T) / META.is_container(T) — comptime
		// predicates over a TYPE (the element decoder dispatches on these).
		if (
			n.node_type === "access" &&
			(n as AccessNode).access.node_type === "access_func" &&
			unwrap_grouped((n as AccessNode).target).node_type === "value" &&
			(unwrap_grouped((n as AccessNode).target) as ValueNode).value === "META"
		) {
			const predicate = (n as AccessNode).access as AccessFunctionCallNode;
			const args = predicate.params ?? [];
			// Layout introspection (COMPTIME.md stage 7): META.size_of(T) /
			// META.align_of(T) / META.offset_of(T, "field") fold to comptime
			// int literals from the SAME layout walk the backends lay out
			// with (build_common/layout.ts). Runs before the single-arg
			// predicate gate below — offset_of takes two arguments.
			if (
				predicate.name === "size_of" ||
				predicate.name === "align_of" ||
				predicate.name === "offset_of"
			) {
				return rewrite_meta_layout(n, predicate.name, args, status, substitution);
			}
			const arg = unwrap_grouped(args[0]);
			if (
				args.length === 1 &&
				arg.node_type === "value" &&
				(predicate.name === "name" ||
					predicate.name === "generic_name" ||
					predicate.name === "is_array" ||
					predicate.name === "is_struct" ||
					predicate.name === "is_container" ||
					predicate.name === "is_named_type" ||
					predicate.name === "is_scalar")
			) {
				let type_name = (arg as ValueNode).value;
				if (substitution?.has(type_name)) type_name = substitution.get(type_name)!;
				// Skip names that resolve to NOTHING: an unbound type parameter
				// scanned from the outside (the per-block pass walks deferred
				// generic bodies, where T has no binding yet). Classifying it
				// would fold `META.is_struct(T)` to a wrong `false` before the
				// specialization ever sees it.
				const known =
					!!get_built_in_type(type_name) ||
					!!resolve_declared_struct(type_name, status) ||
					status.enums.some((e) => e.name === type_name);
				if (!known) return n;
				if (!status.type_params.includes(type_name)) {
					if (predicate.name === "name") return comptime_string(n.start, type_name);
					if (predicate.name === "is_scalar") {
						const literal = new ValueNode(
							n.start,
							is_scalar_type_name(type_name) ? "true" : "false",
						);
						literal.type = new Type("bool", true);
						return literal;
					}
					if (predicate.name === "is_named_type") {
						return comptime_bool(n.start, !!WRAPPED.get(type_name)?.named_type);
					}
					if (predicate.name === "is_array") {
						return comptime_bool(n.start, !!WRAPPED.get(type_name)?.is_array);
					}
					const kind = classify_type_name(type_name, status);
					if (predicate.name === "generic_name") {
						return comptime_string(n.start, kind.generic_name);
					}
					const value = predicate.name === "is_struct" ? kind.is_struct : kind.is_container;
					const literal = new ValueNode(n.start, value ? "true" : "false");
					literal.type = new Type("bool", true);
					return literal;
				}
			}
		}
		if (
			n.node_type === "access" &&
			((n as AccessNode).access.node_type === "access_field" ||
				(n as AccessNode).access.node_type === "access_func")
		) {
			const member = (n as AccessNode).access as AccessFieldNode | AccessFunctionCallNode;
			// META.info(T).name / .field_count / .attr("X") / .has_attr("X") —
			// struct-level reflection (stage 3). Resolved against the
			// substitution map when one is supplied (mono-clone path).
			let meta_arg: string | undefined;
			if (member.node_type === "access_field" && member.name === "name") {
				meta_arg = "";
			} else if (member.node_type === "access_field" && member.name === "field_count") {
				meta_arg = "#count";
			} else if (
				member.node_type === "access_func" &&
				(member.name === "attr" || member.name === "has_attr") &&
				(member as AccessFunctionCallNode).params?.length === 1
			) {
				const arg = unwrap_grouped((member as AccessFunctionCallNode).params![0]);
				if (arg.node_type === "value" && (arg as ValueNode).value.startsWith('"')) {
					meta_arg = (arg as ValueNode).value.substring(1, (arg as ValueNode).value.length - 1);
				}
			}
			if (meta_arg !== undefined) {
				const info_call = unwrap_grouped((n as AccessNode).target);
				if (
					info_call.node_type === "access" &&
					(info_call as AccessNode).access.node_type === "access_func" &&
					((info_call as AccessNode).access as AccessFunctionCallNode).name === "info" &&
					unwrap_grouped((info_call as AccessNode).target).node_type === "value" &&
					(unwrap_grouped((info_call as AccessNode).target) as ValueNode).value === "META"
				) {
					const args = ((info_call as AccessNode).access as AccessFunctionCallNode).params ?? [];
					const arg = unwrap_grouped(args[0]);
					if (args.length === 1 && arg.node_type === "value") {
						let type_name = (arg as ValueNode).value;
						if (substitution?.has(type_name)) type_name = substitution.get(type_name)!;
						if (!status.type_params.includes(type_name)) {
							const declared = resolve_declared_struct(type_name, status);
							if (declared && (declared as StructNode).type_params.length === 0) {
								const struct = declared as StructNode;
								// The name as written: a body-declared type
								// relabelled apart (`f_Point`) is still `Point`.
								if (meta_arg === "")
									return comptime_string(n.start, struct.source_name ?? struct.name);
								if (meta_arg === "#count") {
									// A comptime int: the number of fields `#for`
									// iterates (typed fields — the same filter
									// expand_pragma_for applies), so computed sizes
									// and richer conditions can key on it.
									const count = struct.fields.filter((f) => f.type && f.type.name).length;
									const literal = new ValueNode(n.start, String(count));
									literal.type = new Type("int", true);
									return literal;
								}
								const attr = (struct.attrs ?? []).find((a) => a.name === meta_arg);
								if (member.node_type === "access_func" && member.name === "has_attr") {
									const literal = new ValueNode(n.start, attr ? "true" : "false");
									literal.type = new Type("bool", true);
									return literal;
								}
								if (attr && attr.values.length > 0) {
									return comptime_string(n.start, attr.values[0].text);
								}
								add_error(
									status,
									"struct_no_attribute",
									`struct '${struct.name}' has no '@${meta_arg}' attribute — guard with META.info(${type_name}).has_attr("${meta_arg}")`,
									n.start,
								);
								return n;
							}
						}
					}
				}
			}
		}
		// Comptime string interpolation, in ANY statement position (mirrors
		// the META chains above): a fully-literal `_string_interpolate_N`
		// call folds to one literal before the statement walk. A runtime
		// operand (or a format spec) leaves the call untouched —
		// evaluate_comptime refuses it.
		if (
			n.node_type === "func_call" &&
			/^_string_interpolate_\d+$/.test((n as FunctionCallNode).name)
		) {
			const call = n as FunctionCallNode;
			call.params = call.params.map((p) => visit(p));
			const folded = evaluate_comptime(call);
			if (folded && folded.kind === "string") {
				return comptime_string(n.start, folded.value);
			}
			return n;
		}
		for (const key in n) {
			if (key === "parent" || key === "scope") continue;
			const value = (n as unknown as Record<string, unknown>)[key];
			if (Array.isArray(value)) {
				if (value.every(is_ast_node)) {
					(n as unknown as Record<string, unknown>)[key] = (value as BaseNode[]).map((c) =>
						visit(c),
					);
				}
			} else if (is_ast_node(value)) {
				(n as unknown as Record<string, unknown>)[key] = visit(value as BaseNode);
			}
		}
		return n === node ? node : node;
	};
	// Fold comptime-constant `if`s once their META predicates have become
	// literals (`if META.name(T) == "int"`). Folded BEFORE checking, so a
	// dead arm's type errors (e.g. an `mv` push of a scalar) never fire —
	// the same contract the `#for` expansion gives its arms.
	const fold_list = (list: BaseNode[]): void => {
		for (let i = list.length - 1; i >= 0; i--) {
			const stmt = list[i];
			visit(stmt);
			if (stmt.node_type !== "if") continue;
			const if_else = stmt as IfElseNode;
			const folded = evaluate_comptime(if_else.condition);
			if (!folded || folded.kind !== "bool") continue;
			const arm = folded.value
				? (if_else.if_branch ?? { statements: [] as BaseNode[] })
				: (if_else.else_branch ?? { statements: [] as BaseNode[] });
			// Keep the arm's lexical SCOPE: destroying at the block end is
			// observable (auto-free timing), so the fold wraps the kept
			// statements in a block instead of splicing them into the parent.
			const kept: BaseNode[] = [...(arm.statements ?? [])];
			fold_list(kept);
			list.splice(i, 1, new NestedBlockNode(stmt.start, kept));
		}
	};
	fold_list(statements);
}

/** Strip the parser's `.to_string()` interpolation wrapper (and groups):
 *  `\{expr}` parses as `expr.to_string()` unless expr already ends in
 *  `.to_string()`. Returns the wrapped expression. */
function unwrap_to_string(node: BaseNode): BaseNode {
	let n = unwrap_grouped(node);
	while (
		n.node_type === "access" &&
		(n as AccessNode).access.node_type === "access_func" &&
		((n as AccessNode).access as AccessFunctionCallNode).name === "to_string"
	) {
		n = unwrap_grouped((n as AccessNode).target);
	}
	return n;
}

/** The literal text of a comptime value: a string itself, an int or bool
 *  as its literal text (matching what `.to_string()` produces at
 *  runtime). Kinds with no comptime form refuse. */
function comptime_text(v: ComptimeValue): string | undefined {
	if (v.kind === "string") return v.value;
	if (v.kind === "int") return String(v.value);
	if (v.kind === "bool") return v.value ? "true" : "false";
	return undefined;
}

export function evaluate_comptime(node: BaseNode | undefined): ComptimeValue | undefined {
	if (!node) return undefined;
	const n = unwrap_grouped(node);
	switch (n.node_type) {
		case "func_call": {
			// Comptime string interpolation — the restricted evaluator's
			// core: `"decode_\{field.name}"` parses as the runtime
			// `_string_interpolate_N` call, and when the pattern and every
			// part fold to comptime literals (strings; int/bool values as
			// their literal text) the call folds to ONE string. A format
			// spec (`\{i:08x}`) or any runtime operand leaves the call
			// unfolded — the runtime interpolation owns those.
			const call = n as FunctionCallNode;
			if (!/^_string_interpolate_\d+$/.test(call.name)) return undefined;
			if (call.format_specs?.length || call.params.length === 0) return undefined;
			const pattern = evaluate_comptime(call.params[0]);
			if (!pattern || pattern.kind !== "string") return undefined;
			const parts: string[] = [];
			for (let i = 1; i < call.params.length; i++) {
				const v = evaluate_comptime(unwrap_to_string(call.params[i]));
				if (!v) return undefined;
				const text = comptime_text(v);
				if (text === undefined) return undefined;
				parts.push(text);
			}
			// The pattern's `%s` slots are one per `\{}` (the parser's
			// spelling); a mismatch means this isn't the parser's shape —
			// refuse rather than guess.
			if (pattern.value.split("%s").length - 1 !== parts.length) return undefined;
			let out = "";
			let rest = pattern.value;
			for (const part of parts) {
				const at = rest.indexOf("%s");
				out += rest.substring(0, at) + part;
				rest = rest.substring(at + 2);
			}
			return { kind: "string", value: out + rest };
		}
		case "value": {
			const text = (n as ValueNode).value;
			if (text === "true") return { kind: "bool", value: true };
			if (text === "false") return { kind: "bool", value: false };
			if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
				return { kind: "string", value: text.substring(1, text.length - 1) };
			}
			if (/^\d+$/.test(text)) return { kind: "int", value: parseInt(text, 10) };
			return undefined;
		}
		case "op": {
			const op = n as OperationNode;
			if (op.op === "!") {
				const inner = evaluate_comptime(op.right_value);
				if (!inner || inner.kind !== "bool") return undefined;
				return { kind: "bool", value: !inner.value };
			}
			const left = evaluate_comptime(op.left_value);
			if (!left) return undefined;
			const right = evaluate_comptime(op.right_value);
			if (!right) return undefined;
			if (op.op === "==") {
				return left.kind === right.kind
					? { kind: "bool", value: left.value === right.value }
					: undefined;
			}
			if (op.op === "!=") {
				return left.kind === right.kind
					? { kind: "bool", value: left.value !== right.value }
					: undefined;
			}
			if (op.op === "&&") {
				if (left.kind !== "bool" || right.kind !== "bool") return undefined;
				return { kind: "bool", value: left.value && right.value };
			}
			if (op.op === "||") {
				if (left.kind !== "bool" || right.kind !== "bool") return undefined;
				return { kind: "bool", value: left.value || right.value };
			}
			if (left.kind !== "int" || right.kind !== "int") return undefined;
			switch (op.op) {
				case "+":
					return { kind: "int", value: left.value + right.value };
				case "-":
					return { kind: "int", value: left.value - right.value };
				case "*":
					return { kind: "int", value: left.value * right.value };
				case "/":
					return { kind: "int", value: Math.trunc(left.value / right.value) };
				case "%":
					return { kind: "int", value: left.value % right.value };
				case "<":
					return { kind: "bool", value: left.value < right.value };
				case "<=":
					return { kind: "bool", value: left.value <= right.value };
				case ">":
					return { kind: "bool", value: left.value > right.value };
				case ">=":
					return { kind: "bool", value: left.value >= right.value };
				default:
					return undefined;
			}
		}
		default:
			return undefined;
	}
}

/**
 * Expand an ENUM body's member pragmas — `#for c of META.info(E2).cases`
 * (or over struct fields, ranges, tables) whose arm holds `case`
 * declarations. Mirrors expand_struct_member_pragmas, but the generated
 * members are CASES: each arm's `EnumCaseDeclNode`s resolve their
 * `#{...}` name templates and append `{ name, params }` entries to
 * `enum.cases`. Anything else in the arm is an error.
 */
export function expand_enum_member_pragmas(enum_node: EnumNode, status: CheckStatus): void {
	const pragmas = enum_node.member_pragmas ?? [];
	if (pragmas.length === 0) return;
	const display = host_display(enum_node);
	const kept: BaseNode[] = [];
	for (const pragma of pragmas) {
		if (pragma.node_type !== "pragma_for") {
			kept.push(pragma);
			continue;
		}
		const loop = pragma as PragmaForNode;
		const resolved = resolve_meta_iterable(loop.iterable, status);
		if ("error" in resolved) {
			const head = iterable_type_argument(loop.iterable);
			if (head && (enum_node.type_params ?? []).includes(head)) {
				add_error(
					status,
					"for_cannot_defer_body_scope",
					`'#for' at '${display}' body scope cannot defer — '${head}' is the enum's own type parameter and binds only per specialization; reflect over a concrete type`,
					loop.iterable.start,
				);
			} else {
				add_error(status, "comptime_resolve_failed", resolved.error, resolved.start);
			}
			continue;
		}
		if ("deferred" in resolved) {
			add_error(
				status,
				"for_cannot_defer_body_scope",
				`'#for' at enum-body scope ('${display}') cannot defer — reflect over a concrete type, not a type parameter`,
				loop.iterable.start,
			);
			continue;
		}
		// Items for a case-generating loop: struct fields OR another
		// enum's cases (with their payload params, for the deep splices)
		// OR an attribute's type set — each contributes its NAME.
		const items: { name: string; case_params?: { name: string; type: Type }[] }[] =
			"struct" in resolved
				? resolved.struct.fields.filter((f) => f.type && f.type.name).map((f) => ({ name: f.name }))
				: "enum_node" in resolved
					? resolved.enum_node.cases.map((c) => ({
							name: c.name,
							case_params: c.params.map((p) => ({ name: p.name, type: p.type })),
						}))
					: resolved.type_names.map((name) => ({ name }));
		const type_argument = iterable_type_argument(loop.iterable);
		items.forEach((item, index) => {
			const binding: ComptimeField = {
				kind: "case",
				name: item.name,
				type_name: "enum",
				index,
				type_argument,
				case_params: item.case_params,
			};
			const bindings = loop_bindings(loop, binding);
			for (const arm of loop.block.statements ?? []) {
				const cloned = clone_node(arm) as EnumCaseDeclNode;
				const splice = cloned.comptime_name;
				if (splice !== undefined) {
					const name = resolve_comptime_name(splice, bindings, status, cloned.start);
					cloned.name = name ?? "";
				}
				if (!cloned.name) {
					add_error(
						status,
						"generated_case_needs_name",
						"a generated case needs a resolvable name",
						cloned.start,
					);
					continue;
				}
				const params: ParameterNode[] = [];
				let param_error = false;
				for (const param of cloned.params) {
					const resolved_param = resolve_case_param(param, bindings, status, cloned.start);
					if (!resolved_param) {
						param_error = true;
						break;
					}
					params.push(resolved_param);
				}
				if (param_error) continue;
				enum_node.cases.push({ name: cloned.name, params });
			}
		});
	}
	enum_node.member_pragmas = kept;
}

/**
 * Deep payload splices: resolve one generated case's payload param. A
 * param whose TYPE slot (or NAME slot, or both) is a `#{...}` splice folds
 * against the case binding's source params; a param with no templates is
 * the fixed payload the arm spelled. Returns undefined after reporting an
 * error (the generated case is dropped).
 *
 *   #{c.params[0]}           -> the whole source param (type AND name)
 *   #{c.params[0].type}      -> the source param's type
 *   #{c.params[0].type.name} -> the source param's type name
 *   #{c.params[0].name}      -> the source param's name
 *
 * A type slot resolving to a NAME string lowers to `new Type(name)`; a
 * NAME slot needs a name (a whole-param or `.type` path there is an
 * error, spelling what works).
 */
function resolve_case_param(
	param: ParameterNode,
	bindings: ComptimeBinding[],
	status: CheckStatus,
	start: number,
): ParameterNode | undefined {
	const type_template = param.comptime_type_template;
	const name_template = param.comptime_name;
	if (type_template === undefined && name_template === undefined) return param;

	const whole = type_template !== undefined && name_template === undefined && param.name === "";
	const eval_template = (
		template: string,
		slot: "type" | "name",
	): { kind: "type"; type: Type } | { kind: "string"; text: string } | undefined => {
		const value = eval_case_param_path(template, bindings, status, start);
		if (!value) return undefined;
		if (slot === "type") {
			// A param or a type value carries the Type; a NAME string (from
			// `.type.name`) lowers to that type name.
			if (value.kind === "param") {
				return { kind: "type", type: value.type };
			}
			if (value.kind === "type") return value;
			return { kind: "type", type: new Type(value.text) };
		}
		if (value.kind === "string") return value;
		add_error(
			status,
			"splice_payload_name",
			`'${template}' resolves to a ${value.kind === "param" ? "param" : "type"} — the payload NAME slot needs #{c.params[i].name}`,
			start,
		);
		return undefined;
	};

	if (whole) {
		// The whole-param form: the path must land on a source param, whose
		// type AND name are copied verbatim.
		const value = eval_case_param_path(type_template!, bindings, status, start);
		if (!value) return undefined;
		if (value.kind === "param") {
			return new ParameterNode(start, value.name, value.type);
		}
		add_error(
			status,
			"splice_whole_param",
			`'${type_template!}' resolves to a ${value.kind === "string" ? "name" : "type"} — the whole-param splice is #{c.params[i]} (or spell the slots: #{c.params[i].type} #{c.params[i].name})`,
			start,
		);
		return undefined;
	}

	let type = param.type;
	let name = param.name;
	if (type_template !== undefined) {
		const value = eval_template(type_template, "type");
		if (!value) return undefined;
		type = value.kind === "type" ? value.type : new Type(value.text);
	}
	if (name_template !== undefined) {
		const value = eval_template(name_template, "name");
		if (!value) return undefined;
		if (value.kind === "string") name = value.text;
	}
	return new ParameterNode(start, name, type);
}

/**
 * Evaluate a case-payload splice path against the case binding's source
 * params: `c.params[0]`, `c.params[0].name`, `c.params[0].type`,
 * `c.params[0].type.name`. The path grammar is the dotted template path
 * with one literal index per segment (`params[0]`); anything else is an
 * error spelling the shapes that work.
 */
function eval_case_param_path(
	template: string,
	bindings: ComptimeBinding[],
	status: CheckStatus,
	start: number,
):
	| { kind: "param"; name: string; type: Type }
	| { kind: "string"; text: string }
	| { kind: "type"; type: Type }
	| undefined {
	const fail = (message: string): undefined => {
		add_error(status, "invalid_case_param_path", message, start);
		return undefined;
	};
	// A payload splice is exactly one `#{path}` marker — glued literals
	// would mangle the emitted type or name.
	const unwrap = template.match(/^#\{(.+)\}$/);
	if (!unwrap) {
		return fail(
			`'${template}' — a payload splice is a single '#{...}' path over the binding (#{c.params[i]}, #{c.params[i].type}, #{c.params[i].name})`,
		);
	}
	const segments = unwrap[1].split(".");
	const head = segments[0];
	const binding = bindings.findLast((b) => b.binding === head);
	if (!binding || binding.field.kind !== "case" || !binding.field.case_params) {
		return fail(
			`'${template}' — payload splices iterate META.info(E).cases; a case binding exposes .name, .param_count and .params[i]`,
		);
	}
	if (segments[1] === undefined || !segments[1].startsWith("params")) {
		return fail(
			`'${template}' — a case binding exposes .name, .param_count and .params[i]; payload splices index the params: #{${head}.params[0]}`,
		);
	}
	const params_match = segments[1].match(/^params\[(\d+)\]$/);
	if (!params_match) {
		return fail(
			`'${template}' — payload splices index the params with a literal: #{${head}.params[0]}`,
		);
	}
	const index = parseInt(params_match[1], 10);
	const source_param = binding.field.case_params[index];
	if (!source_param) {
		return fail(
			`'${template}' — case '${binding.field.name}' has ${binding.field.case_params.length} payload param(s); params[${index}] is out of range`,
		);
	}
	const rest = segments.slice(2);
	if (rest.length === 0) {
		return { kind: "param", name: source_param.name, type: source_param.type };
	}
	if (rest[0] !== "type" && rest[0] !== "name") {
		return fail(
			`'${template}' — a payload param exposes .name and .type (.type.name); not '.${rest[0]}'`,
		);
	}
	if (rest[0] === "name") {
		if (rest.length > 1) return fail(`'${template}' — a payload param's name has no members`);
		return { kind: "string", text: source_param.name };
	}
	// .type or .type.name — the param's type (a single-word payload type
	// today, so both spellings carry the same Type).
	if (rest.length > 1 && rest[1] !== "name") {
		return fail(`'${template}' — a payload param's type exposes .name; not '.${rest[1]}'`);
	}
	return { kind: "type", type: source_param.type };
}
