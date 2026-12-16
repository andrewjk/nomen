import type BuildStatus from "../build_c/BuildStatus.ts";
import { tuple_string_paths } from "./tuple_join_copies.ts";

/**
 * Callable string helpers for a tuple that a generic raw body carries by
 * bytes (Channel's queue nodes), the tuple counterparts of
 * `nomen_enum_copy_<E>` / `nomen_enum_free_<E>`. Both work in place on the
 * tuple at the pointer they get:
 *
 * - `nomen_tuple_copy_<T>`: replace each string field with its own copy (the
 *   source keeps its strings).
 * - `nomen_tuple_free_<T>`: free each string field.
 *
 * The monomorphizer writes them into a raw body (`T_tuple_copy` /
 * `T_tuple_free`) only for a tuple holding strings (`T_TUPLE_OWNS`), and each
 * backend emits each referenced helper once.
 */
export const TUPLE_HELPER_REF = /\bnomen_tuple_(?:copy|free)_\w+/g;

/** The helper's kind and tuple, or undefined when `label` isn't one. */
export function tuple_helper(
	label: string,
	status: BuildStatus,
): { copy: boolean; tuple: string; fields: string[] } | undefined {
	const m = /^nomen_tuple_(copy|free)_(\w+)$/.exec(label);
	if (!m) return undefined;
	const st = status.structs.find((s) => s.name === m[2] && !s.is_simple_type);
	if (!st) return undefined;
	return {
		copy: m[1] === "copy",
		tuple: m[2],
		// Nested tuples path by path (`_0._1`).
		fields: tuple_string_paths(st.name, status),
	};
}

/** Whether a struct is a tuple holding strings (`T_TUPLE_OWNS`). */
export function tuple_owns_strings(st: { name: string } | undefined, fields: unknown[]): boolean {
	return !!st && st.name.startsWith("_Tuple_") && fields.length > 0;
}

/**
 * The C definitions of the helpers `code` references that aren't emitted yet.
 * They land in the header, ahead of the prelude's `nomen_str_dup`, so the
 * copy is spelled out (and the allocator routing reaches it there): an empty
 * string becomes the zero pair, which is safe to free.
 */
export function tuple_helpers_c(code: string, status: BuildStatus): string {
	let out = "";
	const emitted = (status.tuple_helpers ??= new Set<string>());
	for (const [label] of code.matchAll(TUPLE_HELPER_REF)) {
		if (emitted.has(label)) continue;
		const helper = tuple_helper(label, status);
		if (!helper) continue;
		emitted.add(label);
		out += `static void ${label}(struct ${helper.tuple} *v) {\n`;
		for (const f of helper.fields) {
			const s = `v->${f}`;
			out += helper.copy
				? `\tif (${s}.len) { char *p = (char *)malloc(${s}.len + 1); memcpy(p, ${s}.ptr, ${s}.len); p[${s}.len] = 0; ${s}.ptr = p; } else { ${s}.ptr = 0; }\n`
				: `\tfree((void *)${s}.ptr);\n`;
		}
		out += `}\n`;
	}
	return out;
}
