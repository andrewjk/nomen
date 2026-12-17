import type BuildStatus from "../../build_c/BuildStatus.ts";

/**
 * Register a string literal's bytes for emission in the shared literal
 * section (build.ts A64_LIT_SECTION) instead of inline read-only data.
 * `value` is the raw Nomen string literal (quotes included). Literal pointers
 * are shared by emit_strdup and treated as non-owned read-only bytes by free,
 * realloc and String.set.
 */
export function register_static_literal(status: BuildStatus, label: string, value: string): void {
	if (!status.static_literals) status.static_literals = new Map();
	status.static_literals.set(label, value);
}
