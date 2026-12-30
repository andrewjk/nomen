import add_error from "../add_error.ts";
import { struct_needs_destroy } from "../build_common/destroy_analysis.ts";
import { element_copy_struct } from "../build_common/element_copy.ts";
import { fold_asm_constants } from "../build_common/fold_asm_constants.ts";
import { layout_size_of_name } from "../build_common/layout.ts";
import { mono_type_name, type StructTable } from "../build_common/mono_name.ts";
import type { NullableTypeTables } from "../build_common/nullable_scalar.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { tuple_owns_strings } from "../build_common/tuple_helpers.ts";
import { tuple_string_paths } from "../build_common/tuple_join_copies.ts";
import { get_built_in_type } from "../built_in_types.ts";
import type AccessNode from "../nodes/AccessNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import clone_node from "../nodes/clone_node.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode, { specialization_key } from "../nodes/FunctionNode.ts";
import GroupedNode from "../nodes/GroupedNode.ts";
import ParameterNode from "../nodes/ParameterNode.ts";
import RawNode from "../nodes/RawNode.ts";
import RootNode, { type MonoMethodScope } from "../nodes/RootNode.ts";
import { set_resolved_function } from "../nodes/set_resolved_function.ts";
import StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import check_function_call from "./check_function_call.ts";
import check_function_node from "./check_function_node.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import add_visible_struct from "./utils/add_visible_struct.ts";
import { materialize_result_anon_slots } from "./utils/anon_enum.ts";
import { array_row_type, heap_array_type_of, register_array_row } from "./utils/array_row_types.ts";
import { BOX_MARKER, is_box_type } from "./utils/box.ts";
import { maybe_record_capture } from "./utils/captures.ts";
import { resolve_case_enum_type } from "./utils/case_enum.ts";
import { arg_signature } from "./utils/check_func_argument_signature.ts";
import check_init_assigns_all_fields from "./utils/check_init_fields.ts";
import check_type_exists from "./utils/check_type_exists.ts";
import {
	expand_pragma_fors_in_list,
	rewrite_meta_name_chains,
	substitute_generic_constructs,
	substitute_pragma_iterables,
} from "./utils/comptime.ts";
import { type_arg_blocks_copy } from "./utils/copy_blocking.ts";
import { synthesize_copy_method } from "./utils/copy_synthesis.ts";
import { copyable_bindings } from "./utils/copyable_bound.ts";
import { check_on_demand, extension_on_demand, raw_names_in } from "./utils/dead_library.ts";
import {
	monomorphize_enum,
	enforce_case_payload_ownership,
	hoist_case_string_arg_temp,
	stamp_in_place_enum_payloads,
} from "./utils/enum_mono.ts";
import {
	find_function_by_params,
	overload_arg_types,
	is_overloaded,
	mangled_label,
} from "./utils/function_overload.ts";
import { enum_methods_in, functions_named } from "./utils/functions_named.ts";
import { take_lambda_param_types, wrapper_unwraps_to_array } from "./utils/generic_arg_wrap.ts";
import {
	unwrap_generic_call,
	wrap_args_for_params,
	wrap_type_arg,
} from "./utils/generic_arg_wrap.ts";
import is_plain_element from "./utils/is_plain_element.ts";
import is_sendable_type from "./utils/is_sendable_type.ts";
import is_visible from "./utils/is_visible.ts";
import isolated_status from "./utils/isolated_status.ts";
import materialize_type from "./utils/materialize_type.ts";
import { is_moved, move_variable } from "./utils/moved_variables.ts";
import bind_named_args, { has_named_args } from "./utils/named_args.ts";
import { accessor_context, decl_namespace } from "./utils/namespaces.ts";
import {
	is_class_type,
	is_owning_struct_type_requiring_move,
	type_owns_heap,
} from "./utils/ownership.ts";
import {
	matches_qualifier,
	declared_type_candidates,
	nearest,
	report_ambiguous_reference,
	resolve_declared_struct,
	resolve_type_arg_names,
} from "./utils/resolve_declared_type.ts";
import resolve_declared_type from "./utils/resolve_declared_type.ts";
import {
	adapt_spawned_call,
	adapt_spawned_lambda,
	spawn_result_wrapper,
} from "./utils/spawn_adapter.ts";
import { spawn_arg_root_name } from "./utils/spawn_region.ts";
import is_spawnable_construction from "./utils/spawnable.ts";
import synthesize_lambda_name from "./utils/synthesize_lambda_name.ts";
import { specialize_task_result } from "./utils/task_result.ts";
import { bind_trait_defaults } from "./utils/trait_defaults.ts";
import { clone_type } from "./utils/tuple_struct.ts";
import { check_bounded_body, check_type_bounds } from "./utils/type_bounds.ts";
import type_from_value from "./utils/type_from_value.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import type_has_equality from "./utils/type_has_equality.ts";
import type_has_ordering from "./utils/type_has_ordering.ts";
import validate_spawn_args_sendable from "./utils/validate_spawn_args_sendable.ts";
import { with_bound_wrappers } from "./utils/wrapped_args.ts";

/** `type`, named as the build knows it: a type declared in a function may have been
 *  labelled apart (`run_Item`) from a same-named one elsewhere. */
function with_declared_name(type: Type, status: CheckStatus): Type {
	const name = resolve_declared_type(type.name, status, type.qualifier)?.name;
	if (!name || name === type.name) return type;
	const named = clone_type(type);
	named.name = name;
	return named;
}

/**
 * Find a plain (free) function by name. `status.functions` also holds every
 * struct/trait METHOD (check_function_node registers them all), so a plain
 * `func_call` name must prefer the non-method match: a method named like a
 * free function would otherwise steal the call and mismatch on its `self` +
 * receiver params (e.g. an `Arena.free(ref self, ArenaRef<T>)` method vs the
 * foreign `free(uint64)` that `Buffer`'s `#destroy` calls). Methods are
 * identified by their leading `self` parameter; the fallback keeps the old
 * resolution for a name that only exists as a method (a call that is already
 * an error either way).
 */
function find_free_function(
	status: CheckStatus,
	name: string,
	qualifier?: string,
): FunctionNode | undefined {
	const is_method = (f: FunctionNode) => !!f.params?.[0]?.is_self_param;
	let free = functions_named(status, name).filter((f) => !is_method(f));
	if (qualifier && free.length > 1) {
		const qualified = free.filter((f) => matches_qualifier(decl_namespace(f), qualifier));
		if (qualified.length) free = qualified;
	}
	if (free.length > 1) {
		// Same-named free functions in namespaces that can't see each other
		// (a user helper next to an unexported library one): the caller's
		// namespace picks the one it can reach.
		const ctx = accessor_context(status);
		if (ctx) {
			const visible = free.filter((f) =>
				is_visible(decl_namespace(f), f.visibility, ctx.ns, ctx.imports, ctx.roots),
			);
			if (visible.length) return nearest(visible, status);
		}
	}
	return free.at(-1) ?? functions_named(status, name).at(-1);
}

export default function check_function_call_node(
	node: FunctionCallNode,
	status: CheckStatus,
): boolean {
	const ok = check_function_call_node_inner(node, status);
	if (ok) unwrap_generic_call(node, status);
	return ok;
}

function check_function_call_node_inner(node: FunctionCallNode, status: CheckStatus): boolean {
	// `Box<Trait>(x)` is the same pending lowering as a `Box<Trait>` field
	// (check_struct_node): the backends box it as the trait's (incomplete)
	// layout, so reject the construction with the field's wording rather than
	// a confusing ownership error (or a crash at run time).
	const box_struct = node.type_args?.length
		? (resolve_declared_struct(node.name, status) as StructNode | undefined)
		: undefined;
	const boxed_trait =
		box_struct?.is_box_wrapper || box_struct?.traits.includes(BOX_MARKER)
			? node.type_args?.[0]?.name
			: undefined;
	if (boxed_trait && status.traits.some((t) => t.name === boxed_trait) && box_struct?.is_library) {
		add_error(
			status,
			"box_not_supported",
			`\`Box<${boxed_trait}>\` is not supported yet — box the concrete type that conforms to '${boxed_trait}' (\`Box<Concrete>\`)`,
			node.start,
		);
		// Typed as written so the binding still registers (no cascade of
		// "Unknown value" at every later use).
		const box_type = new Type("Box");
		box_type.type_args = [node.type_args![0]];
		node.type = box_type;
		return true;
	}
	// `Thread(fn(args))` / `Coroutine(fn(args))` — the compiler-special spawn
	// constructors (see ASYNC.md, CLOSURE.md Phase 3b). A
	// user-declared function shadows either; a USER struct named `Thread`
	// shadows it (the stdlib's own Thread/Coroutine classes carry the library
	// `is_library` stamp, which user declarations never carry — they ARE
	// the magic ctor's result type, not a shadow), and likewise for a user
	// struct named `Coroutine`. The wrapped call is resolved here, the args are
	// Sendable-validated eagerly (they are packed into the task env at the
	// construction site), and the construction is typed as the monomorphized
	// library class Thread<T> / Coroutine<T> — a real, storable value whose
	// `#destroy` enforces must-start (the library pattern, ASYNC.md).
	// Task<T> stamping stays with the consumers — `.start()` on the result,
	// or a nursery's `.start(Thread(fn(args)))` escape hatch.
	// ASYNC.md: the special form is keyed on `Spawnable<T>` CONFORMANCE,
	// never on a type's name. A struct that conforms (the library
	// Thread/Coroutine do) and writes no `#init` takes the deferred-call form;
	// a user struct that merely shares the name resolves ordinarily below, and
	// a user launcher that conforms gains the sugar.
	const spawn_hook_struct = resolve_declared_struct(node.name, status) as StructNode | undefined;
	const magic_ctor = is_spawnable_construction(spawn_hook_struct)
		? spawn_hook_struct!.name
		: undefined;
	// The construction takes an UNEVALUATED CALL (`Thread(work(n))`) or a
	// zero-argument FUNCTION VALUE (`Thread(() => work(n))` — a lambda
	// literal, or a func-typed local which the construction MOVES;
	// CLOSURE.md Phase 3c, user-defined spawnables). A func-typed
	// local's StackValue carries its signature in func_params (its `type`
	// is the RETURN type).
	const first = node.params[0];
	const first_decl =
		first?.node_type === "value" && typeof (first as ValueNode).value === "string"
			? status.values.findLast((v) => v.name === (first as ValueNode).value)
			: undefined;
	const first_fn =
		first?.node_type === "value" && typeof (first as ValueNode).value === "string"
			? functions_named(status, (first as ValueNode).value).at(-1)
			: undefined;
	const func_value_arg =
		first?.node_type === "func" ||
		(first?.node_type === "value" &&
			typeof (first as ValueNode).value === "string" &&
			(first_decl?.func_params !== undefined || !!first_fn));
	// The sugar shape: one argument that is an unevaluated call or a
	// zero-argument function value, with no free function shadowing the name.
	const spawn_ctor_shape =
		node.params.length === 1 &&
		(node.params[0].node_type === "func_call" || func_value_arg) &&
		!find_free_function(status, node.name, node.qualifier);
	// A spawnable with a MALFORMED argument — a plain value, or a lambda with
	// parameters — is the dedicated construction error, anchored at the
	// argument, not a confusing missing-#init one.
	if (magic_ctor && !spawn_ctor_shape && !find_free_function(status, node.name, node.qualifier)) {
		add_error(
			status,
			"expects_unevaluated_call",
			`'${node.name}' expects a call or a zero-argument function value (bind arguments in the lambda's captures)`,
			first?.start ?? node.start,
		);
		return false;
	}
	// The generalized Awaitable-conformance sugar is RETIRED (docs/ASYNC.md,
	// "Design decisions"): an Awaitable-conforming class no longer gets the
	// `X(fn(args))` construction by conformance — the special form belongs
	// to `Spawnable` conformers, resolved above.
	if (magic_ctor && spawn_ctor_shape) {
		return check_magic_ctor(node, status, magic_ctor);
	}

	// `WeakHandle<T>(obj)` (STRUCT_PLAN_3 N3) — the construction is keyed on
	// `WeakReferable` CONFORMANCE (a marker the user can see, like
	// `Spawnable`; internal to System):
	// register `obj` in the process-wide (pointer, generation) registry and
	// yield the handle value. The tracked type must be a class — a weak
	// handle to a value-struct local would outlive the stack storage it
	// names.
	if (spawn_hook_struct?.traits.includes("WeakReferable")) {
		return check_weak_ctor(node, status);
	}

	// A func-typed VARIABLE holding a signature (`var func (out int) f`,
	// a func-typed param, a capturing declaration-lambda) shadows a free
	// function of the same name: the call routes through the variable's
	// descriptor (is_func_param) — after `f = () => …` the slot holds a
	// different target than any same-named function. The capture-free
	// DECLARATION-lambda shape (`var func f = () => …`) pushes no values
	// entry (the binding IS the emitted function) and keeps its direct call.
	// A zero-argument signature (`func (out int) make`) carries only its
	// return type, so match the same shapes as the func-value path below.
	const callee_slot = status.values.findLast(
		(v) =>
			v.name === node.name &&
			(v.func_params !== undefined || v.func_return_type !== undefined || v.type?.name === "func"),
	);
	let func = callee_slot ? undefined : find_free_function(status, node.name, node.qualifier);
	if (!node.qualifier && typeof node.start === "number" && node.start > 0) {
		if (func) {
			report_ambiguous_reference(
				"function",
				node.name,
				functions_named(status, node.name).filter((f) => !f.params?.[0]?.is_self_param),
				status,
				node.start,
			);
		} else if (!callee_slot) {
			report_ambiguous_reference(
				"type",
				node.name,
				declared_type_candidates(node.name, status),
				status,
				node.start,
			);
		}
	}

	// A capturing closure's own name must NOT resolve as a direct call: a
	// direct call cannot pass the env. Fall through to the func-VALUE path
	// below, which synthesizes the call from the variable's declared signature
	// and stamps is_func_param — the build then routes it through the closure
	// descriptor (CLOSURE.md Phase 2).
	if (func?.is_closure && func.captures?.length) func = undefined;

	// Static-method discipline: a bare name resolves to a FREE function only.
	// When no free function shares the name and the fallback found a struct
	// member (a static method — no `self` parameter), the call must be
	// spelled on its type: a method's namespace is its type, not the file,
	// so `make(1)` never means `Counter.make(1)`.
	if (
		func &&
		!func.params?.[0]?.is_self_param &&
		// (A file-scope function is in no type, and most calls are to one.)
		func.scope?.node_type !== "root" &&
		status.structs.some((s) => s.functions.includes(func!))
	) {
		const owner = status.structs.find((s) => s.functions.includes(func!))!;
		add_error(
			status,
			"static_method_on_instance",
			`'${func.name}' is a static method of '${owner.name}' — call it on the type ('${owner.name}.${func.name}(…)')`,
			node.start,
		);
		return false;
	}

	if (!func) {
		// Resolve the constructed type's declaration by its SOURCE name,
		// honouring scope (a nested type on a colliding name carries a
		// scope-unique emission `name` plus its `source_name`).
		const struct = resolve_declared_struct(node.name, status, node.qualifier) as
			| StructNode
			| undefined;
		if (struct) {
			const arg_types = overload_arg_types(node.params, status);
			if (struct.type_params.length > 0 && node.type_args?.length) {
				// Case-typed type args (`List<Item.small>()`) materialize their
				// single-case mono here — explicit constructor type args bypass
				// the annotation path's check_type_exists. Only case types are
				// resolved at this late point (generic-param args stay deferred,
				// as below).
				for (const arg of node.type_args) {
					if (arg.case_enum) resolve_case_enum_type(arg, status, node.start);
					resolve_type_arg_names(arg, status);
				}
				// `Box<T>(v)` in a generic function's template body: T is still a
				// parameter, so there is no instantiation to name yet. Check the
				// arguments against the generic #init and keep the call's name —
				// each specialization's clone resolves its own `Box<int>(v)`.
				// (Renaming here leaked the template's `Box_T` into the clones,
				// and emitted a struct over an unknown `T`.)
				// Only a generic FUNCTION's own parameters defer: a generic
				// struct's method template keeps the rename, which the
				// struct's specialization substitutes.
				const func_params = status.current_function?.type_params ?? [];
				const deferred =
					func_params.length > 0 &&
					node.type_args.some((t) => type_mentions_names(t, func_params)) &&
					node.type_args.some((t) => type_contains_unresolved_param(t, status));
				if (deferred) {
					func = find_function_by_params(struct.functions, "#init", arg_types, node.param_names);
					if (func) {
						const type = new Type(struct.name);
						type.type_args = node.type_args;
						node.type = type;
					}
				}
				// `List<Nope>()`: an undeclared argument would otherwise only
				// surface inside the instance, far from this line.
				// (Visibility was settled when the argument's name resolved.)
				if (!deferred && !status.current_function?.is_library) {
					const trusted = { ...status, allow_internal: true };
					for (const arg of node.type_args) {
						if (!check_type_exists(arg, trusted, arg.start ?? node.start)) return false;
					}
				}
				const mono = deferred ? undefined : monomorphize(struct, node.type_args, status);
				if (mono) {
					func = find_function_by_params(mono.functions, "#init", arg_types, node.param_names);
					if (func) {
						const type = new Type(struct.name);
						type.type_args = node.type_args;
						node.type = type;
						node.name = mono.name;
						if (is_overloaded(mono, "#init")) {
							node.mangled_name = mangled_label(func, mono.name);
						}
					}
				}
			} else if (
				struct.type_params.length > 0 &&
				struct.functions.some((f) => f.name === "#init" && f.has_body)
			) {
				// Generic struct with a custom #init, called without explicit
				// type args (e.g. `Map(["a", 1], ["b", 2])`). Infer the type
				// args from the variadic-tuple constructor's first argument.
				// The expected type (`var Locked<int> n = Locked(5)`, a
				// parameter, a return) names the args outright.
				const expected = status.expected_type;
				const inferred =
					infer_init_type_args(struct, node, status) ??
					(expected?.name === struct.name &&
					expected.type_args?.length === struct.type_params.length
						? expected.type_args
						: null);
				if (inferred) {
					const mono = monomorphize(struct, inferred, status);
					if (mono) {
						func = find_function_by_params(mono.functions, "#init", arg_types, node.param_names);
						if (func) {
							const type = new Type(struct.name);
							type.type_args = inferred;
							node.type = type;
							node.name = mono.name;
							node.type_args = inferred;
							if (is_overloaded(mono, "#init")) {
								node.mangled_name = mangled_label(func, mono.name);
							}
						}
					}
				}
				if (!func) {
					func = find_function_by_params(struct.functions, "#init", arg_types, node.param_names);
					if (func) {
						const type = new Type(struct.name);
						node.type = type;
						node.name = struct.name;
					}
				}
			} else if (struct.type_params.length > 0) {
				// A generic struct whose only constructor is the bodyless auto
				// (field-based) `#init`, constructed WITHOUT call-site type args
				// (`var Holder<int> h = Holder(7)`): recover the type args from
				// the expected (annotation / return / parameter) type so the call
				// points at the monomorphized init, exactly like the explicit-args
				// branch above. Without this the call keeps the generic name and
				// links against a `<Generic>_init` symbol no backend emits.
				const expected = status.expected_type;
				// The expected type may also be a registered MONO of the struct
				// (`Box_int`), e.g. a generic container's `mv T value` parameter
				// once `T` is bound: recover its args from the mono.
				const expected_mono =
					!node.type_args?.length && expected?.name && !expected.type_args?.length
						? status.structs.find(
								(s) =>
									s.name === expected.name &&
									s.source_type_args?.length === struct.type_params.length &&
									mono_type_name(struct.name, s.source_type_args) === s.name,
							)
						: undefined;
				const expected_args =
					!node.type_args?.length &&
					expected?.name === struct.name &&
					expected.type_args?.length === struct.type_params.length
						? expected.type_args
						: expected_mono?.source_type_args;
				const target = expected_args ? monomorphize(struct, expected_args, status) : null;
				if (target) {
					func = find_function_by_params(target.functions, "#init", arg_types, node.param_names);
					if (func) {
						const type = new Type(struct.name);
						type.type_args = expected_args;
						node.type = type;
						node.type_args = expected_args;
						// The arguments came from the EXPECTED type, not the
						// written call — stamp that so the redundant-annotation
						// lint treats the annotation as load-bearing.
						node.type_args_from_expected = true;
						// Point the call at the mono's emission name so the build
						// emits `<Generic_<T>>_init`, not the never-emitted generic.
						node.name = target.name;
						if (is_overloaded(target, "#init")) {
							node.mangled_name = mangled_label(func, target.name);
						}
					}
				} else if (status.type_params.length === 0) {
					// No concrete expected type to recover args from (and not
					// inside a generic body, which defers): report the gap
					// instead of emitting the unresolvable generic init call.
					add_error(
						status,
						"cannot_infer_type_arguments",
						`Cannot infer type arguments for ${struct.name} — spell them, e.g. '${struct.name}<...>(...)'`,
						node.start,
					);
					return false;
				}
			} else {
				func = find_function_by_params(struct.functions, "#init", arg_types, node.param_names);
				if (func) {
					const type = new Type(struct.name);
					type.type_args = node.type_args;
					node.type = type;
					// Point the call at the resolved declaration's emission
					// name so the build emits `<label>_init`, not a same-named
					// sibling's.
					node.name = struct.name;
					if (is_overloaded(struct, "#init")) {
						node.mangled_name = mangled_label(func, struct.name);
					}
				}
			}
		}
	}

	// The private field-wise `#init` a synthesized `copy()` builds with
	// (copy_synthesis): only that call binds it (overload resolution skips it).
	if (node.synthesized_copy_ctor) {
		const owner = structs_named(status.structs, node.name).at(-1);
		const shell = owner?.functions.find((f) => f.is_copy_shell_init);
		if (owner && shell) {
			func = shell;
			node.mangled_name = mangled_label(shell, owner.name);
		}
	}

	// `T(args) + [ field = value, ... ]` (retired) and a base-bearing
	// `[ .. T(args), ... ]` literal both arrive as `field_overrides` on the
	// call. Validate them against the struct's fields: each must name a real
	// field that is NOT an #init param (set positionally) and HAS a declared
	// default (required fields are owned by #init). This keeps the overlay
	// from becoming a back door around construction.
	if (node.field_overrides?.length) {
		const override_struct = structs_named(status.structs, node.name).at(-1);
		if (override_struct && func) {
			validate_field_overrides(node, override_struct, func, status);
		} else {
			add_error(
				status,
				"field_overrides_need_constructor",
				"`[ ... ]` field overrides can only follow a struct constructor call",
				node.start,
			);
			node.field_overrides = undefined;
		}
	}

	if (!func && node.name.startsWith("_string_interpolate_")) {
		const length = parseInt(node.name.substring("_string_interpolate_".length));
		func = new FunctionNode(0, "pub", node.name, node.type, [
			new ParameterNode(0, "pattern"),
			...Array.from({ length }, (_, i) => new ParameterNode(0, `arg${i + 1}`)),
		]);
	}

	if (!func) {
		const param_index = status.values.findLastIndex((v) => v.name === node.name);
		const param_value = param_index >= 0 ? status.values[param_index] : undefined;
		// A func-typed value: either the type is literally `func`, or the
		// declaration carried a signature (func_params). The latter covers
		// `out`-returning signatures, whose StackValue type is the RETURN
		// type (`var func (int, out bool) f2` stores type bool) and would
		// otherwise miss this branch entirely ("Function not found").
		const is_func_value =
			!!param_value &&
			(param_value.type.name === "func" ||
				param_value.func_params !== undefined ||
				param_value.func_return_type !== undefined);
		if (is_func_value && param_value) {
			// A nullable func value (`var func? (out int) f = null`) called
			// while the checker still tracks it as null: reject like any
			// other null-variable use. A `f != null` guard narrows the
			// branch's copy (check_if_else_node), so guarded calls pass.
			// (A plain value reference goes through check_value_node's gate;
			// a call's callee name never does, so it is checked here.)
			if (param_value.is_null && !status.allow_null_value) {
				add_error(
					status,
					"variable_may_be_null",
					`Variable '${node.name}' may be null`,
					node.start,
				);
				return false;
			}
			// A moved func value (its descriptor was transferred to another
			// owner) cannot be called — same use-after-mv rule as a plain
			// value read (check_value_node).
			if (is_moved(node.name, status)) {
				add_error(status, "use_after_mv", `Variable '${node.name}' used after mv`, node.start);
				return false;
			}
			// Calling a CAPTURED func value from inside a lambda is itself a
			// capture (CLOSURE.md Phase 2c): resolve it through the funnel
			// so the enclosing closure records it (a nested capturing closure
			// is mv-captured; a capture-free one needs no env).
			maybe_record_capture(node.name, param_value, param_index, status, node.start);
			func = new FunctionNode(
				0,
				"pub",
				node.name,
				param_value.func_return_type || param_value.type,
			);
			// The signature may live on the declaration (StackValue) or on
			// the type — check both, preferring the declaration's.
			const param = status.stack
				.flatMap((n: any) => n.params || [])
				.find((p: any) => p.name === node.name);
			const sig_params =
				param?.func_params ?? param_value.func_params ?? param_value.type.func_params;
			if (sig_params) {
				func.params = sig_params;
			}
			const sig_return =
				param?.func_return_type ??
				param_value.func_return_type ??
				param_value.type.func_return_type;
			if (sig_return) {
				func.return_type = sig_return;
			}
			node.is_func_param = true;
		}
	}

	if (!func) {
		// Inside a generic struct's body, a constructor call like Buffer<T>()
		// can't be monomorphized yet (T is unresolved). Defer it: the enclosing
		// generic will be monomorphized later, which substitutes the field value.
		if (status.type_params.length > 0) {
			return false;
		}
		// Shorthand enum case constructor with args: `.case(arg1, arg2)`.
		// Resolve via the expected type (an enum), rewrite the call's name to
		// the mangled `Enum_case` form, and mark it so the build lowers it as
		// an enum constructor (mirroring `Enum.case(args)` access calls).
		if (node.name.startsWith(".") && node.name.length > 1) {
			const case_name = node.name.substring(1);
			const expected = status.expected_type;
			if (!expected?.name) {
				add_error(
					status,
					"enum_case_needs_type",
					`Cannot resolve .${case_name} without a type hint`,
					node.start,
				);
				return false;
			}
			let enum_node = status.enums.find((e) => e.name === expected.name);
			if (enum_node?.is_generic) {
				// A generic enum as the expected type resolves through its
				// concrete instantiation (`.ok(5)` against `Result<int, string>`
				// → the `Result_int_string` mono).
				const mono =
					expected.type_args?.length === enum_node.type_params.length
						? monomorphize_enum(enum_node, expected.type_args, status)
						: null;
				if (!mono) {
					add_error(
						status,
						"generic_enum_needs_type_arguments",
						`Cannot resolve .${case_name}: generic enum ${enum_node.name} requires concrete type arguments`,
						node.start,
					);
					return false;
				}
				enum_node = mono;
			}
			if (!enum_node) {
				add_error(status, "type_not_enum", `Type ${expected.name} is not an enum`, node.start);
				return false;
			}
			const enum_case = enum_node.cases.find((c) => c.name === case_name);
			if (!enum_case) {
				add_error(
					status,
					"unknown_enum_case",
					`Unknown enum case: .${case_name} on ${expected.name}`,
					node.start,
				);
				return false;
			}
			if (has_named_args(node.param_names)) {
				add_error(
					status,
					"enum_case_positional_arguments",
					`Enum case .${case_name} takes its arguments by position`,
					node.start,
				);
				return false;
			}
			if (enum_case.params.length !== node.params.length) {
				add_error(
					status,
					"enum_case_argument_count",
					`Enum case .${case_name} expects ${enum_case.params.length} arguments, got ${node.params.length}`,
					node.start,
				);
				return false;
			}
			wrap_args_for_params(enum_case.params, node);
			for (const param of node.params) {
				const old_expected = status.expected_type;
				// Bind each call arg against the corresponding case param type
				// so e.g. `.fixed(int pixels)` checks `50` against `int`.
				const idx = node.params.indexOf(param);
				if (enum_case.params[idx]) {
					status.expected_type = enum_case.params[idx].type;
				}
				check_node(param, status);
				status.expected_type = old_expected;
			}
			// A CLASS/TRAIT case payload is an OWNING slot — enforce the
			// ownership contract (see enforce_case_payload_ownership).
			enforce_case_payload_ownership(case_name, enum_case.params, node.params, node, status);
			// The in-place construction stamp (enum-payload tranche): direct
			// call arguments of the payload type construct straight into the
			// payload slot. Runs BEFORE the string hoist, whose skip list is
			// this stamp — a stamped string argument's fresh buffer is claimed
			// by the payload, and hoisting it would double-free.
			stamp_in_place_enum_payloads(enum_case, node.params, node, status);
			// A computed string argument (`s.copy()`, a call) needs an owning
			// temp — the case ctor strdups the payload, so the argument's own
			// storage must survive to a scope exit (see hoist_case_string_arg_temp).
			hoist_case_string_arg_temp(
				enum_case.params,
				node.params,
				status,
				node.in_place_payload_indices,
			);
			node.type = new Type(enum_node.name);
			node.is_static = true;
			node.name = `${enum_node.name}_${case_name}`;
			node.is_enum_shorthand = true;
			return true;
		}
		add_error(status, "function_not_found", `Function not found: ${node.name}`, node.start);
		return false;
	}

	// Named arguments go into parameter order before a generic function's
	// type arguments are inferred from them.
	if (!bind_named_args(node, func, status)) return false;
	if (func.is_generic) {
		const specialized = specialize_function(func, node, status);
		if (specialized) {
			node.name = specialized.name;
			return check_function_call(node, status, specialized);
		}
		return false;
	}

	return check_function_call(node, status, func);
}

