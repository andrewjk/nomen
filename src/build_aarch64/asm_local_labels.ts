import { join_lines, split_lines } from "../build_common/asm_lines.ts";
import { is_elf_platform } from "./asm_elf.ts";

/**
 * Assembler-local labels: rename the backend's internal control-flow labels
 * (`.while_N`, `end_N`, `else_N`, `.Lcb_N`, …) to the platform's
 * assembler-local prefix — `L` on Mach-O, `.L` on ELF — so they stay out
 * of the object's symbol table. A profiler then attributes samples to the
 * enclosing function instead of the nearest loop label, and the binary's
 * symbol table shrinks.
 *
 * Which labels are internal: every dot-prefixed label (no Nomen function
 * label starts with a dot), plus the bare numbered shapes the statement
 * builders emit (`end_N`, `else_N`, `end_match_N`, `end_switch_N`,
 * `sw_next_N_N`, `case_next_N_N`). Function labels — including the
 * non-exported method labels that look just as plain — are never touched.
 * A label whose new name is already defined keeps its old name.
 *
 * Every reference is renamed with its definition (whole-token match over
 * `[A-Za-z0-9_.$]`), so branches, `adr`/`adrp` and data words stay
 * consistent. Off by default: the CLI and benchmark builds opt in through
 * build()'s `local_labels`; tests keep the readable names.
 */

const LABEL_DEF = /^\s*([A-Za-z_.$][\w.$]*):/;
const BARE_INTERNAL = /^(?:end|else|end_match|end_switch)_\d+$|^(?:sw_next|case_next)_\d+_\d+$/;

function is_internal(label: string): boolean {
	return label.startsWith(".") || BARE_INTERNAL.test(label);
}

export function localize_labels(code: string, platform: string): string {
	return join_lines(localize_labels_lines(split_lines(code), platform));
}

/** localize_labels over lines: returns `lines` itself when nothing is
 *  renamed (read only otherwise — the result is a fresh array). */
export function localize_labels_lines(lines: string[], platform: string): string[] {
	const elf = is_elf_platform(platform);
	const defined = new Set<string>();
	for (const line of lines) {
		const m = LABEL_DEF.exec(line);
		if (m) defined.add(m[1]);
	}
	const rename = new Map<string, string>();
	const taken = new Set(defined);
	for (const label of defined) {
		if (!is_internal(label)) continue;
		let next: string;
		if (elf) {
			if (label.startsWith(".L")) continue; // already local on ELF
			next = label.startsWith(".") ? `.L${label.slice(1)}` : `.L${label}`;
		} else {
			next = label.startsWith(".L") ? `L${label.slice(2)}` : `L${label}`;
		}
		if (taken.has(next)) continue;
		taken.add(next);
		rename.set(label, next);
	}
	if (rename.size === 0) return lines;
	const token = /[A-Za-z_.$][\w.$]*/g;
	return lines.map((line) => {
		// Comments and string directives carry no label references.
		const t = line.trimStart();
		if (t.startsWith("//") || t.startsWith(".asciz") || t.startsWith(".ascii")) return line;
		return line.replace(token, (tok, offset: number) => {
			const prev = offset > 0 ? line[offset - 1] : "";
			if (prev === "#" || prev === '"') return tok;
			return rename.get(tok) ?? tok;
		});
	});
}
