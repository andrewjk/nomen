import BaseNode from "./BaseNode.ts";
import Type from "./Type.ts";

/*
// Technique for syncing array and type from https://stackoverflow.com/a/45486495
// TODO: include range operators ".." and ".=" ??
const OPERATORS = ["+", "-", "*", "/", "%", "==", "!=", ">", ">=", "<", "<=", "&&", "||"] as const;
type OpTuple = typeof OPERATORS;
type Operator = OpTuple[number];
*/

export type Operator =
	| "+"
	| "-"
	| "*"
	| "/"
	| "%"
	| "<<"
	| ">>"
	| "&"
	| "|"
	| "^"
	| "=="
	| "!="
	| ">"
	| ">="
	| "<="
	| "<"
	| "&&"
	| "||"
	| "??"
	| "!!"
	| "!"
	| "p!"
	| "u-";

export default class OperationNode extends BaseNode {
	op: Operator;
	left_value: BaseNode;
	/** `mv a ?? b`: the `mv` before the operator, which a struct `a` takes. */
	moves_left?: boolean;
	right_value: BaseNode;
	type: Type;
	/**
	 * ERRORS_PLAN (`!!`): the ok-case payload's field name (`value` — the
	 * core Result template's spelling), stamped by the checker so the
	 * backends lower `_data._ok.<field>` without re-resolving the mono.
	 */
	coalesce_ok_field?: string;
	/**
	 * `!!` whose ok case is already proven (the unwrap lowered from
	 * `const v = r !! return`, after its fail-case guard): the right side is a
	 * placeholder, never checked or built — the backends read the payload.
	 */
	unchecked_ok?: boolean;
	/**
	 * On an `unchecked_ok` unwrap: the hidden Result temp it reads was
	 * initialized from a call (`ch.receive()`, `f()`), so the ok payload is a
	 * fresh value that moves out to the binding — which then owns it.
	 */
	unchecked_from_call?: boolean;
	/**
	 * Why the post-parse lowering left this early-exit coalesce in place
	 * (lower_early_exits.ts), for the checker's error: hoisting it ahead of
	 * its statement would change what runs.
	 */
	early_exit_refusal?: string;
	/**
	 * ERRORS_PLAN (postfix `!`): the fail-case payload's field name (`err`),
	 * stamped by the checker for the early-return lowering.
	 */
	propagate_fail_field?: string;
	/**
	 * ERRORS_PLAN (postfix `!` inside a composed set): when the operand's
	 * error enum is one of the enclosing `T ! E1, E2` members, the fail
	 * value is wrapped through that member's origin tag — `mono`/`case`/
	 * `field` name the composed enum's case, and `outer_mono`/`outer_field`
	 * the enclosing Result's fail slot the composed value lands in.
	 */
	propagate_into?: {
		mono: string;
		case: string;
		field: string;
		outer_mono: string;
		outer_field: string;
	};
	/**
	 * Set instead of `propagate_into` when the operand's error is itself a
	 * composed set (`mono`) whose members are all in the enclosing one (`into`):
	 * each `cases` entry takes one member from its case there to its case here.
	 */
	propagate_set?: {
		mono: string;
		into: string;
		outer_mono: string;
		outer_field: string;
		cases: {
			from: string;
			from_field: string;
			to: string;
			to_field: string;
			/** The member enum both cases hold. */
			member: string;
		}[];
	};
	/**
	 * ERRORS_PLAN (postfix `!`): the declaration being initialized when this
	 * node is evaluated (`var body = load(p)!` → `"body"`), stamped by the
	 * checker. The fail path returns before the binding is assigned, so the
	 * backends skip its (still empty) slot in the fail-path reclaim — and
	 * restore it for the ok path's scope-exit free.
	 */
	in_flight_binding?: string;
	/**
	 * `xs == null` / `xs != null` where `xs` is a nullable heap array
	 * (`Array<int>?`): a null-pointer test, stamped by the checker.
	 */
	null_array_compare?: boolean;
	/**
	 * `xs ?? fallback` where `xs` is an `Array<int>?`: the result borrows
	 * whichever buffer is live, stamped by the checker.
	 */
	null_array_coalesce?: boolean;
	/** The fallback of one, built ahead of it (`_fb = xs ?? make()`): the
	 *  owned fallback when the left is null, and null when it isn't. */
	null_array_fallback?: boolean;
	/**
	 * Set on integer `+`/`-` synthesized by a regrouping pass
	 * (reroot_carried_adds): the regrouped sums may wrap where the source's
	 * did not, so the C backend lowers it through unsigned arithmetic (signed
	 * overflow is UB in C; Nomen integers wrap).
	 */
	wrap_safe?: boolean;
	operator_func?: {
		struct_name: string;
		func_name: string;
		mangled_name?: string;
		/**
		 * Set when the operator is the logical inverse of the resolved function
		 * — e.g. `!=` dispatched to `eq` (or `==` dispatched to `ne`). The
		 * build backends wrap the call result in a logical NOT.
		 */
		invert?: boolean;
		/**
		 * Set during generic-body checking when `==`/`!=` is applied to
		 * type-parameter-typed operands (e.g. `key == other` inside
		 * `Map<TK, TV>`). The concrete type isn't known until monomorphization,
		 * so the struct/function can't be resolved yet. The build backends
		 * resolve it against the now-concrete operand type — emitting a custom
		 * `eq`/`ne` call if the struct defines one, or falling back to the
		 * builtin comparison for primitives.
		 */
		deferred?: boolean;
	};

	constructor(
		start: number,
		op: Operator,
		left_value: BaseNode,
		right_value: BaseNode,
		type?: Type,
	) {
		super("op", start);
		this.op = op;
		this.left_value = left_value;
		this.right_value = right_value;
		this.type = type || new Type("");
	}
}
