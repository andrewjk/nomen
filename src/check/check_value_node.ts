import add_error from "../add_error.ts";
import { scan_string_escapes } from "../build_common/string_escapes.ts";
import { demand_body, set_resolved_function } from "../nodes/set_resolved_function.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import type CheckStatus from "./CheckStatus.ts";
import { report_invalidated_borrow } from "./utils/borrow.ts";
import { edges_of } from "./utils/borrow_edges.ts";
import { reject_constrained_function_value } from "./utils/constrained_function.ts";
import { find_mono_enum, monomorphize_enum } from "./utils/enum_mono.ts";
import { functions_named } from "./utils/functions_named.ts";
import { const_literal, enclosing_const_declaration } from "./utils/literal_const.ts";
import { note_borrow_read } from "./utils/loop_borrows.ts";
import { is_moved } from "./utils/moved_variables.ts";
import { is_partially_moved } from "./utils/partial_moves.ts";
import { reject_borrowed_payload_move, reject_borrowed_string_move } from "./utils/take_owned.ts";
import { enforce_not_lent_by_ref } from "./utils/task_lends.ts";
import type_from_value from "./utils/type_from_value.ts";

// Names other languages use for values Nomen spells differently.
const FOREIGN_VALUES: Record<string, string> = {
	nil: "Nomen spells it 'null'",
	None: "Nomen spells it 'null'",
	NULL: "Nomen spells it 'null'",
	nullptr: "Nomen spells it 'null'",
	undefined: "Nomen spells it 'null'",
	True: "Nomen spells it 'true'",
	False: "Nomen spells it 'false'",
	this: "a method names its receiver 'self'",
};

export default function check_value_node(node: ValueNode, status: CheckStatus): boolean {
	// The checker-synthesized zeroed-struct swap value: `type` already names
	// the struct — never re-resolve the "0" payload as an int literal.
	if (node.is_struct_zero) {
		return true;
	}

	if (node.value === "null") {
		node.type = new Type("null", true);
		node.type.is_nullable = true;
		return true;
	}

	if (node.value.startsWith(".") && node.value.length > 1 && !node.value.startsWith("..")) {
		return check_enum_shorthand(node, status);
	}

	const resolved = type_from_value(node.value, status, node.qualifier, node.start);
	if (resolved.name) {
		node.type = resolved;
	} else if (!node.type?.name) {
		// A nested function reads an enclosing function's literal const
		// declared below it, as a root function reads a root const.
		const outer = status.is_assignment_target
			? undefined
			: enclosing_const_declaration(node.value, status);
		if (outer) {
			const literal = const_literal(outer)!;
			node.value = literal;
			node.type = outer.type?.name ? outer.type : type_from_value(literal, status);
			return true;
		}
		if (node.value.startsWith("#") && node.value.length > 1) {
			add_error(
				status,
				"unknown_comptime_entry",
				`Unknown comptime entry '${node.value}' — comptime bindings come from #for loops`,
				node.start,
			);
			return false;
		}
		const hint = FOREIGN_VALUES[node.value];
		add_error(
			status,
			"unknown_value",
			hint ? `Unknown value: ${node.value} — ${hint}` : `Unknown value: ${node.value}`,
			node.start,
		);
		return false;
	}
	// else: the CHECKER itself stamped this node's type — a hoisted compiler
	// temp (the `_recv_N` receiver hoist, a `_param_N` call-arg hoist) whose
	// declaration is attached to the statement for the build pass and is
	// never entered into status.values. A re-dispatched check (the Box
	// transparent-access rewrite re-walks the already-checked target chain)
	// re-visits such a temp here; keep the stamped type. A user identifier
	// can never arrive pre-stamped (the parser leaves identifiers untyped),
	// so this cannot mask a genuinely unknown name.

	// Degenerate string-literal escapes are rejected rather than silently
	// diverging between the length counter's pair-counting and what
	// clang/GAS actually decode (see build_common/string_escapes.ts).
	if (node.value.startsWith('"')) {
		for (const issue of scan_string_escapes(node.value)) {
			add_error(status, "invalid_string_escape", issue, node.start);
		}
	}
	// A function referenced as a VALUE (`apply(multiply, 4)`, `var func f = g`)
	// resolves through this node in the build's value paths. Stamp the
	// concrete FunctionNode so emitters can use its emission label (nested
	// funcs emit under `<parent>_<name>`, not the bare source name).
	// A parameter or variable of that name holds its own.
	if (node.type.name === "func" && !status.values.some((v) => v.name === node.value)) {
		const fn = functions_named(status, node.value).at(-1);
		if (fn?.label_name) set_resolved_function(node, fn);
		else demand_body(fn);
		if (fn) reject_constrained_function_value(fn, node.start, status);
	}

	if (is_moved(node.value, status)) {
		add_error(status, "use_after_mv", `Variable '${node.value}' used after mv`, node.start);
		return false;
	}
	// A partially moved root can still be read through its other fields
	// (the access checks the field), but not used whole.
	if (status.access_target !== node && is_partially_moved(node.value, status)) {
		add_error(
			status,
			"use_after_partial_move",
			`Variable '${node.value}' used after one of its fields was moved out — only its remaining fields can be used`,
			node.start,
		);
		return false;
	}

	const decl_index = status.values.findLastIndex((v) => v.name === node.value);
	const decl_value = decl_index >= 0 ? status.values[decl_index] : undefined;
	// A closure lambda's captures are recorded funnel-side (type_from_value →
	// check/utils/captures.ts), which covers every reference form. This only
	// rejects the plain nested function case, where there is no enclosing
	// closure to capture into.
	if (
		decl_value &&
		decl_index < status.function_value_base &&
		!decl_value.is_global &&
		!status.enclosing_closure
	) {
		// A literal const is its value: reading it is no capture. The
		// reference becomes the literal (typed as the const), which every
		// backend emits in place.
		if (
			decl_value.literal !== undefined &&
			decl_value.declaration === "const" &&
			!status.is_assignment_target
		) {
			node.value = decl_value.literal;
			return true;
		}
		add_error(
			status,
			"nested_function_cannot_capture",
			`Nested function cannot capture outer local '${node.value}'; closures are not supported — pass it as a parameter`,
			node.start,
		);
		return false;
	}
	// `mv p` of a borrowed `Array<T>` parameter: the buffer is still the
	// caller's (it frees it), so a new owner here would double-free it. A
	// `mv Array<T>` parameter is the callee's to transfer.
	if (
		node.is_moved &&
		decl_value?.is_param &&
		!decl_value.is_moved &&
		decl_value.type?.storage_kind === "heap_array" &&
		!decl_value.type.is_ref &&
		!decl_value.type.is_view
	) {
		add_error(
			status,
			"cannot_move_borrowed_parameter",
			`'${node.value}' is borrowed from the caller and cannot be moved --> declare the parameter \`mv\``,
			node.start,
		);
		return false;
	}
	if (node.is_moved && decl_value?.case_binding_of && reject_borrowed_payload_move(node, status)) {
		return false;
	}
	if (node.is_moved && reject_borrowed_string_move(node, status)) return false;
	// Assigning the borrow itself replaces it; assigning through it (`e.fuel =
	// 3`) writes to what it points at.
	const is_replaced = status.is_assignment_target && status.access_target !== node;
	// A payload goes with the matched variable when that is moved.
	if (decl_value?.case_binding_of && !decl_value.borrow_invalidated && !is_replaced) {
		const taken = edges_of(decl_value).find((e) => is_moved(e.owner, status));
		if (taken) {
			decl_value.borrow_invalidated = true;
			decl_value.invalidated_by = taken.owner;
		}
	}
	if (decl_value?.borrow_invalidated && !is_replaced && decl_value.late_payload_reads) {
		decl_value.late_payload_reads.push(node.start);
	} else if (decl_value?.borrow_invalidated && !is_replaced) {
		report_invalidated_borrow(decl_value, node.start, status);
		return false;
	}
	if (!is_replaced && !decl_value?.late_payload_reads)
		note_borrow_read(decl_index, node.start, status);
	if (!status.is_assignment_target) enforce_not_lent_by_ref(node, status);
	if (decl_value?.is_null && !status.allow_null_value && !status.is_assignment_target) {
		add_error(status, "variable_may_be_null", `Variable '${node.value}' may be null`, node.start);
		return false;
	}

	// Check that var declarations are initialized before use (skip assignment targets)
	// Arrays are exempt — they have allocated stack space even without an initializer
	if (
		decl_value &&
		decl_value.is_set === false &&
		decl_value.declaration === "var" &&
		!decl_value.type.is_array &&
		!status.is_assignment_target &&
		!status.allow_null_value
	) {
		add_error(
			status,
			"variable_not_initialized",
			`Variable '${node.value}' is not initialized`,
			node.start,
		);
		return false;
	}

	node.decl_key = decl_value?.decl_key;
	// A read of a `const` with a known integer value carries it, so a
	// backend can treat `n % group` as `n % 4096` (aarch64 shifts a
	// power-of-two divisor instead of dividing).
	node.const_int =
		decl_value?.declaration === "const" && !status.is_assignment_target
			? decl_value.const_int
			: undefined;

	return true;
}

