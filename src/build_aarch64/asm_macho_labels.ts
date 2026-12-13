/**
 * Mach-O treats every symbol that starts with `L` as assembler-local: it
 * never reaches the object's symbol table, and `.globl` on one is an error
 * ("non-local symbol required"). A Nomen function whose label starts with
 * `L` — any method of `struct LRU` (`LRU_put`), a monomorphized `Lbox<int>`
 * (`Lbox_int_get`), a free `func Lsum` — therefore had no symbol: profilers
 * showed bare addresses, lldb couldn't break on it, and a free function's
 * `.globl` failed to assemble at all.
 *
 * On macOS/iOS each such label definition becomes `_<name>` — the symbol a
 * C compiler gives the function `<name>`, so tools display the source name —
 * and every reference follows (whole-token match over `[A-Za-z0-9_.$]`, the
 * way asm_local_labels renames): `bl`/`b`, `adr`/`adrp` + `@PAGE(OFF)`,
 * vtable `.quad`s, closure thunks, raw blocks. The `_<name> = <name>` export
 * alias the function and method builders emit would turn into a
 * self-reference, so it goes (the definition already carries that name), as
 * does a second `.globl _<name>`.
 *
 * Only whole-line label definitions are function labels here: the
 * backend's own control-flow labels start with `.` or are the bare
 * `end_N`-style shapes until asm_local_labels localizes them (late, after
 * this runs), and the returned-literal data labels (`Lnomen_rlit_N: .asciz
 * …`) share their line with the data.
 */

const FUNC_LABEL = /^(L[\w$]*):\s*$/;
const TOKEN = /[A-Za-z_.$][\w.$]*/g;

export function is_macho_platform(platform: string | undefined): boolean {
	return platform === "macos" || platform === "ios";
}

export function rename_macho_local_functions_lines(lines: string[]): string[] {
	const defined = new Set<string>();
	const rename = new Map<string, string>();
	for (const line of lines) {
		const m = /^([A-Za-z_.$][\w.$]*):/.exec(line);
		if (m) defined.add(m[1]);
	}
	for (const line of lines) {
		const m = FUNC_LABEL.exec(line);
		if (!m || m[1].startsWith("Lnomen_")) continue;
		const next = `_${m[1]}`;
		if (defined.has(next)) continue;
		rename.set(m[1], next);
	}
	if (rename.size === 0) return lines;
	const out: string[] = [];
	const renamed = new Set(rename.values());
	const exported = new Set<string>();
	for (const line of lines) {
		const t = line.trim();
		// Comments and string directives carry no label references.
		if (t.startsWith("//") || t.startsWith(".asciz") || t.startsWith(".ascii")) {
			out.push(line);
			continue;
		}
		// `_name = name`: the definition now carries `_name` itself.
		const alias = /^_([\w$]+)\s*=\s*([\w$]+)$/.exec(t);
		if (alias && alias[1] === alias[2] && rename.has(alias[2])) continue;
		// String data (`_str_3: .asciz "LRU_put"`) keeps its bytes: only the
		// text before the first quote is code.
		const q = line.indexOf('"');
		const code = q < 0 ? line : line.slice(0, q);
		const next =
			code.replace(TOKEN, (tok, offset: number) => {
				if (offset > 0 && code[offset - 1] === "#") return tok;
				return rename.get(tok) ?? tok;
			}) + (q < 0 ? "" : line.slice(q));
		const globl = /^\.globl\s+(\S+)$/.exec(next.trim());
		if (globl && renamed.has(globl[1])) {
			if (exported.has(globl[1])) continue;
			exported.add(globl[1]);
		}
		out.push(next);
	}
	return out;
}
