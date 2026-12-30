import { is_c_word } from "../../build_common/reserved_names.ts";
import { escape_c_word } from "./c_function_name.ts";

/** A struct member's name in C: a keyword or macro (`double`, `EOF`) is escaped. */
export function c_member_name(name: string): string {
	return is_c_word(name) ? escape_c_word(name) : name;
}

/**
 * Escape the uses of such members. Dozens of places spell `target.field` into
 * the C text, and C allows no keyword or macro there, so the finished text is
 * where to find them all. `names` are the program's member names.
 */
export function escape_member_uses(code: string, names: Iterable<string>): string {
	const escaped = [...names].filter(is_c_word);
	if (!escaped.length) return code;
	const skipped = String.raw`"[^"\\\n]*(?:\\.[^"\\\n]*)*"|'[^'\\\n]*(?:\\.[^'\\\n]*)*'|//[^\n]*|/\*[\s\S]*?\*/`;
	return code.replace(
		new RegExp(`${skipped}|((?:\\.|->)\\s*)(${escaped.join("|")})\\b`, "g"),
		(text, access?: string, name?: string) => (access ? access + c_member_name(name!) : text),
	);
}
