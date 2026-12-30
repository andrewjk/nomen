import add_error from "../add_error.ts";
import { is_reserved_type, RESERVED_TYPE_PREFIX } from "../build_common/reserved_names.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { is_int_literal } from "../int_literal.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import BitsetNode from "../nodes/BitsetNode.ts";
import type BlockNode from "../nodes/BlockNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import EnumNode from "../nodes/EnumNode.ts";
import ExtendNode from "../nodes/ExtendNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import LetNode from "../nodes/LetNode.ts";
import NestedBlockNode from "../nodes/NestedBlockNode.ts";
import type ParameterNode from "../nodes/ParameterNode.ts";
import type RootNode from "../nodes/RootNode.ts";
import StructNode from "../nodes/StructNode.ts";
import TraitNode from "../nodes/TraitNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { instantiate_generic_type, type_mentions_names } from "./check_function_call_node.ts";
import check_node from "./check_node.ts";
import { resolve_struct_field_types } from "./check_struct_node.ts";
import { synthesize_auto_inits } from "./check_struct_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import add_visible_struct from "./utils/add_visible_struct.ts";
import { materialize_result_anon_slots } from "./utils/anon_enum.ts";
import { BOX_MARKER } from "./utils/box.ts";
import { summarize_functions } from "./utils/callee_effects.ts";
import { rewrite_meta_name_chains, expand_file_scope_pragmas } from "./utils/comptime.ts";
import { synthesize_copy_methods } from "./utils/copy_synthesis.ts";
import { synthesize_enum_methods } from "./utils/enum_methods.ts";
import { shown_errors } from "./utils/error_member.ts";
import { add_visible_function } from "./utils/functions_named.ts";
import { forget_globals_after_destroy } from "./utils/global_facts.ts";
import { check_global_order } from "./utils/global_order.ts";
import { package_of } from "./utils/is_visible.ts";
import { check_reserved_marker_name } from "./utils/marker_traits.ts";
import materialize_type from "./utils/materialize_type.ts";
import {
	finisher_list,
	must_end_element,
	must_end_struct,
	never_falls_through,
	report_unended,
} from "./utils/must_end.ts";
import { decl_namespace, namespace_label } from "./utils/namespaces.ts";
import { register_foreign_for_ownership } from "./utils/ownership.ts";
import { is_owning_struct_type_requiring_move } from "./utils/ownership.ts";
import resolve_declared_type, { resolve_type_arg_names } from "./utils/resolve_declared_type.ts";
import { split_append } from "./utils/split_append.ts";
import { split_swaps } from "./utils/split_swaps.ts";
import { bind_trait_defaults_for_all } from "./utils/trait_defaults.ts";
import { reject_comma_bounds } from "./utils/type_bounds.ts";
import type_name from "./utils/type_name.ts";
import { visible_types_changed } from "./utils/visible_types_changed.ts";

