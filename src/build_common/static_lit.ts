/**
 * The returned-literal section (build.ts C_STATIC_LIT_RUNTIME): a string
 * literal returned through a plain `out` keeps its bytes here instead of
 * being copied, and every free skips a pointer inside the section. Mach-O's
 * spelling; asm_elf.ts translates it for Linux.
 */

/** The linker's bounds of the section (Darwin's assembler takes `$` in a
 *  bare identifier, as does the asm lifter's operand check). */
export const A64_LIT_START = `section$start$__DATA_CONST$__nomen_lit`;
export const A64_LIT_END = `section$end$__DATA_CONST$__nomen_lit`;

/** The directive an aarch64 object emits a returned literal's bytes under. */
export const A64_LIT_SECTION = `.section __DATA_CONST,__nomen_lit`;