export function monomorphize(
	generic_struct: StructNode,
	type_args: Type[],
	status: CheckStatus,
): StructNode | null {
	if (type_args.length !== generic_struct.type_params.length) {
		add_error(
			status,
			"type_argument_count",
			`Expected ${generic_struct.type_params.length} type arguments for ${generic_struct.name}, got ${type_args.length}`,
			generic_struct.start,
		);
		return null;
	}

	// If any type argument is an unresolved type parameter (e.g. we are inside
	// the body of a generic struct like Tree<T> checking its Buffer<T> field),
	// don't materialize a phantom `Buffer_T` — it will be created later when
	// the enclosing generic is itself monomorphized with concrete type args.
	// Recursive, so `Wrapper<List<T>>` inside `Outer<T>` defers too (the inner
	// arg still references T even though the outer arg names a real generic).
	if (type_args.some((t) => type_contains_unresolved_param(t, status))) {
		return null;
	}

	// Nested generic instantiation (`Wrapper<List<int>>`): a type argument
	// that is itself an instantiated generic. Recursively materialize the
	// inner mono (`List_int`) and carry its FLATTENED name as the type
	// argument, so the name-only substitution below resolves every use of
	// the type param to a real, emitted struct — never the bare generic
	// (which has no emitted body and previously hung the checker).
	// A nullable or array argument instantiates on its wrapper struct
	// (generic_arg_wrap.ts); anything else flattens a nested instantiation.
	// A tuple argument (`List<[int, string]>`) instantiates on its generated
	// struct, in place so every holder of the argument names the same type.
	for (let i = 0; i < type_args.length; i++) {
		const t = type_args[i];
		if (t.name === "tuple" && t.tuple_types?.length && !t.is_array) {
			type_args[i] = materialize_type(t, status);
		}
	}
	const flat_args = type_args.map((t) =>
		flatten_nested_generic_arg(
			wrap_type_arg(generic_struct.name, with_declared_name(t, status), status),
			status,
		),
	);

	const mono_name = mono_type_name(generic_struct.name, flat_args);

	const existing = structs_named(status.structs, mono_name).at(0);
	if (existing) return existing;
	// Made in a scope that has since ended: this scope gets the same one.
	const root_node = status.stack[0] as RootNode | undefined;
	const made = root_node?.mono_structs?.get(mono_name);
	if (made) {
		add_visible_struct(made, status);
		return made;
	}

	const substitution = new Map<string, string>();
	for (let i = 0; i < generic_struct.type_params.length; i++) {
		substitution.set(generic_struct.type_params[i], flat_args[i].name);
	}

	check_type_bounds(
		generic_struct,
		flat_args,
		(i) => type_args[i].start ?? generic_struct.start,
		status,
	);

	const mono_fields = generic_struct.fields.map((field) => {
		const resolved_type = substitute_type(field.type, substitution);
		const mono_field = new DeclarationNode(
			field.start,
			field.visibility,
			field.declaration,
			field.name,
			resolved_type,
			field.value ? (clone_node(field.value) as BaseNode) : undefined,
		);
		// Attributes ride the substitution — a reflected field's @Name must
		// reach META.info over the mono instantiation too.
		mono_field.attrs = field.attrs;
		mono_field.constraint = field.constraint && clone_node(field.constraint);
		// Substitute type params in field default values (e.g. Buffer<T>()
		// becomes Buffer_int() when Tree<T> is monomorphized to Tree_int).
		if (mono_field.value) {
			// A field whose type was inferred from its constructor call
			// (`var items = Buffer<T>()`, no annotation) has no type yet when
			// the generic is monomorphized ahead of its own file being checked —
			// which is the norm for library structs, since user code triggers
			// the mono. Recover the constructed type from the initializer
			// (`Buffer` + the substituted type args) so the block below
			// monomorphizes the buffer and the emitted field type is concrete,
			// exactly as an annotation would have made it. Runs before the raw
			// substitution, which would otherwise rename the call to a mono name
			// that does not exist yet.
			if (!mono_field.type.name && mono_field.value.node_type === "func_call") {
				const call = mono_field.value as FunctionCallNode;
				const target = structs_named(status.structs, call.name).at(0);
				if (target?.type_params.length && call.type_args?.length === target.type_params.length) {
					const constructed = new Type(call.name);
					constructed.type_args = call.type_args.map((arg) => substitute_type(arg, substitution));
					mono_field.type = constructed;
				}
			}
			substitute_raw_in_node(
				mono_field.value,
				substitution,
				status.structs,
				undefined,
				status.traits,
				{ enums: status.enums, bitsets: status.bitsets },
				status.arch,
			);
		}
		mono_field.is_library = field.is_library;
		mono_field.is_readonly = field.is_readonly;
		mono_field.is_view_keyword = field.is_view_keyword;
		return mono_field;
	});

	// Compile-time class-ness OR trait-ness: a `Buffer<Elem>` field resolves
	// to HandleBuffer<Elem> when Elem is a class OR a trait (both are stored as
	// 8-byte owned pointers and freed per-element on destroy — a trait-typed
	// slot dispatches destroy via the vtable). Otherwise Elem is a value type
	// and we keep Buffer<Elem>. The field type AND its default constructor are
	// rewritten to the monomorphized name (e.g. HandleBuffer_Animal /
	// HandleBuffer_Speaker / Buffer_int) so types match and every build path
	// resolves against the concrete buffer directly.
	for (const field of mono_fields) {
		const elem = field.type.name === "Buffer" ? field.type.type_args?.[0] : undefined;
		if (!elem?.name) continue;
		const elem_is_class = !!structs_named(status.structs, elem.name).find((s) => s.is_class);
		const elem_is_trait = !!status.traits.find((t) => t.name === elem.name);
		const generic = status.structs.find(
			(s) => s.name === (elem_is_class || elem_is_trait ? "HandleBuffer" : "Buffer"),
		);
		if (!generic) continue;
		const buf_mono = monomorphize(generic, [elem], status);
		if (!buf_mono) continue;
		field.type.name = buf_mono.name;
		field.type.type_args = undefined;
		if (field.value?.node_type === "func_call") {
			const dv = field.value as FunctionCallNode;
			dv.name = buf_mono.name;
			dv.type_args = undefined;
		}
	}

	const mono_struct = new StructNode(
		generic_struct.start,
		generic_struct.visibility,
		mono_name,
		generic_struct.traits,
		mono_fields,
		[],
	);
	// The flattened args (nested generics already resolved to their mono
	// names) so downstream consumers — e.g. specialize_function's inference
	// substitution — see concrete, resolvable type names.
	mono_struct.source_type_args = flat_args;
	mono_struct.generic_name = generic_struct.source_name ?? generic_struct.name;
	mono_struct.attrs = generic_struct.attrs;
	mono_struct.is_class = generic_struct.is_class;
	mono_struct.is_box_wrapper = generic_struct.is_box_wrapper;
	// STRUCT_PLAN_3 B1 full cutover: a mono's ownership is DERIVED from its
	// substituted fields, mirroring enum_mono — a generic whose type param
	// lands on a mv field (`Wrapper<List<int>>`) is move-only like a
	// spelled `mv struct` (the Copyable verifier would otherwise reject
	// the generated mono, which cannot be spelled `mv`).
	const derived_owning = mono_fields.some((f) => type_owns_heap(f.type, status));
	mono_struct.is_owning = generic_struct.is_owning || derived_owning;
	// B1 residual closed — the Copyable verifier extends to generic
	// TEMPLATES: a bare-T field slips the template-level verifier (the type
	// param resolves to nothing there), so without this rule the mono above
	// silently derived what the declaration never spelled. The declaration
	// is the contract (as for concrete structs): when an instantiation's
	// substituted fields own heap, the template must be spelled
	// `mv struct Wrapper<T>` — which also makes the value-T instantiations
	// move-only, so the spelling is demanded only from templates whose
	// instantiations should EVERY be mv. Class templates stay out (the
	// Copyable verifier's domain is value structs).
	if (derived_owning && !generic_struct.is_owning && !generic_struct.is_class) {
		const param_list = generic_struct.type_params.join(", ");
		add_error(
			status,
			"instantiates_owning_type",
			`'${generic_struct.name}<${param_list}>' instantiates to an owning type — a substituted field owns heap memory --> mark the generic \`mv struct ${generic_struct.name}<${param_list}>\``,
			generic_struct.start,
		);
	}
	mono_struct.is_library = generic_struct.is_library;
	// Namespace stamps ride the mono: visibility gates resolve the mono's
	// declaring namespace through its template's (docs/SCOPING.md).
	mono_struct.namespace = generic_struct.namespace;
	mono_struct.file_id = generic_struct.file_id;
	// Trait conformance args ride along, substituted (`class Thread<T> :
	// Spawnable<T>` monomorphizes to `Thread_uint64 : Spawnable_uint64`).
	// Without this the mono clone's trait_args are empty and the conformance
	// arity check mis-reports the generic trait as bare.
	mono_struct.trait_args = (generic_struct.trait_args ?? []).map((args) =>
		args?.map((t) => substitute_type(t, substitution)),
	);

	// Register the mono struct BEFORE processing methods, so the method and
	// custom #init checks below resolve self's type and field/method
	// accesses against it.
	add_visible_struct(mono_struct, status);
	status.types.push(mono_name);
	if (root_node?.node_type === "root") {
		(root_node.mono_structs ??= new Map()).set(mono_name, mono_struct);
	}

	const cloned_methods: FunctionNode[] = [];
	// An instantiation whose stored values can't be copied (an owning class
	// or trait argument that isn't a `Box`, or an owning struct with no deep
	// copy) keeps its `copy` method — calling it is rejected at the call
	// site (check_access_node) — but isn't Copyable: the compiler must never
	// call that copy on its own (an outer container's copy, a field copy).
	// The traits array is the template's: filter, don't splice.
	const copyable_at = flat_args.some((arg) => type_arg_blocks_copy(arg.name, status))
		? mono_struct.traits.indexOf("Copyable")
		: -1;
	if (copyable_at >= 0) {
		mono_struct.traits = mono_struct.traits.filter((_, i) => i !== copyable_at);
		mono_struct.trait_args = mono_struct.trait_args.filter((_, i) => i !== copyable_at);
	}
	// A box's marker is spent on its template (stamped as `is_box_wrapper`):
	// the wrapper has no trait table, so no `_vt` slot to fill.
	const box_marker_at = mono_struct.traits.indexOf(BOX_MARKER);
	if (box_marker_at >= 0) {
		mono_struct.traits = mono_struct.traits.filter((_, i) => i !== box_marker_at);
		mono_struct.trait_args = mono_struct.trait_args.filter((_, i) => i !== box_marker_at);
	}
	for (const func of generic_struct.functions) {
		if (func.name === "#init") continue;
		// Clone the method as written, not as the template's check left it
		// (T-typed annotations, lifts against the generic Result): the clone
		// is checked below against this instantiation's concrete types.
		const source = generic_struct.pristine_functions?.get(func) ?? func;
		const cloned = clone_node(source) as FunctionNode;
		cloned.checked = false;
		cloned.copyable_types = copyable_bindings(generic_struct, substitution);
		// The System templates' `return 0` zero value (Map.get's miss). User
		// templates don't get it: a zero string or struct isn't a usable value.
		if (
			generic_struct.is_library &&
			generic_struct.type_params.includes(source.return_type?.name)
		) {
			cloned.returns_type_param_zero = true;
		}
		if (func.type_params.length > 0) {
			// A generic METHOD stays a template on the mono struct: each call
			// specializes it over its own parameters (specialize_method).
			cloned.return_type = substitute_type(cloned.return_type, substitution);
			for (const param of cloned.params) substitute_param_signature(param, substitution);
			cloned.type_params = [...func.type_params];
			cloned.type_param_bounds = func.type_param_bounds;
			cloned.is_generic = true;
			cloned.method_template = { func, substitution };
			cloned.checked = true;
			mono_struct.functions.push(cloned);
			continue;
		}
		const queued = !!root_node?.pending_mono_methods;
		keep_ownership_constants = queued;
		substitute_raw_types(
			cloned,
			substitution,
			status.structs,
			status.traits,
			{
				enums: status.enums,
				bitsets: status.bitsets,
			},
			status.arch,
		);
		keep_ownership_constants = false;
		if (queued) unsettled_clones.set(cloned, substitution);
		fold_substituted_constant_ifs(cloned.statements);
		// Compile-time `#for` loops and `T()` constructions in the body
		// resolve during the clone's check (empty type_params stack) — once
		// their type-parameter references name the bound types.
		substitute_pragma_iterables(cloned.statements, substitution);
		substitute_generic_constructs(cloned.statements, substitution, status);
		// Unrolled here rather than in the check, so a loop that can't
		// expand names this specialization.
		expand_pragma_fors_in_list(
			cloned.statements,
			status,
			`${generic_struct.name}<${flat_args.map((a) => a.name).join(", ")}>`,
		);
		rewrite_meta_name_chains(cloned.statements, status, substitution);
		// Deferred `type`-parameter forwarding calls (`inner(List<T>)`): the
		// comptime argument rewrites through the substitution.
		resolve_deferred_type_param_calls(cloned.statements, substitution, status, false);
		rename_local_labels(cloned, mono_name);
		retarget_own_static_calls(cloned.statements, generic_struct, mono_name);
		substitute_body_types(cloned.statements, substitution);
		materialize_mono_enum_types(cloned.statements, substitution, status);
		// A composed / anonymous error set in the signature becomes its
		// generated enum before the Result mono is made over it.
		materialize_result_anon_slots(cloned, status);
		cloned.return_type = substitute_type(cloned.return_type, substitution);
		if (cloned.return_type.type_args?.length) {
			cloned.return_type = materialize_generic_enum_type(cloned.return_type, status);
		}
		for (const param of cloned.params) {
			// substitute_param_signature substitutes param.type (once — a second
			// pass would rebuild a nested array's row type without its heap kind).
			substitute_param_signature(param, substitution);
			if (param.type.type_args?.length) {
				param.type = materialize_generic_enum_type(param.type, status);
			}
			if (param.constraint) {
				substitute_raw_in_node(
					param.constraint,
					substitution,
					status.structs,
					undefined,
					status.traits,
					{ enums: status.enums, bitsets: status.bitsets },
					status.arch,
				);
			}
		}
		// `self` is the mono struct, so the body's self.method() calls bind to
		// the cloned methods (and self's fields to the substituted ones).
		const self_param = cloned.params.find((p) => p.is_self_param);
		if (self_param) self_param.type = new Type(mono_name);
		cloned_methods.push(cloned);
		mono_struct.functions.push(cloned);
	}

	// A library instance's methods wait for a call (check.ts drains only the
	// demanded ones), marked before the constructors below are checked, so
	// their calls demand too. What the checker can't see calling a method
	// runs anyway: the compiler's own calls (trait tables, the backends'
	// lowerings), raw bodies' calls, and a static called on the bare generic
	// (`Task.set_pool_size`, which the backends bind to any instance). Only
	// with the dead-library skip, which collects the raw names.
	const program_raw_names = root_node?.raw_names;
	if (mono_struct.is_library && program_raw_names && root_node?.pending_mono_methods) {
		const trait_members = new Set(status.traits.flatMap((t) => t.functions.map((f) => f.name)));
		const raw_names = [raw_names_in(cloned_methods), program_raw_names];
		for (const cloned of cloned_methods) {
			cloned.checked_on_demand =
				cloned.params.some((p) => p.is_self_param) &&
				check_on_demand(cloned, trait_members, raw_names);
		}
	}

	if (mono_struct.is_library && root_node?.pending_mono_methods) {
		const added = cloned_methods.filter((f) => f.is_extension);
		if (added.length) {
			const trait_members = new Set(status.traits.flatMap((t) => t.functions.map((f) => f.name)));
			for (const cloned of added) {
				cloned.checked_on_demand = extension_on_demand(cloned, trait_members);
			}
		}
	}

	const init_return_type = new Type(generic_struct.name);
	init_return_type.type_args = flat_args.map((t) => {
		const copy = new Type(t.name, t.is_static, t.is_array, t.length);
		copy.is_ref = t.is_ref;
		copy.is_nullable = t.is_nullable;
		return copy;
	});

	// Stage 4 composition (mirrors specialize_function): forward this
	// mono's `type` bindings so a RE-CHECKED clone body can pass the
	// struct's type parameter on to another generic's `type` parameter
	// (`inner(T)` inside a custom #init or the synthesized copy). Only
	// PARAMETER bindings forward — the substitution map's other entries are
	// generic-STRUCT rewrites (`Buffer` -> `Buffer_int`), not type-argument
	// spellings.
	const mono_type_bindings = new Map<string, string>();
	for (const tp of generic_struct.type_params) {
		const bound = substitution.get(tp);
		if (bound) mono_type_bindings.set(tp, bound);
	}

	const custom_inits = generic_struct.functions.filter((f) => f.name === "#init" && f.has_body);
	// A variadic-tuple #init (`...[TK, TV] pairs`) whose tuple contains a
	// CLASS/TRAIT element cannot be cloned for a reference-typed
	// instantiation: the pair materializes as a value struct with a
	// trait/class-typed field (rejected — byte-copy shares the reference),
	// and the body's borrowed pair element can't feed a `mv TV` param (the
	// ownership chain breaks at the variadic boundary). Skip that init
	// (per-overload) so the remaining overloads still clone and
	// `Map<string, SomeTrait>()` + `set()` works fully; passing pairs is
	// rejected at the call site with targeted guidance (see
	// reject_variadic_pairs_on_reference_map).
	// The concrete type args are in scope here (flat_args) — check THOSE,
	// not the generic declaration's unresolved TK/TV params.
	const variadic_init_unsupported = (init: FunctionNode) =>
		init.params.some((p) => p.is_variadic && p.type.tuple_types?.length) &&
		flat_args.some(
			(arg) =>
				status.traits.some((tr) => tr.name === arg.name) ||
				structs_named(status.structs, arg.name).some((s) => s.is_class),
		);
	// Only treat a custom #init as the monomorphized constructor when its
	// body is real Nomen code. A raw-`#arch`-only #init (e.g. Array<T>'s) is
	// a hand-written primitive that assumes a pointer `self` and is never
	// invoked through the normal constructor path — keep the old behaviour
	// of synthesizing a field-based #init for those. Every Nomen overload
	// clones so an overloaded constructor template instantiates all of its
	// signatures.
	let cloned_custom_init = false;
	const cloned_inits: FunctionNode[] = [];
	for (const generic_init of custom_inits) {
		if (variadic_init_unsupported(generic_init)) continue;
		if (!generic_init.statements.some((s) => s.node_type !== "raw")) continue;
		// A generic struct with a custom #init (e.g. Map<K,V>'s variadic-tuple
		// constructor) is cloned + type-substituted + re-checked here, so its
		// variadic tuple param materializes against the concrete type args and
		// its body resolves self.method() against the monomorphized struct.
		const cloned = clone_node(generic_init) as FunctionNode;
		substitute_raw_types(
			cloned,
			substitution,
			status.structs,
			status.traits,
			{
				enums: status.enums,
				bitsets: status.bitsets,
			},
			status.arch,
		);
		fold_substituted_constant_ifs(cloned.statements);
		// The cloned #init body IS re-checked, so its deferred compile-time
		// `#for` loops expand then — but the iterable's type-parameter
		// reference must be rewritten to the bound name first (the re-check
		// runs with an empty type_params stack).
		substitute_pragma_iterables(cloned.statements, substitution);
		substitute_generic_constructs(cloned.statements, substitution, status);
		rename_local_labels(cloned, mono_name);
		cloned.return_type = new Type(mono_name);
		cloned.type_params = [];
		for (const param of cloned.params) {
			// substitute_param_signature substitutes param.type (once — a second
			// pass would rebuild a nested array's row type without its heap kind).
			substitute_param_signature(param, substitution);
			if (param.constraint) {
				substitute_raw_in_node(
					param.constraint,
					substitution,
					status.structs,
					undefined,
					status.traits,
					{ enums: status.enums, bitsets: status.bitsets },
					status.arch,
				);
			}
		}
		// The self param's type was the generic struct name (e.g. "Map"); it
		// must resolve to the monomorphized struct so the body's
		// self.method() calls bind to the cloned methods instead of
		// re-triggering monomorphization of the same generic struct.
		const cloned_self = cloned.params.find((p) => p.is_self_param);
		if (cloned_self) {
			cloned_self.type = new Type(mono_name);
		}
		// Register the mono struct BEFORE re-checking the cloned #init body,
		// so lookups (self's type, method resolution) find it instead of
		// recursing through monomorphize again. (Already pushed above, before
		// the method loop.)
		mono_struct.functions.push(cloned);
		const root_status: CheckStatus = {
			stack: status.stack,
			scope_depth: status.scope_depth,
			types: status.types,
			values: [],
			function_value_base: 0,
			structs: status.structs,
			traits: status.traits,
			enums: status.enums,
			bitsets: status.bitsets,
			functions: status.functions,
			allocations: [],
			var_name_counter: status.var_name_counter,
			type_params: [],
			errors: status.errors,
			function_emission_names: status.function_emission_names,
			// Preserve the trusted-internal opt-in across the clone check.
			allow_internal: status.allow_internal,
			arch: status.arch,
			library_boundary: status.library_boundary,
			// Namespace scoping facts are program-wide (docs/SCOPING.md).
			file_namespaces: status.file_namespaces,
			namespace_imports: status.namespace_imports,
			package_roots: status.package_roots,
			reported_scope_errors: status.reported_scope_errors,
			is_mono_body_recheck: true,
			comptime_type_bindings: mono_type_bindings,
		};
		check_function_node(cloned, root_status);
		cloned_inits.push(cloned);
		cloned_custom_init = true;
	}
	// Same completeness rule as check_struct_node's custom-#init hook,
	// applied to the cloned inits against the monomorphized fields (the
	// generic declaration's init is skipped there).
	check_init_assigns_all_fields(mono_struct, cloned_inits, status);
	if (!cloned_custom_init) {
		const init_params: ParameterNode[] = [];
		for (const field of mono_fields) {
			if (!field.value) {
				const param = new ParameterNode(field.start, field.name, field.type);
				param.constraint = field.constraint;
				// The synthesized init byte-copies each param into its field,
				// so a field whose (substituted) type is a class OR a mv
				// value struct (List<...>/Buffer/…/anything mv heap) must
				// take it by `mv` — a plain by-value pass would leave the
				// field and the caller's variable co-mv the same storage
				// (double-free at scope exit). Mirrors
				// mark_owning_auto_init_params for non-generic structs.
				if (
					!field.type.is_nullable &&
					field.type.name &&
					(is_class_type(field.type.name, status) ||
						is_owning_struct_type_requiring_move(field.type, status))
				) {
					param.is_moved = true;
				}
				// A `mv`-declared field whose substituted type owns nothing (a
				// scalar, a plain value struct — e.g. `Box<int>`'s `mv T __value`
				// substituted to `int`) keeps a PLAIN read-only param: the mv is
				// a no-op there (B1 — field ownership derives from the type, not
				// the keyword), and a `var` param is rejected outright by the
				// var-parameter ban when the mono struct's init is checked.
				init_params.push(param);
			}
		}
		const init_func = new FunctionNode(
			generic_struct.start,
			"pub",
			"#init",
			init_return_type,
			init_params,
		);
		mono_struct.functions.push(init_func);
	}

	// A mono struct materializes mid-check, after the block-level pre-pass
	// ran — bind its trait reflection defaults here (Stringable/Equatable/
	// Hashable conformance riding the generic template) and check the bound
	// bodies now, since no later struct check will. Without this, the mono's
	// vtable would point at a trait-level default that is deliberately never
	// emitted (see build_trait_node / build_trait_functions).
	bind_and_check_trait_defaults(mono_struct, status, mono_type_bindings);

	// A fallible Task<Result<U, E>>: result() composes E with Cancelled
	// (utils/task_result.ts).
	specialize_task_result(mono_struct, generic_struct, flat_args[0], status, mono_type_bindings);

	// A mono struct materializes mid-check, after the block-level derive
	// pre-pass ran — synthesize its `copy` method here (same eligibility:
	// mv value struct with a constructible init) and check the body
	// now, since no later struct check will. Without this,
	// `Box<string>.copy()` resolves to "Function not found".
	synthesize_copy_method(mono_struct, status);
	const mono_copy = mono_struct.functions.find((f) => f.name === "copy");
	if (mono_copy && !mono_copy.checked && !cloned_methods.includes(mono_copy)) {
		check_late_method(mono_copy, mono_struct, status, mono_type_bindings);
	}

	// Check each method clone against this instantiation, the way a
	// specialized free function is checked (specialize_function): with every
	// method (and the constructor) already on the mono struct, so sibling
	// calls resolve whatever their declaration order — and, in a program
	// check, once the whole tree is checked (RootNode.pending_mono_methods),
	// since the type arguments may be declared later.
	const pending = (status.stack[0] as RootNode).pending_mono_methods;
	for (const cloned of cloned_methods) {
		if (pending) {
			// Held as checked until the queue reaches it, so the mono struct's
			// own walk (it joins the root's statements) leaves it alone.
			cloned.checked = true;
			pending.push({
				func: cloned,
				struct: mono_struct,
				bindings: mono_type_bindings,
				scope: { structs: status.structs, traits: status.traits, functions: status.functions },
			});
		} else {
			check_mono_method(cloned, mono_struct, status, mono_type_bindings);
		}
	}

	const root = status.stack[0] as RootNode;
	const already_in_root = root.statements.some(
		(s) => s.node_type === "struct" && (s as StructNode).name === mono_name,
	);
	if (!already_in_root) {
		root.statements.push(mono_struct);
	}

	return mono_struct;
}