export default function check_block_node(node: BlockNode, status: CheckStatus) {
	const names = gather_structs(node, status);

	// FILE scope: expand declaration-generating `#for` loops NOW, before the
	// extension merge below. A generated `extend struct #{t.name}` must be in
	// the statement list when apply_extensions runs — a walk-time expansion
	// (what body loops do) would leave the target already checked, so the
	// merged methods would never be checked or emitted. Generated
	// declarations register in expansion order, so a later loop's reflection
	// sees an earlier loop's generated types.
	if (node.node_type === "root") {
		expand_file_scope_pragmas(node, status, (generated) =>
			gather_declarations(generated, node, status, names),
		);
	} else if (node.statements.some((s) => s.node_type === "pragma_for")) {
		// A BODY-scope loop whose arm holds only declarations generates them
		// just as a file-scope one does (a whole program nested in a function
		// keeps working): expand it now, flat, so the generated functions and
		// types register with the body's own and a generated `extend` is
		// merged below. The declaring function goes on the stack so the
		// iterable's reflection sees this scope's types; each generated type
		// is labelled apart from same-named types in other scopes (its name
		// was a template when the program's type names were counted).
		const push = node.node_type === "func" && !status.stack.includes(node);
		if (push) status.stack.push(node);
		expand_file_scope_pragmas(
			node,
			status,
			(generated) => {
				const counts = status.type_name_counts;
				for (const decl of generated) {
					if (!["struct", "enum", "bitset", "trait"].includes(decl.node_type)) continue;
					const name = (decl as unknown as { name: string }).name;
					if (counts) counts.set(name, (counts.get(name) ?? 0) + 2);
				}
				gather_declarations(generated, node, status, names);
				// An `extend` of a type declared OUTSIDE this body would
				// merge after its target was checked: never emitted.
				for (const decl of generated) {
					if (decl.node_type !== "extend") continue;
					if (names.structs.has((decl as ExtendNode).name)) continue;
					add_error(
						status,
						"generated_extend_not_merged",
						`an 'extend' generated by a '#for' at body scope is never merged — put the '#for' at file scope`,
						decl.start,
					);
				}
			},
			true,
		);
		if (push) status.stack.pop();
	}

	// Pre-register root-level `foreign func` declarations so ANY earlier code
	// (user structs checked before the appended library) can resolve calls to
	// them. The foreign adapter label (`foreign_<name>`) and the ownership
	// classifier (a `#destroy` that calls an foreign releases a resource) both
	// depend on the call's resolved function being findable regardless of
	// statement order — struct TYPES get the same treatment via
	// gather_structs. check_function_node still checks each foreign in
	// statement order; the duplicate registration is harmless (findLast).
	if (node.node_type === "root") {
		for (const child of node.statements) {
			if (child.node_type === "func" && (child as FunctionNode).is_foreign) {
				add_visible_function(child as FunctionNode, status);
				register_foreign_for_ownership(child as FunctionNode);
			}
		}
	}

	// Merge each `extend struct/class Name { ... }` block's methods into the
	// named target struct, so the upcoming statement-order walk checks them
	// (and the build emits them) exactly like methods declared in the body.
	// Runs after gather_structs so the target is registered regardless of
	// source order, and regardless of whether the extend sits before or after
	// the struct (or extends a library type appended after user source).
	apply_extensions(node, status);

	// Every trait is known now, and nothing generic has been used yet.
	for (const child of node.statements) {
		if (child.node_type !== "func" && child.node_type !== "struct") continue;
		const generic = child as FunctionNode | StructNode;
		reject_comma_bounds(generic, status);
		for (const func of (generic as StructNode).functions ?? []) reject_comma_bounds(func, status);
	}

	// Every type is registered and labelled now: resolve each signature's
	// relabelled type names in its own namespace, so a call checked before
	// its callee sees the declaration the callee means.
	if (node.node_type === "root") resolve_signature_type_names(node, status);
	else if (names.structs.size || names.traits.size || names.enums.size || names.bitsets.size) {
		// The same for a function body that declares its own types: a local
		// function's `out List<S>` must name this scope's `S`, which a sibling
		// scope's struct of the same name relabels apart (`second_S`). Left
		// bare, the deferred return below specialized a stray `List_S` over a
		// type C never declares.
		const push = node.node_type === "func" && !status.stack.includes(node);
		if (push) status.stack.push(node);
		resolve_signature_type_names(node, status, true);
		if (push) status.stack.pop();
	}

	// At the root, pre-register every top-level `const` so its name is visible
	// to functions compiled earlier in statement order — mirroring how
	// `gather_structs` exposes types. Without this, a `const` declared in an
	// imported library (appended after the user source) is unreachable from
	// `main`, surfacing as "Unknown value: NAME". The full entry (borrow info,
	// flow bounds, …) is recomputed when the declaration is checked in
	// statement order; this placeholder only carries the type so the name
	// resolves.
	if (node.node_type === "root") {
		gather_top_level_consts(node, status);
		// Resolve inferred struct field types upfront so they're visible to
		// functions checked before the struct that declares them (notably user
		// code that runs before the appended System library).
		resolve_struct_field_types(status);
	} else if (names.structs.size) {
		// A block-local struct (declared in a function body) gets the same
		// upfront field typing, so a sibling function checked before it
		// sees its inferred fields and a return type specialized over it
		// is sized correctly. Selected by emission name, not by
		// `names.structs`: those are source names, and a struct whose name a
		// sibling scope shares was relabelled (`run_S`) at gather time. The
		// declaring function goes on the stack so a field naming a relabelled
		// sibling resolves to this scope's declaration.
		const push = node.node_type === "func" && !status.stack.includes(node);
		if (push) status.stack.push(node);
		resolve_struct_field_types(status, names.struct_labels, true);
		if (push) status.stack.pop();
	}
	for (const func of names.deferred_returns ?? []) {
		if (!type_mentions_names(func.return_type, func.type_params)) {
			instantiate_generic_type(func.return_type, status);
		}
	}
	names.deferred_returns = null;

	// Pre-synthesize every struct's auto `#init` so a constructor call in a
	// function checked BEFORE the struct resolves (the old synthesis ran at
	// parse time; the stage-3 move to check_struct_node put it after
	// expansion, and `Regex`'s forward `RxProg()` calls caught the gap).
	// check_struct_node re-synthesizes after member expansion when the
	// member list changed (see build_auto_init).
	const types_changed = visible_types_changed(status);
	if (types_changed) synthesize_auto_inits(status);

	// Bind the trait reflection defaults (`Stringable`/`Equatable`/`Hashable`
	// — the derive traits' `#for`-based default bodies, utils/trait_defaults.ts)
	// and synthesize `copy` for eligible mv value structs (utils/copy_synthesis.ts).
	// Both run in every block (after gather_structs) so structs declared inside
	// a function body are covered too, and BEFORE the walk so a field whose
	// type is a later-declared struct resolves against that struct's bound
	// clone. Like the auto `#init`, a hand-written method always wins, and the
	// "already has function" guards make both idempotent across nested blocks.
	if (types_changed) synthesize_copy_methods(status);
	// Enum methods: hoist body-declared methods to free functions and derive
	// `copy` / `to_string` / `hash` (utils/enum_methods.ts).
	if (types_changed) {
		synthesize_enum_methods(node, status, (generated) =>
			gather_declarations(generated, node, status, names),
		);
	}
	// A function body's own types are visible only while it is on the
	// stack: the bound defaults' `META.info(#self)` chains (and the body's
	// own chains below) resolve against them.
	const push_body = node.node_type === "func" && !status.stack.includes(node);
	if (push_body) status.stack.push(node);
	if (types_changed) bind_trait_defaults_for_all(status);

	// Compile-time `META.info(T).name` chains (stage 2) resolve to string
	// literals before the walk — including inside re-checked specialization
	// clones, which run their own check_block_node. Unbound generic T is
	// skipped here; the specialization's pass handles it.
	rewrite_meta_name_chains(node.statements, status);
	if (push_body) status.stack.pop();

	if (node.node_type === "root") {
		summarize_functions(status);
		check_global_order(node as RootNode, status);
	}

	// The arm of an if/switch/match EXPRESSION yields its last `let`
	// statement (a `->` value): that value is used — bound, returned,
	// passed — not discarded.
	const parent = status.stack[status.stack.length - 1] as
		| { node_type: string; is_statement?: boolean; in_statement_position?: boolean }
		| undefined;
	// An `async` expression's block yields its final `let` (async_value.ts).
	const yields_last =
		node.node_type === "async_block" ||
		(node.node_type === "branch" &&
			((parent?.node_type === "switch" && !parent.is_statement) ||
				((parent?.node_type === "if" || parent?.node_type === "match") &&
					!parent.in_statement_position)));
	const last = node.statements[node.statements.length - 1];
	status.scope_depth++;
	status.stack.push(node);
	// Bindings this block declares start here (a function body's own
	// parameters start at function_value_base) — see utils/must_end.ts.
	const block_value_base = status.values.length;
	const exit_value_base = node.node_type === "func" ? status.function_value_base : block_value_base;
	if (node.node_type === "while" || node.node_type === "for") {
		status.loop_value_base = block_value_base;
	}
	if (node.node_type === "func") status.function_body_depth = status.scope_depth;
	for (let i = 0; i < node.statements.length; i++) {
		const pieces = split_append(node.statements[i], status);
		if (pieces) node.statements.splice(i, 1, ...pieces);
		const child = node.statements[i];
		// Hoisted ELEMENT-BORROW receiver temps registered by this statement
		// revert on any mutation inside it (a ref-self call rooted at the
		// temp or at its container — see revert_hoisted_element_borrows).
		// The window is the statement: once the child completes, its temps
		// are dead and their registry entries are dropped here (access nodes
		// never push onto status.stack, so a nested access's
		// promote_allocations fires mid-statement and must NOT be the
		// cleanup point).
		const borrows_before = status.hoisted_element_borrows?.size ?? 0;
		const swaps = split_swaps(child, status);
		if (swaps.length) {
			node.statements.splice(i, 0, ...swaps);
			i += swaps.length;
			for (const step of swaps) check_node(step, status);
		}
		check_node(child, status);
		const hoisted = status.hoisted_element_borrows;
		if (hoisted && hoisted.size > borrows_before) {
			const keys = [...hoisted.keys()];
			for (const key of keys.slice(borrows_before)) hoisted.delete(key);
		}
		if (!(yields_last && child === last && child.node_type === "let")) {
			check_checked_enum_discard(child, status);
		}
		auto_discard_task(node, child, status);
	}
	// Falling off the end: a value with no implicit ending must have reached
	// a finisher (or been moved on) on every path.
	if (node.node_type !== "root" && !never_falls_through(node.statements)) {
		report_unended(status.values.slice(exit_value_base), status, node.start, "scope");
	}
	status.stack.pop();
	status.scope_depth--;
	if (node.node_type !== "root" && node.node_type !== "func") forget_globals_after_destroy(status);

	hoist_discarded_class_results(node, status);
	scope_owned_discards(node, status);
}

/**
 * A `checked` enum or bitset's values may not be silently discarded: a
 * statement-position call (`f.close()`, `File.write_all(...)`) whose result
 * type is a checked type is a compile error. Bind the value
 * (`var _ = f.close()`) or match on it — ignoring is fine, it just has to be
 * deliberate. Runs after `check_node` so the call's result `type` is
 * resolved. Declarations, assignments, returns and match scrutinees are all
 * uses and never reach this.
 */
