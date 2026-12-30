import add_error from "../../add_error.ts";
import { structs_called } from "../../build_common/structs_named.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";
import is_namespace_visible from "./is_visible.ts";
import { accessor_context, decl_namespace, namespace_rank, ns_chain } from "./namespaces.ts";

/** A declared type node whose emission name may have been scope-labelled. */
export interface DeclaredTypeNode {
	name: string;
	source_name?: string;
	/** Emission label of the function whose body declares this type. */
	emission_scope?: string;
}

/**
 * Whether a declaration is visible from the checker's current scope. A
 * top-level declaration (no emission scope) is always visible; a nested one
 * only while its declaring function is on the scope stack. Without this, a
 * scope-labelled nested type (`f_Box`) would be found by name from a sibling
 * function and shadow the top-level type it collides with.
 */
export function is_visible(node: DeclaredTypeNode, status: CheckStatus): boolean {
	if (!node.emission_scope) return true;
	for (const n of status.stack) {
		if (n.node_type !== "func") continue;
		const fn = n as FunctionNode;
		if ((fn.label_name ?? fn.name) === node.emission_scope) return true;
	}
	return false;
}

function resolve_in(
	name: string,
	arr: readonly DeclaredTypeNode[] | undefined,
	status: CheckStatus,
	qualifier?: string,
): DeclaredTypeNode | undefined {
	if (!arr) return undefined;
	return pick_named(
		name,
		arr.filter((n) => n.name === name || n.source_name === name),
		status,
		qualifier,
	);
}

function pick_struct(
	name: string,
	status: CheckStatus,
	qualifier?: string,
): DeclaredTypeNode | undefined {
	const named = structs_called(status.structs, name) as readonly DeclaredTypeNode[];
	return pick_named(name, named, status, qualifier);
}

/** The one of `named`, which all have the name, that a reference means. */
function pick_named(
	name: string,
	named: readonly DeclaredTypeNode[],
	status: CheckStatus,
	qualifier?: string,
): DeclaredTypeNode | undefined {
	// Source name first (so a scope-labelled nested declaration is preferred
	// over an unrelated same-named root one), then the emission name.
	if (!named.length) return undefined;
	let visible = named.filter((n) => is_visible(n, status));
	if (qualifier) {
		const qualified = visible.filter((n) => matches_qualifier(decl_namespace(n), qualifier));
		if (qualified.length) visible = qualified;
	}
	const by_source = visible.filter((n) => (n.source_name ?? n.name) === name);
	if (by_source.length > 1) {
		// Nested (function-scoped) declarations win; among root declarations
		// split across namespaces, the nearest namespace wins (own, then
		// parents, then imports).
		const nested = by_source.filter((n) => n.emission_scope);
		if (nested.length) return nested.at(-1);
		return nearest(by_source, status);
	}
	return (
		by_source[0] ??
		visible.findLast((n) => n.name === name) ??
		// A scope-labelled declaration named by its emission label
		// (`f_Point`, as a generic specialized over it spells its `T`) is
		// that declaration wherever the reference is checked: labels are
		// unique program-wide.
		named.findLast((n) => n.emission_scope && n.source_name !== n.name && n.name === name)
	);
}

/**
 * Whether a declaration in `decl_ns` is the one a reference qualified with
 * `qualifier` names: the full namespace (`Neon::Sub`), or a trailing part of
 * it written relative to a parent (`Sub` from inside `Neon`).
 */
export function matches_qualifier(decl_ns: string | undefined, qualifier: string): boolean {
	if (decl_ns === undefined) return false;
	return decl_ns === qualifier || decl_ns.endsWith(`::${qualifier}`);
}

/** The candidate whose namespace is nearest the checker's current scope. */
export function nearest<T extends DeclaredTypeNode>(
	candidates: readonly T[],
	status: CheckStatus,
): T {
	const ctx = accessor_context(status);
	let best = candidates[candidates.length - 1];
	if (!ctx) return best;
	let best_rank = Infinity;
	for (let i = candidates.length - 1; i >= 0; i--) {
		const rank = namespace_rank(decl_namespace(candidates[i] as any), ctx);
		if (rank < best_rank) {
			best_rank = rank;
			best = candidates[i];
		}
	}
	return best;
}

/**
 * Resolve a source-level type name to its declaration, honouring scope. A
 * nested declaration whose source name collides with another type in the
 * program carries a scope-unique `name` plus the original `source_name`.
 * Returns undefined when no visible declaration matches — typically a
 * primitive/builtin name, which the caller validates against `status.types`.
 */
