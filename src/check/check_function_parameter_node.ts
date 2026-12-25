import add_error from "../add_error.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import ParameterNode from "../nodes/ParameterNode.ts";
import { instantiate_generic_type } from "./check_function_call_node.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import type StackValue from "./StackValue.ts";
import { is_box_type } from "./utils/box.ts";
import check_type_and_value_match from "./utils/check_type_and_value_match.ts";
import check_type_exists from "./utils/check_type_exists.ts";
import { validate_field_set } from "./utils/field_effects.ts";
import { apply_bounds, strip_length_equalities } from "./utils/flow_bounds.ts";
import { coercion_value } from "./utils/fold_int_constant.ts";
import { stamp_null_wrapper } from "./utils/generic_arg_wrap.ts";
import materialize_type from "./utils/materialize_type.ts";
import { report_must_end_holder } from "./utils/must_end.ts";
import { mv_type_error } from "./utils/mv_rule.ts";
import { is_pass_by_value_owning_struct } from "./utils/ownership.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";

export default function check_function_parameter_node(
	param: ParameterNode,
	status: CheckStatus,
	is_library_scope = false,
) {
	report_must_end_holder(param.type, status, param.start);
	// STRUCT_PLAN_3 B2/T2: `Box<T>` is OWNING — a bare Box parameter would
	// alias the pointee across the boundary. It must be declared `mv`
	// (transfer) or `ref` (a mutable borrow of the handle itself).
	if (
		param.type.name &&
		!param.type.is_ref &&
		// (An `Array<Box<T>>` is named by its element: it's an array param.)
		!param.type.is_array &&
		is_box_type(param.type.name, status.structs) &&
		!param.is_moved &&
		// A lambda's untyped parameter (`boxes.sort_by((a, b) => …)`) takes the
		// library signature's `T`, a borrow like any `T value` parameter.
		!param.type_is_inferred &&
		!status.is_library_instance
	) {
		add_error(
			status,
			"box_parameter_needs_mv",
			`Box parameter '${param.name ?? param.type.name}' must be declared \`mv\` (boxing owns its pointee) or \`ref\``,
			param.type_start ?? param.start,
		);
	}
	if (param.is_variadic) {
		if (!param.type.name) {
			add_error(
				status,
				"variadic_parameter_requires",
				`Variadic parameter requires a type`,
				param.start,
			);
			return;
		}
		check_type_exists(param.type, status, param.type_start!);
		// Variadic tuple: `...[int, string]` materializes the tuple struct and
		// marks the type as an array of that struct (one tuple per arg group)
		const was_tuple = param.type.name === "tuple" && !!param.type.tuple_types?.length;
		param.type = materialize_type(param.type, status);
		if (was_tuple) {
			param.is_variadic_tuple = true;
		}
		param.type.is_array = true;
	} else if (param.type.name) {
		check_type_exists(param.type, status, param.type_start!);
		param.type = materialize_type(param.type, status);
		// Lockdown: `ptr T` params are System-library-only. Signatures are
		// the API boundary, so this keys on the library scope (not the
		// in_unsafe flag — the library's own convention is plain `func` with
		// an inner `unsafe { }` block, which does not raise in_unsafe here).
		if (param.type.is_pointer && !is_library_scope) {
			add_error(
				status,
				"ptr_reserved",
				`'ptr' parameters are reserved for the System library — raw pointer manipulation is not available to user code`,
				param.type_start ?? param.start,
			);
		}
		// A generic container used only as a parameter type (e.g.
		// `List<string> xs` with no `List<string>()` construction elsewhere)
		// would never be monomorphized, leaving the signature as a bare
		// incomplete `struct List`. Materialize it here so build/codegen
		// resolves `List_string`.
		instantiate_generic_type(param.type, status);
	}

	// `var`/`cp` parameters are not supported: a `var` param mutates the
	// caller's value (for classes, the shared instance) WITHOUT requiring any
	// acknowledgment at the call site, so a `const` can be silently mutated
	// through it. Mutation that the caller observes must go through `ref`,
	// which forces an explicit `ref` at the call site. For a mutable scratch
	// copy that the caller never sees, take the param read-only and declare a
	// local `var` inside the body. (`mv`, `ref`, and `self` params set
	// declaration="var" too but are distinguished by is_moved / type.is_ref /
	// is_self_param and are excluded here.)
	//
	// EXCEPTION — pass-by-value mv structs: a parameter of a concrete
	// value struct whose only ownership is its direct string fields is fully
	// owned by the callee (the call boundary materializes a private,
	// uniformly heap-owned copy), so a `var` param of that shape can never
	// reach the caller's storage — the ban's premise is gone and field
	// writes stay local by construction.
	if (
		param.declaration === "var" &&
		!param.is_moved &&
		!param.is_self_param &&
		!param.type.is_ref &&
		!is_pass_by_value_owning_struct(param.type, status)
	) {
		add_error(
			status,
			"var_parameters_not_allowed",
			`'var' parameters are not allowed — use 'ref' to mutate the caller's value (with 'ref' at the call site), or take it read-only and make a local 'var' copy`,
			param.start,
		);
	}

	// mv is for class types, trait types, and mv value structs
	// (List/Map/Buffer/… — anything whose byte-copy would double-free, so the
	// mv transfers the backing storage). A trait-typed value is a reference
	// to a heap instance (a pointer with a vtable), so `mv Trait` transfers
	// ownership exactly like `mv Class` — the callee destroys it through
	// the trait's `<Trait>_destroy` shim. Type parameters (T, U, …) are
	// allowed since the actual type isn't known until monomorphization; when
	// a generic is instantiated with a non-mv type, mv silently becomes
	// a no-op. The shared mv_rule predicate enforces the same rule at
	// fields, bindings, and stores. A monomorphized clone's re-check
	// (is_mono_body_recheck) stands down: the substituted `mv T` param is
	// the template's already-validated declaration replayed against a
	// concrete type, where the no-op degradation governs.
	if (param.is_moved && !status.is_mono_body_recheck) {
		const mv_error = mv_type_error(param.type, status);
		if (mv_error) {
			add_error(status, "mv_not_allowed_for_type", mv_error, param.start);
		}
	}

	if (param.is_variadic && param.default_value) {
		add_error(
			status,
			"variadic_parameter_cannot_default",
			`Variadic parameter cannot have a default value`,
			param.start,
		);
		return;
	}

	stamp_null_wrapper(param, status);

	if (param.default_value) {
		if (!check_node(param.default_value, status)) {
			return;
		}

		check_type_and_value_match(
			param.type,
			type_from_value_node(param.default_value, status),
			coercion_value(param.default_value, status, param.type),
			status,
			param.default_value_start!,
			"param default",
		);

		if (!param.type.name) {
			param.type = type_from_value_node(param.default_value, status);
		}
	}

	// A parameter may legitimately shadow a module-level `const` (those are
	// pre-registered at the root by `gather_top_level_consts`), so only flag a
	// clash with a non-const name — i.e. a duplicate parameter, or a collision
	// with an in-scope `var`. In library scope, module globals are additionally
	// exempt: library source is appended after user source, so user top-level
	// vars sit in the enclosing scope of every library definition — but they
	// are a join artifact, not real scope (library files cannot capture user
	// locals; no closures). Without the exemption, any library method param
	// (e.g. StringBuilder.append_char's `c`) collides with a same-named user
	// top-level var the moment a new dependency edge pulls its struct into
	// statement-order checking.
	if (
		status.values.some(
			(v) =>
				v.name === param.name &&
				v.declaration !== "const" &&
				!v.is_hoisted &&
				!(is_library_scope && v.is_global),
		)
	) {
		add_error(
			status,
			"parameter_already_declared",
			`Parameter already declared: ${param.name}`,
			param.start,
		);
	}

	const bound: StackValue = {
		// A pass-by-value mv-struct parameter is a private, fully owned
		// value (the call boundary materializes the callee's copy), so it is
		// mutable like a local: field writes inside the body stay local by
		// construction. A VARIADIC parameter is the same: the call site packs
		// a fresh array per call (no caller storage aliases it), so the body
		// may mutate it freely — move-out accessors (`xs.move(i)`) take
		// `ref self`. Every other param keeps its declared (const)
		// discipline — mutation of the caller's storage is spelled `ref`.
		declaration:
			param.declaration === "var" ||
			param.is_variadic ||
			is_pass_by_value_owning_struct(param.type, status)
				? "var"
				: param.declaration,
		name: param.name,
		type: param.type,
		is_set: true,
		is_null: param.type.is_nullable ? true : undefined,
		is_param: true,
		is_moved: param.is_moved,
	};
	status.values.push(bound);

	// Declared field set (FIELD_EFFECTS.md): the named fields must exist on
	// the aliased struct — a typo would silently narrow nothing.
	if (param.field_set !== undefined) {
		validate_field_set(param, status);
	}

	// Equalities already stripped at signature-registration time (so no call
	// site ever sees them, regardless of declaration order) become ASSUMED
	// equalities for this function's body. Seeded BEFORE the constraint block:
	// a fully-stripped param has no constraint left, but the assumption must
	// still reach the body.
	if (param.stripped_length_equalities?.length) {
		if (!status.equal_lengths) status.equal_lengths = [];
		for (const eq of param.stripped_length_equalities) {
			const duplicate = status.equal_lengths.some(
				(e) =>
					e.field === eq.field &&
					((e.a === eq.a && e.b === eq.b) || (e.a === eq.b && e.b === eq.a)),
			);
			if (!duplicate) status.equal_lengths.push(eq);
		}
	}

	// Type-check the constraint expression (if any)
	if (param.constraint) {
		// Parallel-length clauses (`hash.length == xs.length`) are stripped
		// BEFORE checking: they relate two runtime lengths, which no call
		// site could ever prove. The clause becomes an ASSUMED equality for
		// this function's body (status.equal_lengths) instead — see
		// strip_length_equalities / canonicalize_length_path. (Registration
		// already removed the cross-parameter ones above; this catches any
		// remaining shape whose other side is an outer-scope value.)
		const stripped = strip_length_equalities(param.constraint, param.name, status);
		if (stripped !== param.constraint) {
			param.constraint = stripped;
			if (!param.constraint) return;
		}
		check_node(param.constraint, status);
		const constraint_type = type_from_value_node(param.constraint as BaseNode, status);
		if (constraint_type.name && constraint_type.name !== "bool") {
			add_error(
				status,
				"constraint_not_bool",
				`Constraint must be a boolean expression, got ${constraint_type.name}`,
				param.constraint.start,
			);
		}
		// Translate the constraint into flow-sensitive bounds on this parameter.
		// E.g. `int i: i >= 0 && i < self.length` sets i.lower_bound_expr = "0"
		// and i.upper_bound_expr = "self.length", so calls inside the body can
		// verify constraints like `i < self.cap` if cap == length is known.
		apply_bounds(param.constraint as BaseNode, status);
		// Writing through a `ref` has to leave the caller a value that satisfies
		// it. (On `self` it is what the method needs, not what it leaves.)
		if (param.type.is_ref && !param.is_self_param) bound.constraint = param.constraint;
	}
}
