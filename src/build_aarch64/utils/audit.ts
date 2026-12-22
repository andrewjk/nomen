import type BuildStatus from "../../build_c/BuildStatus.ts";
import { A64_LIT_END, A64_LIT_START } from "../../build_common/static_lit.ts";
import { emit_asm } from "./code_buffer.ts";

export function emit_malloc(status: BuildStatus) {
	emit_asm(status, status.audit ? "bl _nomen_malloc_wrap\n" : "bl _malloc\n");
}

/**
 * Allocate a string's bytes: x0 = size. Its own helper because the bytes hold
 * no pointers, which macOS's allocator can be told (build.ts
 * A64_EMPTY_STRING_RUNTIME, `nomen_string_malloc`).
 */
export function emit_string_malloc(status: BuildStatus) {
	emit_asm(status, status.audit ? "bl _nomen_malloc_wrap\n" : "bl _nomen_string_malloc\n");
}

export function emit_free(status: BuildStatus) {
	emit_asm(status, status.audit ? "bl _nomen_free_wrap\n" : "bl _free\n");
}

/**
 * The symbol a heap-only free is emitted as outside audit builds. Every
 * `bl _free` is rewritten to `bl _nomen_free`, which skips the shared empty
 * string buffer and returned literals (build.ts); a pointer that only ever
 * comes from malloc — a `Box<T>` wrapper — needs neither check, so its free
 * is emitted under this name and rewritten to a plain `bl _free` after that
 * pass (see build.ts).
 */
export const HEAP_FREE_SYMBOL = "_nomen_heap_free";

/**
 * Free a pointer that is always a malloc'd block (never a string, never the
 * empty buffer or a literal): a direct `free`, skipping `_nomen_free`'s
 * checks. Audit builds count it through the wrapper like any other free.
 */
export function emit_heap_free(status: BuildStatus) {
	emit_asm(status, status.audit ? "bl _nomen_free_wrap\n" : `bl ${HEAP_FREE_SYMBOL}\n`);
}

/**
 * Heap-copy the fat string in (x0=ptr, x1=len), leaving the owned copy's
 * pair in (x0, x1). Length-based (malloc + memcpy + NUL terminator), not
 * strdup: strings are byte arrays and may hold NUL bytes, which strdup
 * would truncate at. A NULL ptr stays NULL. Clobbers the caller-saved
 * registers, as a strdup call does — callers must load the len half into
 * x1 first. The `// str_copy` marker on the memcpy lets tests count copies.
 */
export function emit_strdup(status: BuildStatus) {
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const skip = `.Lstrdup_null_${id}`;
	const copy = `.Lstrdup_copy_${id}`;
	emit_asm(status, `cbz x0, ${skip}\n`);
	// A string literal's bytes live in the shared literal section (build.ts
	// A64_LIT_SECTION; free/realloc/String.set treat them as shared read-only):
	// share those bytes instead of copying — x0/x1 already are the (ptr, len)
	// pair.
	const notlit = `.Lstrdup_notlit_${id}`;
	emit_asm(status, `adrp x16, ${A64_LIT_START}@PAGE\n`);
	emit_asm(status, `add x16, x16, ${A64_LIT_START}@PAGEOFF\n`);
	emit_asm(status, `cmp x0, x16\n`);
	emit_asm(status, `b.lo ${notlit}\n`);
	emit_asm(status, `adrp x16, ${A64_LIT_END}@PAGE\n`);
	emit_asm(status, `add x16, x16, ${A64_LIT_END}@PAGEOFF\n`);
	emit_asm(status, `cmp x0, x16\n`);
	emit_asm(status, `b.lo ${skip}\n`);
	emit_asm(status, `${notlit}:\n`);
	// An empty copy shares the never-freed empty buffer (build.ts
	// A64_EMPTY_STRING_RUNTIME): no allocation, no free. x1 stays 0.
	emit_asm(status, `cbnz x1, ${copy}\n`);
	emit_asm(status, `adrp x0, _nomen_empty_buf@PAGE\n`);
	emit_asm(status, `add x0, x0, _nomen_empty_buf@PAGEOFF\n`);
	emit_asm(status, `b ${skip}\n`);
	emit_asm(status, `${copy}:\n`);
	emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
	emit_asm(status, `add x0, x1, #1\n`);
	emit_string_malloc(status);
	emit_asm(status, `ldp x1, x2, [sp]\n`);
	emit_asm(status, `bl _memcpy // str_copy\n`);
	emit_asm(status, `ldr x1, [sp, #8]\n`);
	emit_asm(status, `strb wzr, [x0, x1]\n`);
	emit_asm(status, `add sp, sp, #16\n`);
	emit_asm(status, `${skip}:\n`);
}
