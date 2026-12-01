import built_in_types from "./built_in_types.ts";
import check_node from "./check/check_node.ts";
import type CheckStatus from "./check/CheckStatus.ts";
import { rewrite_enum_method_calls } from "./check/utils/enum_methods.ts";
import { finalize_handler_hosts } from "./check/utils/handlers.ts";
import { stamp_literal_element_moves } from "./check/utils/last_use.ts";
import { fold_pragma_ifs } from "./check/utils/pragma.ts";
import emit_warnings from "./check/warnings.ts";
import default_platform from "./default_platform.ts";
import BaseNode from "./nodes/BaseNode.ts";
import { child_nodes } from "./nodes/child_nodes.ts";
import type CheckResult from "./types/CheckResult.ts";
export default function check(
	root: BaseNode,
	options?: {
		allow_internal?: boolean;
		library_boundary?: number;
		/** Library types whose declaration spells `mv` (`mv struct List<T>`)
		 *  — the generated-slot spelling rule consults it while a generic
		 *  instantiation is still unregistered (declares_mv_shallow). */
		owning_library_types?: Set<string>;
		/** Compile target for `#if META.arch` folding. Defaults to the same
		 *  target build() defaults to (the C backend); callers that build for
		 *  another target MUST check with the same one — only the checked-in
		 *  arm survives to codegen. */
		arch?: string;
		platform?: string;
	},
): CheckResult {
	const status: CheckStatus = {
		stack: [root],
		scope_depth: 0,
		values: [],
		function_value_base: 0,
		types: [...built_in_types],
		structs: [],
		enums: [],
		bitsets: [],
		traits: [],
		functions: [],
		allocations: [],
		var_name_counter: { value: 0 },
		type_params: [],
		errors: [],
		warnings: [],
		buffer_caps: new Map(),
		mutated_local_names: new Set(),
		ref_param_writes: new Map(),
		function_emission_names: new Set(),
		type_name_counts: new Map(),
		type_emission_names: new Set(),
		allow_internal: options?.allow_internal,
		library_boundary: options?.library_boundary,
		owning_library_types: options?.owning_library_types,
		arch: options?.arch ?? "c",
		platform: options?.platform ?? default_platform(),
	};

	// Namespace scoping (docs/SCOPING.md): parse stamped declarations with
	// file ids and namespaces; build the per-file import grants the
	// visibility gates consult. Absent for inline parses — everything then
	// shares the empty namespace.
	const root_node = root as import("./nodes/RootNode.ts").default;
	if (root_node.file_namespaces) {
		status.file_namespaces = root_node.file_namespaces;
		const imports = new Map<number, Set<string>>();
		for (const imp of root_node.imports) {
			if (!imp.granted_namespace) continue;
			const id = imp.file_id ?? 0;
			let set = imports.get(id);
			if (!set) {
				set = new Set();
				imports.set(id, set);
			}
			set.add(imp.granted_namespace);
		}
		status.namespace_imports = imports;
	}
	if (root_node.package_namespaces?.length) {
		status.package_roots = new Set(root_node.package_namespaces);
	}
	status.reported_scope_errors = new Set();
	if (root.node_type === "root") root_node.checked_arch = status.arch;

	// Compile-time conditionals first (docs/COMPTIME.md stage 1):
	// splice every `#if` into its target-selected statements so every pass
	// below — the emission-label name counter (a dead arm's duplicate name
	// must not rename live declarations), literal-move stamping, gather,
	// checking — sees only the code that exists for this target.
	fold_pragma_ifs(
		root,
		{
			arch: options?.arch ?? "c",
			platform: options?.platform ?? default_platform(),
		},
		status,
	);
	status.type_name_counts = count_declared_type_names(root);

	// Move-on-last-use stamping for bracket-literal elements (`[t, c]`):
	// pure syntax/position analysis (no types yet) — the checker's
	// tuple-element ownership rule consumes the stamp as an inferred `mv`
	// when the element's type turns out to be a mv struct.
	stamp_literal_element_moves(root);

	check_node(root, status);

	// Handler hosts (docs/HANDLERS.md): check every synthesized
	// `handle_clicks` now that the whole tree — user code and the appended
	// library (the drain primitive, the Window type) — is checked.
	finalize_handler_hosts(status);

	// (The hidden string-length companion pass is retired: `.length` is a
	// field load on the fat string value, so no length threading is needed.)

	// Unsafe blocks are a checker-level scope only. Once checking is done,
	// splice their statements into the enclosing list so every downstream
	// consumer (NIR lowering, both backends' statement iteration, which pair
	// AST and NIR statements by index) sees a flat list — the wrapper would
	// otherwise desynchronize those pairings.
	unwrap_unsafe_blocks(root);

	// Compile-time `#for` placeholders leave the tree once their iterations
	// are spliced in (expand_file_scope_pragmas at the root removes the
	// file-scope ones before the walk; check_pragma_for_node splices body
	// loops and leaves its placeholder). Deferred loops inside generic
	// bodies go too: those bodies are never built, their specializations
	// carry already-expanded clones, and nothing downstream reads the node.
	drop_pragma_for_placeholders(root);

	// Enum method calls inside monomorphized generic bodies (checked with
	// their type parameters) become hoisted-function calls now that the
	// concrete types are in place (utils/enum_methods.ts).
	rewrite_enum_method_calls(root, status);

	// Generic METHOD templates (`func map<U> = (self, ...)`) are never built:
	// each call specialized its own clone onto the struct.
	for (const struct of status.structs) {
		if (struct.functions.some((f) => f.type_params.length > 0)) {
			struct.functions = struct.functions.filter((f) => f.type_params.length === 0);
		}
	}

	// Only analyse for warnings on a clean check — a partially-checked,
	// erroring tree would surface misleading or spurious warnings. Gate on
	// USER-ADDRESSABLE errors: synthesized nodes (the auto-derived `copy`,
	// `#init`, `#destroy` shapes) carry `start: -1`, so their internal
	// complaints have no source location, are filtered from the report, and
	// must not suppress the lint pass for a user file that checked cleanly.
	const has_user_errors = status.errors.some((e) => Number.isFinite(e.start) && e.start >= 0);
	if (!has_user_errors) emit_warnings(root, status);

	return {
		ok: !status.errors.length,
		errors: status.errors,
		warnings: status.warnings ?? [],
	};
}