function check_checked_enum_discard(child: BaseNode, status: CheckStatus) {
	// Statement-position calls arrive in three shapes: a bare `f(...)` is a
	// func_call; `a.b(...)` and `File.delete(...)` are an access node wrapping
	// the call (the "(" tail is folded into parse_access). A `let`-prefixed
	// expression evaluates and discards, so its wrapped call counts too.
	let node: BaseNode = child;
	if (node.node_type === "let") node = (node as LetNode).value;
	let call: BaseNode | undefined;
	if (node.node_type === "func_call" || node.node_type === "access_func") {
		call = node;
	} else if (node.node_type === "access") {
		const inner = (node as AccessNode).access;
		if (inner?.node_type === "access_func") call = inner;
	}
	if (!call) return;
	// A spawned fallible call drops its error just as surely as a direct one:
	// a statement `.start()` / `pool.start(...)` discards the Task that holds
	// the result, and `.detach()` never yields one.
	if (
		call.node_type === "access_func" &&
		(call as AccessFunctionCallNode).name === "detach" &&
		node.node_type === "access"
	) {
		const receiver = ((node as AccessNode).target as { type?: Type }).type;
		const detached = spawn_checked_result(receiver, status);
		if (detached) {
			add_error(
				status,
				"detach_discards_result",
				`\`.detach()\` discards the task's ${checked_type_display_name(detached, receiver!, status)} result; use \`.start()\` and handle \`.result()\` instead`,
				child.start,
			);
			return;
		}
	}
	const type = (call as AccessFunctionCallNode | FunctionCallNode).type;
	if (!type?.name) return;
	const dropped = spawn_checked_result(type, status);
	if (dropped) {
		add_error(
			status,
			"task_result_discarded",
			`The task's ${checked_type_display_name(dropped, type, status)} result is discarded; keep the Task and handle \`.result()\` (or \`var _ = …\` to ignore it)`,
			child.start,
		);
		return;
	}
	const checked_enum = status.enums.find((e) => e.checked && e.name === type.name);
	const checked_bitset = checked_enum
		? undefined
		: status.bitsets.find((b) => b.checked && b.name === type.name);
	if (!checked_enum && !checked_bitset) return;
	add_error(
		status,
		"checked_value_discarded",
		`Value of checked ${checked_enum ? "enum" : "bitset"} ${checked_type_display_name(checked_enum ?? checked_bitset!, type, status)} is discarded; bind it (e.g. \`var _ = …\`) or match on it`,
		child.start,
	);
}

/**
 * `var _ = spawn ...` deliberately ignores a fallible task's error: follow the
 * binding with `_.discard()` so the Task's #destroy won't report a failure
 * nobody read (see Task.discard). The inserted statement is checked by the
 * caller's loop, which walks the live statement list.
 */
function auto_discard_task(block: BlockNode, child: BaseNode, status: CheckStatus) {
	if (child.node_type !== "declare") return;
	const decl = child as DeclarationNode;
	if (!decl.name.startsWith("_disc_") || !decl.value) return;
	const type = decl.type;
	if (!type?.name) return;
	const is_task =
		type.name === "Task" ||
		structs_named(status.structs, type.name).some((s) => s.is_library && s.generic_name === "Task");
	if (!is_task || !spawn_checked_result(type, status)) return;
	const index = block.statements.indexOf(child);
	if (index < 0) return;
	const start = decl.start;
	block.statements.splice(
		index + 1,
		0,
		new AccessNode(
			start,
			new ValueNode(start, decl.name),
			new AccessFunctionCallNode(start, "discard", new Type(""), []),
		),
	);
}

/**
 * The checked result enum (e.g. `Result<int, E>`) carried by a library
 * `Task<T>`, `Thread<T>` or `Coroutine<T>` type, if any. The type arrives
 * either generic with its argument (`Task` + `UnitResult_E`) or as a mono.
 */
function spawn_checked_result(type: Type | undefined, status: CheckStatus): EnumNode | undefined {
	if (!type?.name) return undefined;
	const spawn_types = ["Task", "Thread", "Coroutine"];
	let arg: string | undefined;
	if (spawn_types.includes(type.name)) {
		arg = type.type_args?.[0]?.name;
	} else if (spawn_types.some((t) => type.name.startsWith(t + "_"))) {
		const mono = structs_named(status.structs, type.name).find((s) => s.is_library);
		if (mono?.generic_name && spawn_types.includes(mono.generic_name)) {
			arg = mono.source_type_args?.[0]?.name;
		}
	}
	return arg ? status.enums.find((e) => e.checked && e.name === arg) : undefined;
}

/**
 * Render a checked enum/bitset result type for the discard error message,
 * preferring the generic template's spelling (`Result<int, string>`) over the
 * monomorphized name (`Result_int_string`). Bitsets are never generic.
 */
function checked_type_display_name(
	en: EnumNode | BitsetNode,
	type: Type,
	status: CheckStatus,
): string {
	if (en.node_type === "enum") {
		const e = en as EnumNode;
		if (e.template_name && e.template_args?.length) {
			return `${e.template_name}<${e.template_args.map((a) => shown_errors(a, status)).join(", ")}>`;
		}
	}
	return type_name(type);
}

/**
 * Push placeholder `status.values` entries for non-primitive top-level
 * `const` declarations (e.g. geometry-type constants like `DEFAULT_PARAMS`).
 *
 * These are the same declarations the build pass inlines at every use site
 * (see `top_level_consts` in `BuildStatus`); without this pre-registration
 * they would be unreachable from `main`, which is compiled before the
 * library source that declares them. Primitive-typed module-level
 * declarations (ints, floats, …) are left for the normal statement-order walk
 * — they were already reachable as forward-declared file-scope globals, and
 * pre-registering them would falsely trip the "Parameter already declared"
 * guard when a function param shadows the module-level name.
 *
 * `is_set` matches the entry the statement-order walk would later push (true
 * iff the declaration has an initializer) because some lookups
 * (`check_assignment_node`'s const-assignment guard) use `Array.find` rather
 * than `findLast` and would otherwise see the placeholder.
 */
/**
 * Push placeholder `status.values` entries for every top-level `const`
 * declaration (e.g. geometry-type constants like `DEFAULT_PARAMS`, or
 * primitive sentinels like `ALIGN_CENTER` / `INF`), and for every top-level
 * `var` too: a function declared above a root `var` — including one in a
 * child-namespace file, which is joined at its `import` line — must see the
 * global like it sees a root function.
 *
 * These are the same declarations the build pass either inlines at every use
 * site (non-primitives; see `top_level_consts` in `BuildStatus`) or
 * forward-declares as `foreign` file-scope globals (primitives; see
 * `build_block_node`). Without this pre-registration they would be
 * unreachable from `main`, which is compiled before the library source that
 * declares them — surfacing as "Unknown value: NAME". The full entry (borrow
 * info, flow bounds, `const_value`, …) is recomputed when the declaration is
 * checked in statement order; this placeholder only carries the type so the
 * name resolves.
 *
 * A function parameter may shadow a global (`check_function_parameter_node`),
 * so pre-registering them is safe.
 *
 * `is_set` matches the entry the statement-order walk would later push (true
 * iff the declaration has an initializer) because some lookups
 * (`check_assignment_node`'s const-assignment guard) use `Array.find` rather
 * than `findLast` and would otherwise see the placeholder.
 */
function gather_top_level_consts(block: BlockNode, status: CheckStatus) {
	const seen = new Set<string>();
	const candidates: DeclarationNode[] = [];
	for (const child of block.statements) {
		if (child.node_type !== "declare") continue;
		const decl = child as DeclarationNode;
		if (decl.declaration !== "const" && decl.declaration !== "var") continue;
		if (!decl.name) continue;
		if (seen.has(decl.name)) continue;
		seen.add(decl.name);
		candidates.push(decl);
	}
	infer_const_decl_types(candidates, status);
	for (const decl of candidates) {
		if (!decl.type?.name) continue;
		if (decl.type.is_array) continue;
		status.values.push({
			declaration: decl.declaration as "const" | "var",
			name: decl.name,
			type: decl.type,
			is_set: !!decl.value,
			start: decl.start,
			constraint: decl.constraint,
			is_global: true,
		});
	}
}

/**
 * Give every root-level `const` a declared type BEFORE the statement walk,
 * so a const declared BELOW its first use resolves like a free function
 * (which hoists across the whole file). Parse can only infer the type when
 * the initializer is a bare literal; a composed chain (`const TAG = "<" +
 * TAG_NAME + ">"`, the allmark htmlPatterns shape) stayed typeless and its
 * use-above-declaration failed with "Unknown value".
 *
 * The inference iterates until nothing new is derivable, so a chain may
 * reference consts declared BELOW itself too. Recognized initializers:
 * literals, references to other (typed) consts, arithmetic/concat
 * operations (the result type is the left operand's, mirroring
 * check_operation_node), constructor calls, and a `.copy()` of any of these.
 * Anything else (function calls) keeps today's behavior: annotate the type or
 * declare before use.
 */
