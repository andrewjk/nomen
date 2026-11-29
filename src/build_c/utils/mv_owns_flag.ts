/**
 * The C declaration of a runtime "moved" flag (`_mv_owns_<name>`: 0 = the
 * binding still owns its value, 1 = moved out). The flag is declared before
 * the body is built, and only an exit that still reclaims the value reads it
 * (`if (!_mv_owns_x) { free(...) }`). When every path moves the value out —
 * `return dst`, an unconditional `mv` forward — nothing reads it, so it is
 * marked `unused` (no -Wunused-variable).
 */
export default function mv_owns_flag_decl(flag: string): string {
	return `unsigned char ${flag} __attribute__((unused)) = 0;\n`;
}
