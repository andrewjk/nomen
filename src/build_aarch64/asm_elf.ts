import { A64_LIT_END, A64_LIT_SECTION, A64_LIT_START } from "../build_common/static_lit.ts";

/**
 * ELF spellings. The backend, its optimizer passes and the raw AArch64 bodies
 * in `core/` all speak one assembly dialect, Mach-O's: `sym@PAGE` /
 * `sym@PAGEOFF` relocations, `__SEGMENT,__section` names, `.private_extern`,
 * and a leading `_` on every C symbol. On an ELF target this translates the
 * finished program, as the very last step (the passes match on the Mach-O
 * spellings, and the debug records name the same labels as the code):
 *
 * - `adrp x, sym@PAGE` + `add x, x, sym@PAGEOFF` → `sym` + `:lo12:sym`, and
 *   the `@GOTPAGE` / `@GOTPAGEOFF` pair → `:got:sym` / `:got_lo12:sym`;
 * - sections: `__DATA,__data` → `.data`, the returned-literal section → the
 *   `nomen_lit` section the C runtime uses on ELF, with its linker-defined
 *   bounds `__start_nomen_lit` / `__stop_nomen_lit`;
 * - `.private_extern` → `.hidden`, `.weak_definition` → `.weak`;
 * - C symbols lose their Mach-O underscore (`_malloc` → `malloc`).
 *
 * A Nomen function's bare label is already its ELF C symbol, so the
 * `_name = name` export alias its builder emits goes, and `_name` means
 * `name`. When the two differ (`_b1 = __nm_b1`, a function named like a
 * register), the alias stays under the C name and references use the label.
 */

const LIT_START = "__start_nomen_lit";
const LIT_STOP = "__stop_nomen_lit";

const LABEL_DEF = /^\s*([A-Za-z_.$][\w.$]*):/;
const ALIAS = /^\s*_([\w.$]+)\s*=\s*([A-Za-z_.$][\w.$]*)\s*$/;
/** A whole symbol starting with `_` (not the tail of a longer name). */
const C_SYMBOL = /(?<![\w.$#])_[\w.$]+/g;

/** Any whole symbol. */
const SYMBOL = /(?<![\w.$#])[A-Za-z_][\w.$]*/g;

const SECTIONS = new Map<string, string>([
	[A64_LIT_SECTION, `.section nomen_lit,"a",@progbits`],
	[".section __DATA,__data", ".data"],
]);

export function is_elf_platform(platform: string | undefined): boolean {
	return platform === "linux" || platform === "android";
}

/** Where a line's code ends: at a `//` comment or a string's first quote. */
function code_end(line: string): number {
	const quote = line.indexOf('"');
	const comment = line.indexOf("//");
	if (quote < 0) return comment < 0 ? line.length : comment;
	return comment < 0 ? quote : Math.min(quote, comment);
}

function elf_relocations(code: string): string {
	if (code.indexOf("@") < 0) return code;
	return code
		.replace(/([\w.$]+)@GOTPAGEOFF\b/g, ":got_lo12:$1")
		.replace(/([\w.$]+)@GOTPAGE\b/g, ":got:$1")
		.replace(/([\w.$]+)@PAGEOFF\b/g, ":lo12:$1")
		.replace(/([\w.$]+)@PAGE\b/g, "$1");
}

/** Translate a finished program's lines (one per entry) to ELF. */
export function elf_spellings_lines(lines: string[]): string[] {
	const defined = new Set<string>();
	/** C name (no underscore) → the label its `_name = label` alias exports. */
	const aliases = new Map<string, string>();
	for (const line of lines) {
		const label = LABEL_DEF.exec(line);
		if (label) defined.add(label[1]);
		const alias = ALIAS.exec(line);
		if (alias) aliases.set(alias[1], alias[2]);
	}
	const exported = new Set(aliases.values());
	/** Labels an unrelated C symbol of the same name displaces. */
	const displaced = new Map<string, string>();
	const names = new Map<string, string>();
	const symbol = (name: string): string => {
		const known = names.get(name);
		if (known !== undefined) return known;
		const c_name = name.slice(1);
		// `_name = name` exports a Nomen function, so `_name` is that function.
		// An exported label keeps its spelling, underscores included.
		let next = aliases.get(c_name) ?? (exported.has(name) ? name : c_name);
		if (next === c_name && !aliases.has(c_name) && defined.has(c_name)) {
			// Two symbols want the name. One of our own data labels
			// (`_Foo_traits`) keeps its underscore; a C symbol must have it, so
			// the local label makes way (`posix_spawn`, a `struct posix` method).
			if (defined.has(name)) next = name;
			else displaced.set(c_name, `__nm_${c_name}`);
		}
		names.set(name, next);
		return next;
	};
	for (const line of lines) {
		if (!line.includes("_")) continue;
		for (const m of line.slice(0, code_end(line)).matchAll(C_SYMBOL)) symbol(m[0]);
	}

	// Clang's Linux baseline is ARMv8.0; the runtime's atomics are 8.1's LSE
	// ones (`swpal`, `ldaddal`), which every Apple arm64 target has.
	const out: string[] = [".arch_extension lse"];
	const globals = new Set<string>();
	const place = (name: string): string => {
		if (name === LIT_START || name === LIT_STOP) return name;
		return name.startsWith("_") ? symbol(name) : (displaced.get(name) ?? name);
	};
	for (const line of lines) {
		const end = code_end(line);
		if (end === 0) {
			out.push(line);
			continue;
		}
		const code = line.slice(0, end);
		const t = code.trim();
		const section = SECTIONS.get(t);
		if (section !== undefined) {
			out.push(section);
			continue;
		}
		const alias = ALIAS.exec(code);
		if (alias) {
			if (alias[1] !== alias[2]) out.push(`${alias[1]} = ${alias[2]}`);
			continue;
		}
		let next = code;
		if (next.includes("section$")) {
			next = next.replaceAll(A64_LIT_START, LIT_START).replaceAll(A64_LIT_END, LIT_STOP);
		}
		const directive = /^\.(globl|private_extern|weak_definition)\s+(\S+)$/.exec(t);
		if (directive) {
			const [, kind, name] = directive;
			if (kind === "globl") {
				// `.globl name` + `.globl _name` are now one symbol. An alias
				// of a differently named label is exported under its C name.
				const c_name = name.slice(1);
				const own = name.startsWith("_") && aliases.has(c_name) ? c_name : undefined;
				const target = own ?? place(name);
				if (globals.has(target)) continue;
				globals.add(target);
				out.push(`.globl ${target}`);
			} else {
				const target = place(name);
				out.push(`${kind === "private_extern" ? ".hidden" : ".weak"} ${target}`);
			}
			continue;
		}
		// One pass, so a displaced label's new name isn't renamed again.
		if (displaced.size > 0) next = next.replace(SYMBOL, (name) => place(name));
		else if (next.includes("_")) next = next.replace(C_SYMBOL, (name) => place(name));
		out.push(elf_relocations(next) + line.slice(end));
	}

	// The linker defines the bounds only when some object has a literal: weak,
	// so a program with none links with both null (as in C_STATIC_LIT_RUNTIME).
	for (const bound of [LIT_START, LIT_STOP]) out.push(`.weak ${bound}`, `.hidden ${bound}`);
	// Without this note the linker would make the stack executable.
	out.push(`.section .note.GNU-stack,"",@progbits`, "");
	return out;
}