function infer_const_decl_types(decls: DeclarationNode[], status: CheckStatus) {
	const known = new Map<string, Type>();
	for (const decl of decls) {
		if (decl.type?.name) known.set(decl.name, decl.type);
	}
	let progress = true;
	while (progress) {
		progress = false;
		for (const decl of decls) {
			if (decl.type?.name) continue;
			const inferred = infer_const_expr_type(decl.value, known, status);
			if (!inferred) continue;
			decl.type = inferred;
			known.set(decl.name, inferred);
			progress = true;
		}
	}
}

function infer_const_expr_type(
	node: BaseNode | undefined,
	known: Map<string, Type>,
	status: CheckStatus,
): Type | undefined {
	if (!node) return undefined;
	if (node.node_type === "grouped") {
		return infer_const_expr_type((node as unknown as { value: BaseNode }).value, known, status);
	}
	if (node.node_type === "value") {
		const raw = (node as { value?: string }).value;
		if (typeof raw !== "string") return undefined;
		if (raw.startsWith('"')) return new Type("string", true);
		if (raw === "true" || raw === "false") return new Type("bool", true);
		if (raw.startsWith("'") && raw.endsWith("'")) return new Type("char", true);
		if (is_int_literal(raw)) return new Type("int", true);
		if (/^(\+|-)*\d+.\d+([eE](\+|-)?\d+)?$/.test(raw) || /^(\+|-)*\d+[eE](\+|-)?\d+$/.test(raw))
			return new Type("float", true);
		const declared = known.get(raw);
		if (declared) return declared;
		return undefined;
	}
	if (node.node_type === "op") {
		const op = node as unknown as { op: string; left_value: BaseNode };
		// A comparison or logical operator yields bool, whatever its operands
		// (`Version(1) < Version(2)` is not a Version).
		if (["==", "!=", "<", "<=", ">", ">=", "&&", "||", "!"].includes(op.op)) {
			return new Type("bool");
		}
		return infer_const_expr_type(op.left_value, known, status);
	}
	if (node.node_type === "access") {
		const { access, target } = node as AccessNode;
		const is_copy =
			access.node_type === "access_func" && (access as AccessFunctionCallNode).name === "copy";
		return is_copy ? infer_const_expr_type(target, known, status) : undefined;
	}
	if (node.node_type === "func_call") {
		// A constructor call `Name(...)` for a known struct yields that
		// struct's value. A generic one says which when its type arguments are
		// written: `Pool<int>()` is what `Pool<int>` before the name declares.
		const call = node as FunctionCallNode;
		const target = structs_named(status.structs, call.name).find((s) => !s.is_simple_type);
		if (!target) return undefined;
		const given = call.type_args_from_expected ? 0 : (call.type_args?.length ?? 0);
		if (target.type_params.length !== given) return undefined;
		const type = new Type(target.name);
		if (given) type.type_args = call.type_args!.map(clone_type);
		return type;
	}
	return undefined;
}

/**
 * A bare statement that constructs (or obtains) a class instance without
 * binding it to a variable would leak: classes are heap-allocated and freed
 * by the mv variable's scope-exit cleanup, so an unbound instance is
 * never reclaimed. Hoist such a statement into an anonymous
 * `var T _disc_N = <call>` so the existing scope-exit reclamation frees it
 * (running its `#destroy` and field destroys first).
 *
 * STRUCT_PLAN_3 Phase R: the same logic covers OWNING STRUCTS whose
 * ownership a scope-exit destroy actually reclaims (a resource-releasing
 * `#destroy`, or mv fields — e.g. a discarded `Thread(...).start()`
 * Task handle leaks its future reference unless destroyed).
 *
 * Free functions and constructors returning a class always yield an owned
 * value. Method calls are hoisted only when they have an owned (`mv out T`)
 * return — a borrowed return (e.g. `list.at(0)`) is owned by its receiver and
 * must NOT be freed here.
 */
export function hoist_discarded_class_results(block: BlockNode, status: CheckStatus) {
	for (let i = 0; i < block.statements.length; i++) {
		const child = block.statements[i];
		report_discarded_unended(child, status);
		const result_type = discarded_class_result_type(child, status);
		if (!result_type) continue;
		const original = child as DeclarationNode["value"] & {
			allocations?: DeclarationNode[];
		};
		const decl = new DeclarationNode(
			child.start,
			"private",
			"var",
			`_disc_${status.var_name_counter.value++}`,
			clone_type(result_type),
			original,
		);
		// The call's hoisted param temporaries (if any) were attached to it by
		// promote_allocations (its parent was this block). Move them onto the
		// wrapping declaration so build_node emits them first — the constructor
		// declaration path doesn't recurse through build_node on its value, so
		// leaving them on the call would drop them.
		if (original.allocations) {
			decl.allocations = original.allocations;
			original.allocations = undefined;
		}
		block.statements[i] = decl;
	}
}

/**
 * A bare statement whose value must be finished (its type has finishers and
 * no `#destroy`) silently drops it: finish it, or discard it on purpose with
 * `_ = …`.
 */
function report_discarded_unended(child: BlockNode["statements"][number], status: CheckStatus) {
	if (child.node_type !== "func_call" && child.node_type !== "access") return;
	if (child.node_type === "access" && (child as AccessNode).access.node_type !== "access_func") {
		return;
	}
	const t =
		child.node_type === "access"
			? ((child as AccessNode).access as { type?: Type })?.type
			: (child as { type?: Type }).type;
	if (status.is_library_instance) return;
	const element = must_end_element(t, status);
	if (element) {
		add_error(
			status,
			"value_not_finished",
			`This list of ${element.name} is dropped without finishing what is in it — loop over it with 'for mv x of …', or discard it on purpose with '_ = …'`,
			child.start,
		);
		return;
	}
	const struct = must_end_struct(t, status);
	if (!struct) return;
	add_error(
		status,
		"value_not_finished",
		`This ${struct.name} is dropped without being finished — call ${finisher_list(struct)} on it, or discard it on purpose with '_ = …'`,
		child.start,
	);
}

function discarded_class_result_type(
	child: BlockNode["statements"][number],
	status: CheckStatus,
): Type | undefined {
	// The call's result type lives on the call node itself: a free function
	// call carries it as `node.type`, while a method call (`access`/access_func)
	// carries it on the inner `access.type` (the wrapping AccessNode has none).
	const t =
		child.node_type === "access"
			? ((child as AccessNode).access as { type?: Type })?.type
			: (child as { type?: Type }).type;
	if (!t?.name || t.name === "void") return undefined;
	const struct = structs_named(status.structs, t.name).at(0);
	const is_class = !!struct?.is_class;
	const is_owning =
		!is_class && !!struct && is_owning_struct_type_requiring_move(new Type(struct.name), status);
	if (!is_class && !is_owning) return undefined;
	if (child.node_type === "func_call") return t;
	if (
		child.node_type === "access" &&
		(child as AccessNode).access.node_type === "access_func" &&
		((child as AccessNode).access as AccessFunctionCallNode).owned_return
	) {
		return t;
	}
	return undefined;
}

/**
 * A discarded owned value is destroyed where it is discarded, not at the end
 * of the enclosing scope: `var _ = list.remove_at(i)`, `var _ = mv conn` and a
 * bare `make_owned()` statement (hoisted above into `_disc_N`) each run the
 * value's `#destroy` right after the statement. Each such `_disc_N`
 * declaration — with the `.discard()` call `auto_discard_task` put after a
 * discarded fallible Task — is wrapped in a nested block, whose closing brace
 * is the existing block-exit destroy. Values with nothing to release keep
 * their plain declaration.
 */
