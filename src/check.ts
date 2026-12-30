import { RESERVED_TYPE_PREFIX } from "./build_common/reserved_names.ts";
import built_in_types from "./built_in_types.ts";
import { begin_static_mono_requests, materialize_static_monos } from "./check/check_access_node.ts";
import { check_mono_method } from "./check/check_function_call_node.ts";
import check_node from "./check/check_node.ts";
import check_test_functions from "./check/check_test_functions.ts";
import type CheckStatus from "./check/CheckStatus.ts";
import { mark_dead_library_bodies } from "./check/utils/dead_library.ts";
import { rewrite_enum_method_calls } from "./check/utils/enum_methods.ts";
import { lower_fallible_main } from "./check/utils/fallible_main.ts";
import { finalize_handler_hosts } from "./check/utils/handlers.ts";
import {
	move_on_last_use_enabled,
	scan_function_literal_element_moves,
} from "./check/utils/last_use.ts";
import { expand_named_types } from "./check/utils/named_types.ts";
import { fold_pragma_ifs } from "./check/utils/pragma.ts";
import { rename_shadowing_names, source_name } from "./check/utils/shadowed_names.ts";
import emit_warnings from "./check/warnings.ts";
import default_platform from "./default_platform.ts";
import BaseNode from "./nodes/BaseNode.ts";
import { child_nodes } from "./nodes/child_nodes.ts";
import type FunctionNode from "./nodes/FunctionNode.ts";
import type RootNode from "./nodes/RootNode.ts";
import { newly_demanded } from "./nodes/set_resolved_function.ts";
import Type from "./nodes/Type.ts";
import { moved_namespace_grants } from "./parse/utils/moved_namespace.ts";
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
		/** Skip the bodies of System library functions nothing live names
		 *  (check/utils/dead_library.ts). The build then reports whether it
		 *  still reached one (BuildResult.skipped_reached); compile_program
		 *  handles that by compiling again without skipping. */
		skip_dead_library?: boolean;
		/** Type names declared outside this program's source — the prebuilt
		 *  System object's, when the build links that instead of compiling
		 *  System in (the test harness's split build). A type a function
		 *  body declares under one of these names is labelled apart
		 *  (`main_Cell`), as if the name were declared twice, so its C
		 *  struct and functions don't collide with the object's. */
		reserved_type_names?: Iterable<string>;
		/** See check_test_functions and mark_dead_library_bodies. */
		entry_end?: number;
	},
): CheckResult {
	const end_static_mono_requests = begin_static_mono_requests();
	try {
		return check_program(root, options);
	} finally {
		end_static_mono_requests();
	}
}

