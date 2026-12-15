import add_error from "../add_error.ts";
import { is_arm_record, value_use_count } from "../build_common/in_place_push.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { clone_type } from "../nodes/clone_node.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import ReturnNode from "../nodes/ReturnNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { find_use_c_mixed_body } from "../raw_directives.ts";
import check_block_node from "./check_block_node.ts";
import { instantiate_generic_type, monomorphize } from "./check_function_call_node.ts";
import check_function_parameter_node from "./check_function_parameter_node.ts";
import check_length_effects from "./check_length_effects.ts";
import check_return_ownership from "./check_return_ownership.ts";
import type CheckStatus from "./CheckStatus.ts";
import { materialize_result_anon_slots } from "./utils/anon_enum.ts";
import check_type_exists from "./utils/check_type_exists.ts";
import clone_status from "./utils/clone_status.ts";
import { collect_rebound_names } from "./utils/devirtualize.ts";
import { derive_receiver_field_set, ensure_ref_param_write } from "./utils/field_effects.ts";
import { extract_length_equalities_at_registration } from "./utils/flow_bounds.ts";
import materialize_type from "./utils/materialize_type.ts";
import { nrvo_with_fields } from "./utils/nrvo_fields.ts";
import { is_owning_struct_type } from "./utils/ownership.ts";
import { has_captures, promote_static_array_literals } from "./utils/static_array_literals.ts";
import { struct_has_view_fields } from "./utils/view_fields.ts";

/** Param/return types an `foreign func` may marshal in this first cut. */
function foreign_supported_type(type: Type): boolean {
	if (type.is_ref || type.is_view || type.is_array) return false;
	if (!type.name) return false;
	const scalars = [
		"bool",
		"char",
		"int",
		"int8",
		"int16",
		"int32",
		"int64",
		"uint",
		"uint8",
		"uint16",
		"uint32",
		"uint64",
		"float",
		"float32",
		"float64",
	];
	return scalars.includes(type.name) || type.name === "string";
}

function is_generic_func(func: FunctionNode): boolean {
	return func.type_params.length > 0;
}