function scope_owned_discards(block: BlockNode, status: CheckStatus) {
	if (block.node_type === "root") return;
	const statements = block.statements;
	for (let i = 0; i < statements.length; i++) {
		const child = statements[i];
		if (child.node_type !== "declare") continue;
		const decl = child as DeclarationNode;
		if (!decl.name.startsWith("_disc_") || !discard_needs_destroy(decl.type, status)) continue;
		const inner: BaseNode[] = [decl];
		const next = statements[i + 1];
		if (
			next?.node_type === "access" &&
			(next as AccessNode).target.node_type === "value" &&
			((next as AccessNode).target as ValueNode).value === decl.name
		) {
			inner.push(next);
		}
		statements.splice(i, inner.length, new NestedBlockNode(decl.start, inner));
	}
}

function discard_needs_destroy(t: Type | undefined, status: CheckStatus): boolean {
	if (!t?.name || t.name === "void" || t.is_ref) return false;
	const struct = structs_named(status.structs, t.name).at(0);
	if (!struct) return false;
	return !!struct.is_class || is_owning_struct_type_requiring_move(new Type(struct.name), status);
}

function clone_type(t: Type): Type {
	const c = new Type(t.name, t.is_static, t.is_array, t.length);
	c.is_ref = t.is_ref;
	c.is_nullable = t.is_nullable;
	c.type_args = t.type_args;
	return c;
}

/**
 * STRUCT_PLAN_3 R tranche 4 — `Box<T>` is DECLARED as `mv struct` (the
 * `class` keyword is retiring), but its runtime representation is unchanged:
 * one pointer to a heap wrapper holding the value inline (B6's null-pointer
 * lowering for `Box<T>?` rides it). Stamp the wrapper's `is_class` here at
 * gather time — user code is checked before the appended library, and
 * `monomorphize` copies the flag into the `Box_<T>` monos — so every
 * downstream consumer (`is_box_type`, layout, destroy, mv rules) sees the
 * same representation truth the `class` spelling used to declare. The
 * declared `is_owning` flag coexists: it is the move-only marker; `is_class`
 * is the storage shape.
 */
function stamp_box_wrapper_representation(struct: StructNode): void {
	if (!struct.traits.includes(BOX_MARKER)) return;
	// Stamped whatever the shape: a malformed conformer is an error where it
	// conforms (check_box_referable_shape), never a silent non-box. The
	// template keeps the marker so the conformance checks (visibility,
	// arity, shape) see it; its monos drop it (monomorphize) — a wrapper has
	// no trait table — and carry the flag instead.
	struct.is_class = true;
	struct.is_box_wrapper = true;
}

/**
 * Per-namespace function tables: whether a free function may share its name
 * with an already-gathered one because the two live in different namespaces
 * (`Neon::report` and `Neon::Sub::report`, or a user `func hex_digit` next to
 * System's unexported helper). Each caller then resolves the nearest one
 * (find_free_function), and the user-side participants — plus any non-`pub`
 * library one — take a namespace-qualified emission label so the symbols
 * don't clash. Two in the SAME namespace are a duplicate.
 */
function separate_namespace_function(func: FunctionNode, status: CheckStatus): boolean {
	const ns = decl_namespace(func);
	if (ns === undefined) return false;
	const others = status.functions.filter(
		(f) => f.name === func.name && f !== func && !f.params?.[0]?.is_self_param,
	);
	if (others.length === 0) return false;
	for (const other of others) {
		const other_ns = decl_namespace(other);
		if (other_ns === undefined || other_ns === ns) return false;
	}
	const library_count = [func, ...others].filter((f) => f.is_library).length;
	for (const f of [func, ...others]) {
		if (f.is_library && f.visibility === "pub") continue;
		const prefix = `${namespace_label(decl_namespace(f)!)}__`;
		if (library_count > 1) f.prebuilt_label = undefined;
		if (f.label_name?.startsWith(prefix)) continue;
		if (f.is_library && library_count === 1) f.prebuilt_label = f.label_name ?? f.name;
		f.label_name = `${prefix}${f.label_name ?? f.name}`;
	}
	return true;
}

interface BlockNames {
	structs: Set<string>;
	traits: Set<string>;
	functions: Set<string>;
	enums: Set<string>;
	bitsets: Set<string>;
	// While gathering: functions whose generic return type waits for
	// `resolve_struct_field_types` before it is instantiated (null once
	// flushed — later gathers instantiate at once).
	deferred_returns?: FunctionNode[] | null;
	// Non-library struct names gathered here (see type_names_user_struct).
	user_structs: Set<string>;
	// A function body's enum and bitset names (see type_names_user_struct).
	local_types?: Set<string>;
	// The struct nodes gathered here, under their (possibly relabelled)
	// emission names.
	struct_labels: Set<string>;
}

/**
 * Whether a type argument of `type` (at any depth) names a non-library
 * struct gathered in this block. Only those wait for field typing: deferring
 * library returns would reorder library monomorphizations, which an untyped
 * generic call (`Array.with(x, n)`) falls back on.
 */
function type_names_user_struct(type: Type | undefined, names: BlockNames): boolean {
	if (!type) return false;
	// An array of a body's enum (`out Array<Color?>` is a `Color` heap
	// array) instantiates `Array<Color>` itself.
	if (names.local_types?.has(type.name)) return true;
	const nested = [...(type.type_args ?? []), ...(type.tuple_types ?? [])];
	if (type.elem) nested.push(type.elem);
	// A type argument may already name the struct's label (`main_ErrorDef`,
	// resolved at gather when a sibling scope shares the source name).
	return nested.some(
		(t) =>
			names.user_structs.has(t.name) ||
			!!names.struct_labels?.has(t.name) ||
			!!names.local_types?.has(t.name) ||
			type_names_user_struct(t, names),
	);
}

function gather_structs(block: BlockNode, status: CheckStatus): BlockNames {
	const names: BlockNames = {
		structs: new Set<string>(),
		traits: new Set<string>(),
		functions: new Set<string>(),
		enums: new Set<string>(),
		bitsets: new Set<string>(),
		user_structs: new Set<string>(),
		struct_labels: new Set<string>(),
		deferred_returns: [],
	};
	// A body's enum or bitset in a signature's type argument
	// (`out Array<Color?>`) waits too: its name may be relabelled apart from
	// a sibling scope's `Color`, which resolve_signature_type_names fixes
	// before the deferred instantiation.
	if (block.node_type !== "root") {
		for (const stmt of block.statements) {
			if (stmt.node_type !== "enum" && stmt.node_type !== "bitset") continue;
			names.local_types ??= new Set();
			names.local_types.add((stmt as EnumNode | BitsetNode).name);
		}
	}
	gather_declarations(block.statements, block, status, names);
	return names;
}

/**
 * Register one statement list's types/functions. Split out of
 * `gather_structs` so FILE-scope `#for` output can be registered in
 * expansion order against the same duplicate-name tracker, with the same
 * labels/scoping the hand-written declarations got.
 */
