import type BuildStatus from "../build_c/BuildStatus.ts";
import type Type from "../nodes/Type.ts";
import { mono_type_name } from "./mono_name.ts";

/**
 * Freeing an unread task result that owns heap memory beyond a bare string
 * (a bare string uses the older `slot_fat` path).
 *
 * The spawn construction (both backends — on aarch64 it is companion C,
 * whose mirrored types keep the same struct tags, enum tag constants and
 * field names) emits a per-site freer and stores it in the future's
 * `slot_free`. The future's last release runs it on the result cell before
 * freeing the cell. `Task.result()` zeroes the cell when it moves the value
 * out, so the freer sees either a never-read value or zeroes; on zeroes every
 * `free` is `free(NULL)` and every enum tag is its first case, whose payload
 * is zero too.
 *
 * Walked: strings, value structs and tuples (field by field), and enums with
 * data such as `Result` (the active case's payload). Classes, arrays,
 * containers and nullable fields are left alone.
 */

/** The field appended to `struct nomen_future` (after the race fields). */
export const SLOT_FREE_FIELD = `	// Frees what an unread result owns (see result_slot_free.ts); NULL when
	// the result owns nothing it can free.
	void (*slot_free)(void *);
`;

/** __nomen_future_release's last-reference step, before the cell is freed. */
export const SLOT_FREE_RELEASE = `		if (f->slot_free && f->result_slot) f->slot_free(f->result_slot);
`;

/**
 * The freer function for a result of `type`, named `name`, or undefined when
 * the result is a bare string (handled by `slot_fat`) or owns nothing this
 * can free.
 */
export function result_slot_free_c(
	type: Type | undefined,
	status: BuildStatus,
	name: string,
): string | undefined {
	if (!type?.name || type.name === "string") return undefined;
	if (type.is_array || type.is_view || type.is_nullable || type.is_ref) return undefined;
	const tag = mono_type_name(type);
	if (!owning_enum(tag, status) && !value_struct(tag, status)) return undefined;
	const body = free_stmts(type, status, "(*v)", 0);
	if (!body.length) return undefined;
	return (
		`static void ${name}(void *_p) {\n` +
		`\tstruct ${tag} *v = (struct ${tag} *)_p;\n` +
		body.map((s) => `\t${s}\n`).join("") +
		`}\n`
	);
}

function owning_enum(tag: string, status: BuildStatus) {
	return status.enums.find((e) => e.name === tag && e.has_associated_data && !e.is_generic);
}

function value_struct(tag: string, status: BuildStatus) {
	return status.structs.find(
		(s) => s.name === tag && !s.is_class && !s.is_generic && !s.is_simple_type,
	);
}

function free_stmts(type: Type, status: BuildStatus, expr: string, depth: number): string[] {
	if (!type?.name || depth > 8) return [];
	if (type.is_array || type.is_view || type.is_nullable || type.is_ref) return [];
	if (type.name === "string") return [`free((void *)${expr}.ptr);`];
	const tag = mono_type_name(type);
	const en = owning_enum(tag, status);
	if (en) {
		const out: string[] = [];
		for (const c of en.cases) {
			const inner: string[] = [];
			for (const p of c.params) {
				inner.push(...free_stmts(p.type, status, `${expr}._data._${c.name}.${p.name}`, depth + 1));
			}
			if (inner.length) {
				out.push(`if (${expr}.tag == ${tag}_${c.name}) {`, ...inner.map((s) => `\t${s}`), `}`);
			}
		}
		return out;
	}
	const st = value_struct(tag, status);
	if (!st) return [];
	const out: string[] = [];
	for (const f of st.fields) {
		out.push(...free_stmts(f.type, status, `${expr}.${f.name}`, depth + 1));
	}
	return out;
}
