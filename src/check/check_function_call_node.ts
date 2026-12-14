import add_error from "../add_error.ts";
import { enum_copy_is_deep } from "../build_common/box_clone.ts";
import { struct_needs_destroy } from "../build_common/destroy_analysis.ts";
import { element_copy_struct } from "../build_common/element_copy.ts";
import { fold_asm_constants } from "../build_common/fold_asm_constants.ts";
import { layout_size_of_name } from "../build_common/layout.ts";
import { mono_type_name, type StructTable } from "../build_common/mono_name.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import type { NullableTypeTables } from "../build_common/nullable_scalar.ts";
import { get_built_in_type } from "../built_in_types.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import clone_node, { clone_type as clone_node_type } from "../nodes/clone_node.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode, { specialization_key } from "../nodes/FunctionNode.ts";
import GroupedNode from "../nodes/GroupedNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import ParameterNode from "../nodes/ParameterNode.ts";
import RawNode from "../nodes/RawNode.ts";
import RootNode from "../nodes/RootNode.ts";
import { set_resolved_function } from "../nodes/set_resolved_function.ts";
import StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import check_function_call from "./check_function_call.ts";
import check_function_node from "./check_function_node.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import { array_row_type, heap_array_type_of, register_array_row } from "./utils/array_row_types.ts";
import { is_box_type } from "./utils/box.ts";
import { maybe_record_capture } from "./utils/captures.ts";
import { resolve_case_enum_type } from "./utils/case_enum.ts";
import { arg_signature } from "./utils/check_func_argument_signature.ts";
import check_init_assigns_all_fields from "./utils/check_init_fields.ts";
import {
	expand_pragma_fors_in_list,
	rewrite_meta_name_chains,
	substitute_generic_constructs,
	substitute_pragma_iterables,
} from "./utils/comptime.ts";
import { type_arg_blocks_copy } from "./utils/copy_blocking.ts";
import { synthesize_copy_method } from "./utils/copy_synthesis.ts";
import {
	monomorphize_enum,
	enforce_case_payload_ownership,
	hoist_case_string_arg_temp,
	stamp_in_place_enum_payloads,
} from "./utils/enum_mono.ts";
import {
	collect_return_bounds,
	collect_return_length,
	substitute_constraint,
} from "./utils/flow_bounds.ts";
import {
	find_function_by_params,
	overload_arg_types,
	is_overloaded,
	mangled_label,
} from "./utils/function_overload.ts";
import { wrapper_unwraps_to_array } from "./utils/generic_arg_wrap.ts";
import {
	unwrap_generic_call,
	wrap_args_for_params,
	wrap_type_arg,
	wrapped_type_arg,
} from "./utils/generic_arg_wrap.ts";
import is_plain_element from "./utils/is_plain_element.ts";
import is_sendable_type from "./utils/is_sendable_type.ts";
import is_visible from "./utils/is_visible.ts";
import { literal_length_of } from "./utils/literal_length.ts";
import materialize_type from "./utils/materialize_type.ts";
import bind_named_args, { has_named_args } from "./utils/named_args.ts";
import { accessor_context, decl_namespace } from "./utils/namespaces.ts";
import {
	is_class_type,
	is_owning_struct_type_requiring_move,
	type_owns_heap,
} from "./utils/ownership.ts";
import {
	ensure_unit_result_fallthrough,
	relift_mono_result_returns,
	stamp_mono_enum_case_access,
} from "./utils/relift_mono_returns.ts";
import {
	matches_qualifier,
	declared_type_candidates,
	nearest,
	report_ambiguous_reference,
	resolve_declared_struct,
	resolve_type_arg_names,
} from "./utils/resolve_declared_type.ts";
import { spawn_arg_root_name } from "./utils/spawn_region.ts";
import synthesize_lambda_name from "./utils/synthesize_lambda_name.ts";
import { specialize_task_result } from "./utils/task_result.ts";
import { bind_trait_defaults } from "./utils/trait_defaults.ts";
import { clone_type } from "./utils/tuple_struct.ts";
import type_from_value, { literal_type } from "./utils/type_from_value.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import type_has_equality from "./utils/type_has_equality.ts";
import type_name from "./utils/type_name.ts";
import validate_spawn_args_sendable from "./utils/validate_spawn_args_sendable.ts";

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
	let free = status.functions.filter((f) => f.name === name && !is_method(f));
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
	return free.at(-1) ?? status.functions.findLast((f) => f.name === name);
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
	const boxed_trait = node.name === "Box" ? node.type_args?.[0]?.name : undefined;
	if (
		boxed_trait &&
		status.traits.some((t) => t.name === boxed_trait) &&
		(resolve_declared_struct("Box", status) as StructNode | undefined)?.is_library
	) {
		add_error(
			status,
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
	// ASYNC.md: the special form is keyed on the `#spawn` MEMBER,
	// never on a type's name. A class whose construction hook is `#spawn`
	// (the Spawnable construction marker — the library Thread/Coroutine declare
	// it) takes the deferred-call form; a user struct that merely shares the
	// name resolves ordinarily below, and a user struct that DECLARES its
	// own `#spawn` gains the sugar. The old `node.name === "Thread"/"Coroutine"`
	// name dispatch — and its is_library/shadow guardrails — are gone.
	const spawn_hook_struct = resolve_declared_struct(node.name, status) as StructNode | undefined;
	const magic_ctor = spawn_hook_struct?.functions.some((f) => f.name === "#spawn")
		? node.name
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
			? status.functions.findLast((f) => f.name === (first as ValueNode).value)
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
	// A `#spawn`-bearing class with a MALFORMED argument — a plain value, or
	// a lambda with parameters — is the dedicated #spawn error, anchored at
	// the argument, not a confusing missing-#init one.
	if (magic_ctor && !spawn_ctor_shape && !find_free_function(status, node.name, node.qualifier)) {
		add_error(
			status,
			"`#spawn` expects a call or a zero-argument function value (bind arguments in the lambda's captures)",
			first?.start ?? node.start,
		);
		return false;
	}
	// The generalized Awaitable-conformance sugar is RETIRED (docs/ASYNC.md,
	// "Design decisions"): an Awaitable-conforming class no longer gets the
	// `X(fn(args))` construction by conformance — the special form belongs
	// to classes that declare the `#spawn` hook, resolved above.
	if (magic_ctor && spawn_ctor_shape) {
		return check_magic_ctor(node, status, magic_ctor);
	}

	// `WeakHandle<T>(obj)` (STRUCT_PLAN_3 N3) — the construction is keyed on
	// the `#weak` MEMBER (the same library-tier marker rule as `#spawn`):
	// register `obj` in the process-wide (pointer, generation) registry and
	// yield the handle value. The tracked type must be a class — a weak
	// handle to a value-struct local would outlive the stack storage it
	// names.
	if (spawn_hook_struct?.functions.some((f) => f.name === "#weak")) {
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
				status.functions.filter((f) => f.name === node.name && !f.params?.[0]?.is_self_param),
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
		status.structs.some((s) => s.functions.includes(func!))
	) {
		const owner = status.structs.find((s) => s.functions.includes(func!))!;
		add_error(
			status,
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
				const mono = monomorphize(struct, node.type_args, status);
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
		const owner = status.structs.findLast((s) => s.name === node.name);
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
		const override_struct = status.structs.findLast((s) => s.name === node.name);
		if (override_struct && func) {
			validate_field_overrides(node, override_struct, func, status);
		} else {
			add_error(
				status,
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
				add_error(status, `Variable '${node.name}' may be null`, node.start);
				return false;
			}
			// A moved func value (its descriptor was transferred to another
			// owner) cannot be called — same use-after-mv rule as a plain
			// value read (check_value_node).
			if (status.moved_variables?.has(node.name)) {
				add_error(status, `Variable '${node.name}' used after mv`, node.start);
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
				add_error(status, `Cannot resolve .${case_name} without a type hint`, node.start);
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
						`Cannot resolve .${case_name}: generic enum ${enum_node.name} requires concrete type arguments`,
						node.start,
					);
					return false;
				}
				enum_node = mono;
			}
			if (!enum_node) {
				add_error(status, `Type ${expected.name} is not an enum`, node.start);
				return false;
			}
			const enum_case = enum_node.cases.find((c) => c.name === case_name);
			if (!enum_case) {
				add_error(status, `Unknown enum case: .${case_name} on ${expected.name}`, node.start);
				return false;
			}
			if (has_named_args(node.param_names)) {
				add_error(status, `Enum case .${case_name} takes its arguments by position`, node.start);
				return false;
			}
			if (enum_case.params.length !== node.params.length) {
				add_error(
					status,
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
		add_error(status, `Function not found: ${node.name}`, node.start);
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

/**
 * `Channel<T>`'s queue node carries a `T`-sized payload that its raw bodies
 * byte-copy in and out: a scalar (an integer, float, bool, char or
 * payload-less enum), a `string` (copied in, moved out) or a plain value
 * struct, a `mv` struct (destroyed through `T_drop`) or an enum. An array
 * or nullable argument arrives here as its wrapper struct (generic_arg_wrap),
 * so it takes the struct path. A type whose resources the raw drain can't
 * destroy is rejected at instantiation, reported at the type argument (the
 * use site) when it carries a position.
 */
function reject_unsupported_channel_element(element: Type, start: number, status: CheckStatus) {
	const name = element.name ?? "";
	const built_in = get_built_in_type(name);
	// An enum with payloads copies by bytes too; a `mv enum` keeps the enum
	// copy convention (the node deep-copies its payloads, the sender keeps its
	// own), so its payloads must have a deep copy (no reference payloads, a
	// `mv` struct payload needs `copy`) and no nested owning enum.
	const enum_node = status.enums.find((e) => e.name === name);
	const is_enum =
		!!enum_node &&
		(!enum_node.has_associated_data ||
			!enum_node.is_owning ||
			(enum_copy_is_deep(enum_node, status) &&
				!enum_node.cases.some((c) =>
					c.params.some((p) =>
						status.enums.some(
							(e) => e.name === p.type.name && e.has_associated_data && e.is_owning,
						),
					),
				)));
	// A non-`mv` struct is bitwise-copyable (the checker rejects a Copyable
	// struct whose fields own heap memory); a `mv` struct moves in (`send`
	// takes `mv T`, zeroing the sender's storage) and an undrained node is
	// destroyed through `T_drop`.
	const is_value_struct = status.structs.some(
		(s) => s.name === name && !s.is_simple_type && !s.is_generic && !s.is_class,
	);
	// A `Box<T>` is one owning pointer (its storage is stamped class-shaped,
	// stamp_box_wrapper_representation): it moves in like a `mv` struct and
	// an undrained node destroys it (and its pointee) through `T_drop`.
	const is_box = is_box_type(name, status.structs);
	const supported =
		!element.is_array &&
		!element.is_nullable &&
		(name === "string" || is_enum || is_value_struct || is_box || !!built_in);
	if (supported) return;
	add_error(
		status,
		`Channel<${name}${element.is_array ? "[]" : ""}${element.is_nullable ? "?" : ""}> is not supported — a channel carries a number, bool, char, an enum, string, a struct, an array, a nullable or a Box; send an index or id and keep the value elsewhere`,
		start,
	);
}

export function monomorphize(
	generic_struct: StructNode,
	type_args: Type[],
	status: CheckStatus,
): StructNode | null {
	if (type_args.length !== generic_struct.type_params.length) {
		add_error(
			status,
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
		flatten_nested_generic_arg(wrap_type_arg(generic_struct.name, t, status), status),
	);

	const mono_name = mono_type_name(generic_struct.name, flat_args);

	const existing = status.structs.find((s) => s.name === mono_name);
	if (existing) return existing;

	const substitution = new Map<string, string>();
	for (let i = 0; i < generic_struct.type_params.length; i++) {
		substitution.set(generic_struct.type_params[i], flat_args[i].name);
	}

	// Enforce trait bounds on type params (`struct Container<T: Control>`):
	// each concrete type arg must conform to every bound declared on its
	// param. A bound is satisfied when the arg is a struct/class whose
	// `traits` include the bound trait name. Primitives and non-conforming
	// structs are rejected here, at the point the generic is instantiated.
	const bounds_parallel =
		generic_struct.type_param_bounds.length === generic_struct.type_params.length;
	for (let i = 0; i < generic_struct.type_params.length; i++) {
		const bounds = bounds_parallel ? generic_struct.type_param_bounds[i] : [];
		if (!bounds || bounds.length === 0) continue;
		const arg_name = flat_args[i].name;
		const arg_struct = status.structs.findLast((s) => s.name === arg_name);
		const arg_enum = arg_struct ? undefined : status.enums.findLast((e) => e.name === arg_name);
		for (const bound of bounds) {
			const conforms =
				(!!arg_struct && arg_struct.traits.includes(bound)) ||
				(!!arg_enum && arg_enum.traits.includes(bound));
			if (!conforms) {
				// A wrapped argument reports as written (`int?`, not its wrapper).
				const wrapped = wrapped_type_arg(arg_name);
				const shown = wrapped ? type_name(wrapped) : arg_name;
				add_error(
					status,
					`Type argument '${shown}' does not conform to bound '${bound}' for type parameter '${generic_struct.type_params[i]}' of ${generic_struct.name}`,
					type_args[i].start ?? generic_struct.start,
				);
			}
		}
	}

	if (generic_struct.is_library && generic_struct.name === "Channel") {
		reject_unsupported_channel_element(
			flat_args[0],
			type_args[0].start ?? generic_struct.start,
			status,
		);
	}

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
				const target = status.structs.find((s) => s.name === call.name);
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
		const elem_is_class = !!status.structs.find((s) => s.name === elem.name && s.is_class);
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

	// Register the mono struct BEFORE processing methods, so the
	// re-derivation pass (and the custom #init re-check below) can resolve
	// self's type and field/method accesses against it.
	status.structs.push(mono_struct);
	status.types.push(mono_name);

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
	for (const func of generic_struct.functions) {
		if (func.name === "#init") continue;
		const cloned = clone_node(func) as FunctionNode;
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
		// Compile-time `#for` loops deferred inside the generic method body
		// unroll HERE: method clones are stamped `checked = true` (never
		// re-checked), so — exactly like the substituted `T_*` condition
		// arms this fold just removed — the loop's iterations join the
		// body as unchecked-but-retyped AST. First rewrite the iterable's
		// type-parameter references (T -> the bound name), then expand.
		substitute_pragma_iterables(cloned.statements, substitution);
		substitute_generic_constructs(cloned.statements, substitution, status);
		expand_pragma_fors_in_list(
			cloned.statements,
			status,
			`${generic_struct.name}<${flat_args.map((a) => a.name).join(", ")}>`,
		);
		// Mono method clones are never re-checked, so `META.info(T).name`
		// chains outside `#for` arms resolve here, through the substitution.
		rewrite_meta_name_chains(cloned.statements, status, substitution);
		// Deferred `type`-parameter forwarding calls (`inner(T)` inside a
		// generic method body) resolve here for the same reason: the clone is
		// never re-checked, so the comptime argument rewrites through the
		// substitution and the specialization runs now.
		resolve_deferred_type_param_calls(cloned.statements, substitution, status);
		rename_local_labels(cloned, mono_name);
		// Checker-hoisted call-argument temps (`const _param_N = <arg>` in
		// func.allocations) are built as declarations ahead of the body — and
		// their value trees carry the SAME generic node types the statements
		// do. Every retype pass below must therefore walk the allocations
		// alongside the statements, or a hoisted `self.value` (T field) keeps
		// `self: Box` + `T` and the backends lower the load as a scalar (the
		// len half of the mono fat-string field left as garbage).
		const retype_roots: BaseNode[] = [
			...cloned.statements,
			...((cloned.allocations ?? []) as BaseNode[]),
		];
		// Substitute type-param names on body node `.type` fields (T -> Pt), so
		// the builder lowers struct-typed locals/args/fields correctly. self is
		// handled separately below (its type is the struct name, not a type
		// param). Mirrors the trait-default retype pattern.
		for (const stmt of retype_roots) substitute_node_types(stmt, substitution);
		materialize_mono_enum_types(cloned.statements, substitution, status);
		// Repoint every `self` reference at the monomorphised struct (e.g.
		// Box -> Box_Pt). The cloned body's `self` ValueNodes keep the generic
		// struct name, and the builder reads ValueNode.type directly to decide
		// inline-struct-vs-pointer field access — without this, `self.item`
		// (item: T) resolves through the generic struct and the stale type
		// param, lowering a struct field as a pointer. Mirrors the trait-default
		// retype at the trait-method clone site.
		retype_self_references(retype_roots, mono_name);
		// Re-type `self.`-rooted FIELD-ACCESS chains from the monomorphized
		// struct's actual field declarations. substitute_node_types renames
		// type params by name only, so a body access typed `Buffer<T>` becomes
		// `Buffer<Box_Pt>` — but the mono struct's field was MATERIALIZED to a
		// different mono at the same substitution (the Buffer→HandleBuffer
		// rewrite keys on the substituted element's class-ness), leaving the
		// body's node type naming a struct that is never emitted. The aarch64
		// method dispatch keys the callee name on this node type (a `bl
		// Buffer_Box_Pt_grow` — a link error); the C backend re-resolves from
		// the field declaration at build time and masked the divergence.
		retype_self_field_chains(retype_roots, mono_struct, status.structs);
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
		// Retype body ValueNodes that reference a (non-self) param to that
		// param's now-substituted type (e.g. `value: T` -> Pt). Must run AFTER
		// the param-type substitution above. The mono body is not re-checked,
		// so without this the builder sees an empty type on struct param uses
		// and lowers them as scalars (wrong arg passing / storing). Sufficient
		// for List<T>, whose only struct-typed value is the element param.
		retype_param_references(retype_roots, cloned.params);
		stamp_func_param_calls(retype_roots, cloned.params);
		infer_mono_local_types(retype_roots);
		retype_local_references(retype_roots);
		// Unsafe-body index nodes: the generic body was checked AFTER this
		// clone was made (user code triggers monomorphization first), so the
		// checker's stamps (element type, array-target flag) are absent.
		// Re-derive them now that every type on the clone is concrete.
		restamp_index_nodes(retype_roots, mono_name);
		resolve_mono_equality_ops(cloned.statements, status);
		// Re-resolve plain free-function calls (see resolve_free_func_calls —
		// foreign callees must emit through their `foreign_<name>` adapter).
		resolve_free_func_calls(retype_roots, status);
		// Re-derive check-phase annotations on AccessFunctionCallNodes.
		// The mono body is cloned from the unchecked generic body and never
		// re-checked (cloned.checked = true below), so annotations the
		// checker normally sets — owned_return, mangled_name,
		// nullable_param_indices, variadic_param_index, return-contract
		// bounds, nursery.spawn recognition — are absent. This pass resolves
		// each call's receiver type by tracing the access chain (using the
		// concrete types set by the substitution passes above) and derives
		// the annotations from the resolved method's signature and contracts.
		stamp_static_calls(retype_roots, generic_struct, mono_name, substitution, status);
		rederive_access_func_annotations(retype_roots, status);
		// Call results are stamped now: type the locals they initialize.
		infer_mono_local_types(retype_roots);
		cloned.checked = true;
		if (func.type_params.length > 0) {
			// A generic METHOD stays a template on the mono struct: each call
			// specializes it over its own parameters (specialize_method).
			cloned.type_params = [...func.type_params];
			cloned.is_generic = true;
			cloned.method_template = { func, substitution };
		}
		cloned_methods.push(cloned);
		mono_struct.functions.push(cloned);
	}

	// Second re-derivation sweep over the cloned method bodies. The loop
	// above builds the mono struct's method list incrementally, so a call to
	// a sibling method declared LATER in the generic (e.g. Map.get →
	// self.find_slot, which Map.nm declares after get/set/has) found no
	// target during the in-loop pass. With every method now cloned onto the
	// mono struct, re-run the pass so those calls derive their annotations
	// from the fully-substituted signatures. Idempotent: every annotation is
	// either guarded or a pure overwrite with the same value.
	for (const cloned of cloned_methods) {
		stamp_mono_enum_case_access(cloned.statements, status);
		rederive_access_func_annotations(cloned.statements, status);
		infer_mono_local_types([...cloned.statements, ...((cloned.allocations ?? []) as BaseNode[])]);
		// `T ! E` returns lift into the concrete Result (the clone kept the
		// template's generic or unlifted spelling — relift_mono_returns.ts).
		if (cloned.returns_result) {
			ensure_unit_result_fallthrough(cloned);
			relift_mono_result_returns(cloned.statements, cloned.return_type, status);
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
				status.structs.some((s) => s.name === arg.name && s.is_class),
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
	if (mono_copy && !mono_copy.checked) {
		check_late_method(mono_copy, mono_struct, status, mono_type_bindings);
	}

	// The mono struct was registered in status.structs/types above, before
	// the method loop (so the re-derivation pass and custom #init re-check
	// could resolve self's type).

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
 * Whether a type (recursively through its type args) references an
 * unresolved type param of the enclosing generic context — e.g. the `T` in
 * `List<T>` inside `struct Outer<T>`. Such a type can't be monomorphized
 * yet; the enclosing generic's own monomorphization substitutes it later.
 */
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
	const inner_generic = status.structs.findLast((s) => s.name === t.name && s.is_generic);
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
		const generic = status.structs.findLast((s) => s.name === type.name);
		if (generic?.is_generic) {
			if (generic.type_params.length !== args.length) return;
			// Recursive: a nested arg (`Wrapper<List<T>>` inside a generic) still
			// references T through the inner instantiation — defer the whole thing.
			if (args.some((t) => type_contains_unresolved_param(t, status))) return;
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
		const array_struct = status.structs.find((s) => s.name === "Array");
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

/**
 * Re-type `self.`-rooted FIELD-ACCESS chains from the monomorphized struct's
 * field declarations.
 *
 * A monomorphized body is cloned from the unchecked generic body and never
 * re-checked; substitute_node_types renames type params by NAME only, so an
 * access node typed `Buffer<T>` in the generic body carries `Buffer<Box_Pt>`
 * after substitution — while the mono struct's own field was materialized to
 * a DIFFERENT mono at the same moment (the Buffer→HandleBuffer rewrite keys on
 * the substituted element's class-ness: `HandleBuffer_Box_Pt`). The body's
 * stale node type then names a struct that is never emitted: the aarch64
 * method dispatch derives the callee name from it (`Buffer_Box_Pt_grow` —
 * undefined at link time), and any build-side consumer reading the node type
 * (sizes, sret shape) sees the wrong struct. Re-stamping each field segment
 * from the mono struct's declarations keeps the body's types on the emitted
 * monos, for both backends. Chains rooted at other values (params, locals)
 * are left to retype_param_references / retype_local_references; access_func
 * segments keep their substituted call types.
 */
function retype_self_field_chains(
	nodes: BaseNode[],
	mono_struct: StructNode,
	structs: StructNode[],
) {
	for (const node of nodes) retype_field_chain_in_node(node, mono_struct, structs, new Set());
}

function retype_field_chain_in_node(
	node: BaseNode | undefined | null,
	mono_struct: StructNode,
	structs: StructNode[],
	seen: Set<BaseNode>,
) {
	if (!node || seen.has(node)) return;
	seen.add(node);
	const any_node = node as any;

	if (any_node.statements && Array.isArray(any_node.statements)) {
		for (const child of any_node.statements) {
			if (child && typeof child === "object" && "node_type" in child) {
				retype_field_chain_in_node(child, mono_struct, structs, seen);
			}
		}
	}
	if (any_node.params && Array.isArray(any_node.params)) {
		for (const child of any_node.params) {
			if (child && typeof child === "object" && "node_type" in child) {
				retype_field_chain_in_node(child, mono_struct, structs, seen);
			}
		}
	}
	if (any_node.value?.node_type) {
		retype_field_chain_in_node(any_node.value, mono_struct, structs, seen);
	}
	if (any_node.left_value?.node_type) {
		retype_field_chain_in_node(any_node.left_value, mono_struct, structs, seen);
	}
	if (any_node.right_value?.node_type) {
		retype_field_chain_in_node(any_node.right_value, mono_struct, structs, seen);
	}
	if (any_node.target?.node_type) {
		retype_field_chain_in_node(any_node.target, mono_struct, structs, seen);
	}
	if (any_node.access?.node_type) {
		retype_field_chain_in_node(any_node.access, mono_struct, structs, seen);
	}
	if (any_node.condition?.node_type) {
		retype_field_chain_in_node(any_node.condition, mono_struct, structs, seen);
	}
	if (any_node.index?.node_type) {
		retype_field_chain_in_node(any_node.index, mono_struct, structs, seen);
	}
	if (any_node.if_branch?.node_type) {
		retype_field_chain_in_node(any_node.if_branch, mono_struct, structs, seen);
	}
	if (any_node.else_branch?.node_type) {
		retype_field_chain_in_node(any_node.else_branch, mono_struct, structs, seen);
	}
	if (any_node.item?.node_type) {
		retype_field_chain_in_node(any_node.item, mono_struct, structs, seen);
	}
	if (any_node.list?.node_type) {
		retype_field_chain_in_node(any_node.list, mono_struct, structs, seen);
	}

	// Re-stamp a field access whose base chain resolves to a concrete struct
	// (self, or an inner chain). After the children, so a nested chain
	// (`self.items.length`) reads its inner segment's re-stamped type.
	if (node.node_type === "access" && any_node.access?.node_type === "access_field") {
		const base = chain_base_type(any_node.target, mono_struct, structs);
		if (base?.name) {
			const field_type = chain_field_type(base, any_node.access.name, structs);
			const current: Type | undefined = any_node.access.type;
			if (field_type?.name && (!current?.name || current.name !== field_type.name)) {
				any_node.access.type = clone_field_type(field_type);
			}
		}
	}
}

/**
 * The type an access chain's BASE names, for the self-chain retype: `self`
 * resolves to the monomorphized struct, an inner field chain to its
 * (mono struct's) field type, a method-call segment to its substituted call
 * type. Anything else (params, locals, bare globals) is not this pass's
 * domain — undefined.
 */
function chain_base_type(
	node: BaseNode | undefined | null,
	mono_struct: StructNode,
	structs: StructNode[],
): Type | undefined {
	if (!node) return undefined;
	const any_node = node as any;
	if (node.node_type === "value") {
		if (any_node.value === "self") return new Type(mono_struct.name);
		return any_node.type?.name ? any_node.type : undefined;
	}
	if (node.node_type === "grouped") return chain_base_type(any_node.value, mono_struct, structs);
	if (node.node_type === "access") {
		const base = chain_base_type(any_node.target, mono_struct, structs);
		if (!base?.name) return undefined;
		if (any_node.access?.node_type === "access_field") {
			const field_type = chain_field_type(base, any_node.access.name, structs);
			return field_type?.name ? field_type : undefined;
		}
		if (any_node.access?.type?.name) return any_node.access.type;
		return undefined;
	}
	return undefined;
}

/** A field's type, or — for a field whose type is inferred from a literal
 *  default (`var length = 0`) on a struct not yet checked — the literal's. */
function declared_field_type(field: DeclarationNode): Type | undefined {
	if (field.type?.name) return field.type;
	const value = field.value as ValueNode | undefined;
	if (value?.node_type !== "value") return undefined;
	const literal = literal_type(value.value);
	return literal?.name ? new Type(literal.name) : undefined;
}

/**
 * The type of field `name` on a chain segment of type `t`: from the emitted
 * struct, or its mono for an instantiated generic (`List<int>` →
 * `List_int`). A mono not materialized yet (this clone is built before it)
 * reads the generic template's field, its type params substituted from
 * `t`'s type args.
 */
function chain_field_type(t: Type, name: string, structs: StructNode[]): Type | undefined {
	const mono = t.type_args?.length ? mono_type_name(t) : t.name;
	const concrete = structs.find((s) => (s.name === mono || s.name === t.name) && !s.is_generic);
	if (concrete) {
		const field = concrete.fields.find((f) => f.name === name);
		return field && declared_field_type(field);
	}
	if (!t.type_args?.length) return undefined;
	const generic = structs.find((s) => s.name === t.name && s.is_generic);
	const field = generic?.fields.find((f) => f.name === name);
	const field_type = field && declared_field_type(field);
	if (!generic || !field_type?.name) return undefined;
	const i = generic.type_params.indexOf(field_type.name);
	if (i >= 0) return t.type_args[i];
	// A field typed by the type params in a nested position stays unknown.
	const mentions_param = (x: Type): boolean =>
		generic.type_params.includes(x.name) || !!x.type_args?.some(mentions_param);
	return mentions_param(field_type) ? undefined : field_type;
}

function clone_field_type(t: Type): Type {
	const copy = new Type(t.name, t.is_static, t.is_array, t.length);
	copy.storage_kind = t.storage_kind;
	copy.is_ref = t.is_ref;
	copy.is_view = t.is_view;
	copy.is_const_ref = t.is_const_ref;
	copy.is_nullable = t.is_nullable;
	copy.is_pointer = t.is_pointer;
	if (t.type_args) copy.type_args = t.type_args.map((a) => clone_field_type(a));
	return copy;
}

/**
 * Retype ValueNodes that reference a (non-self) parameter to that param's
 * type. A monomorphised method body is not re-checked, so its ValueNodes
 * carry no type for param uses; the builder reads ValueNode.type directly to
 * decide scalar-vs-struct arg passing, so without this a struct param (e.g.
 * `value: T` in List.push) is treated as a scalar and passed/stored wrong.
 */
function retype_param_references(nodes: BaseNode[], params: ParameterNode[]) {
	const map = new Map<string, Type>();
	for (const p of params) {
		if (p.name && !p.is_self_param && p.type?.name) map.set(p.name, p.type);
	}
	if (!map.size) return;
	retype_value_nodes(nodes, (name) => {
		const t = map.get(name);
		return t ? new Type(t.name, t.is_static, t.is_array, t.length) : undefined;
	});
}

/**
 * Re-stamp calls through a func-typed parameter (`make()` for `func (out TV)
 * make`) in a monomorphised method body. The clone is taken from the generic
 * body BEFORE that body is checked whenever a use triggers the mono first
 * (every System library generic, and any user generic declared below its
 * first use), so the checker's `is_func_param` stamp and the call's return
 * type are absent: the backends then emit a plain call to a closure pointer
 * and an untyped local (`value = make();`). The param's signature is already
 * substituted here, so its return type is the call's type; a declaration
 * initialized by such a call (`const value = make()`) takes it too, before
 * retype_local_references reads the declaration types.
 */
function stamp_func_param_calls(nodes: BaseNode[], params: ParameterNode[]) {
	const sigs = new Map<string, Type | undefined>();
	for (const p of params) {
		if (!p.name || p.is_self_param) continue;
		if (p.type?.name === "func" || p.func_params || p.func_return_type) {
			sigs.set(p.name, p.func_return_type);
		}
	}
	if (!sigs.size) return;
	const ret_type = (t: Type | undefined): Type | undefined =>
		t?.name ? new Type(t.name, t.is_static, t.is_array, t.length) : undefined;
	const visit = (node: BaseNode | undefined | null) => {
		if (!node || typeof node !== "object") return;
		const any_node = node as any;
		// A nested lambda has its own scope (and its own params may shadow).
		if (node.node_type === "func") return;
		if (node.node_type === "func_call" && sigs.has(any_node.name)) {
			any_node.is_func_param = true;
			const t = ret_type(sigs.get(any_node.name));
			if (t && !any_node.type?.name) any_node.type = t;
		}
		for (const key of [
			"statements",
			"params",
			"allocations",
			"value",
			"left_value",
			"right_value",
			"target",
			"access",
			"condition",
			"if_branch",
			"else_branch",
			"item",
			"list",
			"constraint",
		]) {
			const child = any_node[key];
			if (Array.isArray(child)) {
				for (const c of child) if (c && typeof c === "object" && "node_type" in c) visit(c);
			} else if (child && typeof child === "object" && "node_type" in child) {
				visit(child);
			}
		}
		if (Array.isArray(any_node.cases)) {
			for (const c of any_node.cases) {
				if (c.branch) visit(c.branch);
				if (c.match_value) visit(c.match_value);
				if (c.condition) visit(c.condition);
			}
		}
		if (
			node.node_type === "declare" &&
			!any_node.type?.name &&
			any_node.value?.node_type === "func_call" &&
			any_node.value.is_func_param &&
			any_node.value.type?.name
		) {
			any_node.type = ret_type(any_node.value.type);
		}
	};
	for (const node of nodes) visit(node);
}

/**
 * Retype ValueNodes that reference a LOCAL DECLARATION to that declaration's
 * (already-substituted) type. Mirrors retype_param_references: a
 * monomorphised method body is not re-checked, so a bare local reference
 * (e.g. `v` in `dst.push(v)` or `return dst` inside List<T>.copy) carries no
 * type; both backends read ValueNode.type to decide struct-vs-scalar argument
 * passing and return-ownership transfer, so an untyped local reference
 * mis-lowers (a struct arg passed by value instead of by address, a returned
 * mv struct destroyed after its sret copy). Only names declared as locals
 * in the body are retyped — globals and field names are untouched.
 */
function retype_local_references(nodes: BaseNode[]) {
	const map = new Map<string, Type>();
	for (const node of nodes) collect_local_decl_types(node, map);
	if (!map.size) return;
	retype_value_nodes(nodes, (name) => {
		const t = map.get(name);
		return t ? local_reference_type(t) : undefined;
	});
}

/** The type a reference to a local declared `t` is stamped with. */
function local_reference_type(t: Type): Type {
	const copy = new Type(t.name, t.is_static, t.is_array, t.length);
	if (t.type_args) copy.type_args = t.type_args.map((a) => new Type(a.name));
	return copy;
}

/**
 * Fill the type of every INFERRED local in a monomorphised method body
 * (`const h = (key.hash() as uint32) | 2147483648`, `var top = hi`). The
 * clone is never re-checked, and is usually taken from the generic body
 * before that body is checked at all (user code triggers the mono first) —
 * and even a checked body leaves the locals of a `T_*`-guarded arm untyped,
 * since the checker skips those arms (fold_substituted_constant_ifs keeps
 * the live one). Without a type, the C backend emits the declaration as a
 * bare assignment (`top = hi;`). Walks the body in source order, block-
 * scoped, so a local's type is known by the time a later initializer reads
 * it; types come from the stamps the retype passes left (self field chains,
 * params, call results), casts, literals and arithmetic over those.
 *
 * Only what was missing is filled: a declaration whose initializer already
 * carries its own type stamp (`var t = self.used.load_u32(i)`) stays
 * untyped — the backends take that stamp at build time, as they always
 * have — so a body that already built keeps its codegen (typing Map's
 * `var t = self.used.load_u32(i)` as `uint32` spilled and re-extended the
 * probe tag in the hot loop). Only references to the locals it types are
 * stamped. Idempotent, so it re-runs after the call re-derivation stamps
 * call results.
 */
function infer_mono_local_types(nodes: BaseNode[]) {
	let scope = new Map<string, Type>();
	// The locals this run typed: their references take the type too. A
	// declaration typed `uint32` is stored as a word, and an untyped read of
	// it loads the whole 8-byte slot (garbage upper half).
	let fresh = new Map<string, Type>();
	const visit = (node: BaseNode | undefined | null): void => {
		if (!node || typeof node !== "object") return;
		const any_node = node as any;
		// A nested lambda has its own scope (its params may shadow).
		if (node.node_type === "func") return;
		if (node.node_type === "value") {
			const t = fresh.get(any_node.value);
			if (t) any_node.type = local_reference_type(t);
			return;
		}
		if (Array.isArray(any_node.allocations)) {
			for (const c of any_node.allocations) visit(c);
		}
		const block = Array.isArray(any_node.statements);
		const saved = block ? scope : undefined;
		const saved_fresh = block ? fresh : undefined;
		if (block) {
			scope = new Map(scope);
			fresh = new Map(fresh);
		}
		// A loop's item (and index) binding shadows any same-named local.
		if (node.node_type === "for") {
			visit(any_node.list);
			for (const binding of [any_node.item, any_node.index]) {
				if (binding?.node_type !== "value") continue;
				scope.delete(binding.value);
				fresh.delete(binding.value);
			}
		}
		for (const key of [
			"value",
			"left_value",
			"right_value",
			"target",
			"access",
			"params",
			"condition",
			"update",
			"statements",
			"if_branch",
			"else_branch",
			"constraint",
		]) {
			const child = any_node[key];
			if (Array.isArray(child)) {
				for (const c of child) if (c && typeof c === "object" && "node_type" in c) visit(c);
			} else if (child && typeof child === "object" && "node_type" in child) {
				visit(child);
			}
		}
		if (Array.isArray(any_node.cases)) {
			for (const c of any_node.cases) {
				if (c.match_value) visit(c.match_value);
				if (c.condition) visit(c.condition);
				if (c.branch) visit(c.branch);
			}
		}
		if (saved) scope = saved;
		if (saved_fresh) fresh = saved_fresh;
		if (node.node_type === "declare" && any_node.name) {
			const decl = node as DeclarationNode;
			let t: Type | undefined = decl.type?.name ? decl.type : undefined;
			fresh.delete(decl.name);
			if (!t && decl.value && !decl.func_params && !decl.type?.is_view) {
				const inferred = infer_mono_expr_type(decl.value, scope);
				if (inferred?.name && inferred.name !== "null") {
					t = inferred;
					if (!stamped_value_type(decl.value)) {
						decl.type = clone_node_type(inferred);
						fresh.set(decl.name, decl.type);
					}
				}
			}
			if (t) scope.set(decl.name, t);
			else scope.delete(decl.name);
		}
	};
	for (const node of nodes) visit(node);
}

/** Whether an initializer carries its own type stamp — the one the
 *  backends' declaration fallback (build_c type_from_value_node) reads. */
function stamped_value_type(node: BaseNode): boolean {
	const any_node = node as any;
	switch (node.node_type) {
		case "access":
			return stamped_value_type((node as AccessNode).access);
		case "grouped":
			return stamped_value_type((node as GroupedNode).value);
		case "cast":
			return !!any_node.target_type?.name;
	}
	return !!any_node.type?.name;
}

/** The type an initializer evaluates to in a mono clone, from the stamps on
 *  its nodes and the inferred locals in `scope` (infer_mono_local_types). */
function infer_mono_expr_type(node: BaseNode, scope: Map<string, Type>): Type | undefined {
	const any_node = node as any;
	switch (node.node_type) {
		case "value": {
			if (any_node.type?.name) return any_node.type;
			const local = scope.get(any_node.value);
			if (local) return local;
			const literal = literal_type(any_node.value);
			return literal?.name ? new Type(literal.name) : undefined;
		}
		case "grouped":
			return infer_mono_expr_type((node as GroupedNode).value, scope);
		case "access":
			return infer_mono_expr_type((node as AccessNode).access, scope);
		case "cast":
			return any_node.target_type?.name ? any_node.target_type : undefined;
		case "op": {
			const op = node as OperationNode;
			if (op.type?.name) return op.type;
			switch (op.op) {
				case "==":
				case "!=":
				case "<":
				case "<=":
				case ">":
				case ">=":
				case "&&":
				case "||":
				case "!":
					return new Type("bool");
				case "u-":
					return infer_mono_expr_type(op.left_value, scope);
				case "<<":
				case ">>":
					return infer_mono_expr_type(op.left_value, scope);
				case "+":
				case "-":
				case "*":
				case "/":
				case "%":
				case "&":
				case "|":
				case "^": {
					// A literal operand takes the other side's type (`h | 2147483648`).
					const is_literal = (n: BaseNode) =>
						n.node_type === "value" && !!literal_type((n as ValueNode).value);
					if (!is_literal(op.left_value)) return infer_mono_expr_type(op.left_value, scope);
					return infer_mono_expr_type(op.right_value, scope);
				}
			}
			return undefined;
		}
		case "func_call":
		case "access_field":
		case "access_func":
		case "index":
		case "array":
		case "range":
			return any_node.type?.name ? any_node.type : undefined;
	}
	return undefined;
}

function collect_local_decl_types(node: BaseNode | undefined | null, map: Map<string, Type>) {
	if (!node) return;
	const any_node = node as any;
	if (node.node_type === "declare" && any_node.name && any_node.type?.name) {
		map.set(any_node.name, any_node.type);
	}
	if (any_node.statements && Array.isArray(any_node.statements)) {
		for (const child of any_node.statements) {
			if (child && typeof child === "object" && "node_type" in child) {
				collect_local_decl_types(child, map);
			}
		}
	}
	if (any_node.value?.node_type) collect_local_decl_types(any_node.value, map);
	if (any_node.left_value?.node_type) collect_local_decl_types(any_node.left_value, map);
	if (any_node.right_value?.node_type) collect_local_decl_types(any_node.right_value, map);
	if (any_node.target?.node_type) collect_local_decl_types(any_node.target, map);
	if (any_node.access?.node_type) collect_local_decl_types(any_node.access, map);
	if (any_node.condition?.node_type) collect_local_decl_types(any_node.condition, map);
	if (any_node.if_branch?.node_type) collect_local_decl_types(any_node.if_branch, map);
	if (any_node.else_branch?.node_type) collect_local_decl_types(any_node.else_branch, map);
	if (any_node.constraint?.node_type) collect_local_decl_types(any_node.constraint, map);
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
 * Resolve `==`/`!=` operators on a monomorphised method body that were left
 * as builtin comparisons during the generic-body check (the operands were
 * type-parameter-typed, so the checker couldn't tell whether the concrete
 * type defines a custom `eq`/`ne`). After monomorphisation + retype_param_
 * references, the concrete operand types are known — so a `string == string`
 * inside `Map<string, _>` now dispatches to `string_eq` (strcmp) rather than
 * a pointer comparison. Primitive types (int, etc.) have no `eq`/`ne` and
 * correctly stay builtin.
 */
function resolve_mono_equality_ops(nodes: BaseNode[], status: CheckStatus) {
	for (const node of nodes) resolve_eq_ops_in_node(node, status);
}

function resolve_eq_ops_in_node(node: BaseNode | undefined | null, status: CheckStatus) {
	if (!node) return;
	const any_node = node as any;

	if (node.node_type === "op") {
		const op = node as OperationNode;
		if ((op.op === "==" || op.op === "!=") && !op.operator_func) {
			const left_name = operand_type_name(op.left_value);
			const right_name = operand_type_name(op.right_value);
			const type_name = status.structs.find((s) => s.name === left_name)
				? left_name
				: status.structs.find((s) => s.name === right_name)
					? right_name
					: "";
			if (type_name) {
				const struct = status.structs.find((s) => s.name === type_name);
				const target = op.op === "==" ? "eq" : "ne";
				const dual = op.op === "==" ? "ne" : "eq";
				let func = struct?.functions.find((f) => f.name === target);
				let invert = false;
				if (!func && struct) {
					func = struct.functions.find((f) => f.name === dual);
					invert = !!func;
				}
				if (func && struct) {
					op.operator_func = {
						struct_name: struct.name,
						func_name: func.name,
						invert,
					};
				}
			}
		}
	}

	if (node.node_type === "op") {
		// Ordering on a struct-typed `T` (`self.first > self.second` in a
		// mono body, never re-checked): the struct's `#op_cmp`, compared
		// with zero — the same rewrite check_operation_node makes.
		const op = node as OperationNode;
		if (op.op === "<" || op.op === "<=" || op.op === ">" || op.op === ">=") {
			const struct = status.structs.find(
				(s) => s.name === operand_type_name(op.left_value) && !s.is_simple_type,
			);
			const cmp = struct?.functions.find((f) => f.name === "cmp");
			if (cmp && cmp.return_type.name === "int") {
				const call = new AccessFunctionCallNode(op.start, "cmp", new Type("int"), [op.right_value]);
				const access = new AccessNode(op.left_value.start, op.left_value, call);
				(access as unknown as { type?: Type }).type = new Type("int");
				op.left_value = access;
				const zero = new ValueNode(op.start, "0");
				zero.type = new Type("int");
				op.right_value = zero;
			}
		}
	}

	if (any_node.statements && Array.isArray(any_node.statements)) {
		for (const child of any_node.statements) {
			if (child && typeof child === "object" && "node_type" in child) {
				resolve_eq_ops_in_node(child, status);
			}
		}
	}
	if (any_node.params && Array.isArray(any_node.params)) {
		for (const child of any_node.params) {
			if (child && typeof child === "object" && "node_type" in child) {
				resolve_eq_ops_in_node(child, status);
			}
		}
	}
	if (any_node.cases && Array.isArray(any_node.cases)) {
		for (const c of any_node.cases) {
			if (c.branch?.statements) resolve_eq_ops_in_node(c.branch, status);
			if (c.match_value) resolve_eq_ops_in_node(c.match_value, status);
			if (c.condition) resolve_eq_ops_in_node(c.condition, status);
		}
	}
	if (any_node.value?.node_type) resolve_eq_ops_in_node(any_node.value, status);
	if (any_node.left_value?.node_type) resolve_eq_ops_in_node(any_node.left_value, status);
	if (any_node.right_value?.node_type) resolve_eq_ops_in_node(any_node.right_value, status);
	if (any_node.target?.node_type) resolve_eq_ops_in_node(any_node.target, status);
	if (any_node.access?.node_type) resolve_eq_ops_in_node(any_node.access, status);
	if (any_node.condition?.node_type) resolve_eq_ops_in_node(any_node.condition, status);
	if (any_node.if_branch?.node_type) resolve_eq_ops_in_node(any_node.if_branch, status);
	if (any_node.else_branch?.node_type) resolve_eq_ops_in_node(any_node.else_branch, status);
	if (any_node.item?.node_type) resolve_eq_ops_in_node(any_node.item, status);
	if (any_node.list?.node_type) resolve_eq_ops_in_node(any_node.list, status);
	if (any_node.constraint?.node_type) resolve_eq_ops_in_node(any_node.constraint, status);
}

/** Best-effort type-name extraction from an operand value node. */
function operand_type_name(node: BaseNode | undefined | null): string {
	if (!node) return "";
	const any_node = node as any;
	if (node.node_type === "value") return any_node.type?.name || "";
	if (node.node_type === "access") return operand_type_name(any_node.access);
	if (node.node_type === "access_func") return any_node.type?.name || "";
	if (node.node_type === "access_field") return any_node.type?.name || "";
	if (node.node_type === "grouped") return operand_type_name(any_node.value);
	if (node.node_type === "cast") return any_node.target_type?.name || "";
	return any_node.type?.name || "";
}

/**
 * Resolve the concrete type name of an AST node that appears as the receiver
 * (target) of an access chain in a monomorphised method body. Traces through
 * ValueNodes (type set by retype_self_references / retype_param_references),
 * AccessNodes (field/function), and grouped nodes — using the mono struct
 * table to resolve field types that weren't set on the node itself (the body
 * is not re-checked, so AccessFieldNode.type is typically empty).
 */
function resolve_receiver_type_name(
	node: BaseNode | undefined | null,
	status: CheckStatus,
): string {
	if (!node) return "";
	const any_node = node as any;
	if (node.node_type === "value") return any_node.type?.name || "";
	if (node.node_type === "grouped") return resolve_receiver_type_name(any_node.value, status);
	if (node.node_type === "cast") return any_node.target_type?.name || "";
	if (node.node_type === "access_func") return any_node.type?.name || "";
	if (node.node_type === "access") {
		const target_type = resolve_receiver_type_name(any_node.target, status);
		if (!target_type) return any_node.access?.type?.name || "";
		if (any_node.access?.node_type === "access_field") {
			// Field type isn't on the node (unchecked body); look it up on
			// the resolved struct. Handles mono names (Buffer_string, etc.)
			// and generic-arg rewriting (Buffer<T> → Buffer_string).
			const field_name = any_node.access.name as string;
			const struct = status.structs.find((s) => s.name === target_type);
			const field = struct?.fields.find((f) => f.name === field_name);
			return field?.type?.name || any_node.access.type?.name || "";
		}
		return any_node.access?.type?.name || "";
	}
	return any_node.type?.name || "";
}

/**
 * Walk a monomorphised method body and re-derive check-phase annotations on
 * AccessFunctionCallNodes. The body is cloned from the (unchecked) generic
 * body, type-substituted, but never re-checked — so annotations that
 * check_access_node would normally set are absent. This pass resolves each
 * call's receiver type (by tracing the access chain through the concrete
 * types set by the substitution passes) and derives the annotations from the
 * resolved method's signature.
 *
 * Sets: owned_return, mangled_name, nullable_param_indices,
 * variadic_param_index, variadic_param_name, the call's result type (when
 * the generic-body check left it unset), return-contract annotations
 * (return_bounds / inferred_array_length, evaluated from the resolved
 * method's `out` contract with `self` and the params substituted by the
 * call-site expressions), and nursery.spawn recognition (is_nursery_spawn
 * / owned_return / function_return_type / Task<T> typing + Task<T>
 * monomorphization, mirroring check_nursery_spawn). Deliberately still
 * unset: skip_bounds_check (no constraint checking runs on mono bodies)
 * and is_statement (a build-phase decision).
 */
function rederive_access_func_annotations(nodes: BaseNode[], status: CheckStatus) {
	for (const node of nodes) rederive_annotations_in_node(node, status);
}

/**
 * Re-resolve PLAIN free-function calls (`calloc(...)`, `memset(...)`) in a
 * monomorphized clone. The generic body is checked AFTER the mono clone is
 * made (user code triggers monomorphization before the library struct's own
 * statement is reached), so the cloner copies an unresolved call — and the
 * build then emits the bare name instead of the callee's emission label
 * (fatal for `foreign` callees, whose adapter lives under `foreign_<name>`).
 * Method calls don't need this (rederive_access_func_annotations re-derives
 * them from the receiver type); only bare calls do.
 */
function resolve_free_func_calls(nodes: BaseNode[], status: CheckStatus) {
	for (const node of nodes) resolve_free_calls_in_node(node, status);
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
					const bound = substitution.get(value_node.value);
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
				if (rewrote) {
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

function resolve_free_calls_in_node(node: BaseNode | undefined | null, status: CheckStatus) {
	if (!node) return;
	const any_node = node as any;
	if (node.node_type === "func_call" && !any_node.resolved_function) {
		const name = (node as import("../nodes/FunctionCallNode.ts").default).name;
		// A monomorphised clone of a `#spawn` construction needs its
		// annotations re-derived (the clone is never re-checked) — keyed on
		// the declared `#spawn` member, never the name (ASYNC.md;
		// the Awaitable-conformance sugar is retired in phase 4).
		const spawn_struct = resolve_declared_struct(name, status) as
			| import("../nodes/StructNode.ts").default
			| undefined;
		if (spawn_struct?.functions.some((f) => f.name === "#spawn")) {
			rederive_magic_ctor_annotations(
				node as import("../nodes/FunctionCallNode.ts").default,
				status,
				name,
			);
		}
		const func = find_free_function(status, name);
		if (func) {
			set_resolved_function(node as import("../nodes/FunctionCallNode.ts").default, func);
			if (func.returns_borrow) any_node.borrow_return = true;
		}
	}
	if (any_node.statements && Array.isArray(any_node.statements)) {
		for (const child of any_node.statements) {
			if (child && typeof child === "object" && "node_type" in child) {
				resolve_free_calls_in_node(child, status);
			}
		}
	}
	if (any_node.params && Array.isArray(any_node.params)) {
		for (const child of any_node.params) {
			if (child && typeof child === "object" && "node_type" in child) {
				resolve_free_calls_in_node(child, status);
			}
		}
	}
	if (any_node.value?.node_type) resolve_free_calls_in_node(any_node.value, status);
	if (any_node.left_value?.node_type) resolve_free_calls_in_node(any_node.left_value, status);
	if (any_node.right_value?.node_type) resolve_free_calls_in_node(any_node.right_value, status);
	if (any_node.target?.node_type) resolve_free_calls_in_node(any_node.target, status);
	if (any_node.index?.node_type) resolve_free_calls_in_node(any_node.index, status);
	if (any_node.access?.node_type) resolve_free_calls_in_node(any_node.access, status);
	if (any_node.condition?.node_type) resolve_free_calls_in_node(any_node.condition, status);
	if (any_node.if_branch?.statements) {
		for (const child of any_node.if_branch.statements) resolve_free_calls_in_node(child, status);
	}
	if (any_node.else_branch?.statements) {
		for (const child of any_node.else_branch.statements) resolve_free_calls_in_node(child, status);
	}
	if (any_node.cases && Array.isArray(any_node.cases)) {
		for (const c of any_node.cases) {
			if (c?.branch?.statements) {
				for (const child of c.branch.statements) resolve_free_calls_in_node(child, status);
			}
			if (c?.match_value?.node_type) resolve_free_calls_in_node(c.match_value, status);
			if (c?.condition?.node_type) resolve_free_calls_in_node(c.condition, status);
		}
	}
}

function rederive_annotations_in_node(node: BaseNode | undefined | null, status: CheckStatus) {
	if (!node) return;
	const any_node = node as any;

	// An AccessFunctionCallNode is always the inner `access` of an
	// AccessNode: `target.access_func`. Derive annotations from the
	// resolved method on the target's type.
	if (node.node_type === "access" && any_node.access?.node_type === "access_func") {
		derive_annotations_for_access_func(any_node, any_node.access, status);
	}

	// Recurse into children (mirrors retype_value_in_node / resolve_eq_ops_in_node).
	if (any_node.statements && Array.isArray(any_node.statements)) {
		for (const child of any_node.statements) {
			if (child && typeof child === "object" && "node_type" in child) {
				rederive_annotations_in_node(child, status);
			}
		}
	}
	if (any_node.params && Array.isArray(any_node.params)) {
		for (const child of any_node.params) {
			if (child && typeof child === "object" && "node_type" in child) {
				rederive_annotations_in_node(child, status);
			}
		}
	}
	if (any_node.cases && Array.isArray(any_node.cases)) {
		for (const c of any_node.cases) {
			if (c.branch?.statements) {
				for (const s of c.branch.statements) rederive_annotations_in_node(s, status);
			}
			if (c.match_value) rederive_annotations_in_node(c.match_value, status);
			if (c.condition) rederive_annotations_in_node(c.condition, status);
		}
	}
	if (any_node.value?.node_type) rederive_annotations_in_node(any_node.value, status);
	if (any_node.left_value?.node_type) rederive_annotations_in_node(any_node.left_value, status);
	if (any_node.right_value?.node_type) rederive_annotations_in_node(any_node.right_value, status);
	if (any_node.target?.node_type) rederive_annotations_in_node(any_node.target, status);
	if (any_node.access?.node_type) rederive_annotations_in_node(any_node.access, status);
	if (any_node.condition?.node_type) rederive_annotations_in_node(any_node.condition, status);
	if (any_node.if_branch?.node_type) rederive_annotations_in_node(any_node.if_branch, status);
	if (any_node.else_branch?.node_type) rederive_annotations_in_node(any_node.else_branch, status);
	if (any_node.item?.node_type) rederive_annotations_in_node(any_node.item, status);
	if (any_node.list?.node_type) rederive_annotations_in_node(any_node.list, status);
	if (any_node.constraint?.node_type) rederive_annotations_in_node(any_node.constraint, status);
}

function derive_annotations_for_access_func(
	access_node: any,
	fc: AccessFunctionCallNode,
	status: CheckStatus,
) {
	const receiver_type = resolve_receiver_type_name(access_node.target, status);
	if (!receiver_type) return;
	// `name.start(Thread(fn(args)))` is compiler-special-cased
	// (check_access_node), not a regular method on Nursery — recognize it
	// before method resolution, which would otherwise find no `start`
	// function and bail.
	if (receiver_type === "Nursery" && fc.name === "start") {
		rederive_nursery_spawn_annotations(fc, status);
		return;
	}
	// Thread.start / Thread.detach / Coroutine.start are ordinary library
	// methods (ASYNC.md), so monomorphised bodies only ever contain the
	// ordinary method call.
	const struct = status.structs.find((s) => s.name === receiver_type);
	if (!struct) return;
	// An overload already picked (stamp_static_calls names it by its
	// mangled label) is the one to derive from; otherwise pick by the call's
	// arguments, not the first by name.
	const func =
		(fc.mangled_name &&
			struct.functions.find(
				(f) => f.name === fc.name && mangled_label(f, struct.name) === fc.mangled_name,
			)) ||
		pick_overload(struct, fc as unknown as Record<string, any>, undefined, status);
	if (!func) return;

	// Derive the call's RESULT type when the generic-body check left it unset
	// (a type-parameter return like `out T` may never have been recorded).
	// The mono method's return type is already substituted, so this recovers
	// e.g. `Person` for `self.at(i)` inside List_Person.copy — the build's
	// declaration/call paths read it to decide sret setup for struct results.
	if (!fc.type?.name && func.return_type?.name) {
		const rt = new Type(func.return_type.name, func.return_type.is_static);
		rt.is_array = func.return_type.is_array;
		// Preserve the POINTER flag: the element-borrow primitives return
		// `out ptr T` — for a float pointee the rebuilt type's NAME is
		// "float", and dropping the flag sent every float-return marshal
		// (`fmov x0, d0`) after the call, bit-casting the returned slot
		// address through d0 (the typed-JSON encode crash).
		rt.is_pointer = func.return_type.is_pointer;
		fc.type = rt;
	}

	if (func.returns_move) {
		fc.owned_return = true;
	}
	if (func.returns_borrow) {
		fc.borrow_return = true;
	}
	if (is_overloaded(struct, fc.name)) {
		fc.mangled_name = mangled_label(func, struct.name);
	}

	// variadic_param_index / variadic_param_name
	const variadic_param_idx = func.params.findIndex((p) => p.is_variadic);
	if (variadic_param_idx >= 0) {
		fc.variadic_param_name = func.params[variadic_param_idx].name;
		// The self param offset: variadic_param_index in the call's args is
		// the variadic param's position minus the self offset (if any).
		const self_offset = func.params.findIndex((p) => p.is_self_param);
		fc.variadic_param_index = variadic_param_idx - (self_offset >= 0 ? self_offset + 1 : 0);
	}

	// nullable_param_indices: which call args correspond to nullable struct
	// value params (T? where T is a non-class struct) or nullable scalar
	// params (bool?/int?/…).
	const self_offset = func.params.findIndex((p) => p.is_self_param);
	const nullable_indices: number[] = [];
	for (let i = 0; i < func.params.length; i++) {
		const p = func.params[i];
		if (p.is_self_param) continue;
		if (!p.type?.is_nullable) continue;
		if (
			status.structs.find((s) => s.name === p.type.name && !s.is_class) ||
			is_nullable_scalar_type(p.type, status)
		) {
			// Map callee param index to call arg index (skip self).
			nullable_indices.push(i - (self_offset >= 0 ? self_offset + 1 : 0));
		}
	}
	if (nullable_indices.length > 0) {
		fc.nullable_param_indices = nullable_indices;
	}

	// Return-contract evaluation: substitute `out`, `self`, and the callee's
	// param names with the call-site expressions and collect the resulting
	// bounds onto the node — mirroring check_function_call's return_bounds /
	// inferred_array_length derivation, which is unreachable for a
	// never-re-checked mono body. An enclosing body (e.g. a custom #init
	// clone, the one mono body that IS re-checked) can then verify parameter
	// constraints against this call's result, and a literal `out.length == N`
	// clause feeds the result type's `.length` stamping below.
	if (func.return_constraint && !fc.return_bounds) {
		const param_to_arg = new Map<string, BaseNode>();
		// Map `self` onto the receiver expression so contracts referencing
		// self.X (e.g. `out < self.count`) resolve against the receiver path
		// (check_function_call maps it to path_to_node(self_path) — the same
		// expression reconstructed; passing the actual node is equivalent
		// and avoids re-deriving the path string).
		param_to_arg.set("self", access_node.target);
		for (let i = 0; i < fc.params.length; i++) {
			const fp = func.params[i + (self_offset >= 0 ? self_offset + 1 : 0)];
			if (fp?.name) {
				param_to_arg.set(fp.name, fc.params[i]);
			}
		}
		const substituted = substitute_constraint(func.return_constraint, "_return", param_to_arg);
		fc.return_bounds = collect_return_bounds(substituted, status);
		const ret_len = collect_return_length(substituted, (n) => literal_length_of(n, status));
		if (ret_len !== undefined && fc.inferred_array_length === undefined) {
			fc.inferred_array_length = ret_len;
			// Mirror check_access_node's post-check stamping: carry the
			// literal length onto the result type so the build's inline
			// literal-length paths fire. Clone first — fc.type may alias the
			// mono method's shared return_type.
			if (fc.type?.is_array) {
				const t = fc.type;
				const clone = new Type(t.name, t.is_static, t.is_array, t.length);
				clone.is_ref = t.is_ref;
				clone.type_args = t.type_args;
				clone.length = new ValueNode(-1, ret_len, new Type("int"));
				fc.type = clone;
			}
		}
	}
}

/**
 * Re-derive the annotations for a `name.spawn(fn(args))` call inside a
 * monomorphised body — mirroring check_nursery_spawn (check_access_node),
 * which is unreachable here because the mono body is never re-checked. The
 * build gates its spawn-trampoline emission on is_nursery_spawn (without it
 * the call falls through to method resolution, which finds no `spawn`) and
 * the declaration-ownership analysis on owned_return (the Task a spawn
 * yields is a fresh heap allocation). Also types the call as Task<T>,
 * records function_return_type for the trampoline's result capture, and
 * triggers Task<T> monomorphization so the struct body is emitted.
 */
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
	if (!check_function_call_node(call, status)) {
		add_error(status, `Spawned call '${call.name}' did not resolve`, node.start);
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
	const return_type = call.type;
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
 *  docs/ASYNC.md, "Extension: a class with its own `#spawn`"), and
 *  statics on the bare
 *  generic only link once a mono instantiation exists (the same
 *  materialization a `.start()` launch performs). */
function stamp_spawn_type_args(
	node: FunctionCallNode,
	status: CheckStatus,
	name: string,
	result_type_arg: Type,
) {
	const spawn_struct = status.structs.find((s) => s.name === name);
	if (!spawn_struct || spawn_struct.type_params.length > 0) {
		if (spawn_struct) {
			monomorphize(spawn_struct, [result_type_arg], status);
		}
		node.type.type_args = [result_type_arg];
	}
	const task_struct = status.structs.find((s) => s.name === "Task");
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
			if (status.moved_variables?.has(value.value)) {
				add_error(status, `Variable '${value.value}' used after mv`, first.start);
				return false;
			}
			// The construction MOVES the closure out of the local: the task's
			// adapter owns (and disposes) it, so the local's scope-exit
			// free-if-owned arm must skip it.
			if (!status.moved_variables) status.moved_variables = new Set<string>();
			status.moved_variables.add(value.value);
			value.is_moved = true;
			return_type = decl.func_return_type;
		} else {
			// A named function (or a capture-free declaration lambda —
			// check_declaration_node leaves those resolving as the direct
			// function). Its static descriptor is borrowed, never owned:
			// there is nothing to mv.
			const fn = status.functions.findLast((f) => f.name === value.value);
			if (!fn) {
				add_error(
					status,
					`${name}(fn) expects an unevaluated call or a zero-argument function value, got '${value.value}'`,
					first.start,
				);
				return false;
			}
			if (fn.params.filter((p) => !p.is_self_param).length > 0) {
				zero_arg_error();
				return false;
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
 * Re-derive the check annotations for a spawn-sugar construction
 * (`Thread(fn(args))` / `Coroutine(fn(args))` / a user Awaitable class's
 * `MyThing(fn(args))`) inside a monomorphised body. The mono body
 * is cloned from the unchecked generic body and never re-checked, so the
 * clone's constructor lacks the ctor flag / the wrapped return type.
 * Mirrors check_magic_ctor without re-running call resolution
 * (resolve_free_calls_in_node has stamped the wrapped call).
 */
function rederive_magic_ctor_annotations(fc: FunctionCallNode, status: CheckStatus, name: string) {
	const is_flagged =
		name === "Thread"
			? fc.is_thread_ctor
			: name === "Coroutine"
				? fc.is_fiber_ctor
				: fc.is_awaitable_ctor;
	if (is_flagged) return;
	if (fc.params.length !== 1) return;
	const first = fc.params[0];
	// Phase 3c: the function-value form. The clone carries the checked
	// lambda (name, is_closure, captures survive the copy) or the moved
	// func-typed local; only the ctor stamps and the mono class need
	// re-derivation.
	if (first.node_type !== "func_call") {
		let return_type: Type | undefined;
		if (first.node_type === "func") {
			return_type = (first as FunctionNode).return_type;
		} else {
			return_type = status.values.findLast((v) => v.name === (first as ValueNode).value)?.type
				?.func_return_type;
		}
		const result_type_arg = spawn_result_type_arg(return_type);
		stamp_spawn_ctor(fc, name);
		fc.is_func_value_ctor = true;
		fc.function_return_type = return_type ?? new Type("void");
		if (!fc.type?.name) fc.type = new Type(name);
		stamp_spawn_type_args(fc, status, name, result_type_arg);
		return;
	}
	const call = first as FunctionCallNode;
	let return_type = call.type;
	if (!return_type?.name) {
		const func = find_free_function(status, call.name, call.qualifier);
		if (func) {
			return_type = func.return_type;
			call.type = func.return_type;
		}
	}
	stamp_spawn_ctor(fc, name);
	fc.function_return_type = return_type;
	const result_type_arg = spawn_result_type_arg(return_type);
	// The clone must see the monomorphized class (its body is built
	// per-instantiation) and carry the type args the build reads for the
	// mono C name.
	if (!fc.type?.name) {
		fc.type = new Type(name);
	}
	stamp_spawn_type_args(fc, status, name, result_type_arg);
}

function rederive_nursery_spawn_annotations(fc: AccessFunctionCallNode, status: CheckStatus) {
	fc.is_nursery_spawn = true;
	fc.owned_return = true;
	if (fc.params.length !== 1 || fc.params[0].node_type !== "func_call") return;
	// New syntax: the parameter is the compiler-special Thread(fn(args))
	// constructor — unwrap it to the wrapped call (or, Phase 3c, a
	// zero-argument function value).
	const ctor = fc.params[0] as FunctionCallNode;
	rederive_magic_ctor_annotations(ctor, status, "Thread");
	if (!ctor.is_thread_ctor) return;
	// The spawned function's return type: reuse the inner call's type when
	// the clone already carried it (source body was checked before cloning),
	// else resolve it from the function table (free functions carry their
	// declared return type regardless of check order).
	let return_type: Type | undefined;
	if (ctor.is_func_value_ctor) {
		return_type = ctor.function_return_type;
	} else {
		const call = ctor.params[0] as FunctionCallNode;
		return_type = ctor.function_return_type ?? call.type;
		if (!return_type?.name) {
			const func = find_free_function(status, call.name, call.qualifier);
			if (func) {
				return_type = func.return_type;
				call.type = func.return_type;
			}
		}
	}
	fc.function_return_type = return_type;
	const result_type_arg = spawn_result_type_arg(return_type);
	if (!fc.type?.name) {
		const task_type = new Type("Task");
		task_type.type_args = [result_type_arg];
		fc.type = task_type;
	}
	const task_struct = status.structs.find((s) => s.name === "Task");
	if (task_struct && task_struct.type_params.length > 0) {
		monomorphize(task_struct, [result_type_arg], status);
	}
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
	// Keep an `Array<T>`'s heap storage (the constructor's `is_array` makes
	// every array a stack one, so a generic `Array<T> other` param lowered
	// to a raw `T*`).
	if (type.storage_kind === "heap_array") new_type.storage_kind = "heap_array";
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
 * re-derivation passes and both backends ever see.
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
		const s = structs.find((x) => x.name === resolved);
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
		!!structs.find((s) => s.name === t.name && s.is_class)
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
				const st = structs.find((s) => s.name === type);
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
				const st = structs.find((s) => s.name === type);
				const takes =
					!!st &&
					!st.is_class &&
					!st.is_simple_type &&
					!st.is_generic &&
					struct_needs_destroy(st, { structs, ...tables } as StructTable);
				vn.value = takes ? "true" : "false";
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
				: structs.find((s) => s.name === type && !s.is_simple_type);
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
			value = value.replace(
				new RegExp(`\\b${param}_TAKES_OWNERSHIP\\b`, "g"),
				owning_struct ? "1" : "0",
			);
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
			value = value.replace(new RegExp(`\\b${param}_HAS_COPY\\b`, "g"), copy_struct ? "1" : "0");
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
			value = value.replace(
				new RegExp(`\\b${param}_copy\\b`, "g"),
				copy_struct ? `${type}_copy` : pure_asm ? "_memcpy" : "memcpy",
			);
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
		const target = structs.find((s) => s.name === call.name);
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
						`'${type_name}' is not generic — it takes no type arguments`,
						(arg_node as ValueNode).start,
					);
					return null;
				}
				if (generic.type_params.length !== written_args.length) {
					add_error(
						status,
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
		const generic_struct = status.structs.findLast((s) => s.name === param.type.name);
		if (!generic_struct?.is_generic) {
			// Bare type parameter (`func f<T> = (T value, ...)`) — the
			// inference source for reflection-driven generics (stage 2,
			// docs/COMPTIME.md R9): bind T from the argument's
			// concrete type. Only concrete bindings count — an argument
			// whose type is itself an unbound parameter leaves T unbound,
			// surfacing below as "Cannot infer" (an honest dead end, never
			// a phantom specialization).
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

		let type_args_for_struct: Type[] = [];

		const arg_type = infer_arg_type(arg, status);
		if (arg_type.type_args?.length) {
			// A nested generic arg type (`Wrapper<List<int>>` passed to a
			// param of `Wrapper<W>`) flattens to the inner mono name so the
			// name-only substitution stays concrete (`W` -> `List_int`, not
			// the bare generic `List`).
			type_args_for_struct = arg_type.type_args.map((t) => flatten_nested_generic_arg(t, status));
			const forwards_param =
				param.type.type_args?.some((t) => generic_func.type_params.includes(t.name)) ?? false;
			for (let j = 0; j < generic_struct.type_params.length; j++) {
				if (!forwards_param) break;
				if (j < type_args_for_struct.length) {
					substitution.set(generic_struct.type_params[j], type_args_for_struct[j].name);
				}
			}
			if (param.type.type_args?.length) {
				for (let j = 0; j < param.type.type_args.length; j++) {
					if (j < type_args_for_struct.length) {
						substitution.set(param.type.type_args[j].name, type_args_for_struct[j].name);
					}
				}
			}
		} else if (arg_type.name !== param.type.name) {
			const mono_struct = status.structs.findLast((s) => s.name === arg_type.name);
			if (mono_struct?.source_type_args?.length) {
				type_args_for_struct = mono_struct.source_type_args;
				const forwards_param_b =
					param.type.type_args?.some((t) => generic_func.type_params.includes(t.name)) ?? false;
				for (let j = 0; j < generic_struct.type_params.length; j++) {
					if (!forwards_param_b) break;
					if (j < mono_struct.source_type_args.length) {
						substitution.set(generic_struct.type_params[j], mono_struct.source_type_args[j].name);
					}
				}
				if (param.type.type_args?.length) {
					for (let j = 0; j < param.type.type_args.length; j++) {
						if (j < mono_struct.source_type_args.length) {
							substitution.set(param.type.type_args[j].name, mono_struct.source_type_args[j].name);
						}
					}
				}
			}
		}

		if (type_args_for_struct.length === 0) {
			type_args_for_struct = generic_struct.type_params.map(
				(tp) => new Type(substitution.get(tp) || tp),
			);
		}
		const mono_name = mono_type_name(generic_struct.name, type_args_for_struct);
		substitution.set(generic_struct.name, mono_name);
		suffix_parts.push(mono_name);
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
			`Cannot infer type arguments for generic function: ${generic_func.name}`,
			call_node.start,
		);
		return null;
	}

	// R4: the comptime type arguments were consumed above — splice them out
	// of the call so the remaining arguments align with the specialization's
	// param-erased signature (arity, per-arg checks, constraint collection,
	// and emission all see only runtime arguments).
	for (let k = type_arg_indices.length - 1; k >= 0; k--) {
		call_node.params.splice(type_arg_indices[k], 1);
	}

	for (let i = 0; i < generic_func.params.length; i++) {
		const param = generic_func.params[i];
		const generic_struct = status.structs.findLast((s) => s.name === param.type.name);
		if (!generic_struct?.is_generic) continue;
		const type_args = generic_struct.type_params.map((tp) => {
			const resolved = substitution.get(tp);
			return new Type(resolved || tp);
		});
		monomorphize(generic_struct, type_args, status);
	}

	const specialized_name = generic_func.name + "_" + suffix_parts.join("_");

	// Memoize over the SHARED tree, not status.functions: clone_status gives
	// every function body its own slice of the functions table, so a
	// specialization created for a call in one function is invisible to a
	// call in another — each body would materialize its own clone and the
	// C output would carry duplicate definitions (a call to the same
	// generic free function from two functions used to break exactly this
	// way). root.statements is where every clone is appended.
	const root_for_memo = status.stack[0] as RootNode;
	const existing = root_for_memo.statements.findLast(
		(f) => f.node_type === "func" && (f as FunctionNode).name === specialized_name,
	) as FunctionNode | undefined;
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

	check_instantiation(cloned, root_status, call_node, substitution);

	return (
		(root_for_memo.statements.findLast(
			(f) => f.node_type === "func" && (f as FunctionNode).name === specialized_name,
		) as FunctionNode | undefined) || null
	);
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
		const ctor_struct = status.structs.findLast((s) => s.name === fc.name);
		if (ctor_struct) return new Type(ctor_struct.name);
		return fc.type;
	}
	if (node.node_type === "access") {
		const access = node as import("../nodes/AccessNode.ts").default;
		const inner = access.access;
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
	}
	return new Type("");
}

/**
 * Infer the type arguments for a generic struct's custom #init when the
 * constructor is called without explicit type args (e.g.
 * `Map(["a", 1], ["b", 2])` → `<string, int>`). Only handles a custom #init
 * whose signature is a single variadic tuple param (`...[TK, TV]`); the type
 * args are read off the first variadic argument's inferred tuple element
 * types. Returns null if inference isn't possible (no args, non-tuple arg,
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

	const variadic_args = node.params.slice(variadic_idx);
	if (variadic_args.length === 0) return null;

	const elem_types = infer_tuple_element_types(variadic_args[0], status);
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
	const struct = status.structs.find((s) => s.name === call.name);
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
		const s = status.structs.findLast((s) => s.name === t.name);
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
				`'${override.name}' is a ${struct.name}(...) parameter, not a [ ... ] override`,
				override.value.start,
			);
			continue;
		}
		const field = struct.fields.find((f) => f.name === override.name);
		if (!field) {
			add_error(
				status,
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
 * Re-stamp `p[i]` index nodes in monomorphized clones whose checker stamps
 * are missing (the clone was taken before the generic body was checked).
 * - Inside `Array_<elem>` method bodies, `self[i]` targets the inline
 *   element storage → is_array_target + element type from the mono name.
 * - Any other unstamped index resolves its element type from the (now
 *   concrete) target type: a `ptr T` value's name IS the element type.
 */
function restamp_index_nodes(nodes: BaseNode[], mono_struct_name: string) {
	for (const node of nodes) restamp_index_in_node(node, mono_struct_name);
}

function restamp_index_in_node(node: BaseNode | undefined | null, mono_struct_name: string) {
	if (!node) return;
	const any_node = node as any;
	if (node.node_type === "index") {
		const idx = node as import("../nodes/IndexNode.ts").default;
		if (!idx.type) {
			const target = idx.target;
			const target_is_self = target.node_type === "value" && (target as ValueNode).value === "self";
			if (target_is_self && mono_struct_name.startsWith("Array_")) {
				idx.is_array_target = true;
				const elem_name = mono_struct_name.slice("Array_".length);
				const row = array_row_type(elem_name);
				idx.type = row ? clone_type(row) : new Type(elem_name);
			} else {
				const elem = restamp_resolve_type(target);
				if (elem?.name) idx.type = new Type(elem.name);
			}
		}
	}
	if (Array.isArray(any_node.statements)) {
		for (const child of any_node.statements) {
			if (child && typeof child === "object" && "node_type" in child) {
				restamp_index_in_node(child, mono_struct_name);
			}
		}
	}
	if (Array.isArray(any_node.params)) {
		for (const child of any_node.params) {
			if (child && typeof child === "object" && "node_type" in child) {
				restamp_index_in_node(child, mono_struct_name);
			}
		}
	}
	if (any_node.if_branch?.statements) {
		for (const child of any_node.if_branch.statements)
			restamp_index_in_node(child, mono_struct_name);
	}
	if (any_node.else_branch?.statements) {
		for (const child of any_node.else_branch.statements)
			restamp_index_in_node(child, mono_struct_name);
	}
	if (any_node.value?.node_type) restamp_index_in_node(any_node.value, mono_struct_name);
	if (any_node.left_value?.node_type) restamp_index_in_node(any_node.left_value, mono_struct_name);
	if (any_node.right_value?.node_type)
		restamp_index_in_node(any_node.right_value, mono_struct_name);
	if (any_node.target?.node_type) restamp_index_in_node(any_node.target, mono_struct_name);
	if (any_node.index?.node_type) restamp_index_in_node(any_node.index, mono_struct_name);
	if (any_node.condition?.node_type) restamp_index_in_node(any_node.condition, mono_struct_name);
}

/** Minimal type resolver for index-target expressions after substitution. */
function restamp_resolve_type(node: BaseNode): Type | undefined {
	const any_node = node as any;
	if (node.node_type === "value") return any_node.type;
	if (node.node_type === "cast") return any_node.target_type;
	if (node.node_type === "grouped") return restamp_resolve_type(any_node.value);
	return undefined;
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
			: status.structs.findLast((s) => s.name === actual.name)?.source_type_args;
		declared.type_args.forEach((t, i) =>
			unify_type_params(t, args?.[i], type_params, substitution, status),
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
				`'${generic_method.name}' takes ${type_params.length} type argument(s), got ${call_node.type_args.length}`,
				call_node.start,
			);
			return null;
		}
		for (let i = 0; i < type_params.length; i++) {
			const arg = call_node.type_args[i];
			if (type_contains_unresolved_param(arg, status)) return "defer";
			substitution.set(type_params[i], flatten_nested_generic_arg(arg, status).name);
		}
	} else {
		const params = generic_method.params.filter((p) => !p.is_self_param);
		for (let i = 0; i < params.length && i < call_node.params.length; i++) {
			unify_type_params(
				param_signature_type(params[i]),
				method_arg_type(call_node.params[i], status),
				type_params,
				substitution,
				status,
			);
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
		add_error(
			status,
			`Cannot infer ${unbound.map((u) => `'${u}'`).join(", ")} for generic method ${owner.name}.${generic_method.name} — spell the type arguments, e.g. '.${generic_method.name}<${type_params.map(() => "...").join(", ")}>(...)'`,
			call_node.start,
		);
		return null;
	}

	const specialized_name = `${generic_method.name}_${type_params.map((tp) => substitution.get(tp)).join("_")}`;
	const existing = owner.functions.find((f) => f.name === specialized_name && !f.is_generic);
	if (existing) return existing;

	// Specialize the pristine template (a mono struct's copy was retyped
	// with the method's own parameters still unbound), over the struct's
	// bindings plus the method's.
	const template = generic_method.method_template;
	const full_substitution = new Map(template?.substitution ?? []);
	for (const [k, v] of substitution) full_substitution.set(k, v);
	const cloned = clone_node(template?.func ?? generic_method) as FunctionNode;
	cloned.method_template = undefined;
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
	check_instantiation(cloned, root_status, call_node, substitution);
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
	cloned: FunctionNode,
	root_status: CheckStatus,
	call_node: FunctionCallNode,
	substitution: Map<string, string>,
): void {
	const before = root_status.errors.length;
	check_function_node(cloned, root_status);
	if (root_status.errors.length === before) return;
	const bindings = [...substitution].map(([name, type]) => `${name} = ${type}`).join(", ");
	for (let i = before; i < root_status.errors.length; i++) {
		const error = root_status.errors[i];
		(error.instantiated ??= []).push({ at: call_node.start, with: bindings });
	}
}

/**
 * Bind a struct's trait reflection defaults (Stringable/Equatable/Hashable)
 * and check the bound bodies NOW — for a struct that materializes mid-check
 * (a mono, a generic-argument wrapper), after the block-level derive
 * pre-pass ran, so no later struct check will.
 */
/**
 * Static calls inside a method body: on the struct's own name
 * (`Task.current_cancelled()` in a `Task<T>` method) or on another
 * non-generic struct (`Time.sleep_ms(ms)`). The mono body is never
 * re-checked, so stamp what the checker would: a static call on that
 * struct — this mono for the struct's own name.
 */
function stamp_static_calls(
	roots: BaseNode[],
	generic: StructNode,
	mono_name: string,
	substitution: Map<string, string>,
	status: CheckStatus,
): void {
	const structs = status.structs;
	const own = new Set([generic.name, generic.source_name].filter((n): n is string => !!n));
	const seen = new Set<object>();
	const visit = (n: unknown): void => {
		if (!n || typeof n !== "object" || seen.has(n)) return;
		seen.add(n);
		const node = n as Record<string, any>;
		if (node.node_type === "access" && node.target?.node_type === "value") {
			const target = node.target as ValueNode;
			const call = node.access as Record<string, any> | undefined;
			const name = String(target.value);
			const owner =
				call?.node_type !== "access_func"
					? undefined
					: own.has(name)
						? generic
						: structs.find((s) => s.name === name && !s.is_generic);
			const method = owner
				? pick_overload(owner, call!, owner === generic ? substitution : undefined, status)
				: undefined;
			if (owner && method && !method.params[0]?.is_self_param) {
				const owner_name = owner === generic ? mono_name : owner.name;
				target.type = new Type(owner_name);
				call!.is_static = true;
				// An overloaded static is emitted under its mangled label:
				// name the one these arguments pick (the builders otherwise
				// take the first overload).
				if (is_overloaded(owner, call!.name)) {
					call!.mangled_name = mangled_label(method, owner_name);
				}
				if (method.return_type) {
					const ret =
						owner === generic
							? substitute_type(method.return_type, substitution)
							: method.return_type;
					call!.type = ret;
					node.type = ret;
				}
			}
		}
		for (const key of Object.keys(node)) {
			if (key === "parent" || key === "scope") continue;
			visit(node[key]);
		}
	};
	for (const root of roots) visit(root);
}

/**
 * The method a call in a mono body names. Overloads are picked by
 * argument count, then by the argument types known before the body is
 * checked (literals, stamped values) against the parameter types with the
 * struct's type parameters substituted; an unknown argument type matches
 * anything. Falls back to the first overload with the right count.
 */
function pick_overload(
	owner: StructNode,
	call: Record<string, any>,
	substitution: Map<string, string> | undefined,
	status: CheckStatus,
): FunctionNode | undefined {
	const candidates = owner.functions.filter((f) => f.name === call.name);
	if (candidates.length <= 1) return candidates[0];
	const args: BaseNode[] = call.params ?? [];
	const by_count = candidates.filter((f) => {
		const params = f.params.filter((p) => !p.is_self_param);
		const required = params.filter((p) => !p.default_value).length;
		return args.length >= required && args.length <= params.length;
	});
	if (by_count.length <= 1) return by_count[0] ?? candidates[0];
	const arg_types = overload_arg_types(args, status);
	const matches = (f: FunctionNode): boolean => {
		const params = f.params.filter((p) => !p.is_self_param);
		return arg_types.every((t, i) => {
			if (!t?.name) return true;
			const p = params[i]?.type;
			if (!p) return false;
			const want = substitution ? substitute_type(p, substitution) : p;
			return want.name === t.name;
		});
	};
	return by_count.find(matches) ?? by_count[0];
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