/**
 * Check a method added to `struct` after the struct's own check ran (a mono
 * struct's synthesized `copy`, a generic-argument wrapper's): it gets its own
 * status over the shared tables, as a re-checked mono body.
 */
export function check_late_method(
	func: FunctionNode,
	struct: StructNode,
	status: CheckStatus,
	mono_type_bindings?: CheckStatus["comptime_type_bindings"],
): void {
	func.scope = struct;
	const copy_status: CheckStatus = {
		stack: status.stack,
		scope_depth: status.scope_depth,
		types: status.types,
		values: [],
		function_value_base: 0,
		structs: status.structs,
		traits: status.traits,
		enums: status.enums,
		bitsets: status.bitsets,
		functions: status.functions,
		allocations: [],
		var_name_counter: status.var_name_counter,
		type_params: [],
		errors: status.errors,
		function_emission_names: status.function_emission_names,
		allow_internal: status.allow_internal,
		library_boundary: status.library_boundary,
		arch: status.arch,
		is_mono_body_recheck: true,
		comptime_type_bindings: mono_type_bindings,
	};
	check_function_node(func, copy_status);
}

/**
 * A static call on the generic struct's own name inside one of its methods
 * (`Holder.label(21)` in a `Holder<T>` method) names this instantiation:
 * point it at the mono struct before the clone is checked (the template's
 * own functions are never emitted).
 */
function retarget_own_static_calls(
	statements: BaseNode[],
	generic: StructNode,
	mono_name: string,
): void {
	const own = new Set([generic.name, generic.source_name].filter((n): n is string => !!n));
	const visit = (node: BaseNode): void => {
		if (node.node_type === "access") {
			const access = node as AccessNode;
			const target = access.target;
			if (
				target.node_type === "value" &&
				access.access.node_type === "access_func" &&
				own.has((target as ValueNode).value) &&
				!(target as ValueNode).type_args?.length
			) {
				(target as ValueNode).value = mono_name;
			}
		}
		for (const child of child_nodes(node)) visit(child);
	};
	for (const stmt of statements) visit(stmt);
}

const declaring_scope_cache = new WeakMap<BaseNode, FunctionNode[]>();

/**
 * The nested functions in scope where a generic struct is declared: those of
 * every function body enclosing its declaration, outermost first (so the
 * innermost wins a by-name lookup). Empty for a file-scope struct.
 */
function declaring_scope_functions(
	struct: StructNode,
	root: RootNode,
	status: CheckStatus,
): FunctionNode[] {
	const generic_name = (struct as { generic_name?: string }).generic_name;
	const template =
		(generic_name && structs_named(status.structs, generic_name).find((s) => s.is_generic)) ||
		struct;
	const cached = declaring_scope_cache.get(template);
	if (cached) return cached;
	let found: FunctionNode[] = [];
	const visit = (statements: BaseNode[], enclosing: FunctionNode[]): boolean => {
		for (const stmt of statements) {
			if (stmt === template) {
				found = enclosing.flatMap((f) =>
					(f.statements ?? []).filter((n): n is FunctionNode => n.node_type === "func"),
				);
				return true;
			}
			if (stmt.node_type !== "func") continue;
			const func = stmt as FunctionNode;
			if (visit(func.statements ?? [], [...enclosing, func])) return true;
		}
		return false;
	};
	visit(root.statements, []);
	declaring_scope_cache.set(template, found);
	return found;
}

/**
 * Check a generic struct method's mono clone (monomorphize): its own status
 * over the shared tables, rooted at the program root like a specialized free
 * function, as a re-checked mono body.
 */
export function check_mono_method(
	func: FunctionNode,
	struct: StructNode,
	status: CheckStatus,
	mono_type_bindings: CheckStatus["comptime_type_bindings"],
	scope?: MonoMethodScope,
): void {
	func.scope = struct;
	const root = status.stack[0] as RootNode;
	// A queued clone checks against the root's tables plus the structs and
	// traits of the scope it was made in (a type argument declared in a
	// function body is only there; that scope's enums and functions would
	// shadow the root's relabelled entries, so they're left out); the
	// root's entries come first, so a name both hold resolves as it does
	// at the root. Declarations the check adds (further monos) go back to
	// the root's tables.
	const merge = <T>(local: T[] | undefined, global: T[]): T[] => {
		if (!local || local === global) return global;
		// Usually the scope is a copy of the root's table, made earlier.
		if (local.every((item, i) => global[i] === item)) return global;
		const known = new Set(global);
		const own = new Set(local.filter((item) => !known.has(item)));
		return own.size ? [...global, ...own] : global;
	};
	// The scope's enum methods (`enum__<Enum>__hash`, hoisted where a
	// function body declares its enum) come along too: their names carry
	// the enum's unique emission label, so they shadow nothing, and a
	// `Map<Tag, int>`'s `key.hash()` must find a body-declared `Tag`'s.
	const enum_methods =
		scope?.functions && scope.functions !== status.functions
			? enum_methods_in(scope.functions).filter((f) => !status.functions.includes(f))
			: undefined;
	// A struct a function body declares calls that body's nested functions
	// (and its enclosing bodies') by name, as its non-generic methods do.
	const nested = struct.is_library ? [] : declaring_scope_functions(struct, root, status);
	const extra = [...(enum_methods ?? []), ...nested.filter((f) => !status.functions.includes(f))];
	const tables = {
		structs: merge(scope?.structs, status.structs),
		traits: merge(scope?.traits, status.traits),
		enums: status.enums,
		bitsets: status.bitsets,
		functions: extra.length ? [...status.functions, ...extra] : status.functions,
	};
	// (Cut back below to what it has now, which is cheaper than a copy.)
	const type_count = status.types.length;
	const method_status: CheckStatus = {
		stack: [root],
		scope_depth: status.scope_depth,
		types: status.types,
		values: [],
		function_value_base: 0,
		...tables,
		allocations: [],
		var_name_counter: status.var_name_counter,
		type_params: [],
		// A System template's errors are kept apart: check.ts reports them
		// only when the program has none of its own.
		errors: struct.is_library ? (root.library_instance_errors ??= []) : status.errors,
		is_library_instance: (struct.is_library && !func.is_extension) || undefined,
		function_emission_names: status.function_emission_names,
		allow_internal: status.allow_internal,
		library_boundary: status.library_boundary,
		file_namespaces: status.file_namespaces,
		namespace_imports: status.namespace_imports,
		package_roots: status.package_roots,
		reported_scope_errors: status.reported_scope_errors,
		is_mono_body_recheck: true,
		arch: status.arch,
		comptime_type_bindings: mono_type_bindings,
	};
	settle_ownership_constants(func, method_status);
	// An instantiation on a wrapped argument (`List<int?>`): T is the
	// wrapper throughout the body, never wrapped or unwrapped again.
	with_bound_wrappers(mono_type_bindings?.values() ?? [], () =>
		check_function_node(func, method_status),
	);
	status.types.length = type_count;
	if (!scope) return;
	const keep = <T>(merged: T[], local: T[], global: T[]) => {
		if (merged === global) return;
		const known = new Set([...global, ...local]);
		global.push(...merged.filter((item) => !known.has(item)));
	};
	keep(tables.structs, scope.structs, status.structs);
	keep(tables.traits, scope.traits, status.traits);
}

/**
 * Whether a type (recursively through its type args) references an
 * unresolved type param of the enclosing generic context — e.g. the `T` in
 * `List<T>` inside `struct Outer<T>`. Such a type can't be monomorphized
 * yet; the enclosing generic's own monomorphization substitutes it later.
 */
/** Whether `type` names any of `names` — itself or in a type argument. */
export function type_mentions_names(type: Type | undefined, names: string[] | undefined): boolean {
	if (!type || !names?.length) return false;
	if (names.includes(type.name)) return true;
	return (
		!!type.type_args?.some((t) => type_mentions_names(t, names)) ||
		!!type.tuple_types?.some((t) => type_mentions_names(t, names))
	);
}

export function type_contains_unresolved_param(type: Type, status: CheckStatus): boolean {
	if (status.type_params.includes(type.name)) return true;
	return type.type_args?.some((t) => type_contains_unresolved_param(t, status)) ?? false;
}

/**
 * Flatten a nested generic type argument (`List<int>` inside
 * `Wrapper<List<int>>`) to a copy whose name is the inner instantiation's
 * monomorphized struct name (`List_int`), recursively materializing the
 * inner mono first. Non-generic args and args whose inner args are still
 * unresolved type params are returned unchanged.
 */
export function flatten_nested_generic_arg(t: Type, status: CheckStatus): Type {
	if (!t.type_args?.length) return t;
	if (status.enums.some((e) => e.name === t.name && e.is_generic)) {
		const mono = clone_type(t);
		instantiate_generic_type(mono, status);
		return mono;
	}
	const inner_generic = structs_named(status.structs, t.name).findLast((s) => s.is_generic);
	if (!inner_generic || inner_generic.type_params.length !== t.type_args.length) return t;
	if (type_contains_unresolved_param(t, status)) return t;
	const inner_mono = monomorphize(inner_generic, t.type_args, status);
	if (!inner_mono) return t;
	if (inner_generic.name === "Array" && !t.is_array) {
		register_array_row(inner_mono.name, heap_array_type_of(t));
	}
	const flat = new Type(inner_mono.name, t.is_static, t.is_array, t.length);
	flat.storage_kind = t.storage_kind;
	flat.is_ref = t.is_ref;
	flat.is_const_ref = t.is_const_ref;
	flat.is_nullable = t.is_nullable;
	return flat;
}

/**
 * Materialize the monomorphized form of a generic-struct type that carries
 * concrete type args (e.g. `List<string>` -> `List_string`), so the downstream
 * build/codegen can resolve it. A generic container that appears ONLY as a
 * parameter, return, or local-declaration type — with no `List<T>()`
 * construction site elsewhere — would otherwise never be monomorphized, and the
 * generated signature would reference a bare incomplete `struct List` instead
 * of `struct List_string` (clang then rejects `xs->length` on the incomplete
 * type). No-op for non-generic types, generics inside a generic context
 * (unresolved type params), and mismatched arg counts.
 */
export function instantiate_generic_type(type: Type, status: CheckStatus) {
	const args = type.type_args;
	if (args?.length) {
		const generic = structs_named(status.structs, type.name).at(-1);
		if (generic?.is_generic) {
			if (generic.type_params.length !== args.length) return;
			// Recursive: a nested arg (`Wrapper<List<T>>` inside a generic) still
			// references T through the inner instantiation — defer the whole thing.
			if (args.some((t) => type_contains_unresolved_param(t, status))) return;
			// (An enum argument, `List<T ! E>`, is rewritten to its mono below:
			// the element's cases are found by that name.)
			for (const arg of args) instantiate_generic_type(arg, status);
			monomorphize(generic, args, status);
			return;
		}
		// Generic enums (`Result<int, string>`): monomorphize and REWRITE the
		// annotation's name to the mono (`Result_int_string`), keeping
		// `type_args` for reference. Unlike structs (whose method resolution
		// goes through the bare name + args), enum shorthand resolution and
		// match typing key off `status.enums` by bare name, so the rewritten
		// name is what makes `.ok(5)`, `match`, and exhaustiveness resolve
		// against the concrete case payloads. Deferred when an arg still
		// references an unresolved type param (inside a generic context).
		const generic_enum = status.enums.findLast((e) => e.name === type.name);
		if (
			generic_enum?.is_generic &&
			generic_enum.type_params.length === args.length &&
			!args.some((t) => type_contains_unresolved_param(t, status))
		) {
			const mono = monomorphize_enum(generic_enum, args, status);
			if (mono) {
				// Rewrite the annotation to the mono name and CLEAR the type
				// args: build-side signature emission derives names via
				// `mono_type_name(name, args)`, so keeping args would produce
				// a doubled name (`Result_int_string_int_string`).
				type.name = mono.name;
				type.type_args = undefined;
			}
		}
		return;
	}
	// `Array<T>` (parse-rewritten to `{name: T, is_array: true, is_array_heap:
	// true}`): materialize the mono `Array_<elem>` struct so the build can
	// always lower it to `struct Array_<T>*` — no reliance on a `.with`/`.at`
	// call elsewhere having instantiated it (the old order-dependent gate). This
	// is the deterministic counterpart of the generic-struct instantiation above.
	if (type.is_array_heap) {
		const array_struct = structs_named(status.structs, "Array").at(0);
		if (array_struct?.is_generic) {
			monomorphize(array_struct, [new Type(type.name)], status);
		}
	}
}

/**
 * Synthesize per-conformer default-method overrides for generic traits.
 *
 * A generic trait's default-method body references its type params (e.g.
 * `trait Box<T> { var T item; func get = (self, out T) { return self.item } }`),
 * so a single trait-level emission can't work — `T` is unresolved. Instead,
 * for each conforming struct we clone the trait's default bodies, substitute
 * the trait's `type_params` for the struct's concrete `trait_args`, retype
 * `self` to the struct, and append the clone as a struct method. The existing
 * struct-method + vtable-override machinery then emits it on both backends,
 * and the per-trait default-body emission is skipped for generic traits
 * (build_trait_node.ts / build_aarch64 build_trait_functions).
 *
 * Abstract methods (no body) are left alone — conformers must override them
 * (validated elsewhere), and concrete overrides already work. Methods the
 * struct already provides are likewise skipped.
 */
export function synthesize_generic_trait_defaults(struct: StructNode, status: CheckStatus) {
	for (let i = 0; i < struct.traits.length; i++) {
		const trait = status.traits.find((t) => t.name === struct.traits[i]);
		if (!trait || trait.type_params.length === 0) continue;
		const args = struct.trait_args[i];
		if (!args || args.length !== trait.type_params.length) continue;

		const substitution = new Map<string, string>();
		for (let j = 0; j < trait.type_params.length; j++) {
			substitution.set(trait.type_params[j], args[j].name);
		}

		for (const trait_func of trait.functions) {
			// Only default bodies need per-conformer synthesis; abstract
			// methods are fulfilled by the struct's own override.
			if (!trait_func.has_body) continue;
			if (trait_func.name === "#init" || trait_func.name === "#destroy") continue;
			// Skip if the struct already provides an override.
			if (struct.functions.find((f) => f.name === trait_func.name)) continue;

			const cloned = clone_node(trait_func) as FunctionNode;
			// The trait default is `private` (trait functions default to
			// private), but as a struct method it must be callable through the
			// struct like any other method (struct methods default to pub).
			// The later `func.scope = struct` assignment in check_struct_node
			// would otherwise gate a private trait-clone to struct-local scope.
			cloned.visibility = "pub";
			// The specialization belongs to the CONFORMER's namespace now: the
			// derived body resolves the struct's own fields and types, which
			// live in the struct's namespace, not the trait's
			// (docs/SCOPING.md).
			cloned.namespace = struct.namespace;
			cloned.file_id = struct.file_id;
			cloned.return_type = substitute_type(cloned.return_type, substitution);
			for (const param of cloned.params) {
				// substitute_param_signature substitutes param.type (once — a second
				// pass would rebuild a nested array's row type without its heap kind).
				substitute_param_signature(param, substitution);
			}
			// The trait's `self` param is typed as the trait name (e.g. `Box`);
			// the synthesized method belongs to the struct, so field access on
			// `self` must resolve against the struct's storage.
			const self_param = cloned.params.find((p) => p.is_self_param);
			if (self_param) {
				self_param.type = new Type(struct.name);
			}
			substitute_body_types(cloned.statements, substitution);
			// The cloned body's `self` ValueNodes retain the trait's type (e.g.
			// `Box`) from when the default body was checked against the trait.
			// The builder reads ValueNode.type directly to decide struct-vs-
			// trait field access, so without retying, `self.item` would route
			// through the trait vtable with an unresolved `T`. Repoint every
			// `self` reference at the conforming struct so field access lowers
			// directly (and matches a hand-written struct method).
			retype_self_references(cloned.statements, struct.name);
			// Leave `scope` undefined (as on the trait function): a trait default
			// method is callable wherever the trait is visible, and the
			// visibility check treats an undefined scope as globally visible.
			// The builder keys field access off `status.current_struct`, not
			// `func.scope`, so the synthesized override resolves `self.field`
			// against the struct regardless.
			// A deferred `type`-parameter forwarding call resolves here too:
			// the clone is stamped checked without a re-check, so the trait
			// parameter's comptime argument rewrites through the substitution.
			resolve_deferred_type_param_calls(cloned.statements, substitution, status);
			cloned.checked = true;
			struct.functions.push(cloned);
		}
	}
}

/**
 * Recursively retype every `self` ValueNode in `nodes` to `struct_name`. The
 * trait default body was checked with `self` typed as the trait; the builder
 * reads ValueNode.type verbatim, so a stale trait type would send field access
 * through the vtable. Used by synthesize_generic_trait_defaults and the
 * generic-struct monomorphization loop.
 */
function retype_self_references(nodes: BaseNode[], struct_name: string) {
	retype_value_nodes(nodes, (name) => (name === "self" ? new Type(struct_name) : undefined));
}

function retype_value_nodes(nodes: BaseNode[], resolver: (name: string) => Type | undefined) {
	for (const node of nodes) retype_value_in_node(node, resolver);
}

function retype_value_in_node(
	node: BaseNode | undefined | null,
	resolver: (name: string) => Type | undefined,
) {
	if (!node) return;
	const any_node = node as any;
	if (node.node_type === "value") {
		const t = resolver(any_node.value);
		if (t) any_node.type = t;
	}
	if (any_node.statements && Array.isArray(any_node.statements)) {
		for (const child of any_node.statements) {
			if (child && typeof child === "object" && "node_type" in child) {
				retype_value_in_node(child, resolver);
			}
		}
	}
	if (any_node.params && Array.isArray(any_node.params)) {
		for (const child of any_node.params) {
			if (child && typeof child === "object" && "node_type" in child) {
				retype_value_in_node(child, resolver);
			}
		}
	}
	if (any_node.cases && Array.isArray(any_node.cases)) {
		for (const c of any_node.cases) {
			if (c.branch?.statements) retype_value_in_node(c.branch, resolver);
			if (c.match_value) retype_value_in_node(c.match_value, resolver);
			if (c.condition) retype_value_in_node(c.condition, resolver);
		}
	}
	if (any_node.value?.node_type) retype_value_in_node(any_node.value, resolver);
	if (any_node.left_value?.node_type) retype_value_in_node(any_node.left_value, resolver);
	if (any_node.right_value?.node_type) retype_value_in_node(any_node.right_value, resolver);
	if (any_node.target?.node_type) retype_value_in_node(any_node.target, resolver);
	if (any_node.access?.node_type) retype_value_in_node(any_node.access, resolver);
	if (any_node.condition?.node_type) retype_value_in_node(any_node.condition, resolver);
	if (any_node.if_branch?.node_type) retype_value_in_node(any_node.if_branch, resolver);
	if (any_node.else_branch?.node_type) retype_value_in_node(any_node.else_branch, resolver);
	if (any_node.item?.node_type) retype_value_in_node(any_node.item, resolver);
	if (any_node.list?.node_type) retype_value_in_node(any_node.list, resolver);
	if (any_node.constraint?.node_type) retype_value_in_node(any_node.constraint, resolver);
	// Checker-hoisted call-argument temps ride on the call node itself
	// (`func_call.allocations`), not in the statements list — their value
	// trees carry the same generic types and must be retyped with the body.
	if (Array.isArray(any_node.allocations)) {
		for (const child of any_node.allocations) {
			if (child && typeof child === "object" && "node_type" in child) {
				retype_value_in_node(child, resolver);
			}
		}
	}
}