function check_enum_shorthand(node: ValueNode, status: CheckStatus): boolean {
	const case_name = node.value.substring(1);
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

	// A rewritten mono annotation may reference an enum that was registered in
	// a cloned check scope whose enums died with it — find_mono_enum recovers
	// it from root.statements.
	let enum_node = find_mono_enum(expected.name, status);
	if (!enum_node) {
		enum_node = status.enums.find((e) => e.name === expected.name);
	}
	if (enum_node?.is_generic) {
		// A generic enum as the expected type resolves through its concrete
		// instantiation (`.none` against `Option<int>` → the `Option_int` mono).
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
	if (enum_node) {
		const enum_case = enum_node.cases.find((c) => c.name === case_name);
		if (enum_case) {
			node.type = new Type(enum_node.name);
			node.value = `${enum_node.name}_${case_name}`;
			node.is_enum_shorthand = true;
			return true;
		} else {
			add_error(
				status,
				"unknown_enum_case",
				`Unknown enum case: .${case_name} on ${enum_node.name}`,
				node.start,
			);
			return false;
		}
	}

	const bitset_node = status.bitsets.find((b) => b.name === expected.name);
	if (bitset_node) {
		if (bitset_node.cases.includes(case_name)) {
			node.type = new Type(expected.name);
			node.value = `${expected.name}_${case_name}`;
			node.is_enum_shorthand = true;
			return true;
		} else {
			add_error(
				status,
				"unknown_bitset_case",
				`Unknown bitset case: .${case_name} on ${expected.name}`,
				node.start,
			);
			return false;
		}
	}

	add_error(
		status,
		"type_not_enum_bitset",
		`Type ${expected.name} is not an enum or bitset`,
		node.start,
	);
	return false;
}