export default function check_function_node(func: FunctionNode, status: CheckStatus) {
	if (func.checked) return;
	func.checked = true;

	status.functions.push(func);
	// Register the emission name so later nested-label uniquification (see
	// assign_function_label) can't collide with this function. Covers the
	// flows that never pass a block gather: monomorphized clones registered
	// straight from check_function_call_node.
	if (status.function_emission_names) {
		// A declaration lambda is named after its binding (`var func (int,
		// out int) add10 = (x, out int) => …`), which another body may bind
		// too: give the second its own label, as a nested function gets.
		const taken = status.function_emission_names;
		const is_lambda = (func as unknown as { is_closure?: boolean }).is_closure;
		if (is_lambda && !func.label_name && taken.has(func.name)) {
			let suffix = 2;
			while (taken.has(`${func.name}_${suffix}`)) suffix++;
			func.label_name = `${func.name}_${suffix}`;
		}
		taken.add(func.label_name ?? func.name);
	}

	// Strip parallel-length equality clauses (`a.length == b.length`) from
	// every parameter's constraint AT REGISTRATION — before any call site can
	// observe the signature. A forward-referenced callee must not hand its
	// caller a clause no call site could ever prove; the clause becomes an
	// assumed equality for the callee's own body instead (stashed on the
	// param, seeded into scope when its params are checked).
	const param_names = new Set(func.params.map((p) => p.name));
	for (const param of func.params) {
		if (!param.constraint) continue;
		const { constraint, equalities } = extract_length_equalities_at_registration(
			param.constraint,
			param.name,
			param_names,
		);
		if (equalities.length) {
			param.constraint = constraint;
			param.stripped_length_equalities = equalities;
		}
	}

	if (func.is_foreign) {
		if (func.type_params.length > 0) {
			add_error(status, `foreign functions cannot be generic`, func.start);
		}
		for (const param of func.params) {
			if (param.is_variadic) {
				add_error(status, `foreign variadic parameters are not supported yet`, param.start);
				continue;
			}
			if (!foreign_supported_type(param.type)) {
				add_error(
					status,
					`foreign parameter '${param.name}' has an unsupported type '${param.type.name}' (scalars and string only)`,
					param.start,
				);
			}
		}
		if (func.return_type.name && !foreign_supported_type(func.return_type)) {
			add_error(
				status,
				`foreign return type '${func.return_type.name}' is unsupported (scalars and string only)`,
				func.return_type_start ?? func.start,
			);
		}
	}

	// A body mixing companion-C ('#c') raw blocks with regular statements is
	// a backend divergence, not a style question: the aarch64 backend routes
	// the whole function to the C companion (the concatenation of the raw
	// blocks) and would silently drop the rest, while the C backend compiles
	// it normally (the Spinner flag bug). Rejected here so the gap is never
	// silent — before the generic early-return, so clones re-report it too.
	const mixed_body = find_use_c_mixed_body(func);
	if (mixed_body) {
		add_error(
			status,
			mixed_body.dropped === "statement"
				? `Function '${func.name}' mixes companion-C raw blocks with Nomen statements — the aarch64 backend replaces the whole body with the raw blocks and would drop the statements`
				: mixed_body.dropped === "raw asm"
					? `Function '${func.name}' mixes companion-C raw blocks with inline raw code — the aarch64 backend replaces the whole body with the raw blocks and would drop the assembly`
					: `Function '${func.name}' has a companion-C (#raw("c")) block nested inside control flow — the aarch64 backend emits the body as assembly and silently drops block-scope C; move the block into its own companion-C function and pass values as parameters`,
			mixed_body.start,
		);
	}

	if (is_generic_func(func)) {
		func.is_generic = true;
		return;
	}

	// Stage-5 coverage guard (replaces the tag-era "no aarch64 block found"
	// backend error): a raw-only implementation whose every `#if` arm folded
	// away leaves an EMPTY body on this target — callers would `bl` into
	// nothing. Runs before the generic early-return so specialization
	// clones re-report it too, matching the mixed-body rejection's
	// precedent.
	//
	// The JS backend is exempt: it consumes neither native dialect (raw
	// nodes are ignored wholesale — see build_js), so a raw-only function
	// has no JS arm by design, not by a missing `#if`. Raw arms are
	// therefore written target-explicitly (`#if META.arch == "aarch64"`, no
	// `else`), and a `#raw` arm under a non-existent condition is a JS
	// no-op rather than an error.
	if (
		status.arch !== "js" &&
		func.folded_away_raws &&
		func.has_body &&
		func.statements.length === 0
	) {
		add_error(
			status,
			`Function '${func.name}' has no implementation for this target — every raw block arm was folded away; add an arm for META.arch == "${status.arch ?? "c"}"`,
			func.start,
		);
	}

	let function_status = clone_status(status);
	// A nested function (or lambda) begins a fresh statement scope: the
	// allocations hoisted in the ENCLOSING expression must not be absorbed
	// into the nested body — nor cleared from the enclosing statement's
	// pending list. `clone_status` deliberately SHARES the array for block
	// clones (if/while bodies stay in the same function), so entering a
	// function must reset it. Without this, a lambda argument in a
	// non-first interpolation slot swallowed the preceding argument's
	// hoisted `_param_N` declaration into its own body while the outer
	// statement kept only the reference (aarch64 emitted `adr xN, _param_N`
	// and clang rejected it).
	function_status.allocations = [];
	// Moved-variable facts are FUNCTION-scoped flow facts keyed by bare
	// name: a nested function (or lambda) starts with none of the
	// enclosing scope's moves — its locals are a fresh name space, and a
	// capture's move is recorded explicitly by the capture pass
	// (utils/captures.ts). Inheriting the enclosing set made every
	// same-named local in any later-checked function (the library's `n`,
	// `s`, …) look moved. Block clones (if/while/match bodies) DO inherit
	// — they stay in the same function.
	function_status.moved_variables = undefined;
	function_status.move_donor_nodes = undefined;
	// Deferred return-bounds are likewise name-keyed to the enclosing
	// function's declarations; a fresh function must not consume (or be
	// fed by) the caller's pending entries.
	function_status.pending_return_bounds = undefined;
	// A lambda or nested function runs later, not while an enclosing
	// `with` holds its lock: taking the same lock in its body is fine.
	function_status.with_targets = undefined;
	// Unsafe context: an `unsafe func` body is one big unsafe region —
	// `ptr T` values, `p[i]` indexing and pointer casts are legal in it.
	function_status.in_unsafe = !!func.is_unsafe;
	// Everything inherited from the enclosing scope (now cloned into our
	// `values`) is a capture target: a closure lambda may capture it (recorded
	// by check_value_node), while a plain nested function still may not
	// reference any of those names. Record the boundary so check_value_node can
	// tell the two apart. For a top-level function the enclosing `values` is
	// empty, so the base is 0.
	function_status.function_value_base = function_status.values.length;
	// Only a closure lambda can capture (CLOSURE.md Phase 2); a
	// plain nested function or a non-lambda function clears the hook so outer
	// references keep erroring.
	function_status.enclosing_closure = func.is_closure ? func : undefined;
	if (func.is_closure && !func.captures) func.captures = [];
	// Declared-effect context (FIELD_EFFECTS.md): the body's verification
	// resolves the current `ref` parameters through the owning function.
	function_status.current_function = func;
	// Seed the write-tracking entry for every `ref` parameter before the body
	// runs. A parameter that is never written through (not even by a
	// forwarded mutable borrow) is an idle reference — the warning pass lints
	// it. Library internals and bodyless declarations (trait signatures,
	// foreign functions) have no body-level intent to judge.
	if (func.has_body && !func.is_library) {
		for (const param of func.params) {
			if (param.is_ref || param.type.is_ref) {
				ensure_ref_param_write(function_status, param, func.name);
			}
		}
	}
	// Derived `{}` for value-struct receivers — before the body runs, so the
	// declared-effect verification sees it (see derive_receiver_field_set).
	derive_receiver_field_set(func, function_status);
	// Parallel-length equations are scoped to the function whose params
	// declared them; a nested function's params may shadow the outer names,
	// so it starts with a clean slate.
	function_status.equal_lengths = [];
	const structs_before = function_status.structs.length;
	const enums_before = function_status.enums.length;
	const types_before = function_status.types.length;

	for (let param of func.params) {
		check_function_parameter_node(param, function_status, !!func.is_library);
	}
	reject_owning_variadic_params(func, function_status);

	if (func.return_type.name) {
		// Composed / anonymous error sets: materialize every anonymous
		// argument BEFORE the signature is validated — check_type_exists
		// triggers the generic's monomorphization, so doing it after would
		// create the Result mono over the raw "anon_enum" placeholders.
		materialize_result_anon_slots(func, function_status);
		if (!check_type_exists(func.return_type, function_status, func.return_type_start!)) {
			func.return_type = new Type("?");
		} else {
			func.return_type = materialize_type(func.return_type, function_status);
			// Lockdown: `ptr T` returns are System-library-only. Note the
			// library check runs with `in_unsafe` set for unsafe funcs, but a
			// plain `func` returning a pointer must ALSO be allowed (the
			// library's own convention is func + unsafe block), so gate on
			// is_library rather than in_unsafe here.
			if (func.return_type.is_pointer && !func.is_library) {
				add_error(
					function_status,
					`'ptr' return types are reserved for the System library — raw pointer manipulation is not available to user code`,
					func.return_type_start ?? func.start,
				);
			}
			// A nested array is heap-of-pointers at every level — the returned
			// value is a single heap buffer pointer (its slots are row
			// pointers), so a return transfers it like any `Array<T>` result
			// and the caller's cleanup reclaims the rows recursively.
			if (func.return_type.is_array && func.return_type.elem) {
				const elem = func.return_type.elem;
				if (!elem.is_array_heap) {
					elem.is_array_heap = true;
				}
			}
		}
		// A generic container used only as a return type (e.g.
		// `out List<string>` with no construction of that exact type) would
		// never be monomorphized, leaving the signature referencing a bare
		// incomplete struct. Materialize it here.
		instantiate_generic_type(func.return_type, function_status);
		// A raw `T[]` return also leaves the function as a heap
		// `struct Array_<T>*` on the C backend: materialize that mono too,
		// or nothing defines the struct when no `Array<T>` appears elsewhere.
		if (
			func.return_type.is_array &&
			!func.return_type.is_array_heap &&
			!func.return_type.elem &&
			func.return_type.name
		) {
			const array_struct = function_status.structs.find((s) => s.name === "Array");
			if (array_struct?.is_generic) {
				monomorphize(array_struct, [new Type(func.return_type.name)], function_status);
			}
		}
		// ERRORS_PLAN gate: only `error` enums may follow `!` — every member
		// of the set (a single `T ! E` or a composed `T ! E1, E2`).
		if (func.returns_result && func.result_error_types?.length) {
			for (const member of func.result_error_types) {
				if (!member.name || member.name === "?") continue;
				const err_enum = function_status.enums.findLast((e) => e.name === member.name);
				if (!err_enum?.is_error) {
					add_error(
						function_status,
						`'!' requires an error enum — '${member.name}' is not declared with 'error'; declare it \`error ${member.name}\` or spell Result<T, ${member.name}> explicitly`,
						func.return_type_start ?? func.start,
					);
				}
			}
		}
		// Views are second-class across calls (SPEC Slicing): no function or
		// method may DECLARE a return type that carries `view` fields. The
		// caller's binding cannot be pinned to the bundle's sources across
		// the boundary, so no body could return one soundly — reject the
		// signature itself, not just each return statement (a `todo`-only
		// body has none to reject). `#init` is exempt: it constructs the
		// bundle. `view T` returns stay allowed — a plain view re-roots at
		// the call-site receiver.
		if (
			func.name !== "#init" &&
			!func.return_type.is_view &&
			!func.return_type.is_ref &&
			struct_has_view_fields(func.return_type.name, function_status)
		) {
			add_error(
				function_status,
				`cannot return a '${func.return_type.name}' — structs with 'view' fields are scope-local; return the fields (the views) instead`,
				func.return_type_start ?? func.start,
			);
			(func as { view_bundle_return_rejected?: boolean }).view_bundle_return_rejected = true;
		}
	}

	// An foreign has no body to check: the backends synthesize the
	// marshalling adapter from the signature alone.
	if (func.is_foreign) return;

	// ERRORS_PLAN: a unit-result function (`out ! E`) falls through as
	// SUCCESS. Append a bare `return` so the ordinary return builders emit
	// the ok case and the destroy walk (an explicit trailing `return` in the
	// source is equivalent; an always-returning body just gets a harmless
	// unreachable one).
	if (func.returns_result && func.unit_result && func.has_body) {
		func.statements.push(new ReturnNode(func.start + 1, null));
		func.has_return = true;
	}

	// A library body nothing live names (dead_library.ts): the signature is
	// registered above, the body is neither checked nor built. It stays in
	// place, so a copy that lost the mark is checked and built in full.
	if (func.body_skipped) return;

	// Devirtualization scan (PERF_PLAN item 11): one pass over the body for
	// every name this function REBINDS (assignment / swap / `ref` argument —
	// see collect_rebound_names). A trait-typed local outside this set may
	// carry a known concrete conformer; statement-order tracking cannot
	// substitute for it (a rebinding later in a loop body retypes earlier
	// call sites on the next iteration).
	function_status.devirt_rebound_names = collect_rebound_names(func.statements);

	// Local `const Array<T>` literals that are only read become static data.
	function_status.static_array_candidates = has_captures(func.statements) ? undefined : [];
	function_status.static_array_borrows = new Set();
	check_block_node(func, function_status);
	promote_static_array_literals(func, function_status);
	// A declared length effect (`out: self.length += 1`) must hold on
	// every path through the body — callers rely on it.
	check_length_effects(func, function_status);
	// A `ref out T` function may only return what it can lend.
	check_return_ownership(func, function_status);

	// Move-captures transfer ownership of the donating local into the
	// lambda's env (CLOSURE.md Phase 2c part 2): invalidate it in
	// the ENCLOSING scope so a later direct use is a use-after-mv. The
	// capture references inside the lambda body see the donor below
	// `function_value_base`, so they are never flagged. `status` here is the
	// enclosing status (this function was entered from it).
	if (func.is_closure && func.captures?.length) {
		for (const cap of func.captures) {
			if (!cap.is_move) continue;
			if (!status.moved_variables) status.moved_variables = new Set();
			status.moved_variables.add(cap.name);
		}
	}

	// Bubble up any tuple structs (and their types) materialized while
	// checking this function's body so callers can resolve field accesses
	// on returned tuples. Enums materialized here (anonymous enums, generic
	// enum monomorphizations) bubble the same way so sibling statements see
	// them in status.enums.
	for (let i = structs_before; i < function_status.structs.length; i++) {
		const s = function_status.structs[i];
		if (!status.structs.includes(s)) {
			status.structs.push(s);
		}
	}
	for (let i = enums_before; i < function_status.enums.length; i++) {
		const e = function_status.enums[i];
		if (!status.enums.includes(e)) {
			status.enums.push(e);
		}
	}
	for (let i = types_before; i < function_status.types.length; i++) {
		const t = function_status.types[i];
		if (!status.types.includes(t)) {
			status.types.push(t);
		}
	}

	// Return-side NRVO: when EVERY direct return of a
	// value-struct-returning function is a bare `return <name>`, and <name>
	// is a single local whose only reads are those returns, the binding
	// constructs directly in the caller's sret buffer (aarch64) / the
	// function's `_return_val` (C) and the returns copy nothing. The count
	// discipline is forward.ts's: name-based, shadowing-conservative, over
	// the whole function including nested bodies.
	const ret_type = func.return_type;
	if (
		!func.is_closure &&
		ret_type?.name &&
		!ret_type.is_view &&
		!ret_type.is_array &&
		!ret_type.is_ref &&
		!ret_type.is_nullable
	) {
		const ret_struct = function_status.structs.find(
			(s) => s.name === ret_type.name && !s.is_simple_type && !s.is_class,
		);
		if (ret_struct) {
			const returns: ReturnNode[] = [];
			const seen_nodes = new Set<BaseNode>();
			const collect_returns = (n: BaseNode): void => {
				if (!n || typeof n !== "object" || seen_nodes.has(n)) return;
				seen_nodes.add(n);
				if (n !== func && n.node_type === "func") return;
				if (n.node_type === "return") returns.push(n as ReturnNode);
				for (const key of Object.keys(n)) {
					if (key === "parent" || key === "scope") continue;
					const child = (n as unknown as Record<string, unknown>)[key];
					const children = Array.isArray(child) ? child : [child];
					for (const item of children) {
						if (item && typeof item === "object" && "node_type" in item) {
							collect_returns(item as BaseNode);
						} else if (is_arm_record(item)) {
							// A match/switch arm is a plain record: walk its nodes.
							for (const v of Object.values(item)) {
								if (v && typeof v === "object" && "node_type" in v) collect_returns(v as BaseNode);
							}
						}
					}
				}
			};
			for (const st of func.statements) collect_returns(st);

			if (
				returns.length > 0 &&
				returns.every(
					(r) =>
						!r.nrvo_elided &&
						r.value?.node_type === "value" &&
						typeof (r.value as ValueNode).value === "string",
				)
			) {
				const name = (returns[0].value as ValueNode).value as string;
				// Every return must name the SAME local: `return node` in one
				// branch and `return leaf` in another can't both be the sret
				// buffer (and a stray read of the other name could make the
				// use count match by coincidence).
				const same_name = returns.every((r) => (r.value as ValueNode).value === name);
				// Exactly one declaration of the name (shadowing would make
				// the stamp ambiguous), a var/const with a call initializer
				// of exactly the return type, and no nested-function capture
				// (a capture outlives the frame whose sret buffer the binding
				// now IS). Other uses are fine: receiver borrows (`items.push`)
				// never read the handle, and any read/copy/reassign inside the
				// function sees the same storage the copy semantics gave it.
				const decls: DeclarationNode[] = [];
				const seen_decls = new Set<BaseNode>();
				const collect_decls = (n: BaseNode): void => {
					if (!n || typeof n !== "object" || seen_decls.has(n)) return;
					seen_decls.add(n);
					if (n !== func && n.node_type === "func") return;
					if (n.node_type === "declare" && (n as DeclarationNode).name === name) {
						decls.push(n as DeclarationNode);
					}
					for (const key of Object.keys(n)) {
						if (key === "parent" || key === "scope") continue;
						const child = (n as unknown as Record<string, unknown>)[key];
						const children = Array.isArray(child) ? child : [child];
						for (const item of children) {
							if (item && typeof item === "object" && "node_type" in item) {
								collect_decls(item as BaseNode);
							} else if (is_arm_record(item)) {
								// A match/switch arm is a plain record: walk its nodes.
								for (const v of Object.values(item)) {
									if (v && typeof v === "object" && "node_type" in v) collect_decls(v as BaseNode);
								}
							}
						}
					}
				};
				for (const st of func.statements) collect_decls(st);
				const decl = same_name && decls.length === 1 ? decls[0] : undefined;
				// The binding must be read NOWHERE except the returns them-
				// selves: every read lowers to emit_var_address(name), and the
				// elided binding has no frame slot (the aarch64 address path
				// would fall back to a global `adr` of the name). Receiver
				// borrows count — they address the storage too.
				const uses = value_use_count(name, func);
				if (
					decl &&
					!decl.nrvo_sret &&
					!decl.in_place_push_slot &&
					(decl.declaration === "var" || decl.declaration === "const") &&
					decl.value?.node_type === "func_call" &&
					decl.type?.name === ret_type.name &&
					uses === returns.length
				) {
					decl.nrvo_sret = true;
					for (const r of returns) r.nrvo_elided = true;
				} else if (same_name && status.arch === "aarch64") {
					const wide = nrvo_with_fields(func, name, ret_type.name);
					if (wide) {
						for (const d of wide) d.nrvo_sret = true;
						for (const r of returns) r.nrvo_elided = true;
					}
				}
			}
		}
	}
}