/**
 * Resolve deferred `type`-parameter forwarding calls in a monomorphized
 * clone (COMPTIME.md stage 4 residual). A call to a generic function
 * whose `type` argument is the STRUCT's type parameter (`inner(T)` inside
 * `Wrapper<T>.m`) defers at the declaration check — the parameter is
 * unbound there, so `specialize_function`'s R3 deferral leaves the call
 * unresolved in the generic body. Method clones are stamped checked
 * without a re-check, so the clone chain resolves the call HERE: rewrite
 * the comptime argument through the substitution map (`T` -> the bound
 * name, including inside a generic-instantiation spelling
 * `List<T>` -> `List<int>`), then specialize — creating or reusing the
 * concrete clone, which is checked against its OWN parameters, so no
 * caller scope is needed — and stamp the call node the way
 * `check_function_call` would: the specialized name, the substituted
 * return type, and the resolved callee. Runtime arguments keep the shape
 * the generic body's check gave them; the retype passes around this call
 * site make them concrete.
 */
function resolve_deferred_type_param_calls(
	statements: BaseNode[],
	substitution: Map<string, string>,
	status: CheckStatus,
	// False when the body is checked afterwards: only the instantiation
	// spellings (`List<T>`) rewrite, and the check specializes the call
	// (a bare `T` forwards through its comptime bindings).
	specialize = true,
): void {
	const substitute_param_in_type = (t: Type): void => {
		const bound = substitution.get(t.name);
		if (bound !== undefined) t.name = bound;
		if (t.type_args?.length) for (const a of t.type_args) substitute_param_in_type(a);
	};
	const visit = (node: BaseNode | undefined | null): void => {
		if (!node) return;
		const any_node = node as any;
		if (
			node.node_type === "func_call" &&
			!(any_node as import("../nodes/FunctionCallNode.ts").default).resolved_function
		) {
			const call = node as import("../nodes/FunctionCallNode.ts").default;
			const func = find_free_function(status, call.name, call.qualifier);
			if (func?.is_generic && func.params.some((p) => p.is_comptime_type)) {
				let rewrote = false;
				for (const a of call.params) {
					if (a.node_type !== "value") continue;
					const value_node = a as import("../nodes/ValueNode.ts").default;
					const bound = specialize ? substitution.get(value_node.value) : undefined;
					if (bound !== undefined) {
						value_node.value = bound;
						rewrote = true;
					}
					// A generic-instantiation spelling over the parameter
					// (`inner(List<T>)`) — the args rewrite through the same map
					// so the comptime branch materializes the right mono.
					if (value_node.type_args?.length) {
						for (const t of value_node.type_args) substitute_param_in_type(t);
						rewrote = true;
					}
				}
				if (rewrote && specialize) {
					const specialized = specialize_function(func, call, status);
					if (specialized) {
						call.name = specialized.name;
						call.type = specialized.return_type;
						set_resolved_function(call, specialized);
					}
				}
			}
		}
		if (any_node.statements && Array.isArray(any_node.statements)) {
			for (const child of any_node.statements) {
				if (child && typeof child === "object" && "node_type" in child) {
					visit(child);
				}
			}
		}
		if (any_node.params && Array.isArray(any_node.params)) {
			for (const child of any_node.params) {
				if (child && typeof child === "object" && "node_type" in child) {
					visit(child);
				}
			}
		}
		if (any_node.value?.node_type) visit(any_node.value);
		if (any_node.left_value?.node_type) visit(any_node.left_value);
		if (any_node.right_value?.node_type) visit(any_node.right_value);
		if (any_node.target?.node_type) visit(any_node.target);
		if (any_node.index?.node_type) visit(any_node.index);
		if (any_node.access?.node_type) visit(any_node.access);
		if (any_node.condition?.node_type) visit(any_node.condition);
		if (any_node.if_branch?.statements) {
			for (const child of any_node.if_branch.statements) visit(child);
		}
		if (any_node.else_branch?.statements) {
			for (const child of any_node.else_branch.statements) visit(child);
		}
		if (any_node.cases && Array.isArray(any_node.cases)) {
			for (const c of any_node.cases) {
				if (c?.branch?.statements) {
					for (const child of c.branch.statements) visit(child);
				}
				if (c?.match_value?.node_type) visit(c.match_value);
				if (c?.condition?.node_type) visit(c.condition);
			}
		}
	};
	for (const stmt of statements) visit(stmt);
}

/**
 * Check a spawn-sugar construction — `Thread(fn(args))` / `Coroutine(fn(args))`
 * (the reserved library flavors) or the generalized `MyThing(fn(args))`
 * (any user Awaitable class carrying the spawn-field contract, ASYNC.md).
 * Resolves the wrapped call (function resolution, argument types, return
 * type), validates Sendable on every argument (they are
 * packed into the task environment EAGERLY, at the construction site —
 * CLOSURE.md Phase 3b), and stamps the construction as the
 * monomorphized library class `Thread<T>` / `Coroutine<T>` (or the user's
 * `MyThing<T>`) — T = the wrapped call's return type, uint64 for void —
 * the same convention as Task<T>; a non-generic class is stamped bare).
 * The result is a real, storable value: the launch (`.start()` /
 * `.detach()` on the library flavors; the class's own launch methods for a
 * user primitive) submits the packed closure, and the library flavors'
 * `#destroy` enforces must-start (the library pattern from ASYNC.md).
 */
function check_magic_ctor(node: FunctionCallNode, status: CheckStatus, name: string): boolean {
	const first = node.params[0];

	// ---- Phase 3c: the zero-argument FUNCTION VALUE form ----
	// `Thread(() => work(n))` — a lambda literal (fully self-typed; its
	// captures become the eager arguments) — or `Thread(job)` where job is
	// a zero-argument func-typed LOCAL, which the construction MOVES (the
	// task owns and disposes the closure; a later use of the local is a
	// use-after-mv error). CLOSURE.md Phase 3c.
	if (first.node_type !== "func_call") {
		return check_magic_ctor_fn_value(node, status, name, first);
	}

	const call = first as FunctionCallNode;
	status.spawned_call = call;
	if (!check_function_call_node(call, status)) {
		add_error(
			status,
			"spawned_call_unresolved",
			`Spawned call '${call.name}' did not resolve`,
			node.start,
		);
		return false;
	}
	// The trampoline invokes the wrapped function through the task closure
	// with the ENV's storage — the env's own deep copy is the ownership
	// boundary (Phase 3d). The callee therefore keeps by-address aliasing:
	// pass-by-value must not apply (a seeded param would free the env's
	// copy under the env destructor's feet — a double free).
	const spawned = call.resolved_function;
	if (spawned) spawned.address_escaped = true;
	validate_spawn_args_sendable(call, status);
	stamp_spawn_ctor(node, name);
	// An array or nullable result travels through the task in its wrapper.
	const wrapper = spawn_result_wrapper(name, call.type, status);
	if (wrapper) adapt_spawned_call(node, call, wrapper, status);
	const return_type = wrapper ?? call.type;
	// Monomorphize the class for T so its body (fields, #destroy) is
	// emitted for this instantiation; a non-generic class is stamped bare.
	const result_type_arg = spawn_result_type_arg(return_type);
	node.function_return_type = return_type;
	node.type = new Type(name);
	stamp_spawn_type_args(node, status, name, result_type_arg);
	return true;
}

/**
 * The spawn class's `T` for a wrapped call returning `return_type` (`uint64`
 * for none). The result's type ARGUMENTS are kept: a `Cell<int>` result
 * instantiates `Task<Cell<int>>` (`Task_Cell_int`), not a `Task<Cell>`
 * whose result names a struct that doesn't exist.
 */
function spawn_result_type_arg(return_type: Type | undefined): Type {
	if (!return_type?.name || return_type.name === "void" || return_type.name === "?") {
		return new Type("uint64");
	}
	const t = new Type(return_type.name);
	if (return_type.type_args?.length) t.type_args = return_type.type_args.map(clone_type);
	return t;
}

/** Flag the construction with its flavor (Thread / Coroutine / generalized
 *  Awaitable class) so the build dispatches and the Thread/Coroutine-only
 *  launch paths recognize their own. */
function stamp_spawn_ctor(node: FunctionCallNode, name: string) {
	if (name === "Thread") node.is_thread_ctor = true;
	else if (name === "Coroutine") node.is_fiber_ctor = true;
	else node.is_awaitable_ctor = true;
}

/**
 * `WeakHandle<T>(obj)` (STRUCT_PLAN_3 N3): register `obj` (a CLASS
 * instance) in the process-wide weak registry and type the construction as
 * the monomorphized `WeakHandle<T>` value. The tracked type must be a
 * class — a handle to a value-struct local would outlive the stack storage
 * it names.
 */
function check_weak_ctor(node: FunctionCallNode, status: CheckStatus): boolean {
	if (node.params.length !== 1) {
		add_error(
			status,
			"weakhandle_obj_expects",
			"`WeakHandle<T>(obj)` expects exactly one argument — the object to track",
			node.start,
		);
		return false;
	}
	const obj = node.params[0];
	if (!check_node(obj, status)) return false;
	const obj_type = type_from_value_node(obj, status);
	if (!obj_type.name || !is_class_type(obj_type.name, status)) {
		add_error(
			status,
			"weakhandle_tracks_heap",
			`WeakHandle<T> tracks a heap-resident instance (a Box<T>) — '${obj_type.name || "<unknown>"}' is not one`,
			obj.start,
		);
		return false;
	}
	// The handle owns NOTHING (no refcounts — N3): the tracked instance must
	// be owned ELSEWHERE. A fresh temporary (a call/constructor result)
	// has no other owner and would leak — require an existing binding,
	// the same shape the `ref` alias rule spells.
	if (!spawn_arg_root_name(obj)) {
		add_error(
			status,
			"weakhandle_tracks_object",
			`WeakHandle<T> tracks an object owned elsewhere — bind it to a variable first (a fresh temporary has no owner)`,
			obj.start,
		);
		return false;
	}
	// An explicit type argument must match the tracked object (`WeakHandle<
	// Window>(window)`); without one, T is the object's class.
	const explicit_t = node.type?.type_args?.[0] ?? node.type_args?.[0];
	if (explicit_t?.name && explicit_t.name !== obj_type.name) {
		add_error(
			status,
			"weakhandle_cannot_track",
			`WeakHandle<${explicit_t.name}> cannot track a '${obj_type.name}' — use WeakHandle<${obj_type.name}>`,
			node.start,
		);
		return false;
	}
	// The tracked type keeps its OWN type args (`WeakHandle<Box<Cell>>` →
	// T = Box<Cell> → mono `WeakHandle_Box_Cell`); a bare `new Type(name)`
	// would drop them and key the wrong mono.
	const tracked_t = obj_type.type_args?.length ? mono_type_name(obj_type) : obj_type.name;
	const weak_struct = resolve_declared_struct(node.name, status) as StructNode | undefined;
	if (weak_struct) monomorphize(weak_struct, [new Type(tracked_t)], status);
	node.is_weak_ctor = true;
	node.function_return_type = new Type(tracked_t);
	node.type = new Type(node.name);
	node.type.type_args = [new Type(tracked_t)];
	return true;
}

/** Monomorphize the spawn class for T and stamp the type args. A declared
 *  NON-generic Awaitable class is constructed bare (a spurious type arg
 *  would flatten into a nonexistent `X_T` mono name); everything else —
 *  generic classes, and a name with no declared struct at all (the
 *  library-less machinery-test parses, where `Thread`/`Coroutine` resolve to
 *  nothing) — carries T on the type args, which the `.start()` /
 *  nursery paths read. Also materializes Task<T>: the launch seam a user
 *  primitive drives is the TaskRuntime hooks (TaskRuntime.pool_submit / future_* —
 *  docs/ASYNC.md, "Extension: a user `Spawnable`"), and
 *  statics on the bare
 *  generic only link once a mono instantiation exists (the same
 *  materialization a `.start()` launch performs). */
function stamp_spawn_type_args(
	node: FunctionCallNode,
	status: CheckStatus,
	name: string,
	result_type_arg: Type,
) {
	const spawn_struct = structs_named(status.structs, name).at(0);
	if (!spawn_struct || spawn_struct.type_params.length > 0) {
		if (spawn_struct) {
			monomorphize(spawn_struct, [result_type_arg], status);
		}
		node.type.type_args = [result_type_arg];
	}
	const task_struct = structs_named(status.structs, "Task").at(0);
	if (task_struct && task_struct.type_params.length > 0) {
		monomorphize(task_struct, [result_type_arg], status);
	}
}

/**
 * The Phase 3c function-value flavor of the spawn constructor: the single
 * parameter is a zero-argument function value. A LAMBDA LITERAL must be
 * fully self-typed (explicit parameter types and an `out T` return — there
 * is no target signature to infer against); checking it records its
 * captures, which become the eager arguments and are Sendable-validated. A
 * FUNC-TYPED LOCAL is moved into the task (the task's adapter owns and
 * disposes the closure — which also satisfies `.detach()`'s owned-capture
 * contract by construction). Either way the construction is typed as the
 * monomorphized `Thread<T>` / `Coroutine<T>` (or the user's Awaitable class,
 * ASYNC.md) with T the function value's return type (uint64 for void).
 */
function check_magic_ctor_fn_value(
	node: FunctionCallNode,
	status: CheckStatus,
	name: string,
	first: BaseNode,
): boolean {
	const zero_arg_error = () =>
		add_error(
			status,
			"expects_zero_argument_function",
			`${name}(fn) expects a zero-argument function value — func (out T) — bind the call's arguments with the lambda's captures`,
			node.start,
		);

	let return_type: Type | undefined;
	let lambda: FunctionNode | undefined;

	if (first.node_type === "func") {
		lambda = first as FunctionNode;
		if (lambda.params.some((p) => !p.is_self_param && !p.type.name)) {
			add_error(
				status,
				"lambda_needs_parameter_types",
				`a lambda passed to ${name}(...) must declare its parameter types (no target signature to infer against)`,
				first.start,
			);
			return false;
		}
		if (lambda.params.filter((p) => !p.is_self_param).length > 0) {
			zero_arg_error();
			return false;
		}
		// Value-position lambdas are closures: synthesize the emission name
		// and stamp is_closure so the definition carries the hidden env and
		// captures are recorded during the body check (CLOSURE.md
		// Phase 2).
		if (!lambda.name) synthesize_lambda_name(lambda, status);
		const wrapper = spawn_result_wrapper(name, lambda.return_type, status);
		if (wrapper) adapt_spawned_lambda(lambda, wrapper);
		if (!check_node(lambda, status)) return false;
		return_type = lambda.return_type;
	} else {
		const value = first as ValueNode;
		const decl = status.values.findLast((v) => v.name === value.value);
		if (decl && decl.func_params !== undefined) {
			// A func-typed local: its StackValue carries the signature in
			// func_params (its `type` is the RETURN type).
			const value_params = (decl.func_params ?? []).filter((p) => !p.type.is_return_type);
			if (value_params.length > 0) {
				zero_arg_error();
				return false;
			}
			if (is_moved(value.value, status)) {
				add_error(status, "use_after_mv", `Variable '${value.value}' used after mv`, first.start);
				return false;
			}
			if (spawn_result_wrapper(name, decl.func_return_type, status)) {
				add_error(
					status,
					"expects_unevaluated_call",
					`${name}(${value.value}) can't run a stored function whose result is an array or nullable: write the lambda in ${name}(...) itself, or pass a call`,
					first.start,
				);
				return false;
			}
			// The construction MOVES the closure out of the local: the task's
			// adapter owns (and disposes) it, so the local's scope-exit
			// free-if-owned arm must skip it.
			move_variable(value.value, status);
			value.is_moved = true;
			return_type = decl.func_return_type;
		} else {
			// A named function (or a capture-free declaration lambda —
			// check_declaration_node leaves those resolving as the direct
			// function). Its static descriptor is borrowed, never owned:
			// there is nothing to mv.
			const fn = functions_named(status, value.value).at(-1);
			if (!fn) {
				add_error(
					status,
					"expects_unevaluated_call",
					`${name}(fn) expects an unevaluated call or a zero-argument function value, got '${value.value}'`,
					first.start,
				);
				return false;
			}
			if (fn.params.filter((p) => !p.is_self_param).length > 0) {
				zero_arg_error();
				return false;
			}
			// An array or nullable result needs its wrapper, which the call form
			// handles.
			if (spawn_result_wrapper(name, fn.return_type, status)) {
				const call = new FunctionCallNode(first.start, value.value);
				call.file_id = node.file_id;
				call.namespace = node.namespace;
				node.params[0] = call;
				return check_magic_ctor(node, status, name);
			}
			// Stamp the resolution exactly as check_value_node does for a
			// function referenced as a VALUE, so the build materializes the
			// closure descriptor (thunk-backed) at this site.
			value.type = new Type("func");
			set_resolved_function(value, fn);
			return_type = fn.return_type;
		}
	}

	stamp_spawn_ctor(node, name);
	node.is_func_value_ctor = true;

	// The captures become the eager arguments — everything crossing the
	// thread boundary must be Sendable (the same rule the call form's
	// packed args follow).
	for (const cap of lambda?.captures ?? []) {
		if (!is_sendable_type(cap.type.name, status)) {
			add_error(
				status,
				"spawn_argument_not_sendable",
				`Spawn argument of type ${cap.type.name || "<unknown>"} is not Sendable`,
				first.start,
			);
		}
	}

	const result_type_arg = spawn_result_type_arg(return_type);
	node.function_return_type = return_type ?? new Type("void");
	node.type = new Type(name);
	stamp_spawn_type_args(node, status, name, result_type_arg);
	return true;
}

/**
 * Substitute type-param names through a function-typed parameter's nested
 * signature (`func (T, out T)` on a generic struct method or generic free
 * function). The signature hangs off the ParameterNode itself (`func_params`
 * / `func_return_type`), which the per-param `substitute_type(param.type)`
 * loops never visit — without this, the monomorphized clone keeps the bare
 * `T` and the C backend emits an unresolved type in the function-pointer
 * signature (`T (*f)(T)`).
 */
export function substitute_param_signature(
	param: ParameterNode,
	substitution: Map<string, string>,
): void {
	param.type = substitute_type(param.type, substitution);
	param.func_params = substitute_func_params(param.func_params, substitution);
	param.func_return_type = param.func_return_type
		? substitute_type(param.func_return_type, substitution)
		: undefined;
}

function substitute_func_params(
	params: ParameterNode[] | undefined,
	substitution: Map<string, string>,
): ParameterNode[] | undefined {
	return params?.map((p) => {
		const copy = clone_node(p) as ParameterNode;
		substitute_param_signature(copy, substitution);
		return copy;
	});
}

export function substitute_type(type: Type, substitution: Map<string, string>): Type {
	const resolved_name = substitution.get(type.name) || type.name;
	// A nested array's row `T` (`Array_int` in `Array_Array_int`): the
	// heap-array type it stands for, not the `Array_int` struct value.
	const row =
		resolved_name !== type.name && !type.is_array ? array_row_type(resolved_name) : undefined;
	if (row) {
		const out = clone_type(row);
		out.is_ref = type.is_ref;
		out.is_view = type.is_view;
		out.is_const_ref = type.is_const_ref;
		// `T?` with a row `T` is a nullable ARRAY (`Array<int>?`); the row's
		// own `is_nullable` stays its elements'.
		if (type.is_nullable) out.is_nullable_array = true;
		return out;
	}
	const new_type = new Type(resolved_name, type.is_static, type.is_array, type.length);
	new_type.start = type.start;
	// Keep an `Array<T>`'s heap storage (the constructor's `is_array` makes
	// every array a stack one, so a generic `Array<T> other` param lowered
	// to a raw `T*`).
	if (type.storage_kind === "heap_array") new_type.storage_kind = "heap_array";
	// The rows of an `Array<Array<T>>`.
	if (type.is_array && type.elem) new_type.elem = substitute_type(type.elem, substitution);
	new_type.is_ref = type.is_ref;
	new_type.is_view = type.is_view;
	new_type.is_const_ref = type.is_const_ref;
	new_type.is_pointer = type.is_pointer;
	new_type.is_nullable = type.is_nullable;
	if (resolved_name !== type.name) {
		new_type.type_args = undefined;
	} else {
		new_type.type_args = type.type_args?.map((t) => substitute_type(t, substitution));
	}
	new_type.func_params = substitute_func_params(type.func_params, substitution);
	new_type.func_return_type = type.func_return_type
		? substitute_type(type.func_return_type, substitution)
		: undefined;
	// Substitute type params inside tuple types (e.g. `...[TK, TV]` →
	// `...[string, int]` when monomorphizing Map<string, int>). Keep
	// tuple_types on the (still-unmaterialized) tuple type so the re-check
	// in monomorphize can materialize the now-concrete tuple struct.
	new_type.tuple_types = type.tuple_types?.map((t) => substitute_type(t, substitution));
	// A tuple over type parameters may already be materialized for the
	// template (`[A, B]` as `_Tuple_A_B`): once an element changes, it is a
	// different tuple, so it goes back to the unmaterialized spelling for the
	// specialization to materialize.
	if (
		type.tuple_types?.length &&
		type.name?.startsWith("_Tuple_") &&
		new_type.tuple_types!.some((t, i) => mono_type_name(t) !== mono_type_name(type.tuple_types![i]))
	) {
		new_type.name = "tuple";
	}
	return new_type;
}

/**
 * A type annotation naming a GENERIC ENUM with concrete type args (e.g.
 * `Option<T>` inside a generic body, after substitution → `Option<string>`):
 * materialize the monomorphized enum and rename the type to it. Bodies are
 * not re-checked after monomorphization, so without this the clone keeps the
 * bare template name and the backends emit `Option` (an unknown C symbol) or
 * lower case payloads with the unresolved param type (a missed owned-string
 * dup, then an invalid free at scope exit).
 */
function materialize_generic_enum_type(type: Type, status: CheckStatus): Type {
	if (!type?.name || !type.type_args?.length) return type;
	const generic_enum = status.enums.find((e) => e.name === type.name && e.is_generic);
	if (!generic_enum || generic_enum.type_params.length !== type.type_args.length) return type;
	if (type.type_args.some((t) => !t.name || generic_enum.type_params.includes(t.name))) {
		return type;
	}
	const mono = monomorphize_enum(generic_enum, type.type_args, status);
	if (!mono) return type;
	const out = new Type(mono.name, type.is_static, type.is_array, type.length);
	out.is_ref = type.is_ref;
	out.is_view = type.is_view;
	out.is_const_ref = type.is_const_ref;
	out.is_pointer = type.is_pointer;
	out.is_nullable = type.is_nullable;
	out.type_args = undefined;
	return out;
}

/**
 * Sweep a monomorphized body and repoint every generic-enum mention at its
 * materialized mono: type annotations (`var Option<T> none = ...`) and bare
 * enum-name references (`Option<T>.some(...)` — the checker deferred the case
 * construction because T was unresolved). Runs after substitute_node_types,
 * which renames type args but leaves the generic enum's own name alone.
 */
