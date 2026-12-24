import BaseNode from "./BaseNode.ts";
import Type from "./Type.ts";

export default class AccessFieldNode extends BaseNode {
	name: string;
	type: Type;
	/**
	 * Marker for destructuring bindings (`var [a, b] = expr`): the access is
	 * a placeholder whose target field is resolved at check time from the
	 * right-hand side's type. For positional bindings (bare names) the
	 * `name` is also the binding name, so a struct target can access the
	 * field of the same name. `destructure_index` is the positional index.
	 */
	is_destructure?: boolean;
	destructure_index?: number;
	/** `[field = new_name]` rename form — struct/class targets only. */
	is_destructure_rename?: boolean;
	/** `mv` binding (`var [mv a, field = mv n] = expr`): the binding
	 *  TAKES OWNERSHIP of the field. The checker synthesizes the
	 *  revalidating swap (a fresh default of the field's type) once the
	 *  field resolves, so the build reuses the plain
	 *  `mv field swap <replacement>` pipeline unchanged. */
	destructure_move?: boolean;
	/** Set on `mv h.f` split from its swap: the next statement stores the replacement. */
	swap_follows?: boolean;
	/** The `.value` read that unwraps a nullable or array type argument's
	 *  wrapper struct (check/utils/generic_arg_wrap.ts): a borrow of the
	 *  instantiation's `T`, read exactly as the unwrapped `T` would be. */
	generic_unwrap?: boolean;

	constructor(start: number, name: string, type?: Type) {
		super("access_field", start);
		this.name = name;
		this.type = type || new Type("");
	}
}