function gather_declarations(
	statements: BaseNode[],
	block: BlockNode,
	status: CheckStatus,
	names: BlockNames,
): void {
	for (let node of statements) {
		switch (node.node_type) {
			case "struct": {
				const struct = node as StructNode;
				check_reserved_marker_name(struct, status);
				if (names.structs.has(type_key(struct, block))) {
					add_error(
						status,
						"struct_already_declared",
						`Struct already declared: ${struct.name}`,
						struct.start,
					);
				} else {
					names.structs.add(type_key(struct, block));
					assign_namespace_type_label(struct, block, status);
					assign_reserved_type_label(struct, block, status);
					if (!struct.is_library) names.user_structs.add(struct.name);
					assign_type_label(struct, block, status);
					names.struct_labels.add(struct.name);
					struct.scope = status.stack.at(-1) || block;
					// Methods carry their owner from gather time (not first
					// check): a call resolved before the struct's own check
					// — user code precedes the library in the unit — needs
					// `func.scope` for namespace scoping (docs/SCOPING.md).
					for (const func of struct.functions) {
						if (!func.scope) func.scope = struct;
					}
					struct.is_generic = struct.type_params.length > 0;
					stamp_box_wrapper_representation(struct);
					status.types.push(struct.name);
					add_visible_struct(struct, status);
				}
				break;
			}
			case "trait": {
				const trait = node as TraitNode;
				check_reserved_marker_name(trait, status);
				if (names.traits.has(type_key(trait, block))) {
					add_error(
						status,
						"trait_already_declared",
						`Trait already declared: ${trait.name}`,
						trait.start,
					);
				} else {
					names.traits.add(type_key(trait, block));
					assign_namespace_type_label(trait, block, status);
					assign_reserved_type_label(trait, block, status);
					assign_type_label(trait, block, status);
					status.types.push(trait.name);
					status.traits.push(trait);
				}
				break;
			}
			case "func": {
				const func = node as FunctionNode;
				if (names.functions.has(func.name) && !separate_namespace_function(func, status)) {
					add_error(
						status,
						"function_already_declared",
						`Function already declared: ${func.name}`,
						func.start,
					);
				} else {
					names.functions.add(func.name);
					func.scope = status.stack.at(-1) || block;
					// Materialize tuple / anonymous enum return types upfront so
					// callers that are checked before this function (e.g. a
					// sibling file earlier in the concatenation) see the
					// resolved generated type, not the unmaterialized
					// `tuple`/`anon_enum` placeholder. Generic enum return
					// types (`out Result<int, string>`) are instantiated here
					// for the same reason — the annotation is rewritten to the
					// mono name, which callers match against.
					// ERRORS_PLAN composed sets / anonymous error sets: the
					// `! E1, E2` and `! [.case, ...]` forms put an anonymous
					// enum in a result slot (the success side may be one too,
					// e.g. `out [.ok, .redirect] ! [.notfound]`). Materialize
					// every anonymous argument BEFORE the signature so the
					// Result mono is created over the enum monos rather than
					// the raw placeholders, and stamp the E-side generated
					// node as the error side (composed vs anonymous).
					// The `T ! E` sugar's type args and error set name source
					// types: resolve them to their declarations' labels (a
					// program `error E` is labelled apart from System's `E`
					// type parameter, as are same-named types in other
					// namespaces) before the Result mono is made.
					// A body's function returning a generic over this body's
					// types (`out Result<int, FetchError>`) is instantiated
					// right below too: its arguments must name this scope's
					// (possibly relabelled) declarations by then.
					// The function's own type parameters shadow types, and
					// a generic over them (`out T ! E`) is no instantiation.
					const old_type_params = status.type_params;
					if (func.type_params?.length) {
						status.type_params = [...old_type_params, ...func.type_params];
					}
					if (
						func.returns_result ||
						(block.node_type === "func" &&
							(func.return_type?.type_args?.length || func.return_type?.tuple_types?.length))
					) {
						// A sibling nested type is visible only while its
						// declaring function is on the stack — gathering runs
						// with the block itself off it.
						const push_block = block.node_type === "func";
						if (push_block) status.stack.push(block);
						for (const arg of func.return_type?.type_args ?? []) {
							if (arg.name !== "anon_enum") resolve_type_arg_names(arg, status);
						}
						// A tuple's elements (`out [int, Result<string, FetchError>]`).
						for (const elem of func.return_type?.tuple_types ?? []) {
							if (elem.name !== "anon_enum") resolve_type_arg_names(elem, status);
						}
						for (const member of func.result_error_types ?? []) {
							if (member.name && member.name !== "?" && member.name !== "anon_enum") {
								resolve_type_arg_names(member, status);
							}
						}
						if (push_block) status.stack.pop();
					}
					materialize_result_anon_slots(func, status);
					// A generic function's tuple over its own parameters
					// (`out [A, B]`) materializes per specialization.
					if (!(
						func.return_type?.name === "tuple" &&
						type_mentions_names(func.return_type, func.type_params)
					))
						func.return_type = materialize_type(func.return_type, status);
					// A generic return type over a struct declared in this
					// block (`out List<ErrorDef>`) waits until the
					// struct field types are resolved: instantiating now would
					// specialize the raw `T_SIZE` strides against a struct
					// whose inferred `List<…>` fields are still untyped (each
					// counted as one word), undersizing every slot.
					if (names.deferred_returns && type_names_user_struct(func.return_type, names))
						names.deferred_returns.push(func);
					// A generic function's `out Box<T>` names its own parameter,
					// which isn't on the stack at gather time: each
					// specialization instantiates its concrete return instead.
					else if (!type_mentions_names(func.return_type, func.type_params)) {
						// (With the block on the stack: see `push_block` above.)
						const push_block = block.node_type === "func";
						if (push_block) status.stack.push(block);
						instantiate_generic_type(func.return_type, status);
						if (push_block) status.stack.pop();
					}
					status.type_params = old_type_params;
					assign_function_label(func, block, status);
					// The generic flag must be set at REGISTRATION, not only
					// when the function's own statement is checked: a caller
					// earlier in the source resolves the call through this
					// pre-registered node, and a falsy is_generic would send
					// it down the plain-call path (never specialized, then
					// emitted as a call to a function that is never defined).
					func.is_generic = func.type_params.length > 0;
					add_visible_function(func, status);
				}
				break;
			}
			case "enum": {
				const enum_node = node as EnumNode;
				check_reserved_marker_name(enum_node, status);
				if (names.enums.has(type_key(enum_node, block))) {
					add_error(
						status,
						"enum_already_declared",
						`Enum already declared: ${enum_node.name}`,
						enum_node.start,
					);
				} else {
					names.enums.add(type_key(enum_node, block));
					assign_namespace_type_label(enum_node, block, status);
					assign_reserved_type_label(enum_node, block, status);
					assign_type_label(enum_node, block, status);
					enum_node.is_generic = enum_node.type_params.length > 0;
					status.types.push(enum_node.name);
					status.enums.push(enum_node);
				}
				break;
			}
			case "bitset": {
				const bitset_node = node as BitsetNode;
				if (names.bitsets.has(type_key(bitset_node, block))) {
					add_error(
						status,
						"bitset_already_declared",
						`Bitset already declared: ${bitset_node.name}`,
						bitset_node.start,
					);
				} else {
					names.bitsets.add(type_key(bitset_node, block));
					assign_namespace_type_label(bitset_node, block, status);
					assign_reserved_type_label(bitset_node, block, status);
					assign_type_label(bitset_node, block, status);
					status.types.push(bitset_node.name);
					status.bitsets.push(bitset_node);
				}
				break;
			}
		}
	}
}

/**
 * The duplicate-declaration key for a type: per namespace at the root (two
 * namespaces may each declare a `Pair`), the bare name in a nested block.
 */
function type_key(node: { name: string; namespace?: string }, block: BlockNode): string {
	return block.node_type === "root" ? `${node.namespace ?? ""}::${node.name}` : node.name;
}

/**
 * Per-namespace type tables: a top-level USER type whose name another
 * namespace also declares gets a namespace-qualified emission name
 * (`Neon_Sub__Pair`) and keeps its `source_name`, so the build's flat,
 * name-keyed type table holds both. Lookups (resolve_declared_type) pick the
 * nearest namespace by source name. Library types keep their names: the
 * prebuilt System object refers to them.
 */
function assign_namespace_type_label(
	node: ScopedTypeNode & { namespace?: string; is_library?: boolean },
	block: BlockNode,
	status: CheckStatus,
) {
	if (block.node_type !== "root" || node.is_library || node.source_name) return;
	const namespaces = status.root_type_namespaces?.get(node.name);
	if (!namespaces || namespaces.size <= 1) return;
	const taken = status.type_emission_names;
	const source = node.name;
	const base = `${namespace_label(node.namespace ?? "")}__${source}`;
	let label = base;
	let suffix = 2;
	while (taken?.has(label) || status.types.includes(label)) label = `${base}_${suffix++}`;
	node.source_name = source;
	node.name = label;
	taken?.add(label);
}