export default function resolve_declared_type(
	name: string,
	status: CheckStatus,
	qualifier?: string,
): DeclaredTypeNode | undefined {
	// Inside a generic body its type parameters shadow declared types.
	if (!qualifier && status.type_params.includes(name)) return undefined;
	return (
		pick_struct(name, status, qualifier) ??
		resolve_in(name, status.enums as readonly DeclaredTypeNode[], status, qualifier) ??
		resolve_in(name, status.bitsets as readonly DeclaredTypeNode[], status, qualifier) ??
		resolve_in(name, status.traits as readonly DeclaredTypeNode[], status, qualifier)
	);
}

/** Struct-specific variant of {@link resolve_declared_type} for constructors. */
export function resolve_declared_struct(
	name: string,
	status: CheckStatus,
	qualifier?: string,
): DeclaredTypeNode | undefined {
	if (!qualifier && status.type_params.includes(name)) return undefined;
	return pick_struct(name, status, qualifier);
}

/** Enum-specific variant of {@link resolve_declared_type} (`META.info(E).cases`). */
export function resolve_declared_enum(
	name: string,
	status: CheckStatus,
	qualifier?: string,
): DeclaredTypeNode | undefined {
	if (!qualifier && status.type_params.includes(name)) return undefined;
	return resolve_in(name, status.enums as readonly DeclaredTypeNode[], status, qualifier);
}

/**
 * Rewrite a written type argument (and its nested arguments) to the
 * declarations' emission names, for call sites whose explicit type args skip
 * check_type_exists (`List<Pair>()` where `Pair` was namespace-labelled).
 */
export function resolve_type_arg_names(type: Type, status: CheckStatus): void {
	const declared = resolve_declared_type(type.name, status, type.qualifier);
	if (declared) type.name = declared.name;
	for (const arg of type.type_args ?? []) resolve_type_arg_names(arg, status);
	for (const elem of type.tuple_types ?? []) resolve_type_arg_names(elem, status);
}

/**
 * Report a bare reference that two imported namespaces both answer (C#'s
 * ambiguous reference): every visible declaration of the name is reached
 * through an import — none in the accessor's own namespace or its parents,
 * which would win outright — and they come from different namespaces.
 * Reported once per name and accessor namespace; resolution carries on with
 * the `nearest` pick so later uses don't cascade.
 */
export function report_ambiguous_reference(
	kind: "type" | "function",
	name: string,
	candidates: readonly object[],
	status: CheckStatus,
	start: number,
): void {
	if (candidates.length < 2 || status.allow_internal || status.is_mono_body_recheck) return;
	const ctx = accessor_context(status);
	if (!ctx) return;
	const import_rank = ns_chain(ctx.ns, ctx.roots).length;
	const namespaces = new Set<string>();
	for (const c of candidates) {
		const ns = decl_namespace(c);
		if (ns === undefined) return;
		const rank = namespace_rank(ns, ctx);
		if (rank < import_rank) return;
		if (rank !== import_rank) continue;
		const vis = ((c as { visibility?: string }).visibility ?? "pub") as
			| "pub"
			| "private"
			| "internal";
		if (is_namespace_visible(ns, vis, ctx.ns, ctx.imports, ctx.roots)) namespaces.add(ns);
	}
	if (namespaces.size < 2) return;
	const key = `ambiguous:${name}@${ctx.ns}`;
	if (status.reported_scope_errors?.has(key)) return;
	status.reported_scope_errors?.add(key);
	const list = [...namespaces].sort();
	add_error(
		status,
		"ambiguous_name",
		`'${name}' is ambiguous: it is a ${kind} in both ${list.join(" and ")} — qualify it (\`${list[0]}::${name}\`)`,
		start,
	);
}

/** The top-level declared types whose source name is `name` (no monos). */
export function declared_type_candidates(name: string, status: CheckStatus): object[] {
	const all = [
		...(structs_called(status.structs, name) as readonly DeclaredTypeNode[]),
		...(status.enums as readonly DeclaredTypeNode[]),
		...(status.bitsets as readonly DeclaredTypeNode[]),
		...(status.traits as readonly DeclaredTypeNode[]),
	];
	return all.filter(
		(n) =>
			(n.source_name ?? n.name) === name &&
			!n.emission_scope &&
			!(n as { source_type_args?: unknown[] }).source_type_args?.length,
	);
}
