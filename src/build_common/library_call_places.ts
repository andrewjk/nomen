import type BaseNode from "../nodes/BaseNode.ts";
import type { DebugState } from "./debug_info.ts";
import { library_files, place_text } from "./panic_place.ts";

/**
 * Where a System library panic was called from, in a debug build: "key not
 * found" is about the user's `map.get_or_panic(key)`, not the line in `Map.nm`.
 *
 * - C notes the place of each library call in a thread's variable, which a
 *   user's function puts back as it returns (so a call in an argument doesn't
 *   leave its own place behind).
 * - AArch64 costs a call nothing: a table holds the return address of each call
 *   the user's code makes, and a panic looks its callers up there, nearest first.
 */

/** Before the exit of a C library panic. */
export const C_PRINT_CALLER = `if (nomen_call_place) fprintf(stderr, "  at %s\\n", nomen_call_place);\n`;

const C_RUNTIME = `#ifndef NOMEN_CALL_PLACE
#define NOMEN_CALL_PLACE
static _Thread_local const char *nomen_call_place __attribute__((unused));
static inline void nomen_restore_place(const char **saved) { nomen_call_place = *saved; }
#endif
`;
const C_SAVE = `__attribute__((cleanup(nomen_restore_place))) const char *_nomen_place = nomen_call_place;`;

/** The first line of a function's definition, as the emitter writes one. */
const C_DEFINITION = /^(?!(?:if|else|while|for|switch|return|do)\b)[A-Za-z_][^;=]*?\b(\w+)\(/;
const C_LINE = /^#line (\d+) "(.*)"$/;

interface CLine {
	text: string;
	/** Undefined in generated code. */
	place?: { file: string; line: number };
	/** The function defined here. */
	defines?: string;
}

export function add_c_call_places(
	code: string,
	headers: string,
	root: BaseNode,
): { code: string; headers: string } {
	const library = library_files(root);
	const library_functions = new Set<string>();
	const lines: CLine[] = [];
	let place: CLine["place"];
	const texts = code.split("\n");
	for (let i = 0; i < texts.length; i++) {
		const text = texts[i];
		const directive = C_LINE.exec(text.trim());
		if (directive) {
			place = { file: directive[2].replace(/\\(.)/g, "$1"), line: Number(directive[1]) };
		} else if (text.startsWith("#line ")) {
			place = undefined;
		}
		const defines = directive ? undefined : defined_function(texts, i);
		if (defines && place && library.has(place.file)) library_functions.add(defines);
		lines.push({ text, place, defines });
	}

	const calls = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b([A-Za-z_]\w*)\(/g;
	let opens = false;
	const out = lines.map(({ text, place, defines }) => {
		if (!place || library.has(place.file) || text.startsWith("#")) return text;
		if (defines) opens = true;
		if (opens) {
			if (!text.trimEnd().endsWith("{")) return text;
			opens = false;
			return `${text}\n${C_SAVE}`;
		}
		const at = `(nomen_call_place = ${JSON.stringify(place_text(place.file, place.line))}, `;
		return text.replace(calls, (whole, name) =>
			name && library_functions.has(name) ? `${at}${name})(` : whole,
		);
	});
	return { code: out.join("\n"), headers: C_RUNTIME + headers };
}

/** The function whose definition starts on line `i`: a signature, then `{`. */
function defined_function(lines: string[], i: number): string | undefined {
	const match = C_DEFINITION.exec(lines[i]);
	if (!match) return undefined;
	for (let k = i; k < Math.min(i + 3, lines.length); k++) {
		const line = lines[k].trimEnd();
		if (line.endsWith(";")) return undefined;
		if (line.endsWith("{")) return k === i || line === "{" ? match[1] : undefined;
	}
	return undefined;
}

/** Before the exit of an AArch64 library panic. */
export const A64_PRINT_CALLER = "bl _nomen_panic_caller\n";

/** Walks the stack with the unwind records a debug build has, up to the first
 *  frame that will return to an address in the table. */
const A64_RUNTIME = `
.text
.p2align 2
_nomen_panic_caller:
stp x29, x30, [sp, #-16]!
mov x29, sp
adrp x0, _nomen_panic_frame@PAGE
add x0, x0, _nomen_panic_frame@PAGEOFF
mov x1, #0
bl __Unwind_Backtrace
ldp x29, x30, [sp], #16
ret
.p2align 2
_nomen_panic_frame:
stp x29, x30, [sp, #-16]!
mov x29, sp
bl __Unwind_GetIP
adrp x9, _nomen_call_places@PAGE
add x9, x9, _nomen_call_places@PAGEOFF
Lnomen_place_next:
ldr x10, [x9], #24
cbz x10, Lnomen_place_none
cmp x10, x0
b.ne Lnomen_place_next
mov x0, #2
ldur x1, [x9, #-16]
ldur x2, [x9, #-8]
bl _write
mov x0, #4
ldp x29, x30, [sp], #16
ret
Lnomen_place_none:
mov x0, #0
ldp x29, x30, [sp], #16
ret
`;

export function add_a64_call_places(code: string, state: DebugState, root: BaseNode): string {
	if (!code.includes(A64_PRINT_CALLER.trim())) return code;
	const library = library_files(root);
	const file_names = new Map([...state.files].map(([file, id]) => [id, file]));
	const table: string[] = [];
	const texts = new Map<string, number>();
	const out: string[] = [];
	let place: string | undefined;
	let between_functions = false;
	for (const line of code.split("\n")) {
		out.push(line);
		const text = line.trim();
		if (/^\.(?:p2align|globl)\b/.test(text)) between_functions = true;
		else if (/^(?!L)[A-Za-z_][\w.$]*:/.test(text) && between_functions) place = undefined;
		else if (text && !text.startsWith(".")) between_functions = false;
		const loc = /^\.loc (\d+) (\d+)\b/.exec(text);
		if (loc) {
			const file = file_names.get(Number(loc[1]));
			// (A library method built into a user's function is part of its caller's line.)
			if (file && !library.has(file)) place = place_text(file, Number(loc[2]));
		}
		if (!place || !/^blr? /.test(text)) continue;
		if (!texts.has(place)) texts.set(place, texts.size);
		const id = table.length;
		out.push(`Lnomen_call_${id}:`);
		const length = Buffer.byteLength(`  at ${place}\n`);
		table.push(`.quad Lnomen_call_${id}\n.quad Lnomen_place_${texts.get(place)}\n.quad ${length}`);
	}
	const strings = [...texts].map(
		([text, id]) => `Lnomen_place_${id}:\n.asciz "  at ${text.replace(/["\\]/g, "\\$&")}\\n"`,
	);
	return [
		...out,
		A64_RUNTIME,
		".section __DATA,__data",
		// (A symbol of its own: Mach-O would make it part of the data before it, which
		// the linker drops when another object has the same.)
		".private_extern _nomen_call_places",
		".p2align 3",
		"_nomen_call_places:",
		...table,
		".quad 0",
		...strings,
		".text",
		".p2align 2",
		"",
	].join("\n");
}
