import { is_int_literal } from "../int_literal.ts";
import BaseNode from "./BaseNode.ts";
import Type from "./Type.ts";

export default class ValueNode extends BaseNode {
	/** A generic-unwrap temp (`_unwrap_N`, generic_arg_wrap): the call it
	 *  holds, so borrow tracking roots `<temp>.value` at the call's receiver. */
	unwrap_source?: BaseNode;
	/** The hidden `__e_N` read that replaced `x = f() ?? return`'s right side
	 *  (parse/utils/lower_early_exits.ts): an owning value transfers out of it
	 *  into the target, as the original rvalue would have. */
	early_exit_transfer?: boolean;
	/** The read of a hidden temp where the expression it holds stood (an
	 *  `async` value's `_async_N`). It is the temp's only read, so whatever
	 *  reads it takes the value over, as it would a call's result. */
	takes_temp?: boolean;
	/** An operand of a `??` chain that ends in an early exit, read into the
	 *  chain's hidden binding (`var __c_N = a`): a bare owning variable is
	 *  copied there, not moved (see copy_early_exit_operand). */
	early_exit_copy?: boolean;
	value: string;
	/** The namespace path a qualified reference was written with (`Neon::Sub`
	 *  in `Neon::Sub::Pair`), used to pick among same-named declarations. */
	qualifier?: string;
	type: Type;
	/** Stamped by the checker on a read of a `const` whose integer value is
	 *  known (StackValue.const_int). */
	const_int?: bigint;
	/** The declaration a local's reference resolved to (StackValue.decl_key),
	 *  for build-time analyses that must see every reference of a local
	 *  (utils/int_ranges.ts). Unset for anything else. */
	decl_key?: object;
	is_enum_shorthand?: boolean;
	type_args?: Type[];
	/**
	 * Stamped (non-enumerably, via set_resolved_function) when this value is
	 * a function referenced as a VALUE and the callee is nested inside
	 * another body: the build emits its emission label, not the bare source
	 * name. Mirrors FunctionCallNode.resolved_function.
	 */
	resolved_function?: import("./FunctionNode.ts").default;
	/**
	 * Stamped by the literal-element last-use pass (stamp_literal_element_moves):
	 * this bare variable is a bracket-literal element (`[t, c]`) at its last
	 * use, so the checker's tuple-element ownership rule treats it as an
	 * inferred `mv` (ownership transfers; the source's cleanup is
	 * suppressed) instead of rejecting the aliasing copy.
	 */
	literal_last_use_move?: boolean;
	/**
	 * Stamped by the checker's synthesized transfer swap (the revalidating
	 * replacement for a mv-destructured field): this node's `"0"` is a ZEROED
	 * SLOT of `type`, not an int literal — the swap form that needs no
	 * user-constructible empty value (the `{0}` compound-literal treatment
	 * struct returns already have, generalized to the swap). The checker and
	 * both backends' value paths consult the flag before the literal rules.
	 */
	is_struct_zero?: boolean;
	/** A hoisted `_param_N` read of an OWNED array-valued chain
	 *  (`xs?.copy()`): a store into a heap-array slot moves it. */
	is_owned_chain_temp?: boolean;
	/** Reads the hidden binding of `xs ?? fallback`, which borrows whichever
	 *  array is live: somewhere that keeps the array takes a copy. */
	is_borrowed_coalesce?: boolean;
	/**
	 * Stamped by the checker's synthesized `try/catch` success arm: this bare
	 * variable is the result's ok payload BINDING, transferred OUT as the
	 * match's value. The join analyses treat it as an owned branch (no
	 * boundary dup), and the scrutinee cleanup keeps the payload alive
	 * (`MatchNode.payload_moved_out`).
	 */
	is_case_move?: boolean;
	/**
	 * Stamped by the checker on a match binding whose payload the match hands
	 * out with it: a yielded binding over a call scrutinee
	 * (`payload_moved_out`), or a tuple binding moved out (`mv v`). A store
	 * of it takes the payload's strings over instead of copying them.
	 */
	moves_payload?: boolean;

	constructor(start: number, value: string, type?: Type) {
		super("value", start);
		this.value = value;
		this.type = type || type_from_value(value);
	}
}

// HACK: This is duplicated in too many places
function type_from_value(value: string): Type {
	if (value === "null") {
		return new Type("null", true);
	} else if (value === "true" || value === "false") {
		return new Type("bool", true);
	} else if (value.startsWith('"') && value.endsWith('"')) {
		return new Type("string", true);
	} else if (value.startsWith("'") && value.endsWith("'")) {
		return new Type("char", true);
	} else if (is_int_literal(value)) {
		return new Type("int", true);
	} else if (/^(\+|-)*\d+.\d+$/.test(value)) {
		return new Type("float", true);
	} else {
		return new Type("");
	}
}
