import { is_reserved_symbol } from "../build_common/reserved_names.ts";

/**
 * A user symbol named like a register (`func b1`, `func x2`) can't be
 * referenced by name: `bl b1` and `adr x0, b1` read the operand as the
 * register. Rename each such label definition (and its references in branch,
 * address and symbol-directive positions) to `__nm_<name>`, and keep the
 * `_<name>` alias the C side links against.
 *
 * A global named like a C symbol (`var strlen`) is renamed the same way: on ELF
 * its label is the C function's. Branches keep the name, they mean C's.
 */
const REGISTER_NAME = /^(?:[xwbhsdqv](?:[0-9]|[12][0-9]|3[01])|sp|wsp|xzr|wzr|lr|fp)$/i;

export default function rename_register_labels(code: string, globals: string[] = []): string {
	const names = new Set<string>();
	for (const m of code.matchAll(/^([A-Za-z_][\w$.]*):/gm)) {
		if (REGISTER_NAME.test(m[1])) names.add(m[1]);
	}
	const branch_alt = [...names].join("|");
	const reserved = new Set(globals.filter(is_reserved_symbol));
	if (reserved.size > 0) {
		for (const m of code.matchAll(/^([A-Za-z_][\w$.]*):/gm)) {
			if (reserved.has(m[1])) names.add(m[1]);
		}
	}
	if (names.size === 0) return code;
	const alt = [...names].join("|");
	const safe = (name: string): string => `__nm_${name}`;
	return (
		code
			// Definitions and symbol directives.
			.replace(new RegExp(`^(${alt}):`, "gm"), (_, n) => `${safe(n)}:`)
			.replace(new RegExp(`^(\\.globl\\s+)(${alt})$`, "gm"), (_, p, n) => `${p}${safe(n)}`)
			.replace(new RegExp(`^(_(?:${alt})\\s*=\\s*)(${alt})$`, "gm"), (_, p, n) => `${p}${safe(n)}`)
			// Direct branches.
			.replace(
				new RegExp(`^(\\s*(?:bl|b)\\s+)(${branch_alt || "(?!)"})\\b`, "gm"),
				(_, p, n) => `${p}${safe(n)}`,
			)
			// Address materialization (adr / adrp @PAGE / add @PAGEOFF / ldr =sym).
			.replace(
				new RegExp(`^(\\s*(?:adr|adrp)\\s+\\w+,\\s*)(${alt})\\b`, "gm"),
				(_, p, n) => `${p}${safe(n)}`,
			)
			.replace(new RegExp(`\\b(${alt})(@PAGE(?:OFF)?)`, "g"), (_, n, s) => `${safe(n)}${s}`)
			.replace(
				new RegExp(`^(\\s*ldr\\s+\\w+,\\s*=)(${alt})\\b`, "gm"),
				(_, p, n) => `${p}${safe(n)}`,
			)
			.replace(new RegExp(`^(\\s*\\.quad\\s+)(${alt})$`, "gm"), (_, p, n) => `${p}${safe(n)}`)
	);
}
