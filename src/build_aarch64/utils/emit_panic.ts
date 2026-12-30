import type BuildStatus from "../../build_c/BuildStatus.ts";
import { A64_PRINT_CALLER } from "../../build_common/library_call_places.ts";
import panic_place, { place_suffix } from "../../build_common/panic_place.ts";
import string_literal_length from "../../build_common/string_literal_length.ts";
import { emit_asm } from "./code_buffer.ts";

/**
 * End the program with a message (its source text, escapes and all) on stderr,
 * and where in the program `start` is: a write syscall, then an exit (see asm_cold_panics.ts, which knows the shape).
 */
export default function emit_panic(status: BuildStatus, message: string, start: number): void {
	const place = panic_place(status.root, start) ?? status.inlined_at;
	message += place_suffix(place);
	const literal = `"${message}\\n"`;
	const label = `_str_panic_${label_text(message)}`;
	status.strings!.set(label, literal);
	emit_asm(status, `mov x0, #2\n`);
	emit_asm(status, `adr x1, ${label}\n`);
	emit_asm(status, `mov x2, #${string_literal_length(literal)}\n`);
	emit_asm(status, `mov x16, #4\n`);
	emit_asm(status, `svc #0x80\n`);
	if (status.debug && !place) emit_asm(status, A64_PRINT_CALLER);
	emit_asm(status, `mov x0, #1\n`);
	emit_asm(status, `mov x16, #1\n`);
	emit_asm(status, `svc #0x80\n`);
}

/** A message as part of a label, different for every message: a space is `__`,
 *  and any other character a label can't hold (or `_`) is its code, `_21_`. */
function label_text(message: string): string {
	return message.replace(/[^a-zA-Z0-9]/g, (c) =>
		c === " " ? "__" : `_${c.charCodeAt(0).toString(16)}_`,
	);
}