/** Whether the native backends can't emit a user type under its own name. */
function has_reserved_name(node: ScopedTypeNode, status: CheckStatus): boolean {
	if (status.arch === "js" || node.is_library) return false;
	const members = (node.cases ?? []).map((c) => (typeof c === "string" ? c : c.name));
	return is_reserved_type(node.name, members);
}

/**
 * A top-level user type named like a C type, keyword or function (`struct
 * stat`) gets an escaped emission name and keeps its `source_name`, like the
 * namespace-qualified types above.
 */
function assign_reserved_type_label(node: ScopedTypeNode, block: BlockNode, status: CheckStatus) {
	if (block.node_type !== "root" || node.source_name || !has_reserved_name(node, status)) return;
	node.source_name = node.name;
	node.name = `${RESERVED_TYPE_PREFIX}${node.name}`;
	status.type_emission_names?.add(node.name);
}

/** A declared type node whose emission name may be scoped. */
interface ScopedTypeNode {
	name: string;
	source_name?: string;
	/** Emission label of the function whose body declares this type. */
	emission_scope?: string;
	is_library?: boolean;
	/** An enum's or bitset's cases. */
	cases?: (string | { name: string })[];
}

/**
 * Give a NESTED type declaration a scope-unique emission name when its source
 * name is declared more than once in the program (the build flattens every type
 * into one name-keyed table, so a same-named type in another function scope
 * would otherwise poison init/destroy dispatch and monomorphization), or when
 * C has a use for it. Top-level declarations keep their source name — only nested
 * ones are renamed, and only on an actual collision, so unique nested types (and
 * library types) are unchanged. The label is `<enclosing function label>_<source name>`, uniquified
 * against every assigned type emission name.
 */
function assign_type_label(node: ScopedTypeNode, block: BlockNode, status: CheckStatus) {
	const counts = status.type_name_counts;
	if (block.node_type === "root" || !counts) return;
	if ((counts.get(node.name) ?? 0) <= 1 && !has_reserved_name(node, status)) return;
	const taken = status.type_emission_names;
	if (!taken) return;
	const parent =
		block.node_type === "func"
			? (block as unknown as FunctionNode)
			: (status.stack.findLast((n) => n.node_type === "func") as FunctionNode | undefined);
	const source = node.name;
	const scope_key = parent?.label_name ?? parent?.name;
	const base =
		(counts.get(source) ?? 0) <= 1
			? `${RESERVED_TYPE_PREFIX}${source}`
			: `${scope_key ?? "nested"}_${source}`;
	let label = base;
	let suffix = 2;
	while (taken.has(label) || status.types.includes(label)) label = `${base}_${suffix++}`;
	node.source_name = source;
	node.name = label;
	node.emission_scope = scope_key;
	taken.add(label);
}

/**
 * Assign `label_name` (the unique backend emission label) to a function at
 * gather time. Top-level functions (gathered from the ROOT block) keep their
 * source name — no label. A function declared inside another function body
 * gets `<parent>_<name>`: call resolution is parent-scoped during checking
 * (each body's cloned function table), but both backends hoist nested funcs
 * to file scope, so siblings sharing a bare name — or monomorphized clones
 * of the same generic parent — would emit colliding symbols. The label is
 * uniquified against every function emission name in the program (the shared
 * `function_emission_names` set); `name` stays the source name so calls keep
 * resolving. check_function_node registers the emission name of every
 * function that flows through it (covering clones that skip this gather).
 */
function assign_function_label(func: FunctionNode, block: BlockNode, status: CheckStatus) {
	const taken = status.function_emission_names;
	if (block.node_type === "root" || !taken) {
		if (taken) register_emission_name(func, taken);
		return;
	}
	// Parent: the body being gathered is the enclosing FunctionNode itself
	// (its check_block_node runs gather BEFORE pushing anything), or — for a
	// func declared in a deeper block (if/while/match) — the nearest function
	// already on the stack (pushed by its check_block_node before walking).
	const parent =
		block.node_type === "func"
			? (block as FunctionNode)
			: (status.stack.findLast((n) => n.node_type === "func") as FunctionNode | undefined);
	const base = `${parent?.name ?? "nested"}_${func.name}`;
	let label = base;
	let suffix = 2;
	while (taken.has(label)) label = `${base}_${suffix++}`;
	func.label_name = label;
	register_emission_name(func, taken);
}

function register_emission_name(func: FunctionNode, taken: Set<string>) {
	taken.add(func.label_name ?? func.name);
}

/**
 * Merge each top-level `extend struct Name { ... }` block's methods — and
 * any `: Trait1, Trait2` out-of-line conformances — into the named target
 * struct.
 *
 * The target must already be registered (gather_structs ran first), and the
 * extend's `is_class` flag must match the target's — `extend class` retired
 * (STRUCT_PLAN_3 Phase R), so parsing never sets it; the match now only
 * rejects extending a compiler-stamped heap wrapper (`Box<T>`) as a struct.
 * After merging, the methods are indistinguishable from methods declared in
 * the original body: check_struct_node checks them (including its
 * duplicate-name guard, so an extend that redeclares an existing method
 * errors), and the build emits them as `<Struct>_<method>`.
 *
 * Methods added here are also reachable through trait dispatch when the
 * struct conforms — nothing else needs to know they came from an extend.
 *
 * Traits declared on the extend (`extend struct S: Trait { ... }`) are
 * appended to the target's `traits` / `trait_args` arrays. A trait the
 * target already conforms to (whether from its body or a prior extend) is a
 * duplicate error rather than a silent re-merge, since it would otherwise
 * trip duplicate-vtable emission in the build. The merged traits flow into
 * the same conformance check, generic-default synthesis, and vtable build
 * as body-declared traits, so out-of-line conformance is first-class.
 */
function apply_extensions(block: BlockNode, status: CheckStatus) {
	for (const node of block.statements) {
		if (node.node_type !== "extend") continue;
		const ext = node as ExtendNode;
		// A struct this block declares comes first: one in a function body
		// may be labelled apart (`main_Box`) from a same-named type elsewhere.
		const local = block.statements.find(
			(n) => n.node_type === "struct" && (n as StructNode).source_name === ext.name,
		) as StructNode | undefined;
		const target = local
			? structs_named(status.structs, local.name).at(0)
			: structs_named(status.structs, ext.name).at(0);
		if (!target) {
			add_error(
				status,
				"cannot_extend_unknown",
				`Cannot extend unknown type: ${ext.name}`,
				ext.start,
			);
			continue;
		}
		if (!!target.is_class !== !!ext.is_class) {
			add_error(
				status,
				// `extend class` retired (STRUCT_PLAN_3 Phase R) — parsing never
				// sets `ext.is_class`, so this only fires when the target is a
				// compiler-stamped heap wrapper (`Box<T>`).
				"cannot_extend_with_extend",
				`Cannot extend ${target.is_class ? "class" : "struct"} '${ext.name}' with extend struct`,
				ext.start,
			);
			continue;
		}
		ext.scope = target;
		if (ext.type_params.length && ext.type_params.join() !== target.type_params.join()) {
			const declared = target.type_params.length ? `<${target.type_params.join(", ")}>` : "";
			add_error(
				status,
				"extend_type_parameters",
				`'${ext.name}' declares its type parameters differently --> write 'extend struct ${ext.name}${declared}'`,
				ext.start,
			);
			continue;
		}
		const is_outside =
			ext.namespace !== undefined &&
			target.namespace !== undefined &&
			package_of(ext.namespace, status.package_roots) !==
				package_of(target.namespace, status.package_roots);
		for (const func of ext.functions) {
			if (is_outside) {
				if (func.name.startsWith("#")) {
					add_error(
						status,
						"extend_lifecycle",
						`'${func.name}' decides how a '${ext.name}' is made or destroyed, so another package can't add it --> write a function that makes one`,
						func.start,
					);
					continue;
				}
				func.is_extension = true;
				const own = target.functions.filter((f) => f.name === func.name && !f.is_extension);
				if (own.length === 1) own[0].keeps_plain_label = true;
			}
			target.functions.push(func);
		}
		for (let i = 0; i < ext.traits.length; i++) {
			if (target.traits.includes(ext.traits[i])) {
				add_error(
					status,
					"type_already_conforms",
					`Type '${ext.name}' already conforms to trait '${ext.traits[i]}'`,
					ext.start,
				);
				continue;
			}
			target.traits.push(ext.traits[i]);
			(target.extended_traits ??= new Map()).set(ext.traits[i], ext);
			target.trait_args.push(ext.trait_args[i]);
		}
	}
}