/**
 * Splice `unsafe { ... }` blocks out of every statement list, recursively.
 * The wrapper is a pure checker-level scope (it only raises `in_unsafe`
 * while its children are checked), so after checking it can be flattened —
 * inner statements keep their checker stamps and take the wrapper's place.
 */
function unwrap_unsafe_blocks(node: unknown): void {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const child of node) unwrap_unsafe_blocks(child);
		return;
	}
	const any_node = node as Record<string, unknown>;
	if (Array.isArray(any_node.statements)) {
		const list = any_node.statements as BaseNode[];
		for (let i = list.length - 1; i >= 0; i--) {
			const child = list[i] as BaseNode | undefined;
			// Recurse first so nested statement lists (if branches, loop
			// bodies, inner unsafe blocks) are already flat when we splice.
			unwrap_unsafe_blocks(child);
			if (!child || typeof child !== "object" || child.node_type !== "unsafe") continue;
			const inner = (child as unknown as { statements: BaseNode[] }).statements ?? [];
			list.splice(i, 1, ...inner);
		}
	}
	for (const key of Object.keys(node)) {
		if (key === "parent" || key === "scope" || key === "statements") continue;
		const value = any_node[key];
		if (value && typeof value === "object") unwrap_unsafe_blocks(value);
	}
}

/**
 * Remove consumed compile-time `#for` nodes (check_pragma_for_node leaves
 * them in place as placeholders so the live statement walk checks the
 * spliced iterations in order). Mirrors unwrap_unsafe_blocks' walk:
 * statement lists are filtered in place, everything else descended.
 */
function drop_pragma_for_placeholders(node: unknown): void {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const child of node) drop_pragma_for_placeholders(child);
		return;
	}
	const any_node = node as Record<string, unknown>;
	if (Array.isArray(any_node.statements)) {
		const list = any_node.statements as BaseNode[];
		for (let i = list.length - 1; i >= 0; i--) {
			const child = list[i] as BaseNode | undefined;
			drop_pragma_for_placeholders(child);
			if (!child || typeof child !== "object" || child.node_type !== "pragma_for") continue;
			list.splice(i, 1);
		}
	}
	for (const key of Object.keys(node)) {
		if (key === "parent" || key === "scope" || key === "statements") continue;
		const value = any_node[key];
		if (value && typeof value === "object") drop_pragma_for_placeholders(value);
	}
}

/**
 * Count how many times each declared type name occurs across the whole program
 * (root and nested, all declaration kinds). A name occurring more than once gets
 * its NESTED declarations renamed to scope-unique emission labels (see
 * `assign_type_label`), so the build's flat type table stays unambiguous.
 */
function count_declared_type_names(root: BaseNode): Map<string, number> {
	const counts = new Map<string, number>();
	const visit = (node: BaseNode) => {
		const nt = node.node_type;
		if (nt === "struct" || nt === "enum" || nt === "bitset" || nt === "trait") {
			const name = (node as unknown as { name: string }).name;
			if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
		}
		for (const child of child_nodes(node)) visit(child);
	};
	visit(root);
	return counts;
}