function check_program(root: BaseNode, options: Parameters<typeof check>[1]): CheckResult {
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
		mutated_local_names: new Set(),
		ref_param_writes: new Map(),
		mutated_names: new Map(),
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
			for (const ns of moved_namespace_grants(imp.name)) set.add(ns);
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
	if (root.node_type === "root") {
		expand_named_types(root_node, status);
		lower_fallible_main(root_node, status);
	}
	rename_shadowing_names(root);
	// One walk counts the declared type names and stamps move-on-last-use
	// for bracket-literal elements (`[t, c]`): pure syntax/position analysis
	// (no types yet) — the checker's tuple-element ownership rule consumes
	// the stamp as an inferred `mv` when the element's type turns out to be
	// a mv struct. The stamps don't change the tree's shape.
	status.type_name_counts = count_declared_type_names(root, move_on_last_use_enabled());
	for (const name of options?.reserved_type_names ?? []) {
		const count = status.type_name_counts.get(name);
		if (count) status.type_name_counts.set(name, count + 1);
	}
	// Library bodies nothing live names are skipped (after the `#if` fold,
	// so a raw arm is visible as raw; see dead_library.ts).
	if (options?.skip_dead_library) {
		const raw_names = new Set<string>();
		mark_dead_library_bodies(root, raw_names, options.entry_end);
		if (root.node_type === "root") root_node.raw_names = raw_names;
	}
	status.root_type_namespaces = root_type_namespaces(root);
	// A type named like a generic's type parameter (`struct T`) is labelled
	// apart too, so raw-name lookups inside a generic body (where `T` is the
	// parameter) never find the program's type.
	for (const name of root_type_param_names(root)) {
		status.type_name_counts.set(name, (status.type_name_counts.get(name) ?? 0) + 1);
		status.root_type_namespaces.get(name)?.add("<type parameter>");
	}

	const pending_mono_methods: NonNullable<RootNode["pending_mono_methods"]> = [];
	if (root.node_type === "root") {
		root_node.pending_mono_methods = pending_mono_methods;
		root_node.mono_structs = new Map();
	}

	check_node(root, status);
	check_pending_mono_methods(pending_mono_methods, status, false);
	if (root.node_type === "root") check_test_functions(root_node, status, options?.entry_end);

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
	//
	// Compile-time `#for` placeholders leave the tree once their iterations
	// are spliced in (expand_file_scope_pragmas at the root removes the
	// file-scope ones before the walk; check_pragma_for_node splices body
	// loops and leaves its placeholder). Deferred loops inside generic
	// bodies go too: those bodies are never built, their specializations
	// carry already-expanded clones, and nothing downstream reads the node.
	//
	// Both happen in one walk (flatten_checked_statements).
	materialize_static_monos(status);
	check_pending_mono_methods(pending_mono_methods, status, true);
	if (root.node_type === "root") {
		root_node.pending_mono_methods = undefined;
		root_node.mono_structs = undefined;
		root_node.raw_names = undefined;
	}
	// A System generic's errors for one instantiation (check_mono_method):
	// with the program otherwise clean, they are the only sign that this
	// type argument doesn't work, so report them.
	if (root.node_type === "root") {
		if (!has_located_errors(status)) {
			status.errors.push(...(root_node.library_instance_errors ?? []));
		}
		root_node.library_instance_errors = undefined;
	}
	flatten_checked_statements(root);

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
	if (!has_located_errors(status)) emit_warnings(root, status);

	// Name types as the program does (see assign_reserved_type_label).
	for (const report of [...status.errors, ...(status.warnings ?? [])]) {
		report.message = source_name(report.message.replaceAll(RESERVED_TYPE_PREFIX, ""));
		const fix = report.quick_fix;
		if (fix?.insert_text) fix.insert_text = source_name(fix.insert_text);
		if (fix?.replace_text) fix.replace_text = source_name(fix.replace_text);
	}

	return {
		ok: !status.errors.length,
		errors: status.errors,
		warnings: status.warnings ?? [],
	};
}

/** Whether a check found an error the report will show (one with a source position). */
function has_located_errors(status: CheckStatus): boolean {
	return status.errors.some((e) => Number.isFinite(e.start) && e.start >= 0);
}

/**
 * Splice `unsafe { ... }` blocks out of every statement list and drop
 * consumed `#for` placeholders, recursively. The unsafe wrapper is a pure
 * checker-level scope (it only raises `in_unsafe` while its children are
 * checked), so after checking it can be flattened — inner statements keep
 * their checker stamps and take the wrapper's place. Each child is cleaned
 * before its own list entry is handled, so an unsafe block's statements are
 * already flat and placeholder-free when they are spliced up (the same tree
 * the two separate walks this replaced produced, one after the other).
 */
function flatten_checked_statements(node: unknown): void {
	// A Type holds no statement lists (the walk's hottest dead end).
	if (!node || typeof node !== "object" || node instanceof Type) return;
	if (Array.isArray(node)) {
		for (const child of node) flatten_checked_statements(child);
		return;
	}
	const any_node = node as Record<string, unknown>;
	if (Array.isArray(any_node.statements)) {
		const list = any_node.statements as BaseNode[];
		for (let i = list.length - 1; i >= 0; i--) {
			const child = list[i] as BaseNode | undefined;
			flatten_checked_statements(child);
			if (!child || typeof child !== "object") continue;
			if (child.node_type === "unsafe") {
				const inner = (child as unknown as { statements: BaseNode[] }).statements ?? [];
				list.splice(i, 1, ...inner);
			} else if (child.node_type === "pragma_for") {
				list.splice(i, 1);
			}
		}
	}
	for (const key of Object.keys(node)) {
		if (key === "parent" || key === "scope" || key === "statements") continue;
		const value = any_node[key];
		if (value && typeof value === "object") flatten_checked_statements(value);
	}
}