/**
 * A variadic parameter's arguments are packed into call-site scratch that no
 * one tears down element by element, so it can't take owning struct
 * elements (a `mv struct`, or one holding a class or container): moved
 * arguments would leak, and a `mv ...T` parameter's teardown treated the
 * pack as a single struct. A constructor's pack is the object's own storage
 * (`Array(a, b)`), and tuples/strings have their own pack rules, so those
 * stay. The check reruns on each generic specialization, so a `...T`
 * instantiated over an owning struct is caught there.
 */
function reject_owning_variadic_params(func: FunctionNode, status: CheckStatus) {
	if (func.name === "#init") return;
	for (const param of func.params) {
		if (!param.is_variadic || !param.type.name) continue;
		if (param.type.name === "string") continue;
		if (param.type.name.startsWith("_Tuple_") || param.type.name.startsWith("_Anon_")) continue;
		const elem = clone_type(param.type);
		elem.is_array = false;
		if (!is_owning_struct_type(elem, status)) continue;
		const spelled = spell_type(elem);
		add_error(
			status,
			`variadic parameter '${param.name}' can't take owning '${spelled}' elements — take a List<${spelled}> instead`,
			param.start,
		);
	}
}

function spell_type(t: Type): string {
	return t.type_args?.length ? `${t.name}<${t.type_args.map(spell_type).join(", ")}>` : t.name;
}