function materialize_mono_enum_types(
	statements: BaseNode[],
	substitution: Map<string, string>,
	status: CheckStatus,
) {
	const visit = (node: unknown): void => {
		if (!node || typeof node !== "object") return;
		const record = node as Record<string, unknown>;
		for (const key of Object.keys(record)) {
			if (key === "parent" || key === "scope") continue;
			const v = record[key];
			if (v instanceof Type) {
				record[key] = materialize_generic_enum_type(v as Type, status);
			} else if (Array.isArray(v)) {
				for (let i = 0; i < v.length; i++) {
					const item = v[i];
					if (item instanceof Type) {
						v[i] = materialize_generic_enum_type(item as Type, status);
					} else {
						visit(item);
					}
				}
			} else if (v && typeof v === "object" && !(v instanceof Type)) {
				visit(v);
			}
		}
		const value_node = node as unknown as {
			node_type?: string;
			value?: string;
			type?: Type;
			type_args?: Type[];
		};
		if (value_node.node_type === "value" && value_node.value && status) {
			// A generic-enum NAME reference (`Option<T>.some(...)`): the enum
			// name sits in .value, with type args either on the node or on
			// .type. The checker deferred the case construction (T was
			// unresolved) and may have left .type.name empty, so look the enum
			// up by the value's name directly. The type args may also be
			// unsubstituted ([T]) — substitute_node_types only rewrites .type —
			// so substitute them here before materializing.
			const type_args = value_node.type_args ?? value_node.type?.type_args;
			const generic_enum = type_args
				? status.enums.find((e) => e.name === value_node.value && e.is_generic)
				: undefined;
			if (generic_enum && generic_enum.type_params.length === type_args!.length) {
				const concrete = type_args!.map((t) => substitute_type(t, substitution));
				const all_concrete = concrete.every(
					(t) => t.name && !generic_enum.type_params.includes(t.name),
				);
				if (all_concrete) {
					const base =
						value_node.type?.name === value_node.value
							? value_node.type
							: new Type(value_node.value);
					base.type_args = concrete;
					const materialized = materialize_generic_enum_type(base, status);
					if (materialized !== base) {
						value_node.type = materialized;
						value_node.value = materialized.name;
						value_node.type_args = undefined;
					}
				}
			}
		}
	};
	for (const stmt of statements) visit(stmt);
}

/**
 * After the monomorphizer substituted `T_NEEDS_STRDUP`/`T_FAT` with literal
 * `true`/`false`, delete the dead arm of every `if` they guard. The generic
 * body could not type-check both arms (a representation-specific arm touches
 * fields only `string` elements have, e.g. `.ptr`), so the checker skips
 * those arms; folding here means the surviving arm is the only thing the
 * clone's check and both backends ever see.
 */
function fold_substituted_constant_ifs(statements: BaseNode[]) {
	for (let i = statements.length - 1; i >= 0; i--) {
		const stmt = statements[i];
		// An `unsafe { ... }` wrapper (the library convention: unsafe-ness is
		// an implementation detail, so bodies nest the constant-if inside the
		// block) — fold inside its statement list in place.
		if (stmt.node_type === "unsafe") {
			fold_substituted_constant_ifs(
				(stmt as import("../nodes/UnsafeBlockNode.ts").default).statements,
			);
			continue;
		}
		// A loop body holds constant arms too (`List.copy`'s per-slot dispatch).
		if (stmt.node_type === "while" || stmt.node_type === "for") {
			fold_substituted_constant_ifs((stmt as unknown as { statements: BaseNode[] }).statements);
			continue;
		}
		// A `switch` whose every case is a substituted constant folds to its
		// first true arm (or the `case _` arm) — the multi-way form of the
		// constant `if`, so a body can dispatch on several flags without an
		// `else { if }` chain.
		if (stmt.node_type === "switch") {
			const sw = stmt as import("../nodes/SwitchNode.ts").default;
			for (const c of sw.cases) fold_substituted_constant_ifs(c.branch.statements);
			if (sw.else_branch) fold_substituted_constant_ifs(sw.else_branch.statements);
			const constant = (n: BaseNode) =>
				n.node_type === "value" &&
				((n as ValueNode).value === "true" || (n as ValueNode).value === "false");
			if (!sw.cases.every((c) => constant(c.condition))) continue;
			const hit = sw.cases.find((c) => (c.condition as ValueNode).value === "true");
			const keep = hit ? hit.branch : sw.else_branch;
			const kept: BaseNode[] = keep ? [...keep.statements] : [];
			if (sw.allocations?.length && kept[0]) {
				kept[0].allocations ??= [];
				kept[0].allocations.push(...sw.allocations);
			}
			statements.splice(i, 1, ...kept);
			continue;
		}
		if (stmt.node_type !== "if") continue;
		const if_else = stmt as import("../nodes/IfElseNode.ts").default;
		if (if_else.if_branch) fold_substituted_constant_ifs(if_else.if_branch.statements);
		if (if_else.else_branch) fold_substituted_constant_ifs(if_else.else_branch.statements);
		const cond = if_else.condition;
		if (cond?.node_type !== "value") continue;
		const v = (cond as ValueNode).value;
		if (v !== "true" && v !== "false") continue;
		const keep = v === "true" ? if_else.if_branch : if_else.else_branch;
		const kept: BaseNode[] = keep ? [...keep.statements] : [];
		// Preserve any allocations the checker hoisted onto the if node.
		if (if_else.allocations?.length) {
			const target = kept[0];
			if (target) {
				target.allocations ??= [];
				target.allocations.push(...if_else.allocations);
			}
		}
		statements.splice(i, 1, ...kept);
	}
}

/**
 * The constants that depend on what a type argument owns (whether it has a
 * deep copy, needs a destroy): an instance made before that type is checked
 * (`mv struct Value { mv items = List<Value>() }`) would settle them too
 * early, with the type's `copy` not synthesized yet. A queued method clone
 * leaves them in place and settles them when it is checked
 * (settle_ownership_constants), once the whole tree is.
 */
const OWNERSHIP_CONSTANTS = /_(?:HAS_COPY|COPY_SHARES|TAKES_OWNERSHIP)$/;
let keep_ownership_constants = false;
const unsettled_clones = new WeakMap<FunctionNode, Map<string, string>>();

/** Fold the ownership constants a queued clone still names (see OWNERSHIP_CONSTANTS). */
function settle_ownership_constants(func: FunctionNode, status: CheckStatus): void {
	const substitution = unsettled_clones.get(func);
	if (!substitution) return;
	unsettled_clones.delete(func);
	substitute_raw_types(
		func,
		substitution,
		status.structs,
		status.traits,
		{ enums: status.enums, bitsets: status.bitsets },
		status.arch,
	);
	fold_substituted_constant_ifs(func.statements);
}

function substitute_raw_types(
	func: FunctionNode,
	substitution: Map<string, string>,
	structs: StructNode[],
	traits: RawTraitTable,
	tables: NullableTypeTables,
	arch?: string,
) {
	// Compute params whose type resolves to a non-simple struct: in the C
	// backend those are passed by pointer (`struct T *value`), but raw C
	// blocks were written assuming pass-by-value. Dereference them in raw
	// blocks so `_data[i] = value` becomes `_data[i] = (*value)`.
	const deref_params = new Set<string>();
	for (const param of func.params) {
		const resolved = substitution.get(param.type.name);
		if (!resolved) continue;
		if (param.is_self_param) continue;
		// A nested array's row is passed as its buffer pointer — by value.
		if (array_row_type(resolved)) continue;
		// So is an `Array<T>` param (`Array<Rec> other`), whatever its T.
		if (param.type.is_array) continue;
		const s = structs_named(structs, resolved).at(0);
		// Dereference struct params in raw blocks (they're passed by pointer
		// but the raw C code assumes pass-by-value). Skip class params —
		// classes are heap pointers, so the pointer IS the value and must
		// NOT be dereferenced.
		if (s && !s.is_simple_type && !s.is_class) {
			deref_params.add(param.name);
		}
	}
	for (const stmt of func.statements) {
		substitute_raw_in_node(stmt, substitution, structs, deref_params, traits, tables, arch);
	}
}

function rename_local_labels(node: BaseNode, prefix: string) {
	if (node.node_type === "raw") {
		const raw = node as RawNode;
		raw.value = raw.value.replace(/\.L(\w+)/g, `.L${prefix}_$1`);
		return;
	}
	const any_node = node as any;
	if (any_node.statements && Array.isArray(any_node.statements)) {
		for (const child of any_node.statements) {
			if (child && typeof child === "object" && "node_type" in child) {
				rename_local_labels(child, prefix);
			}
		}
	}
	if (any_node.value && any_node.value.node_type) {
		rename_local_labels(any_node.value, prefix);
	}
	if (any_node.left_value?.node_type) {
		rename_local_labels(any_node.left_value, prefix);
	}
	if (any_node.right_value?.node_type) {
		rename_local_labels(any_node.right_value, prefix);
	}
	if (any_node.constraint?.node_type) {
		rename_local_labels(any_node.constraint, prefix);
	}
}

function raw_type_size(
	name: string,
	structs: StructNode[],
	tables: NullableTypeTables,
	traits: RawTraitTable = [],
): number {
	// A nested array's row element is its buffer pointer.
	if (array_row_type(name)) return 8;
	// The shared layout model (build_common/layout.ts) — the native ABI the
	// raw asm strides and unsafe-Nomen T_SIZE expressions ride. Riding the
	// same walk `get_struct_size` emits from keeps a substituted stride in
	// sync with the real element layout, including the trait-declared field
	// tail, `ref`/fixed-array field shapes, and nullable `_has` flags. An
	// unknown name (func, a trait handle) keeps the word default.
	return (
		layout_size_of_name(name, {
			structs,
			enums: tables.enums,
			traits,
			bitsets: tables.bitsets,
		}) ?? 8
	);
}

/**
 * Map an Nomen type name to its C representation for substitution inside raw C
 * blocks. Delegates to the shared type table (built_in_types.ts c_type column)
 * — the SAME source build_c/utils/c_type.ts uses for declarations and struct
 * fields — so a raw body's view of `T` always agrees with the emitted layout
 * (e.g. Nomen floats lower to C `double`, matching their 8-byte storage; they
 * historically drifted to 4-byte `float` here). `string` expands to the fat
 * nomen_string value — a raw T-generic body (Buffer_<T>/Array_<T> slots) then
 * gets 16-byte struct slots and `sizeof(T)` slab strides. Every raw body sees
 * the same fat value (there is no thin ABI): a C `char*` there is an explicit
 * `.ptr` (see docs/MEMORY.md).
 */
function raw_c_type_name(name: string): string {
	if (name === "string") return "nomen_string";
	return get_built_in_type(name)?.c_type ?? name;
}

function is_reference_type_arg(
	t: Type,
	structs: StructNode[],
	traits: { name: string }[],
): boolean {
	return (
		!!traits.some((tr) => tr.name === t.name) ||
		!!structs_named(structs, t.name).find((s) => s.is_class)
	);
}

/** The trait table the raw-substitution walks need: names for the
 *  reference-type routing, declared fields for the shared layout walk's
 *  trait tail (`status.traits` satisfies it structurally). */
type RawTraitTable = { name: string; fields: DeclarationNode[] }[];

function substitute_raw_in_node(
	node: BaseNode,
	substitution: Map<string, string>,
	structs: StructNode[],
	deref_params: Set<string> = new Set(),
	traits: RawTraitTable = [],
	tables: NullableTypeTables = { enums: [], bitsets: [] },
	arch?: string,
) {
	// `unsafe` Nomen bodies use the same per-instantiation constants the raw
	// blocks do — `T_SIZE` (element byte size), `T_NEEDS_STRDUP`/`T_FAT`
	// (string representation flags). In a Nomen body they are ValueNodes, so
	// substitute them with real literals (numeric / true / false); a follow-up
	// pass (fold_substituted_constant_ifs) then deletes the dead arm of any
	// `if` they guard, which is how the generic body could type-check only
	// the representation-independent statements.
	if (node.node_type === "value") {
		const vn = node as ValueNode;
		const takes_ownership = (type: string): boolean => {
			const st = structs_named(structs, type).at(0);
			return (
				!!st &&
				!st.is_class &&
				!st.is_simple_type &&
				!st.is_generic &&
				struct_needs_destroy(st, { structs, ...tables } as StructTable)
			);
		};
		if (keep_ownership_constants && OWNERSHIP_CONSTANTS.test(vn.value)) return;
		for (const [param, type] of substitution) {
			if (vn.value === `${param}_SIZE`) {
				vn.value = String(raw_type_size(type, structs, tables, traits));
				vn.type = new Type("int", true);
				return;
			}
			if (vn.value === `${param}_NEEDS_STRDUP` || vn.value === `${param}_FAT`) {
				vn.value = type === "string" ? "true" : "false";
				vn.type = new Type("bool", true);
				return;
			}
			// T_IS_PLAIN: true when the element owns nothing, so zeroing its
			// slot is its whole destroy (StableList.truncate zeroes a range
			// instead of destroying slot by slot).
			if (vn.value === `${param}_IS_PLAIN`) {
				vn.value = is_plain_element(type, structs, tables) ? "true" : "false";
				vn.type = new Type("bool", true);
				return;
			}
			// T_IS_NUMBER: true when the element is a built-in int or float,
			// so a generic body can guard arithmetic on it (`Map.add`'s
			// `old + amount`) and every other instantiation folds that arm away.
			if (vn.value === `${param}_IS_NUMBER`) {
				const kind = get_built_in_type(type)?.kind;
				vn.value = kind === "int" || kind === "float" ? "true" : "false";
				vn.type = new Type("bool", true);
				return;
			}
			// T_IS_VALUE_STRUCT: true when the instantiated element is a
			// concrete non-class value struct. The container bodies branch on
			// it to pick the ownership-taking store (`store_take` — sound and
			// worthwhile only for the by-reference value-struct parameter
			// convention) versus the deep-copying `store` (strings arrive as
			// by-value pairs, classes as shared pointers).
			if (vn.value === `${param}_IS_VALUE_STRUCT`) {
				const st = structs_named(structs, type).at(0);
				vn.value = st && !st.is_class && !st.is_simple_type && !st.is_generic ? "true" : "false";
				vn.type = new Type("bool", true);
				return;
			}
			// T_TAKES_OWNERSHIP: true when a value-struct element owns
			// reclaimable resources, so the ownership-taking store
			// (`store_take`, which zeroes the caller's storage) is required.
			// A NON-owning value struct (a handle pair like ArenaRef) is a
			// legal bare argument to a `mv T` parameter — no `mv` keyword is
			// demanded — so taking it would silently zero the caller's copy;
			// those keep the copying store.
			// T_ENUM_OWNS: true when the element is a `mv enum` with payloads
			// (the enum copy convention: copies deep-copy, slots free their own).
			if (vn.value === `${param}_ENUM_OWNS`) {
				const en = tables.enums.find((e) => e.name === type && e.has_associated_data);
				vn.value = en && (en as { is_owning?: boolean }).is_owning ? "true" : "false";
				vn.type = new Type("bool", true);
				return;
			}
			// T_HAS_EQ: true when `==` is defined on the element, so a generic
			// body can guard an equality search (`List.contains`) and every
			// other instantiation folds that arm away.
			if (vn.value === `${param}_HAS_EQ`) {
				vn.value = type_has_equality(type, structs, tables) ? "true" : "false";
				vn.type = new Type("bool", true);
				return;
			}
			// T_HAS_ORDER: the same for `<`, guarding `List.sort`.
			if (vn.value === `${param}_HAS_ORDER`) {
				vn.value = type_has_ordering(type, structs, tables) ? "true" : "false";
				vn.type = new Type("bool", true);
				return;
			}
			// T_BOX_OWNS: true when the element is a `Box<T>` (each slot owns
			// its wrapper: copies clone it, slots destroy and free their own).
			if (vn.value === `${param}_BOX_OWNS`) {
				vn.value = is_box_type(type, structs) ? "true" : "false";
				vn.type = new Type("bool", true);
				return;
			}
			// T_HAS_COPY: true when the element struct deep-copies (synthesized or `Copyable`)
			// (element_copy_struct) — `List.copy()` rebuilds each slot with it.
			if (vn.value === `${param}_HAS_COPY`) {
				vn.value = element_copy_struct(type, structs) ? "true" : "false";
				vn.type = new Type("bool", true);
				return;
			}
			if (vn.value === `${param}_TAKES_OWNERSHIP`) {
				vn.value = takes_ownership(type) ? "true" : "false";
				vn.type = new Type("bool", true);
				return;
			}
			// T_COPY_SHARES: true when the element is move-only (a declared
			// `mv struct`, or anything that owns something) and has no deep
			// copy, so a container's `copy()` would share it. Calling one is
			// an error (type_arg_blocks_copy, the same rule at the call); the
			// container bodies fold that instance's copying arm away.
			if (vn.value === `${param}_COPY_SHARES`) {
				const shares =
					type !== "string" &&
					!is_box_type(type, structs) &&
					!element_copy_struct(type, structs) &&
					(is_reference_type_arg(new Type(type), structs, traits) ||
						takes_ownership(type) ||
						structs_named(structs, type).at(0)?.is_owning === true);
				vn.value = shares ? "true" : "false";
				vn.type = new Type("bool", true);
				return;
			}
		}
	}
	if (node.node_type === "index") {
		const idx = node as import("../nodes/IndexNode.ts").default;
		if (idx.type) idx.type = substitute_type(idx.type, substitution);
	}
	if (node.node_type === "raw") {
		const raw = node as RawNode;
		let value = raw.value;
		// Whether this block's content is ASSEMBLY for this target: asm
		// immediates (`mov x3, #T_SIZE`) need the compiler's numeric layout
		// size, while C source is substituted with `sizeof(T)` — C lays out
		// structs with natural alignment (tail padding), and the compiler's
		// unpadded numeric size would disagree with C's own `sizeof`/
		// pointer-arithmetic strides and undersize heap slabs (heap-buffer-
		// overflow on wide-struct elements). `#raw("c")` is companion-C; an
		// unmarked block is the target's default dialect.
		const pure_asm = !raw.is_c && arch === "aarch64";
		for (const [param, type] of substitution) {
			// In raw C blocks, T must become a valid C type name.
			// - `string` is not a C type → substitute `char*`
			// - Non-simple struct types need `struct T` prefix (the typedef
			//   may not be in scope, especially in headers)
			// - Class types need `struct T*` (they're heap-allocated pointers)
			// A nested array's row (`Array_int` in `Array_Array_int`) is a
			// buffer pointer, not the `Array_int` struct value.
			const struct_node = array_row_type(type)
				? undefined
				: structs_named(structs, type).find((s) => !s.is_simple_type);
			let c_type_name: string;
			if (array_row_type(type)) {
				// A nested array's row element: the row buffer pointer.
				c_type_name = `struct ${type} *`;
			} else if (struct_node?.is_class || traits.some((t) => t.name === type)) {
				// A trait element is a boxed handle, like a class instance.
				c_type_name = `struct ${type} *`;
			} else if (struct_node) {
				c_type_name = `struct ${type}`;
			} else {
				c_type_name = raw_c_type_name(type);
			}
			value = value.replace(new RegExp(`\\b${param}\\b`, "g"), c_type_name);
			// Also substitute T_SIZE placeholder with element byte size.
			// Numeric only for pure-asm blocks; C blocks get sizeof(T) so
			// slab sizing agrees with C struct layout (tail padding). A
			// class/trait element is a heap/vtable handle — `sizeof(T)`
			// would name an undeclared (trait) type, and the slot stride is
			// the pointer width anyway, so substitute sizeof(void *).
			const size = raw_type_size(type, structs, tables, traits);
			const is_handle_element = struct_node?.is_class || traits.some((t) => t.name === type);
			const size_expr = pure_asm
				? String(size)
				: is_handle_element
					? "sizeof(void *)"
					: `sizeof(${c_type_name})`;
			value = value.replace(new RegExp(`\\b${param}_SIZE\\b`, "g"), size_expr);
			// Substitute T_destroy placeholder with the monomorphized element's
			// destroy symbol (e.g. HandleBuffer<Animal>.#destroy calls Animal_destroy).
			value = value.replace(new RegExp(`\\b${param}_destroy\\b`, "g"), `${type}_destroy`);
			// T_IS_AGGREGATE: 1 for a concrete non-class struct OR an enum with
			// payloads — the element kinds that travel by address (an aarch64
			// `x1` source / `x8` result buffer) and copy by bytes (Channel).
			const data_enum = tables.enums.find((e) => e.name === type && e.has_associated_data);
			value = value.replace(
				new RegExp(`\\b${param}_IS_AGGREGATE\\b`, "g"),
				(struct_node && !struct_node.is_class) || data_enum ? "1" : "0",
			);
			// T_TAKES_OWNERSHIP / T_drop: a value-struct element that owns
			// resources (the Nomen-body flag of the same name, for raw bodies).
			// `T_drop` is its destroy symbol; without one it names a symbol that
			// always links, since an asm dead arm stays in place (Channel's
			// drain of undelivered nodes).
			const owning_struct =
				!!struct_node &&
				!struct_node.is_class &&
				!struct_node.is_generic &&
				struct_needs_destroy(struct_node, { structs, ...tables } as StructTable);
			if (!keep_ownership_constants) {
				value = value.replace(
					new RegExp(`\\b${param}_TAKES_OWNERSHIP\\b`, "g"),
					owning_struct ? "1" : "0",
				);
			}
			// T_ENUM_OWNS / T_enum_copy / T_enum_free: a `mv enum` with payloads
			// keeps the enum copy convention (the callee deep-copies; the caller
			// frees its own), so a raw body deep-copies its payloads in and frees
			// them on teardown. C has `<E>_copy` / `<E>_free_payloads`; aarch64
			// emits `nomen_enum_copy_<E>` / `nomen_enum_free_<E>` (in place, x0 =
			// the enum's address) for the instantiations that reference them.
			// Without one the symbols name one that always links.
			const owning_enum = !!data_enum && !!(data_enum as { is_owning?: boolean }).is_owning;
			// T_IS_RESULT: a library Result/UnitResult (`ok` = tag 0, `fail` =
			// tag 1) — Task.#destroy watches a fallible task for an unread error.
			const result_enum = (
				tables.enums as { name: string; checked?: boolean; template_name?: string }[]
			).find(
				(e) =>
					e.name === type &&
					!!e.checked &&
					(e.template_name === "Result" || e.template_name === "UnitResult"),
			);
			value = value.replace(new RegExp(`\\b${param}_IS_RESULT\\b`, "g"), result_enum ? "1" : "0");
			value = value.replace(new RegExp(`\\b${param}_ENUM_OWNS\\b`, "g"), owning_enum ? "1" : "0");
			// T_TUPLE_OWNS / T_tuple_copy / T_tuple_free: a tuple holding
			// strings (Channel copies them in, the sender keeps its own, and an
			// undelivered one is freed), through in-place helpers each backend
			// emits on demand (build_common/tuple_helpers.ts).
			const owning_tuple =
				!!struct_node &&
				tuple_owns_strings(struct_node, tuple_string_paths(struct_node.name, { structs }));
			value = value.replace(new RegExp(`\\b${param}_TUPLE_OWNS\\b`, "g"), owning_tuple ? "1" : "0");
			value = value.replace(
				new RegExp(`\\b${param}_tuple_copy\\b`, "g"),
				owning_tuple ? `nomen_tuple_copy_${type}` : pure_asm ? "_free" : "free",
			);
			value = value.replace(
				new RegExp(`\\b${param}_tuple_free\\b`, "g"),
				owning_tuple ? `nomen_tuple_free_${type}` : pure_asm ? "_free" : "free",
			);
			const dead_symbol = pure_asm ? "_free" : "free";
			value = value.replace(
				new RegExp(`\\b${param}_enum_copy\\b`, "g"),
				owning_enum ? (pure_asm ? `nomen_enum_copy_${type}` : `${type}_copy`) : dead_symbol,
			);
			value = value.replace(
				new RegExp(`\\b${param}_enum_free\\b`, "g"),
				owning_enum
					? pure_asm
						? `nomen_enum_free_${type}`
						: `${type}_free_payloads`
					: dead_symbol,
			);
			// T_BOX_OWNS / T_box_clone / T_box_destroy: a `Box<T>` element — a
			// copy clones the wrapper (`<Box_T>_box_clone`, x0 in/out on
			// aarch64; emitted for the instantiations that reference it), and a
			// displaced slot is destroyed and freed.
			const box_elem = is_box_type(type, structs);
			value = value.replace(new RegExp(`\\b${param}_BOX_OWNS\\b`, "g"), box_elem ? "1" : "0");
			value = value.replace(
				new RegExp(`\\b${param}_box_clone\\b`, "g"),
				box_elem ? `${type}_box_clone` : dead_symbol,
			);
			value = value.replace(
				new RegExp(`\\b${param}_box_destroy\\b`, "g"),
				box_elem ? `${type}_destroy` : dead_symbol,
			);
			if (!keep_ownership_constants) {
				value = value.replace(
					new RegExp(`\\b${param}_drop\\b`, "g"),
					owning_struct
						? // C: a user `#destroy` is the body alone; `_drop` adds the walk.
							arch === "c" && struct_node.functions.some((f) => f.name === "#destroy")
							? `${type}_drop`
							: `${type}_destroy`
						: pure_asm
							? "_free"
							: "free",
				);
			}
			// Delegated-callee tokens: raw bodies in chunked containers
			// (StableList's directory chunks) reach the element buffer's mono'd
			// methods through a stack view. The glued symbol
			// (`Buffer_int_load_from`) cannot spell the param word-bounded —
			// `\bT\b` fails between underscores — so the body writes the token
			// alone and the substitution supplies the prefix, exactly like
			// T_destroy above. The prefix follows the same reference-type
			// routing as the field rewrite: Box/trait elements live in a
			// HandleBuffer<T>, everything else in a Buffer<T> (identical
			// {_vt, data, cap} layout, so the stack view works for both).
			const buffer_prefix = is_reference_type_arg(new Type(type), structs, traits)
				? "HandleBuffer_"
				: "Buffer_";
			value = value.replace(
				new RegExp(`\\b${param}_load_from\\b`, "g"),
				`${buffer_prefix}${type}_load_from`,
			);
			value = value.replace(
				new RegExp(`\\b${param}_buffer_destroy\\b`, "g"),
				`${buffer_prefix}${type}_destroy`,
			);
			// The mono buffer's C type name itself, for declaring a stack view
			// over a foreign slab: `T_buffer _tmp;` → `Buffer_Res _tmp;`.
			value = value.replace(new RegExp(`\\b${param}_buffer\\b`, "g"), `${buffer_prefix}${type}`);
			// T_NEEDS_STRDUP: 1 when T is `string` (a `char*` literal pointer that
			// must be heap-copied per slot when stored into a mv container,
			// e.g. `Array.with("x", n)` storing the literal in n slots), 0
			// otherwise. Raw blocks use it to guard a per-element strdup so the
			// scope-exit auto_free can soundly free each slot.
			value = value.replace(
				new RegExp(`\\b${param}_NEEDS_STRDUP\\b`, "g"),
				type === "string" ? "1" : "0",
			);
			// T_FAT: 1 when T is `string` (the fat 16-byte {ptr, len} value),
			// 0 otherwise. Raw bodies use it to guard representation-specific
			// code paths — in C via `#if T_FAT` (the preprocessor removes the
			// branch before parsing, so the text may reference T's fat fields
			// even when they wouldn't compile for scalar T), and in pure-asm
			// blocks via a `mov xN, #T_FAT / cmp / b.cond` dispatch that
			// fold_asm_constants folds to a constant branch after substitution.
			value = value.replace(new RegExp(`\\b${param}_FAT\\b`, "g"), type === "string" ? "1" : "0");
			// T_IS_FLOAT: 1 when T is a floating-point type. A raw aarch64
			// body receives a float's bits in an integer register but must
			// return it in d0.
			value = value.replace(
				new RegExp(`\\b${param}_IS_FLOAT\\b`, "g"),
				type.startsWith("float") ? "1" : "0",
			);
			// T_SIGNED: 1 when T is a signed sub-word int (int8/int16/int32).
			// A raw aarch64 body loads such an element with a width-matched
			// ldrb/ldrh/ldr w (which zero-extend) and must sign-extend it to
			// the canonical 64-bit register form the rest of the code expects.
			value = value.replace(
				new RegExp(`\\b${param}_SIGNED\\b`, "g"),
				type === "int8" || type === "int16" || type === "int32" ? "1" : "0",
			);
			// T_HAS_COPY / T_copy: an element struct that deep-copies (Copyable)
			// (element_copy_struct) — `Array.copy()` calls `T_copy` per
			// element so the copy owns its own heap state.
			const copy_struct = element_copy_struct(type, structs);
			if (!keep_ownership_constants) {
				value = value.replace(new RegExp(`\\b${param}_HAS_COPY\\b`, "g"), copy_struct ? "1" : "0");
			}
			// T_UNWRAP: 1 when T is a generic-argument wrapper whose `value`
			// is laid out like an array element (an `int[]` row):
			// `List.to_array()` packs the copied slots down to their values.
			value = value.replace(
				new RegExp(`\\b${param}_UNWRAP\\b`, "g"),
				wrapper_unwraps_to_array(type, structs) ? "1" : "0",
			);
			// Without one the call sits in a dead arm (C `#if 0`, an asm
			// branch fold_asm_constants skips but leaves in place), so it
			// names a symbol that always links.
			if (!keep_ownership_constants) {
				value = value.replace(
					new RegExp(`\\b${param}_copy\\b`, "g"),
					copy_struct ? `${type}_copy` : pure_asm ? "_memcpy" : "memcpy",
				);
			}
			// T_IS_VALUE_STRUCT: 1 for a concrete non-class value struct (the
			// by-reference parameter convention store_take's body relies on),
			// 0 otherwise. Raw C bodies guard on it via `#if` so the emitted
			// instance compiles for every element kind.
			value = value.replace(
				new RegExp(`\\b${param}_IS_VALUE_STRUCT\\b`, "g"),
				struct_node && !struct_node.is_class ? "1" : "0",
			);
		}
		// Dereference struct params: the C backend passes them as pointers,
		// but raw blocks were written assuming pass-by-value. Replace bare
		// param references with `(*param)`. Skip occurrences already prefixed
		// with `&` or `*` to avoid `&(*x)` / `*(*x)`.
		for (const pname of deref_params) {
			value = value.replace(
				new RegExp(`(?<![&*.>\\w])\\b${pname}\\b(?![\\w])`, "g"),
				`(*${pname})`,
			);
		}
		// Pure-asm blocks now have literal T_SIZE/T names: fold the runtime
		// width dispatches they were written with (cmp/b.eq chains against a
		// constant `mov xN, #T_SIZE`) and power-of-two stride multiplies
		// (madd/mul → lsl). C-source blocks are left alone — the C compiler
		// folds them itself.
		if (pure_asm) {
			value = fold_asm_constants(value);
		}
		raw.value = value;
		return;
	}
	// Substitute type arguments on call nodes (e.g. `Buffer<TK>()` inside a
	// generic method) and rewrite a func_call constructor's name to its
	// monomorphized symbol so the build keys `_init` correctly.
	const any_node = node as any;
	// Reference-typed element routing: a `Buffer<T>` whose (substituted) type
	// arg resolves to a CLASS or TRAIT must lower as `HandleBuffer<T>` — the
	// field-level rewrite in monomorphize does this for struct FIELDS, but a
	// constructor call inside a generic BODY (e.g. Map.rehash's
	// `swap Buffer<TV>()`) only passes through here. Without the swap, the
	// name still reads `Buffer_Animal` while the field is `HandleBuffer_Animal`
	// — mismatched types, undeclared functions.
	const route_reference_elem = (base: string, args: Type[]): string =>
		base === "Buffer" && args.length === 1 && is_reference_type_arg(args[0], structs, traits)
			? "HandleBuffer"
			: base;
	if (node.node_type === "func_call" && any_node.type_args?.length) {
		const old_args = any_node.type_args as Type[];
		any_node.type_args = old_args.map((t: Type) => substitute_type(t, substitution));
		// Strip a mono suffix the check phase may already have appended to
		// the name: a constructor call with CONCRETE args inside a generic
		// body (e.g. `List<int>()` in `Wrapper<T>`) is monomorphized and
		// renamed to `List_int` at check time while keeping its type_args —
		// re-appending without stripping would double the suffix
		// (`List_int_int`).
		const old_suffix = "_" + old_args.map((t) => mono_type_name(t)).join("_");
		const base_name = any_node.name.endsWith(old_suffix)
			? any_node.name.slice(0, any_node.name.length - old_suffix.length)
			: any_node.name;
		any_node.name = mono_type_name(
			route_reference_elem(base_name, any_node.type_args),
			any_node.type_args,
		);
	} else if (node.node_type === "access_func" && any_node.type_args?.length) {
		any_node.type_args = any_node.type_args.map((t: Type) => substitute_type(t, substitution));
	}
	if (node.node_type === "access" && any_node.access?.type_args?.length) {
		any_node.access.type_args = any_node.access.type_args.map((t: Type) =>
			substitute_type(t, substitution),
		);
	}
	// A declaration whose type was left to inference (`var dst = List<T>()`)
	// carries no type when the generic body is cloned for monomorphization
	// ahead of its file being checked — the normal case for library structs,
	// since user code triggers the mono. Recover the constructed type from the
	// initializer (generic name + written type args) so the substitution block
	// below treats it exactly like the annotation it stands in for. A generic
	// FUNCTION call is not a type, so it is left to check-time inference.
	if (
		node.node_type === "declare" &&
		!any_node.type?.name &&
		any_node.value?.node_type === "func_call"
	) {
		const call = any_node.value as FunctionCallNode;
		const target = structs_named(structs, call.name).at(0);
		if (target?.type_params.length && call.type_args?.length === target.type_params.length) {
			const constructed = new Type(call.name);
			constructed.type_args = call.type_args;
			any_node.type = constructed;
		}
	}
	// Substitute declared types on local declarations inside a generic body
	// (e.g. `var Buffer<TK> old_keys` becomes `var Buffer_int old_keys` when
	// the enclosing struct is monomorphized). Without this, the build resolves
	// method calls on the local against the unresolved `Buffer_TK` symbol.
	if (node.node_type === "declare" && any_node.type?.name) {
		any_node.type = substitute_type(any_node.type, substitution);
		// Route Buffer<X> -> HandleBuffer<X> when X is a class/trait, matching
		// the field rewrite (e.g. Map.rehash's `var Buffer<TV> old_values`).
		if (
			any_node.type.name === "Buffer" &&
			any_node.type.type_args?.length === 1 &&
			is_reference_type_arg(any_node.type.type_args[0] as Type, structs, traits)
		) {
			any_node.type.name = "HandleBuffer";
		}
		if (any_node.func_return_type?.name) {
			any_node.func_return_type = substitute_type(any_node.func_return_type, substitution);
		}
	}
	// Recursively walk common container nodes
	if (any_node.allocations && Array.isArray(any_node.allocations)) {
		for (const child of any_node.allocations) {
			if (child && typeof child === "object" && "node_type" in child) {
				substitute_raw_in_node(child, substitution, structs, deref_params, traits, tables, arch);
			}
		}
	}
	if (any_node.statements && Array.isArray(any_node.statements)) {
		for (const child of any_node.statements) {
			if (child && typeof child === "object" && "node_type" in child) {
				substitute_raw_in_node(child, substitution, structs, deref_params, traits, tables, arch);
			}
		}
	}
	if (any_node.params && Array.isArray(any_node.params)) {
		for (const child of any_node.params) {
			if (child && typeof child === "object" && "node_type" in child) {
				substitute_raw_in_node(child, substitution, structs, deref_params, traits, tables, arch);
			}
		}
	}
	if (any_node.value && any_node.value.node_type) {
		substitute_raw_in_node(
			any_node.value,
			substitution,
			structs,
			deref_params,
			traits,
			tables,
			arch,
		);
	}
	if (any_node.left_value?.node_type) {
		substitute_raw_in_node(
			any_node.left_value,
			substitution,
			structs,
			deref_params,
			traits,
			tables,
			arch,
		);
	}
	if (any_node.right_value?.node_type) {
		substitute_raw_in_node(
			any_node.right_value,
			substitution,
			structs,
			deref_params,
			traits,
			tables,
			arch,
		);
	}
	if (any_node.target?.node_type) {
		substitute_raw_in_node(
			any_node.target,
			substitution,
			structs,
			deref_params,
			traits,
			tables,
			arch,
		);
	}
	if (any_node.access?.node_type) {
		substitute_raw_in_node(
			any_node.access,
			substitution,
			structs,
			deref_params,
			traits,
			tables,
			arch,
		);
	}
	if (any_node.swap?.node_type) {
		substitute_raw_in_node(
			any_node.swap,
			substitution,
			structs,
			deref_params,
			traits,
			tables,
			arch,
		);
	}
	if (any_node.condition?.node_type) {
		substitute_raw_in_node(
			any_node.condition,
			substitution,
			structs,
			deref_params,
			traits,
			tables,
			arch,
		);
	}
	if (any_node.index?.node_type) {
		substitute_raw_in_node(
			any_node.index,
			substitution,
			structs,
			deref_params,
			traits,
			tables,
			arch,
		);
	}
	// Branch bodies. The walk above covers an if's CONDITION (that is what
	// fold_substituted_constant_ifs dispatches on) but not its branches — a
	// per-instantiation constant used INSIDE a branch (`calloc(256, T_SIZE)`
	// in the surviving arm of `if T_FAT { … } else { … }`) kept the raw
	// symbol into the emitted code, where the value emitter's unknown-value
	// fallback spliced it in as a bogus global read (`adr x0, T_SIZE@PAGE`).
	// Descend like the other mono passes over bodies do
	// (retype_value_in_node, collect_local_decl_types, …); the substitution
	// is an exact-match rewrite, so re-visiting already-folded statements is
	// harmless.
	if (any_node.if_branch?.node_type) {
		substitute_raw_in_node(
			any_node.if_branch,
			substitution,
			structs,
			deref_params,
			traits,
			tables,
			arch,
		);
	}
	if (any_node.else_branch?.node_type) {
		substitute_raw_in_node(
			any_node.else_branch,
			substitution,
			structs,
			deref_params,
			traits,
			tables,
			arch,
		);
	}
	if (Array.isArray(any_node.cases)) {
		for (const c of any_node.cases) {
			if (c?.condition?.node_type) {
				substitute_raw_in_node(
					c.condition,
					substitution,
					structs,
					deref_params,
					traits,
					tables,
					arch,
				);
			}
			if (c?.match_value?.node_type) {
				substitute_raw_in_node(
					c.match_value,
					substitution,
					structs,
					deref_params,
					traits,
					tables,
					arch,
				);
			}
			if (c?.branch?.node_type) {
				substitute_raw_in_node(c.branch, substitution, structs, deref_params, traits, tables, arch);
			}
		}
	}
}