/**
 * The namespaces that declare each top-level type name (see
 * `CheckStatus.root_type_namespaces`).
 */
function root_type_namespaces(root: BaseNode): Map<string, Set<string>> {
	const result = new Map<string, Set<string>>();
	for (const node of (root as unknown as { statements?: BaseNode[] }).statements ?? []) {
		const nt = node.node_type;
		if (nt !== "struct" && nt !== "enum" && nt !== "bitset" && nt !== "trait") continue;
		const decl = node as unknown as { name?: string; namespace?: string };
		if (!decl.name) continue;
		let set = result.get(decl.name);
		if (!set) result.set(decl.name, (set = new Set()));
		set.add(decl.namespace ?? "");
	}
	return result;
}

/** Every type parameter name the root's generic declarations use. */
function root_type_param_names(root: BaseNode): Set<string> {
	const names = new Set<string>();
	const add = (node: unknown) => {
		for (const tp of (node as { type_params?: string[] }).type_params ?? []) names.add(tp);
	};
	for (const node of (root as unknown as { statements?: BaseNode[] }).statements ?? []) {
		add(node);
		for (const f of (node as unknown as { functions?: unknown[] }).functions ?? []) add(f);
	}
	return names;
}

/**
 * Count how many times each declared type name occurs across the whole program
 * (root and nested, all declaration kinds), stamping literal-element moves in
 * each function on the way when `stamp_literal_moves` is set. A name occurring more than once gets
 * its NESTED declarations renamed to scope-unique emission labels (see
 * `assign_type_label`), so the build's flat type table stays unambiguous.
 */
function count_declared_type_names(
	root: BaseNode,
	stamp_literal_moves: boolean,
): Map<string, number> {
	const counts = new Map<string, number>();
	const visit = (node: BaseNode) => {
		const nt = node.node_type;
		if (nt === "struct" || nt === "enum" || nt === "bitset" || nt === "trait") {
			const name = (node as unknown as { name: string }).name;
			if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
		} else if (nt === "func" && stamp_literal_moves) {
			scan_function_literal_element_moves(node as unknown as FunctionNode);
		}
		for (const child of child_nodes(node)) visit(child);
	};
	visit(root);
	return counts;
}

/**
 * Check the generic struct method clones queued while the tree was checked
 * (RootNode.pending_mono_methods). A check can instantiate further generics,
 * whose clones join the queue.
 */
function check_pending_mono_methods(
	pending: NonNullable<RootNode["pending_mono_methods"]>,
	status: CheckStatus,
	last: boolean,
): void {
	// A library instance's method may wait for a call to it (monomorphize):
	// check the rest, and whatever their checks demand, until nothing more is.
	const waits = (func: FunctionNode) => func.checked_on_demand && !func.body_demanded;
	// Always the first in the queue that is ready. Everything before `next` is
	// checked, or waits in its `queue_place`, or is in `newly_demanded`.
	let next = 0;
	newly_demanded.length = 0;
	for (;;) {
		let first = -1;
		for (let i = newly_demanded.length - 1; i >= 0; i--) {
			const place = newly_demanded[i].queue_place;
			// (Not reached yet: it will be ready when it is.)
			if (place === undefined) newly_demanded.splice(i, 1);
			else if (first < 0 || place < first) first = place;
		}
		let ready = first;
		if (first >= 0) {
			pending[first].func.queue_place = undefined;
		} else {
			while (next < pending.length && waits(pending[next].func)) {
				pending[next].func.queue_place = next;
				next++;
			}
			if (next >= pending.length) break;
			ready = next++;
		}
		const { func, struct, bindings, scope } = pending[ready];
		func.checked = false;
		check_mono_method(func, struct, status, bindings, scope);
	}
	const left = pending.filter(({ func }) => waits(func));
	for (const { func } of left) func.queue_place = undefined;
	pending.length = 0;
	pending.push(...left);
	if (!last) return;
	// Never called: skipped like a dead library body (neither checked nor
	// built). A miss leaves its label in the output, and compile_program
	// compiles again without skipping.
	for (const { func } of pending) func.body_skipped = true;
	pending.length = 0;
}
