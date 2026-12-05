import type Type from "../../nodes/Type.ts";

/** Wrapper struct name → the type argument it wraps (generic_arg_wrap.ts). */
export const WRAPPED = new Map<string, Type>();

/** The type argument a wrapper struct stands for, if `name` is one. */
export function wrapped_type_arg(name: string | undefined): Type | undefined {
	return name ? WRAPPED.get(name) : undefined;
}