function specialize_function(
	generic_func: FunctionNode,
	call_node: FunctionCallNode,
	status: CheckStatus,
): FunctionNode | null {
	const substitution = new Map<string, string>();
	const suffix_parts: string[] = [];
	// COMPTIME.md stage 4 (R4): call-argument indexes aligned with
	// `type` parameters — consumed at check time, spliced out of the call
	// below so the specialized call carries only runtime arguments.
	const type_arg_indices: number[] = [];

	// Written type arguments (`run<int>(job)`) bind the function's type
	// parameters in order, ahead of inference; the arguments are then
	// checked against the bound signature like any call. One still naming
	// an enclosing generic's parameter defers, as inference would.
	const explicit = new Set<string>();
	const written = call_node.type_args_from_expected ? undefined : call_node.type_args;
	if (written?.length) {
		if (written.length !== generic_func.type_params.length) {
			add_error(
				status,
				"type_argument_count",
				`'${generic_func.name}' takes ${generic_func.type_params.length} type argument${generic_func.type_params.length === 1 ? "" : "s"} — got ${written.length}`,
				call_node.start,
			);
			return null;
		}
		if (written.some((t) => type_contains_unresolved_param(t, status))) return null;
		for (let i = 0; i < written.length; i++) {
			instantiate_generic_type(written[i], status);
			// A nullable/array argument binds its wrapper struct, as
			// inference does (generic_arg_wrap): a name-only binding would
			// drop the `?`/`[]`.
			const flat = flatten_nested_generic_arg(
				wrap_type_arg(generic_func.name, written[i], status),
				status,
			);
			substitution.set(generic_func.type_params[i], flat.name);
			explicit.add(generic_func.type_params[i]);
		}
	}
	const suffixed = new Set<string>();

	for (let i = 0; i < generic_func.params.length; i++) {
		const param = generic_func.params[i];
		const arg = call_node.params[i];
		// A `type T` parameter's argument IS a type — a comptime value with
		// no runtime representation. Bind the parameter NAME to the
		// argument's type name (forwarding a still-generic parameter through
		// this specialization's own bindings), and remember the index.
		if (param.is_comptime_type) {
			let arg_node = arg as BaseNode | undefined;
			while (arg_node?.node_type === "grouped") {
				arg_node = (arg_node as GroupedNode).value;
			}
			if (
				!arg_node ||
				arg_node.node_type !== "value" ||
				(arg_node as ValueNode).value.startsWith('"')
			) {
				add_error(
					status,
					"type_parameter_takes_bare",
					`a 'type' parameter takes a bare type name — ${generic_func.name}(type ${param.name})`,
					arg?.start ?? call_node.start,
				);
				return null;
			}
			let type_name = (arg_node as ValueNode).value;
			const forwarded = status.comptime_type_bindings?.get(type_name);
			if (forwarded) type_name = forwarded;
			const written_args = (arg_node as ValueNode).type_args;
			if (written_args?.length) {
				// A generic INSTANTIATION spelling — `List<int>` — names the
				// monomorphized struct directly (the argument list materializes
				// the mono, so the type is usable even with no other use site).
				// A type argument still on the enclosing generic's param stack
				// defers (R3) — the mono clone resolves it through the
				// substitution map.
				if (written_args.some((t) => type_contains_unresolved_param(t, status))) {
					return null;
				}
				const generic = resolve_declared_struct(type_name, status) as StructNode | undefined;
				if (!generic) {
					add_error(
						status,
						"takes_no_type_arguments",
						get_built_in_type(type_name)
							? `'${type_name}' takes no type arguments — a generic instantiation names a struct`
							: `unknown type '${type_name}' — a 'type' parameter takes a struct or builtin type name`,
						(arg_node as ValueNode).start,
					);
					return null;
				}
				if (generic.type_params.length === 0 && !generic.is_generic) {
					add_error(
						status,
						"not_generic",
						`'${type_name}' is not generic — it takes no type arguments`,
						(arg_node as ValueNode).start,
					);
					return null;
				}
				if (generic.type_params.length !== written_args.length) {
					add_error(
						status,
						"type_argument_count",
						`'${type_name}' takes ${generic.type_params.length} type argument(s), got ${written_args.length}`,
						(arg_node as ValueNode).start,
					);
					return null;
				}
				// Nested args materialize their inner monos first
				// (`Wrapper<List<int>>` -> arg `List_int`).
				const flat_args = written_args.map((t) => flatten_nested_generic_arg(t, status));
				const mono = monomorphize(generic, flat_args, status);
				if (!mono) {
					add_error(
						status,
						"cannot_materialize_instantiation",
						`cannot materialize '${type_name}' instantiation — monomorphization failed`,
						(arg_node as ValueNode).start,
					);
					return null;
				}
				type_name = mono.name;
			} else if (!forwarded && status.type_params.includes(type_name)) {
				// R3 deferral: inside a generic body the parameter is unbound —
				// the specialization happens when the enclosing generic's clone
				// is materialized (monomorphize's resolution pass, or the
				// re-checked #init's comptime_type_bindings). The call stays
				// unresolved in the generic body, which is never emitted.
				return null;
			}
			const declared = resolve_declared_struct(type_name, status) as StructNode | undefined;
			if (!declared && !get_built_in_type(type_name)) {
				const kind = status.enums.some((e) => e.name === type_name)
					? "an enum"
					: status.traits.some((t) => t.name === type_name)
						? "a trait"
						: status.bitsets.some((b) => b.name === type_name)
							? "a bitset"
							: undefined;
				add_error(
					status,
					"type_parameter_takes_struct",
					kind
						? `a 'type' parameter takes a struct or builtin type — '${type_name}' is ${kind}`
						: `unknown type '${type_name}' — a 'type' parameter takes a struct or builtin type name`,
					(arg_node as ValueNode).start,
				);
				return null;
			}
			if (declared && (declared.type_params.length > 0 || declared.is_generic)) {
				add_error(
					status,
					"generic_needs_instantiation",
					`'${type_name}' is generic — pass a concrete instantiation (e.g. ${type_name}<int>, or its monomorphized name ${type_name}_int)`,
					(arg_node as ValueNode).start,
				);
				return null;
			}
			substitution.set(param.name, type_name);
			suffix_parts.push(type_name);
			type_arg_indices.push(i);
			continue;
		}
		const generic_struct = structs_named(status.structs, param.type.name).at(-1);
		// A generic-trait parameter (`mv Spawnable<T> job`): bind through the
		// argument's conformance (`Thread<T> : Spawnable<T>` over a
		// `Thread<int>` gives `Spawnable<int>`).
		const generic_trait = param.type.type_args?.length
			? status.traits.find((t) => t.name === param.type.name && t.type_params.length > 0)
			: undefined;
		if (generic_trait && arg) {
			const conformed = conformance_type(infer_arg_type(arg, status), generic_trait.name, status);
			if (conformed) {
				unify_type_params(param.type, conformed, generic_func.type_params, substitution, status);
			}
			const bound = substitute_type(param.type, substitution);
			suffix_parts.push(
				mono_type_name(
					generic_trait.name,
					(bound.type_args ?? []).map((t) => flatten_nested_generic_arg(t, status)),
				),
			);
			continue;
		}
		if (!generic_struct?.is_generic) {
			// Bare type parameter (`func f<T> = (T value, ...)`) — the
			// inference source for reflection-driven generics (stage 2,
			// docs/COMPTIME.md R9): bind T from the argument's
			// concrete type. Only concrete bindings count — an argument
			// whose type is itself an unbound parameter leaves T unbound,
			// surfacing below as "Cannot infer" (an honest dead end, never
			// a phantom specialization).
			if (explicit.has(param.type.name) && !suffixed.has(param.type.name)) {
				// Bound by a written type argument: same suffix inference gives.
				suffixed.add(param.type.name);
				suffix_parts.push(substitution.get(param.type.name)!);
				continue;
			}
			if (
				arg &&
				generic_func.type_params.includes(param.type.name) &&
				!substitution.has(param.type.name)
			) {
				let arg_type = infer_arg_type(arg, status);
				// A `T[]` slot binds T to the ELEMENT of an array argument
				// (`first(xs, 0)` for `const xs = [7, 8]`), not to the array.
				if (param.type.is_array && arg_type.is_array) {
					arg_type = array_element_type(arg_type);
					// (`T[][]` binds it to an element of a row.)
					for (let row = param.type.elem; row?.is_array && arg_type.is_array; row = row.elem) {
						arg_type = array_element_type(arg_type);
					}
				} else if (param.type.is_nullable && arg_type.is_nullable && !arg_type.is_array) {
					// The `?` is the slot's: `T?` given an `int?` is a `T` of `int`.
					arg_type = clone_type(arg_type);
					arg_type.is_nullable = undefined;
				}
				if (arg_type.name && !type_contains_unresolved_param(arg_type, status)) {
					// Flatten a container argument to its mono name
					// (`StableList<Item>` -> `StableList_Item`): a bare `T`
					// bound to the generic spelling can't be constructed
					// (`T()` would become `StableList()` — no type args).
					// A nullable/array argument binds T to its wrapper struct
					// (generic_arg_wrap) — the name-only substitution would
					// drop the `?`/`[]`.
					const flat = flatten_nested_generic_arg(
						wrap_type_arg(generic_func.name, arg_type, status),
						status,
					);
					substitution.set(param.type.name, flat.name);
					suffix_parts.push(flat.name);
				}
			}
			continue;
		}
		if (!arg) continue;

		// A generic-struct parameter (`Box<T>`, `List<Coroutine<T>>`): bind the
		// function's type parameters by walking the declared type arguments
		// against the argument's, at any depth. Only the function's own
		// parameters enter the substitution — the struct's name and its own
		// type-parameter names stay out of it, so the body's other uses of
		// the same struct (`List<Task<T>>` beside a `List<Coroutine<T>>`
		// parameter) keep their own arguments.
		const arg_type = infer_arg_type(arg, status);
		unify_type_params(param.type, arg_type, generic_func.type_params, substitution, status);
		const bound_param = substitute_type(param.type, substitution);
		const bound_args = bound_param.type_args?.length
			? bound_param.type_args
			: generic_struct.type_params.map((tp) => new Type(tp));
		const mono_name = mono_type_name(
			generic_struct.name,
			bound_args.map((t) => flatten_nested_generic_arg(t, status)),
		);
		suffix_parts.push(mono_name);
	}

	// What is still unbound comes from the func arguments' signatures (a
	// lambda's result), then from the expected type. The other arguments go
	// first: they give a lambda's own parameters their types.
	const late = new Set<string>();
	const unbound = () => generic_func.type_params.filter((tp) => !substitution.has(tp));
	if (unbound().length && status.type_params.length === 0) {
		const open = unbound();
		if (!bind_func_arguments(generic_func.params, generic_func, call_node, substitution, status)) {
			return null;
		}
		for (const tp of open) if (substitution.has(tp)) late.add(tp);
	}

	// A written type argument for a parameter no runtime parameter mentions
	// (`make<int>()` for `func make<T> = (out T)`) still names the
	// specialization, so two instantiations never share a clone.
	const mentions = (t: Type | undefined, name: string): boolean =>
		!!t &&
		(t.name === name ||
			(t.type_args?.some((a) => mentions(a, name)) ?? false) ||
			(t.func_params?.some((p) => mentions(p.type, name)) ?? false) ||
			mentions(t.func_return_type, name));
	for (const tp of generic_func.type_params) {
		if (late.has(tp)) {
			suffix_parts.push(substitution.get(tp)!);
			continue;
		}
		if (!explicit.has(tp) || suffixed.has(tp)) continue;
		if (generic_func.params.some((p) => mentions(p.type, tp))) continue;
		suffix_parts.push(substitution.get(tp)!);
	}

	// A type parameter living only in the RETURN type (`func f<T> = (...,
	// out T)`) has no argument to infer from — take it from the expected
	// type of the call's context, but only as a FALLBACK (param-derived
	// bindings must keep their canonical suffix order).
	if (substitution.size === 0 && generic_func.return_type?.name) {
		const ret_name = generic_func.return_type.name;
		if (generic_func.type_params.includes(ret_name)) {
			const expected = status.expected_type;
			if (expected?.name && !type_contains_unresolved_param(expected, status)) {
				const flat = flatten_nested_generic_arg(expected, status);
				substitution.set(ret_name, flat.name);
				suffix_parts.push(flat.name);
			}
		}
	}

	if (substitution.size === 0) {
		add_error(
			status,
			"cannot_infer_type_arguments",
			`Cannot infer type arguments for generic function: ${generic_func.name}`,
			call_node.start,
		);
		return null;
	}
	if (unbound().length) {
		// Inside a generic body the binding may wait for the enclosing one's.
		if (status.type_params.length === 0) {
			report_unbound(unbound(), generic_func, "function", generic_func.name, call_node, status);
		}
		return null;
	}

	// R4: the comptime type arguments were consumed above — splice them out
	// of the call so the remaining arguments align with the specialization's
	// param-erased signature (arity, per-arg checks, constraint collection,
	// and emission all see only runtime arguments).
	for (let k = type_arg_indices.length - 1; k >= 0; k--) {
		const at = type_arg_indices[k];
		call_node.params.splice(at, 1);
		// The parser noted which arguments are marked `ref` and `mv` by position.
		const shift = (i: number): number => (i > at ? i - 1 : i);
		call_node.ref_param_indices = call_node.ref_param_indices?.map(shift);
		call_node.move_param_indices = call_node.move_param_indices?.map(shift);
	}

	const args = generic_func.type_params.map((tp) => new Type(substitution.get(tp)!));
	check_function_bounds(generic_func, status);
	if (!check_type_bounds(generic_func, args, () => call_node.start, status)) return null;
	return instantiate_function(generic_func, substitution, suffix_parts, call_node, status);
}

