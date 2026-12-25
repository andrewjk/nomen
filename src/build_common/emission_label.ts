import type FunctionNode from "../nodes/FunctionNode.ts";
import { escape_function_label } from "./reserved_names.ts";

/**
 * The backend emission label for a function: the checker-assigned
 * `label_name` for a function declared nested inside another function body
 * (uniquified across the program — siblings sharing a source name, or
 * monomorphized clones of one generic parent, must not collide), or the
 * source name (sanitized of `#` markers) for top-level functions.
 *
 * Every site that emits or references a function SYMBOL — definitions, `bl`
 * targets, heap/borrow-returning classification, stack-arg placeholders —
 * must go through this so nested labels stay consistent. A label that is a C
 * name (`puts`, `div`) is escaped: see reserved_names.ts.
 */
export default function emission_label(
	func: FunctionNode | { name: string; label_name?: string; is_library?: boolean },
): string {
	const label = source_label(func);
	// The library's raw bodies call its functions by name, and it takes no C name.
	return func.is_library ? label : escape_function_label(label);
}

/** The label before the escape, for the JS backend: JS has no C names. */
export function source_label(func: FunctionNode | { name: string; label_name?: string }): string {
	return (func.label_name ?? func.name).replace(/#/g, "");
}
