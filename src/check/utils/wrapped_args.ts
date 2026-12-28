import type Type from "../../nodes/Type.ts";

/** Wrapper struct name → the type argument it wraps (generic_arg_wrap.ts). */
export const WRAPPED = new Map<string, Type>();

/**
 * Wrappers a body under check is instantiated on (a mono method clone of
 * `List<int?>` binds `T` to `_Wrap_int_opt`): there `T` IS the wrapper, so
 * the user-facing wrap/unwrap rewrites stand down for it. Counted, so nested
 * checks over the same wrapper nest.
 */
const BOUND = new Map<string, number>();

/** Run `fn` with `names` (those that are wrappers) bound — see BOUND. */
export function with_bound_wrappers<R>(names: Iterable<string>, fn: () => R): R {
	const bound = [...names].filter((name) => WRAPPED.has(name));
	for (const name of bound) BOUND.set(name, (BOUND.get(name) ?? 0) + 1);
	try {
		return fn();
	} finally {
		for (const name of bound) {
			const n = BOUND.get(name)! - 1;
			if (n) BOUND.set(name, n);
			else BOUND.delete(name);
		}
	}
}

/** `type` as the program wrote it. (A named one is written as its wrapper: `type_name`.) */
export function written_type(type: Type): Type {
	const inner = wrapped_type_arg(type.name);
	return inner && !inner.named_type ? inner : type;
}

/** The type argument a wrapper struct stands for, if `name` is one (and the
 *  body under check isn't instantiated on it). */
export function wrapped_type_arg(name: string | undefined): Type | undefined {
	return name && !BOUND.has(name) ? WRAPPED.get(name) : undefined;
}