/**
 * Check a generic function's body against its type parameters' bounds, once:
 * at its declaration, or at the first call when that comes earlier.
 */
export function check_function_bounds(generic_func: FunctionNode, status: CheckStatus): void {
	check_bounded_body(
		generic_func,
		(substitution, trial) =>
			instantiate_function(
				generic_func,
				substitution,
				[...substitution.values()],
				undefined,
				trial,
			),
		status,
	);
}

/** The specialization of `generic_func` over `substitution`, made and checked
 *  the first time (`call_node`: the call that needs it). */
function instantiate_function(
	generic_func: FunctionNode,
	substitution: Map<string, string>,
	suffix_parts: string[],
	call_node: FunctionCallNode | undefined,
	status: CheckStatus,
): FunctionNode | null {
	for (let i = 0; i < generic_func.params.length; i++) {
		const param = generic_func.params[i];
		const generic_struct = structs_named(status.structs, param.type.name).at(-1);
		if (!generic_struct?.is_generic) continue;
		instantiate_generic_type(substitute_type(param.type, substitution), status);
	}

	// Memoize over the SHARED tree, not status.functions: clone_status gives
	// every function body its own slice of the functions table, so a
	// specialization created for a call in one function is invisible to a
	// call in another — each body would materialize its own clone and the
	// C output would carry duplicate definitions (a call to the same
	// generic free function from two functions used to break exactly this
	// way). root.statements is where every clone is appended.
	const root_for_memo = status.stack[0] as RootNode;
	const memo = (name: string) =>
		root_for_memo.statements.findLast(
			(f) => f.node_type === "func" && (f as FunctionNode).name === name,
		) as FunctionNode | undefined;
	let specialized_name = generic_func.name + "_" + suffix_parts.join("_");
	let existing = memo(specialized_name);
	// A generic declared in a function body may share its name with another
	// body's (`first<T>` in two functions): when the name is already another
	// generic's specialization, this one is named by its emission label
	// (`run_first_int`) instead, so neither is handed the other's clone.
	const nested = !!generic_func.label_name && !root_for_memo.statements.includes(generic_func);
	const key = specialization_key(generic_func);
	if (nested && existing?.specialization_of !== undefined && existing.specialization_of !== key) {
		specialized_name = generic_func.label_name + "_" + suffix_parts.join("_");
		existing = memo(specialized_name);
	}
	if (existing) return existing;

	const cloned = clone_node(generic_func) as FunctionNode;
	cloned.name = specialized_name;
	cloned.is_generic = false;
	// Emission routing for a specialization follows the concrete types it
	// mentions (is_system_definition): a clone over user types is
	// per-program code in the user TU, while `is_library` stays inherited so
	// the checker's library trust still covers the body.
	cloned.is_specialization = true;
	cloned.specialization_of = specialization_key(generic_func);
	cloned.copyable_types = copyable_bindings(generic_func, substitution);

	// R4 erasure: `type` parameters have no runtime representation — the
	// specialization's signature drops them, so every downstream consumer
	// (param checks, backends) sees only ordinary runtime parameters.
	if (generic_func.params.some((p) => p.is_comptime_type)) {
		cloned.params = cloned.params.filter((p) => !p.is_comptime_type);
	}

	for (const param of cloned.params) {
		// substitute_param_signature substitutes param.type (once — a second
		// pass would rebuild a nested array's row type without its heap kind).
		substitute_param_signature(param, substitution);
	}
	if (cloned.return_type.name) {
		cloned.return_type = substitute_type(cloned.return_type, substitution);
		// A generic-struct return (`out Box<T>`) names a mono no argument
		// may have materialized.
		instantiate_generic_type(cloned.return_type, status);
	}

	if (generic_func.type_params.length > 0) {
		substitute_body_types(cloned.statements, substitution);
		materialize_mono_enum_types(cloned.statements, substitution, status);
		// Deferred compile-time `#for` loops in the generic body resolve
		// during this clone's re-check — but only if their iterable's type
		// parameter reference is rewritten to the bound name first.
		substitute_pragma_iterables(cloned.statements, substitution);
		// `T()` generic construction: rename to the bound constructor (or a
		// scalar zero literal) before the re-check resolves calls.
		substitute_generic_constructs(cloned.statements, substitution, status);
		// Same for `META.info(T).name` chains outside `#for` arms: rewrite
		// T -> the bound name so the re-check (empty type_params stack)
		// resolves them to literals.
		rewrite_meta_name_chains(cloned.statements, status, substitution);
	}

	cloned.type_params = [];

	const root = status.stack[0] as RootNode;
	root.statements.push(cloned);

	// Stage 4 composition: forward this specialization's `type` bindings so
	// a call in the clone's body can pass the parameter on to another
	// generic's `type` parameter (`decode(T, s)` inside `outer<T>`
	// specialized over Point). Only PARAMETER bindings forward — the
	// substitution map's other entries are generic-STRUCT rewrites
	// (`Box` -> `Box_int`), not type-argument spellings.
	const function_type_bindings = new Map<string, string>();
	for (const tp of generic_func.type_params) {
		const bound = substitution.get(tp);
		if (bound) function_type_bindings.set(tp, bound);
	}

	// A generic declared in a function body names that body's types by
	// their source names (`return E.bad`): its clone is checked with the
	// declaring functions in scope, so they resolve as in the template.
	const declaring_scope: BaseNode[] = [];
	if (nested) {
		const at = status.stack.findIndex(
			(n) => n.node_type === "func" && (n as FunctionNode).statements?.includes(generic_func),
		);
		if (at >= 0) {
			for (const n of status.stack.slice(1, at + 1)) {
				if (n.node_type === "func") declaring_scope.push(n);
			}
		}
	}

	const root_status: CheckStatus = {
		stack: [root, ...declaring_scope],
		scope_depth: status.scope_depth,
		types: status.types.slice(),
		values: [],
		function_value_base: 0,
		structs: status.structs,
		traits: status.traits,
		enums: status.enums,
		bitsets: status.bitsets,
		functions: status.functions,
		allocations: [],
		var_name_counter: status.var_name_counter,
		type_params: [],
		errors: status.errors,
		function_emission_names: status.function_emission_names,
		// Trusted-internal opt-in must survive monomorphization: a generic
		// user function's cloned body is checked here with a fresh status.
		allow_internal: status.allow_internal,
		library_boundary: status.library_boundary,
		// Namespace scoping facts are program-wide (docs/SCOPING.md).
		file_namespaces: status.file_namespaces,
		namespace_imports: status.namespace_imports,
		package_roots: status.package_roots,
		reported_scope_errors: status.reported_scope_errors,
		is_mono_body_recheck: true,
		arch: status.arch,
		comptime_type_bindings: function_type_bindings,
	};

	with_bound_wrappers(function_type_bindings.values(), () =>
		check_instantiation(generic_func, cloned, root_status, call_node, substitution),
	);

	return (
		(root_for_memo.statements.findLast(
			(f) => f.node_type === "func" && (f as FunctionNode).name === specialized_name,
		) as FunctionNode | undefined) || null
	);
}

/**
 * `arg_type` seen as the generic trait `trait_name` it conforms to, with the
 * conformance's arguments bound to the argument's own (`Thread<int>` as
 * `Spawnable<int>`, from `Thread<T> : Spawnable<T>`). A specialized struct
 * (`Thread_int`) reads its source arguments. Undefined when it doesn't
 * conform or the conformance names no arguments.
 */
function conformance_type(
	arg_type: Type,
	trait_name: string,
	status: CheckStatus,
): Type | undefined {
	if (!arg_type?.name) return undefined;
	let struct = structs_named(status.structs, arg_type.name).at(-1);
	let args = arg_type.type_args;
	if (struct && !struct.is_generic && struct.source_type_args?.length) {
		args = struct.source_type_args;
		const source = struct.generic_name;
		struct = structs_named(status.structs, source).findLast((s) => s.is_generic) ?? struct;
	}
	if (!struct) return undefined;
	const idx = struct.traits.indexOf(trait_name);
	const trait_args = idx >= 0 ? struct.trait_args[idx] : undefined;
	if (!trait_args?.length) return undefined;
	const binding = new Map<string, string>();
	if (struct.is_generic && args?.length) {
		struct.type_params.forEach((tp, i) => {
			if (args![i]) binding.set(tp, flatten_nested_generic_arg(args![i], status).name);
		});
	}
	const t = new Type(trait_name);
	t.type_args = trait_args.map((a) => substitute_type(a, binding));
	return t;
}

/**
 * The type of an unchecked spawn construction (`Coroutine(work(21))`) passed
 * straight to a generic function: the class over the wrapped call's return
 * type (`Coroutine<int>`), the same `T` check_magic_ctor stamps. Read-only —
 * the argument is checked for real afterwards. Undefined when the wrapped
 * call isn't a plain call to a non-generic free function (a lambda, a
 * method, a generic callee): those still need a bound local.
 */
function spawn_ctor_arg_type(
	fc: FunctionCallNode,
	ctor_struct: StructNode,
	status: CheckStatus,
): Type | undefined {
	if (!is_spawnable_construction(ctor_struct)) return undefined;
	if (fc.params.length !== 1 || fc.params[0].node_type !== "func_call") return undefined;
	if (find_free_function(status, fc.name, fc.qualifier)) return undefined;
	const call = fc.params[0] as FunctionCallNode;
	let return_type = call.type?.name ? call.type : undefined;
	if (!return_type) {
		const callee = find_free_function(status, call.name, call.qualifier);
		if (!callee || callee.type_params.length > 0 || callee.params[0]?.is_self_param) {
			return undefined;
		}
		return_type = callee.return_type;
	}
	if (return_type?.name && type_contains_unresolved_param(return_type, status)) return undefined;
	const t = new Type(ctor_struct.name);
	const wrapper = spawn_result_wrapper(ctor_struct.name, return_type, status);
	t.type_args = [wrapper ?? spawn_result_type_arg(return_type)];
	return t;
}

function infer_arg_type(node: import("../nodes/BaseNode.ts").default, status: CheckStatus): Type {
	if (node.node_type === "value") {
		const vn = node as import("../nodes/ValueNode.ts").default;
		if (vn.type?.name) return vn.type;
		return type_from_value(vn.value, status, vn.qualifier);
	}
	if (node.node_type === "func_call") {
		const fc = node as FunctionCallNode;
		if (fc.type?.name) return fc.type;
		// A constructor call with explicit type args (e.g. `Box<int>(42)`)
		// may be used as an argument to a generic function before it has been
		// checked, so its `.type` is still empty. Synthesize the type from the
		// call's explicit type_args so generic inference can substitute T.
		if (fc.type_args?.length) {
			const t = new Type(fc.name);
			t.type_args = fc.type_args;
			return t;
		}
		// A bare constructor call `Point(1, 2)` — the callee names a
		// registered struct, and the constructor's return type is that
		// struct. (Stage 2: the inference source for bare-T params of
		// reflection-driven generics.)
		// By scope: a struct a function body declares may be labelled apart
		// (`main_Version`) from a same-named one elsewhere.
		const ctor_struct =
			(resolve_declared_struct(fc.name, status) as StructNode | undefined) ??
			structs_named(status.structs, fc.name).at(-1);
		if (ctor_struct) {
			const spawned = spawn_ctor_arg_type(fc, ctor_struct, status);
			if (spawned) return spawned;
			return new Type(ctor_struct.name);
		}
		// An unchecked call of a plain function (`id(two())`): its declared
		// return type, when every overload of the name agrees on it.
		const callees = functions_named(status, fc.name);
		const ret = callees[0]?.return_type;
		if (
			ret?.name &&
			callees.every((f) => !f.type_params.length && same_declared_type(f.return_type, ret)) &&
			!type_contains_unresolved_param(ret, status)
		) {
			return ret;
		}
		return fc.type;
	}
	// An array literal (`id([1, 2, 3])`): an array of its first element's type.
	if (node.node_type === "array") {
		const first = (node as import("../nodes/ArrayValuesNode.ts").default).values[0];
		const element = first ? infer_arg_type(first, status) : undefined;
		if (!element?.name || element.is_array || element.tuple_types?.length) return new Type("");
		const array = clone_type(element);
		array.is_array = true;
		array.storage_kind = "heap_array";
		return array;
	}
	if (node.node_type === "access") {
		const access = node as import("../nodes/AccessNode.ts").default;
		const inner = access.access;
		// `id(Color.red)`: a case is of its enum's type.
		if (access.target.node_type === "value") {
			const name = (access.target as import("../nodes/ValueNode.ts").default).value;
			const shadowed = status.values.some((v) => v.name === name);
			const owner = shadowed ? undefined : status.enums.findLast((e) => e.name === name);
			const label = (inner as { name?: string }).name;
			if (owner && !owner.type_params?.length && owner.cases.some((c) => c.name === label)) {
				return new Type(name);
			}
		}
		if (inner.node_type === "access_field") {
			const direct = (inner as import("../nodes/AccessFieldNode.ts").default).type;
			if (direct?.name) return direct;
			// An UNSTAMPED field access (the call is being resolved before the
			// access itself is checked — e.g. `decode(ref obj.field)` where the
			// field's value feeds a bare-`T` inference): resolve the target's
			// declared type, then its field declaration.
			const target_type = infer_arg_type(access.target, status);
			if (target_type?.name) {
				const struct = status.structs.findLast(
					(s) => s.name === target_type.name || s.source_name === target_type.name,
				);
				const field = struct?.fields.find(
					(f) => f.name === (inner as import("../nodes/AccessFieldNode.ts").default).name,
				);
				if (field?.type?.name) return field.type;
			}
			return direct || new Type("");
		}
		// An unchecked method call (`Coroutine(f()).start()` passed straight
		// to a generic): the method's declared return type, with the
		// receiver's type arguments for the struct's own parameters.
		if (inner.node_type === "access_func") {
			const call = inner as import("../nodes/AccessFunctionCallNode.ts").default;
			if (call.type?.name) return call.type;
			const target_type = infer_arg_type(access.target, status);
			if (!target_type?.name) return new Type("");
			// An array's own copy (`id(xs.copy())`): an owned array of the same type.
			if (target_type.is_array && call.name === "copy" && !call.params.length) {
				const copy = clone_type(target_type);
				copy.is_ref = false;
				copy.is_view = false;
				copy.storage_kind = "heap_array";
				copy.length = undefined;
				return copy;
			}
			// An array's element (`id(xs.at(i))`). An array is named by its element,
			// so the struct lookup below would find the element's own `at`.
			if (target_type.is_array && ["at", "first", "at_end"].includes(call.name)) {
				if (target_type.elem) return target_type.elem;
				const element = clone_type(target_type);
				element.is_array = false;
				element.is_ref = false;
				element.is_view = false;
				element.storage_kind = undefined;
				element.length = undefined;
				element.is_nullable_array = undefined;
				return type_contains_unresolved_param(element, status) ? new Type("") : element;
			}
			const struct = status.structs.findLast(
				(s) => s.name === target_type.name || s.source_name === target_type.name,
			);
			const method = struct?.functions.find((f) => f.name === call.name);
			const ret = method?.return_type;
			if (!struct || !ret?.name || method!.type_params.length > 0) return new Type("");
			const substitution = new Map<string, string>();
			if (struct.is_generic && target_type.type_args?.length) {
				struct.type_params.forEach((tp, i) => {
					const arg = target_type.type_args![i];
					if (arg?.name) substitution.set(tp, flatten_nested_generic_arg(arg, status).name);
				});
			}
			const resolved = substitution.size ? substitute_type(ret, substitution) : ret;
			return type_contains_unresolved_param(resolved, status) ? new Type("") : resolved;
		}
	}
	return new Type("");
}

/** Whether two declared types spell the same type (name, array, nullable). */
function same_declared_type(a: Type | undefined, b: Type): boolean {
	return (
		!!a &&
		a.name === b.name &&
		!!a.is_array === !!b.is_array &&
		!!a.is_nullable === !!b.is_nullable &&
		!!a.is_nullable_array === !!b.is_nullable_array
	);
}

/**
 * Infer the type arguments for a generic struct's custom #init when the
 * constructor is called without explicit type args (e.g.
 * `Map(["a", 1], ["b", 2])` → `<string, int>`). Only handles a custom #init
 * whose signature is a single variadic tuple param (`...[TK, TV]`); the type
 * args are read off the first variadic argument whose tuple element types
 * can be inferred. Returns null if inference isn't possible (no args, non-tuple arg,
 * or the type params can't all be resolved).
 *
 * Read-only: it must not mutate the call args, since check_function_call
 * re-checks them afterwards against the materialized param types.
 */
export function infer_init_type_args(
	struct: StructNode,
	node: FunctionCallNode,
	status: CheckStatus,
): Type[] | null {
	const init =
		// Prefer the variadic-tuple overload — the inference reads its tuple
		// element types; with a single #init this is the same function.
		struct.functions.find(
			(f) => f.name === "#init" && f.has_body && f.params.some((p) => p.is_variadic),
		) ?? struct.functions.find((f) => f.name === "#init" && f.has_body);
	if (!init) return null;
	const variadic_idx = init.params.findIndex((p) => p.is_variadic);
	if (variadic_idx < 0) return infer_init_type_args_from_params(struct, init, node, status);
	const tuple_types = init.params[variadic_idx].type.tuple_types;
	if (!tuple_types?.length) return null;

	// The call's arguments don't count `self`.
	const self_offset = init.params[0]?.is_self_param ? 1 : 0;
	const variadic_args = node.params.slice(variadic_idx - self_offset);
	// A value that isn't checked yet may not show its type: the first pair that does counts.
	let elem_types: Type[] | null = null;
	for (const arg of variadic_args) {
		elem_types ??= infer_tuple_element_types(arg, status);
	}
	if (!elem_types) return null;

	const substitution = new Map<string, string>();
	for (let i = 0; i < tuple_types.length && i < elem_types.length; i++) {
		if (struct.type_params.includes(tuple_types[i].name) && elem_types[i].name) {
			substitution.set(tuple_types[i].name, elem_types[i].name);
		}
	}
	if (substitution.size === 0) return null;

	const type_args = struct.type_params.map((tp) => new Type(substitution.get(tp) || tp));
	// Refuse if any type param went unresolved.
	if (type_args.some((t) => !t.name || struct.type_params.includes(t.name))) return null;
	return type_args;
}

/**
 * Constructor inference for a non-variadic `#init`: a parameter typed as a
 * bare type parameter (`mv T value`) takes its argument's type
 * (`Locked(List<int>())` → `Locked<List<int>>`). Every type parameter must
 * be bound this way, or inference gives up (the caller then reports it).
 */
function infer_init_type_args_from_params(
	struct: StructNode,
	init: FunctionNode,
	node: FunctionCallNode,
	status: CheckStatus,
): Type[] | null {
	const params = init.params.filter((p) => p.name !== "self" && !p.type.is_return_type);
	if (params.length !== node.params.length) return null;
	const substitution = new Map<string, Type>();
	for (let i = 0; i < params.length; i++) {
		const declared = params[i].type;
		if (
			!struct.type_params.includes(declared.name) ||
			declared.type_args?.length ||
			declared.is_array ||
			declared.is_nullable
		) {
			continue;
		}
		const arg_type = init_arg_type(node.params[i], status);
		if (!arg_type?.name || arg_type.name === "null" || struct.type_params.includes(arg_type.name)) {
			return null;
		}
		const bound = clone_type(arg_type);
		bound.is_static = false;
		const prior = substitution.get(declared.name);
		if (prior && mono_type_name(prior) !== mono_type_name(bound)) return null;
		substitution.set(declared.name, bound);
	}
	if (substitution.size !== struct.type_params.length) return null;
	return struct.type_params.map((tp) => substitution.get(tp)!);
}

/**
 * An argument's type before the arguments are checked: what it already
 * carries (a literal, a variable), or — for a constructor call
 * (`List<int>()`, `Point(1, 2)`) — the struct it builds.
 */
function init_arg_type(arg: BaseNode, status: CheckStatus): Type | undefined {
	const t = type_from_value_node(arg, status);
	if (t?.name) return t;
	if (arg.node_type !== "func_call") return undefined;
	const call = arg as FunctionCallNode;
	const struct = structs_named(status.structs, call.name).at(0);
	if (!struct) return undefined;
	if (struct.type_params.length === 0) return new Type(struct.name);
	if (call.type_args?.length !== struct.type_params.length) return undefined;
	const built = new Type(struct.name);
	built.type_args = call.type_args;
	return built;
}

/**
 * Best-effort, read-only inference of a tuple value's element types, used to
 * drive generic-struct constructor inference. Recognizes:
 *  - heterogeneous array literals (`["a", 1]` → [string, int])
 *  - values already carrying a tuple struct type (`_Tuple_...`)
 */
function infer_tuple_element_types(
	arg: import("../nodes/BaseNode.ts").default,
	status: CheckStatus,
): Type[] | null {
	const any_arg = arg as any;
	if (any_arg.node_type === "array") {
		const values: BaseNode[] = any_arg.values ?? [];
		if (!values.length) return null;
		const types = values.map((v) => infer_scalar_type(v, status));
		if (types.some((t) => !t.name)) return null;
		return types;
	}
	const t = infer_scalar_type(arg, status);
	if (t.tuple_types?.length) return t.tuple_types;
	if (t.name?.startsWith("_Tuple_")) {
		const s = structs_named(status.structs, t.name).at(-1);
		if (s) return s.fields.map((f) => f.type);
	}
	return null;
}

function infer_scalar_type(node: BaseNode, status: CheckStatus): Type {
	const any_node = node as any;
	if (any_node.node_type === "value") {
		if (any_node.type?.name) return any_node.type;
		return type_from_value(any_node.value, status);
	}
	if (any_node.node_type === "func_call") {
		return any_node.type?.name ? any_node.type : new Type("");
	}
	if (any_node.node_type === "access") {
		const inner = any_node.access;
		if (inner?.node_type === "access_field") {
			return inner.type?.name ? inner.type : new Type("");
		}
	}
	if (any_node.node_type === "array") {
		// Nested array literal: infer a sub-tuple's element types and surface
		// the materialized tuple type via its tuple_types payload.
		const sub = infer_tuple_element_types(node, status);
		if (sub) {
			const t = new Type("tuple");
			t.tuple_types = sub;
			return t;
		}
	}
	return new Type("");
}