/**
 * Resolve the type names in every root function's and method's signature to
 * their declarations' emission labels. A type whose name collides across
 * namespaces (a program `HttpRequest` beside System's) is labelled apart at
 * gather time, but a signature is otherwise only resolved when its function
 * is checked — so a call checked first (an earlier file) compared its
 * argument against the bare source name and reported a mismatch. Only the
 * relabelled source names are touched; type parameters are left alone.
 */
function resolve_signature_type_names(
	block: BlockNode,
	status: CheckStatus,
	body_local = false,
): void {
	const relabelled = new Set<string>();
	for (const list of [status.structs, status.enums, status.bitsets, status.traits]) {
		for (const decl of list as readonly { name: string; source_name?: string }[]) {
			if (decl.source_name && decl.source_name !== decl.name) relabelled.add(decl.source_name);
		}
	}
	if (!relabelled.size) return;
	const resolve = (type: Type | undefined, type_params: readonly string[]) => {
		if (!type) return;
		if (type.name && relabelled.has(type.name) && !type_params.includes(type.name)) {
			const declared = resolve_declared_type(type.name, status, type.qualifier);
			if (declared) type.name = declared.name;
		}
		for (const arg of type.type_args ?? []) resolve(arg, type_params);
		for (const elem of type.tuple_types ?? []) resolve(elem, type_params);
		if (type.elem) resolve(type.elem, type_params);
		resolve_signature(type, type_params);
	};
	// `func (Pt, out Pt)`: the types a function type spells.
	const resolve_signature = (
		of: { func_params?: ParameterNode[]; func_return_type?: Type },
		type_params: readonly string[],
	) => {
		for (const p of of.func_params ?? []) {
			resolve(p.type, type_params);
			resolve_signature(p, type_params);
		}
		resolve(of.func_return_type, type_params);
	};
	const rename = (name: string, type_params: readonly string[]): string => {
		if (!relabelled.has(name) || type_params.includes(name)) return name;
		return resolve_declared_type(name, status)?.name ?? name;
	};
	const resolve_body_names = (node: BaseNode, type_params: readonly string[]) => {
		switch (node.node_type) {
			case "func_call": {
				const call = node as FunctionCallNode;
				call.name = rename(call.name, type_params);
				for (const arg of call.type_args ?? []) resolve(arg, type_params);
				break;
			}
			case "value": {
				const value = node as ValueNode;
				if (value.type_args?.length) {
					value.value = rename(value.value, type_params);
					for (const arg of value.type_args) resolve(arg, type_params);
				}
				break;
			}
			case "declare":
				resolve((node as DeclarationNode).type, type_params);
				resolve_signature(node as DeclarationNode, type_params);
				break;
			case "access": {
				// A type as a receiver: `BoxError.code(i)`.
				const target = (node as AccessNode).target;
				if (target.node_type === "value") {
					const value = target as ValueNode;
					value.value = rename(value.value, type_params);
				}
				break;
			}
		}
		for (const child of child_nodes(node)) resolve_body_names(child, type_params);
	};
	const resolve_function = (func: FunctionNode, owner?: BaseNode, owner_params: string[] = []) => {
		resolve_bounds(func.type_param_bounds);
		const type_params = [...owner_params, ...(func.type_params ?? [])];
		if (owner) status.stack.push(owner);
		status.stack.push(func);
		for (const param of func.params ?? []) {
			resolve(param.type, type_params);
			resolve_signature(param, type_params);
		}
		resolve(func.return_type, type_params);
		status.stack.pop();
		if (owner) status.stack.pop();
	};
	const relabelled_traits = new Set(
		status.traits
			.filter((t) => t.source_name && t.source_name !== t.name)
			.map((t) => t.source_name!),
	);
	const resolve_bounds = (type_param_bounds: string[][] | undefined) => {
		for (const bounds of type_param_bounds ?? []) {
			for (let i = 0; i < bounds.length; i++) {
				if (!relabelled_traits.has(bounds[i])) continue;
				const declared = resolve_declared_type(bounds[i], status);
				if (declared) bounds[i] = declared.name;
			}
		}
	};
	for (const child of block.statements) {
		// A conformance clause (`struct Dog: Speaker`) names the trait like
		// any type reference: a relabelled trait (`run_Speaker`, declared in
		// a function body beside a sibling's `Speaker`) must be the one this
		// scope declares, so its vtable and default members bind apart.
		if (child.node_type === "struct" || child.node_type === "enum") {
			const conformer = child as StructNode | EnumNode;
			for (let i = 0; i < conformer.traits.length; i++) {
				if (!relabelled_traits.has(conformer.traits[i])) continue;
				const declared = resolve_declared_type(conformer.traits[i], status);
				if (declared) conformer.traits[i] = declared.name;
			}
			resolve_bounds((conformer as StructNode).type_param_bounds);
		}
		if (child.node_type === "func") {
			resolve_function(child as FunctionNode);
		} else if (child.node_type === "struct" || child.node_type === "trait") {
			const owner = child as StructNode | TraitNode;
			const owner_params = (owner as { type_params?: string[] }).type_params ?? [];
			for (const func of owner.functions) resolve_function(func, owner, owner_params);
			for (const field of child.node_type === "struct" ? (owner as StructNode).fields : []) {
				resolve_signature(field, owner_params);
			}
			// A local generic's fields are substituted per instantiation
			// outside this body (`var h = Holder<T>()` in `Wrap<T>`), where
			// a sibling's relabelled `Holder` no longer resolves: name the
			// declarations now, while this scope is on the stack.
			if (body_local && child.node_type === "struct" && owner_params.length) {
				// Its methods are specialized there too (`map<U>`'s clone is
				// checked per call): their bodies' constructions and declared
				// types (`return Pair<U>(…)`) name this scope's declarations.
				for (const func of owner.functions) {
					const params = [...owner_params, ...(func.type_params ?? [])];
					status.stack.push(owner, func);
					for (const stmt of func.statements ?? []) resolve_body_names(stmt, params);
					status.stack.length -= 2;
				}
				for (const field of (owner as StructNode).fields) {
					resolve(field.type, owner_params);
					if (field.value?.node_type !== "func_call") continue;
					const call = field.value as FunctionCallNode;
					if (relabelled.has(call.name) && !owner_params.includes(call.name)) {
						const declared = resolve_declared_type(call.name, status);
						if (declared) call.name = declared.name;
					}
					for (const arg of call.type_args ?? []) resolve(arg, owner_params);
				}
			}
		} else if (child.node_type === "enum") {
			// Case payloads too: `case found(Rec rec)` names this scope's
			// `Rec`, which a sibling scope's `Rec` relabels apart.
			const owner = child as EnumNode;
			for (const c of owner.cases) {
				for (const p of c.params) resolve(p.type, owner.type_params);
			}
		}
	}
}