export function validate_field_overrides(
	node: FunctionCallNode,
	struct: StructNode,
	init_func: FunctionNode,
	status: CheckStatus,
) {
	const validated: { name: string; value: BaseNode; type: Type }[] = [];
	const seen = new Set<string>();
	const saved_expected = status.expected_type;
	for (const override of node.field_overrides!) {
		if (seen.has(override.name)) {
			add_error(
				status,
				"duplicate_field_overrides",
				`Duplicate field '${override.name}' in [ ... ] overrides`,
				override.value.start,
			);
			continue;
		}
		seen.add(override.name);
		// #init params are supplied positionally — repeating one here is a
		// likely typo, not an override.
		if (init_func.params.some((p) => p.name === override.name)) {
			add_error(
				status,
				"parameter_not_override",
				`'${override.name}' is a ${struct.name}(...) parameter, not a [ ... ] override`,
				override.value.start,
			);
			continue;
		}
		const field = struct.fields.find((f) => f.name === override.name);
		if (!field) {
			add_error(
				status,
				"unknown_field_overrides",
				`Unknown field '${override.name}' in [ ... ] overrides for ${struct.name}`,
				override.value.start,
			);
			continue;
		}
		// Only defaulted fields may be overridden: a field without a default
		// is established by #init (possibly computed, e.g. `sum = x + y`) and
		// must not be clobbered after construction.
		if (!field.value) {
			add_error(
				status,
				"field_no_default",
				`Field '${override.name}' has no default; set it in ${struct.name}(...)`,
				override.value.start,
			);
			continue;
		}
		status.expected_type = field.type;
		check_node(override.value, status);
		validated.push({
			name: override.name,
			value: override.value,
			type: field.type,
		});
	}
	status.expected_type = saved_expected;
	node.field_overrides = validated;
}

export function substitute_body_types(
	statements: import("../nodes/BaseNode.ts").default[],
	substitution: Map<string, string>,
) {
	for (const stmt of statements) {
		substitute_node_types(stmt, substitution);
	}
}

function substitute_node_types(
	node: import("../nodes/BaseNode.ts").default,
	substitution: Map<string, string>,
	status?: CheckStatus,
) {
	if (!node) return;

	// Checker-hoisted temps attached to a statement (a `return`'s or an
	// assignment's value hoists) are declarations of the body too. A call
	// substitutes its own below.
	if (node.node_type !== "func_call" && Array.isArray(node.allocations)) {
		for (const alloc of node.allocations) substitute_node_types(alloc, substitution, status);
	}

	switch (node.node_type) {
		case "declare": {
			const n = node as import("../nodes/DeclarationNode.ts").default;
			n.type = substitute_type(n.type, substitution);
			if (status) n.type = materialize_generic_enum_type(n.type, status);
			if (n.value) substitute_node_types(n.value, substitution, status);
			if (n.func_return_type)
				n.func_return_type = substitute_type(n.func_return_type, substitution);
			break;
		}
		case "return": {
			const n = node as import("../nodes/ReturnNode.ts").default;
			if (n.value) substitute_node_types(n.value, substitution);
			if (n.type) n.type = substitute_type(n.type, substitution);
			break;
		}
		case "let": {
			const n = node as import("../nodes/LetNode.ts").default;
			if (n.value) substitute_node_types(n.value, substitution);
			if (n.type) n.type = substitute_type(n.type, substitution);
			break;
		}
		case "assign": {
			const n = node as import("../nodes/AssignmentNode.ts").default;
			substitute_node_types(n.left_value, substitution);
			substitute_node_types(n.right_value, substitution);
			break;
		}
		case "if": {
			const n = node as import("../nodes/IfElseNode.ts").default;
			substitute_node_types(n.condition, substitution);
			if (n.if_branch) substitute_body_types(n.if_branch.statements, substitution);
			if (n.else_branch) substitute_body_types(n.else_branch.statements, substitution);
			if (n.return_type) n.return_type = substitute_type(n.return_type, substitution);
			break;
		}
		case "match": {
			const n = node as import("../nodes/MatchNode.ts").default;
			substitute_node_types(n.value, substitution);
			for (const c of n.cases) {
				substitute_node_types(c.match_value, substitution);
				substitute_body_types(c.branch.statements, substitution);
			}
			if (n.else_branch) substitute_body_types(n.else_branch.statements, substitution);
			if (n.return_type) n.return_type = substitute_type(n.return_type, substitution);
			break;
		}
		case "switch": {
			const n = node as import("../nodes/SwitchNode.ts").default;
			for (const c of n.cases) {
				substitute_node_types(c.condition, substitution);
				substitute_body_types(c.branch.statements, substitution);
			}
			if (n.else_branch) substitute_body_types(n.else_branch.statements, substitution);
			if (n.return_type) n.return_type = substitute_type(n.return_type, substitution);
			break;
		}
		case "for": {
			const n = node as import("../nodes/ForLoopNode.ts").default;
			substitute_node_types(n.item, substitution);
			substitute_node_types(n.list, substitution);
			substitute_body_types(n.statements, substitution);
			if (n.update) substitute_node_types(n.update, substitution);
			break;
		}
		case "while": {
			const n = node as import("../nodes/WhileLoopNode.ts").default;
			substitute_node_types(n.condition, substitution);
			substitute_body_types(n.statements, substitution);
			if (n.update) substitute_node_types(n.update, substitution);
			break;
		}
		case "func_call": {
			const n = node as FunctionCallNode;
			for (const p of n.params) substitute_node_types(p, substitution);
			if (n.type) n.type = substitute_type(n.type, substitution);
			// Written type arguments (`Pair<U>(...)`) bind through too.
			if (n.type_args?.length) {
				n.type_args = n.type_args.map((t) => substitute_type(t, substitution));
			}
			// Hoisted-argument temps attached to the call (n.allocations) are
			// declarations too — substitute their types with the body.
			if (Array.isArray(n.allocations)) {
				for (const alloc of n.allocations) substitute_node_types(alloc, substitution, status);
			}
			break;
		}
		case "access": {
			const n = node as import("../nodes/AccessNode.ts").default;
			substitute_node_types(n.target, substitution);
			substitute_node_types(n.access, substitution);
			break;
		}
		case "access_func": {
			const n = node as import("../nodes/AccessFunctionCallNode.ts").default;
			for (const p of n.params) substitute_node_types(p, substitution);
			if (n.type) n.type = substitute_type(n.type, substitution);
			if (n.type_args?.length) {
				n.type_args = n.type_args.map((t) => substitute_type(t, substitution));
			}
			break;
		}
		case "access_field": {
			const n = node as import("../nodes/AccessFieldNode.ts").default;
			if (n.type) n.type = substitute_type(n.type, substitution);
			break;
		}
		case "op": {
			const n = node as import("../nodes/OperationNode.ts").default;
			substitute_node_types(n.left_value, substitution);
			substitute_node_types(n.right_value, substitution);
			if (n.type) n.type = substitute_type(n.type, substitution);
			break;
		}
		case "grouped": {
			const n = node as import("../nodes/GroupedNode.ts").default;
			substitute_node_types(n.value, substitution);
			break;
		}
		case "cast": {
			const n = node as import("../nodes/CastNode.ts").default;
			substitute_node_types(n.value, substitution);
			n.target_type = substitute_type(n.target_type, substitution);
			if (n.type) n.type = substitute_type(n.type, substitution);
			break;
		}
		case "index": {
			const n = node as import("../nodes/IndexNode.ts").default;
			substitute_node_types(n.target, substitution);
			substitute_node_types(n.index, substitution);
			if (n.type) n.type = substitute_type(n.type, substitution);
			break;
		}
		case "unsafe": {
			const n = node as import("../nodes/UnsafeBlockNode.ts").default;
			substitute_body_types(n.statements, substitution);
			break;
		}
		case "async_block": {
			const n = node as import("../nodes/AsyncBlockNode.ts").default;
			if (n.timeout) substitute_node_types(n.timeout, substitution);
			substitute_body_types(n.statements, substitution);
			break;
		}
		case "value": {
			// ValueNode.type carries the resolved type from checking (e.g. `T`
			// for a generic param use). The builder reads it directly to decide
			// scalar-vs-struct arg passing / field access, so it must be
			// substituted alongside the rest of the body.
			const n = node as import("../nodes/ValueNode.ts").default;
			if (n.type) n.type = substitute_type(n.type, substitution);
			break;
		}
		case "break":
		case "continue":
		case "panic":
		case "todo":
		case "raw":
		case "import":
			break;
	}
}

/**
 * Bind a method's own type parameters by matching a parameter's declared
 * type against an argument's type, structurally: a bare `U` binds the
 * argument's type, a func type matches its parameter and return types, and
 * a generic instantiation matches its type arguments.
 */
function unify_type_params(
	declared: Type | undefined,
	actual: Type | undefined,
	type_params: string[],
	substitution: Map<string, string>,
	status: CheckStatus,
) {
	if (!declared || !actual) return;
	if (type_params.includes(declared.name) && !declared.type_args?.length) {
		if (
			!substitution.has(declared.name) &&
			actual.name &&
			!type_contains_unresolved_param(actual, status)
		) {
			substitution.set(declared.name, flatten_nested_generic_arg(actual, status).name);
		}
		return;
	}
	if (declared.func_params || declared.func_return_type) {
		unify_type_params(
			declared.func_return_type,
			actual.func_return_type,
			type_params,
			substitution,
			status,
		);
		declared.func_params?.forEach((p, i) =>
			unify_type_params(p.type, actual.func_params?.[i]?.type, type_params, substitution, status),
		);
		return;
	}
	if (declared.type_args?.length) {
		const args = actual.type_args?.length
			? actual.type_args
			: structs_named(status.structs, actual.name).at(-1)?.source_type_args;
		declared.type_args.forEach((t, i) =>
			unify_type_params(
				t,
				// `List<E>` given a `List<Array<int>>`: the list is built on the struct that
				// holds the array, so that is what `E` is.
				args?.[i] &&
					type_params.includes(t.name) &&
					!type_contains_unresolved_param(args[i], status)
					? wrap_type_arg(declared.name, args[i], status)
					: args?.[i],
				type_params,
				substitution,
				status,
			),
		);
	}
}

/** A parameter's declared type, with a func-typed parameter's signature. */
function param_signature_type(param: ParameterNode): Type {
	if (!param.func_params && !param.func_return_type) return param.type;
	const t = new Type(param.type.name || "func");
	t.func_params = param.func_params;
	t.func_return_type = param.func_return_type;
	return t;
}

/** The type a method argument offers for type-parameter inference. */
function method_arg_type(arg: BaseNode, status: CheckStatus): Type {
	if (arg.node_type === "value") {
		// A func-typed PARAMETER of the enclosing function: its signature
		// lives on the parameter node (its stack value carries none).
		const name = (arg as ValueNode).value;
		const param = status.current_function?.params.find((p) => p.name === name);
		if (param && (param.func_params || param.func_return_type)) {
			return param_signature_type(param);
		}
	}
	// A lambda (its written signature, `(int x, out string) => ...`) or a
	// func-typed binding / named function.
	const signature = arg_signature(arg, status);
	if (signature) {
		const t = new Type("func");
		t.func_params = signature.params as unknown as ParameterNode[];
		t.func_return_type = signature.return_type;
		return t;
	}
	return infer_arg_type(arg, status);
}

/** Ask for the type arguments of a call that leaves some unbound. */
function report_unbound(
	unbound: string[],
	func: FunctionNode,
	kind: "function" | "method",
	name: string,
	call_node: FunctionCallNode,
	status: CheckStatus,
): void {
	const spelled = `${kind === "method" ? "." : ""}${func.name}<${func.type_params.map(() => "...").join(", ")}>(...)`;
	add_error(
		status,
		"cannot_infer_type_arguments",
		`Cannot infer ${unbound.map((u) => `'${u}'`).join(", ")} for generic ${kind} ${name} — spell the type arguments, e.g. '${spelled}'`,
		call_node.start,
	);
}

/**
 * Bind type parameters from the func-typed arguments of a generic call: from
 * the signature a func value or lambda was written with, and from the result
 * of an arrow lambda that leaves its return type out (`map(xs, (x) => x.name)`).
 * False when that lambda's body has errors, which are then reported.
 */
function bind_func_arguments(
	params: ParameterNode[],
	generic: FunctionNode,
	call_node: FunctionCallNode,
	substitution: Map<string, string>,
	status: CheckStatus,
): boolean {
	const type_params = generic.type_params;
	for (const [i, param] of params.entries()) {
		const arg = call_node.params[i];
		if (!arg || (!param.func_params && !param.func_return_type)) continue;
		const result = param.func_return_type;
		const signature = method_arg_type(arg, status);
		const lambda = arg.node_type === "func" ? (arg as FunctionNode) : undefined;
		// The written parameter types first: a lambda's result may rest on them.
		param.func_params?.forEach((p, j) =>
			unify_type_params(
				p.type,
				signature.func_params?.[j]?.type,
				type_params,
				substitution,
				status,
			),
		);
		if (!result?.name) continue;
		if (!type_params.some((tp) => !substitution.has(tp) && type_mentions_names(result, [tp]))) {
			continue;
		}
		let actual = signature.func_return_type;
		if (lambda?.is_arrow_body && !actual?.name) {
			const trial = lambda_result(lambda, param, type_params, substitution, status);
			if (trial === false) return false;
			actual = trial;
		}
		if (!actual?.name || actual.name === "void" || actual.name === "?") continue;
		// A `U` stands for a nullable or an array as its wrapper (generic_arg_wrap).
		if (type_params.includes(result.name) && !result.is_nullable && !result.is_array) {
			actual = wrap_type_arg(generic.name, actual, status);
		}
		unify_type_params(result, actual, type_params, substitution, status);
	}
	return true;
}

/**
 * The type an arrow lambda returns, given the bindings so far: a copy is
 * checked on trial, and the lambda itself later, against the bound signature.
 * Undefined while one of its parameters has no type yet, false when the body
 * has errors.
 */
function lambda_result(
	lambda: FunctionNode,
	param: ParameterNode,
	type_params: string[],
	substitution: Map<string, string>,
	status: CheckStatus,
): Type | undefined | false {
	const signature = substitute_func_params(param.func_params, substitution) ?? [];
	if (signature.length !== lambda.params.length) return undefined;
	const open = type_params.filter((tp) => !substitution.has(tp));
	const untyped = signature.some(
		(p, i) => !lambda.params[i].type.name && type_mentions_names(p.type, open),
	);
	if (untyped) return undefined;
	const trial = isolated_status(status);
	trial.expected_type = undefined;
	const copy = clone_node(lambda) as FunctionNode;
	for (const p of signature) instantiate_generic_type(p.type, trial);
	synthesize_lambda_name(copy, trial);
	take_lambda_param_types(copy, signature, trial);
	check_node(copy, trial);
	if (trial.errors.length) {
		status.errors.push(...trial.errors);
		return false;
	}
	return copy.return_type;
}

/**
 * A generic METHOD call (`p.map(f)` where `func map<U> = (self, ...)`):
 * bind the method's own type parameters — written (`p.map<string>(f)`), or
 * inferred from the arguments and then from the expected type — and
 * specialize a clone of the method onto its struct (`map_string`), checked
 * like any other method. The struct's own type parameters were already
 * bound when the struct was monomorphized.
 *
 * Returns "defer" when a binding is itself still a type parameter (a call
 * inside a generic body, which is never emitted).
 */
export function specialize_method(
	generic_method: FunctionNode,
	owner: StructNode,
	call_node: FunctionCallNode,
	status: CheckStatus,
): FunctionNode | "defer" | null {
	const type_params = generic_method.type_params;
	const substitution = new Map<string, string>();
	if (call_node.type_args?.length) {
		if (call_node.type_args.length !== type_params.length) {
			add_error(
				status,
				"type_argument_count",
				`'${generic_method.name}' takes ${type_params.length} type argument(s), got ${call_node.type_args.length}`,
				call_node.start,
			);
			return null;
		}
		for (let i = 0; i < type_params.length; i++) {
			const arg = call_node.type_args[i];
			if (type_contains_unresolved_param(arg, status)) return "defer";
			const bound = wrap_type_arg(generic_method.name, arg, status);
			substitution.set(type_params[i], flatten_nested_generic_arg(bound, status).name);
		}
	} else {
		const params = generic_method.params.filter((p) => !p.is_self_param);
		for (let i = 0; i < params.length && i < call_node.params.length; i++) {
			if (params[i].func_params || params[i].func_return_type) continue;
			const slot = params[i].type;
			const arg = method_arg_type(call_node.params[i], status);
			const is_bare = type_params.includes(slot.name) && !slot.is_nullable && !slot.is_array;
			unify_type_params(
				param_signature_type(params[i]),
				is_bare && arg.name ? wrap_type_arg(generic_method.name, arg, status) : arg,
				type_params,
				substitution,
				status,
			);
		}
		if (
			status.type_params.length === 0 &&
			!bind_func_arguments(params, generic_method, call_node, substitution, status)
		) {
			return null;
		}
		if (status.expected_type?.name) {
			unify_type_params(
				generic_method.return_type,
				status.expected_type,
				type_params,
				substitution,
				status,
			);
		}
	}
	const unbound = type_params.filter((tp) => !substitution.has(tp));
	if (unbound.length) {
		if (status.type_params.length > 0) return "defer";
		const name = `${owner.name}.${generic_method.name}`;
		report_unbound(unbound, generic_method, "method", name, call_node, status);
		return null;
	}

	const args = type_params.map((tp) => new Type(substitution.get(tp)!));
	check_method_bounds(generic_method, owner, status);
	if (!check_type_bounds(generic_method, args, () => call_node.start, status)) return null;
	return instantiate_method(generic_method, owner, substitution, call_node, status);
}

/** `check_function_bounds` for a generic method of the concrete struct `owner`. */
export function check_method_bounds(
	generic_method: FunctionNode,
	owner: StructNode,
	status: CheckStatus,
): void {
	check_bounded_body(
		generic_method.method_template?.func ?? generic_method,
		(substitution, trial) =>
			instantiate_method(generic_method, owner, substitution, undefined, trial),
		status,
	);
}

/** The specialization of `generic_method` on `owner` over `substitution`, made
 *  and checked the first time (`call_node`: the call that needs it). */
function instantiate_method(
	generic_method: FunctionNode,
	owner: StructNode,
	substitution: Map<string, string>,
	call_node: FunctionCallNode | undefined,
	status: CheckStatus,
): FunctionNode {
	const specialized_name = `${generic_method.name}_${generic_method.type_params.map((tp) => substitution.get(tp)).join("_")}`;
	// A mono first materialized inside a block's cloned scope can be
	// materialized again by a sibling block (a second object of the same
	// name); only the copy in the root's statements is emitted, so the clone
	// joins that one too.
	const root_for_owner = status.stack[0] as RootNode;
	const canonical = root_for_owner.statements.find(
		(s) => s.node_type === "struct" && (s as StructNode).name === owner.name,
	) as StructNode | undefined;
	const existing =
		owner.functions.find((f) => f.name === specialized_name && !f.is_generic) ??
		canonical?.functions.find((f) => f.name === specialized_name && !f.is_generic);
	const from_library = !!status.current_function?.is_library;
	if (existing) {
		if (!owner.functions.includes(existing)) owner.functions.push(existing);
		if (from_library) existing.method_specialization = "library";
		return existing;
	}

	// Specialize the pristine template (a mono struct's copy was retyped
	// with the method's own parameters still unbound), over the struct's
	// bindings plus the method's.
	const template = generic_method.method_template;
	const full_substitution = new Map(template?.substitution ?? []);
	for (const [k, v] of substitution) full_substitution.set(k, v);
	const template_func = template?.func ?? generic_method;
	const owner_generic = status.structs.find((s) => s.is_generic && s.name === owner.generic_name);
	const cloned = clone_node(template_func) as FunctionNode;
	cloned.copyable_types = [
		...copyable_bindings(template_func, substitution),
		...(owner_generic ? copyable_bindings(owner_generic, full_substitution) : []),
	];
	cloned.method_template = undefined;
	cloned.method_specialization = from_library ? "library" : "user";
	cloned.name = specialized_name;
	cloned.label_name = undefined;
	cloned.is_generic = false;
	cloned.checked = false;
	cloned.type_params = [];
	for (const param of cloned.params) {
		if (param.is_self_param) {
			// The template's `self` names the generic struct; the clone is a
			// method of the concrete (mono) owner.
			const self_type = new Type(owner.name);
			self_type.is_ref = param.type.is_ref;
			param.type = self_type;
			continue;
		}
		substitute_param_signature(param, full_substitution);
	}
	if (cloned.return_type.name) {
		cloned.return_type = substitute_type(cloned.return_type, full_substitution);
		instantiate_generic_type(cloned.return_type, status);
	}
	substitute_body_types(cloned.statements, full_substitution);
	materialize_mono_enum_types(cloned.statements, full_substitution, status);
	substitute_pragma_iterables(cloned.statements, full_substitution);
	substitute_generic_constructs(cloned.statements, full_substitution, status);
	rewrite_meta_name_chains(cloned.statements, status, full_substitution);
	cloned.scope = owner;
	owner.functions.push(cloned);
	if (canonical && canonical !== owner) canonical.functions.push(cloned);

	const root = status.stack[0] as RootNode;
	const method_type_bindings = new Map(status.comptime_type_bindings ?? []);
	for (const [k, v] of full_substitution) method_type_bindings.set(k, v);
	const root_status: CheckStatus = {
		stack: [root],
		scope_depth: status.scope_depth,
		types: status.types.slice(),
		values: [],
		function_value_base: 0,
		structs: status.structs,
		traits: status.traits,
		enums: status.enums,
		bitsets: status.bitsets,
		functions: status.functions,
		allocations: [],
		var_name_counter: status.var_name_counter,
		type_params: [],
		errors: status.errors,
		function_emission_names: status.function_emission_names,
		allow_internal: status.allow_internal,
		library_boundary: status.library_boundary,
		file_namespaces: status.file_namespaces,
		namespace_imports: status.namespace_imports,
		package_roots: status.package_roots,
		reported_scope_errors: status.reported_scope_errors,
		is_mono_body_recheck: true,
		arch: status.arch,
		comptime_type_bindings: method_type_bindings,
	};
	with_bound_wrappers(substitution.values(), () =>
		check_instantiation(template_func, cloned, root_status, call_node, substitution),
	);
	return cloned;
}

/**
 * Check a specialized generic body, then tag every error it raised with the
 * call that instantiated it and the bindings (`T = Cat`). An error inside a
 * generic body otherwise points only at the body, which may be far from the
 * call that caused it. Nested instantiations add one entry per level,
 * innermost first, as the checks unwind.
 */
function check_instantiation(
	generic: FunctionNode,
	cloned: FunctionNode,
	root_status: CheckStatus,
	call_node: FunctionCallNode | undefined,
	substitution: Map<string, string>,
): void {
	const before = root_status.errors.length;
	check_function_node(cloned, root_status);
	// (The body doesn't fit its own bounds: that was reported.)
	if (generic.bounds_failed) root_status.errors.length = before;
	if (root_status.errors.length === before || !call_node) return;
	const bindings = [...substitution].map(([name, type]) => `${name} = ${type}`).join(", ");
	for (let i = before; i < root_status.errors.length; i++) {
		const error = root_status.errors[i];
		(error.instantiated ??= []).push({ at: call_node.start, with: bindings });
	}
}

export function bind_and_check_trait_defaults(
	struct: StructNode,
	status: CheckStatus,
	comptime_type_bindings?: CheckStatus["comptime_type_bindings"],
): void {
	const bound_defaults = bind_trait_defaults(struct, status);
	const bound_status: CheckStatus = {
		stack: status.stack,
		scope_depth: status.scope_depth,
		types: status.types,
		values: [],
		function_value_base: 0,
		structs: status.structs,
		traits: status.traits,
		enums: status.enums,
		bitsets: status.bitsets,
		functions: status.functions,
		allocations: [],
		var_name_counter: status.var_name_counter,
		type_params: [],
		errors: status.errors,
		function_emission_names: status.function_emission_names,
		allow_internal: status.allow_internal,
		library_boundary: status.library_boundary,
		arch: status.arch,
		// Namespace scoping facts are program-wide (docs/SCOPING.md).
		file_namespaces: status.file_namespaces,
		namespace_imports: status.namespace_imports,
		package_roots: status.package_roots,
		reported_scope_errors: status.reported_scope_errors,
		is_mono_body_recheck: true,
		comptime_type_bindings,
	};
	for (const bound of bound_defaults) {
		bound.scope = struct;
		check_function_node(bound, bound_status);
	}
}

/** The element type of an array type: the inner array for a nested one. */
function array_element_type(type: Type): Type {
	if (type.elem) return type.elem;
	const elem = new Type(type.name);
	elem.type_args = type.type_args;
	elem.is_nullable = type.is_nullable;
	return elem;
}
