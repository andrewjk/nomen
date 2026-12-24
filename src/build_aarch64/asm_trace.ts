/**
 * Trace hooks (`--trace`, see build_common/trace.ts).
 *
 * Runs over the finished assembly, after every optimization pass: at a traced
 * function's label it calls nomen_trace_enter_a64, and before every way out
 * nomen_trace_leave_a64. The ways out are `ret`, a jump to another function
 * (a tail call: the callee then counts as called by this function's caller),
 * and a jump back to its own label (a self tail call: one call ends and the
 * next begins).
 *
 * The hooks save every register but x0 and x30 themselves
 * (src/trace_runtime.c), so any value may be live across one: arguments on
 * the way in, results on the way out, and what a caller keeps in a
 * caller-saved register because it knows this callee leaves it alone
 * (asm_call_clobbers.ts). The flags are never live at a function's edges.
 */

import { is_conditional_branch, is_unconditional_exit, line_op } from "./asm_classify.ts";
import { function_end, function_names } from "./asm_function_extent.ts";

const LABEL_RE = /^([\w.$]+):$/;
const DATA_RE = /^(?:[\w.$]+:\s*)?\.(?:quad|word|hword|byte|double|float|asciz|ascii|space|zero)\b/;

const strip = (line: string): string => {
	const c = line.indexOf("//");
	return (c < 0 ? line : line.slice(0, c)).trim();
};

function hook(target: string, site: string): string[] {
	return [
		"stp x0, x30, [sp, #-16]!",
		`adrp x0, ${site}@PAGE`,
		`add x0, x0, ${site}@PAGEOFF`,
		`bl ${target}`,
		"ldp x0, x30, [sp], #16",
	];
}

/** `functions` maps each traced function's label to the name to report. */
export function trace_functions_lines(input: string[], functions: Map<string, string>): string[] {
	const out: string[] = [];
	const sites: string[] = [];
	const names = function_names(input);
	for (let i = 0; i < input.length; i++) {
		const label = LABEL_RE.exec(strip(input[i]))?.[1];
		const name = label && traced_name(label, functions);
		if (!name) {
			out.push(input[i]);
			continue;
		}
		const end = function_end(input, i, names);
		const site = `_nomen_trace_site_${sites.length}`;
		sites.push(name);
		trace_function_unit(input.slice(i, end), site, out);
		i = end - 1;
	}
	if (sites.length === 0) return input;
	out.push(".data");
	sites.forEach((name, n) => {
		out.push(
			".p2align 3",
			`_nomen_trace_site_${n}:`,
			`.quad _nomen_trace_name_${n}`,
			".quad 0",
			`_nomen_trace_name_${n}: .asciz ${JSON.stringify(name)}`,
		);
	});
	out.push(".text");
	return out;
}

/** A label may have gained a prefix: `_main` and Mach-O's `L` names
 *  (asm_macho_labels.ts), or a name like a register's (asm_register_labels.ts). */
function traced_name(label: string, functions: Map<string, string>): string | undefined {
	return functions.get(label) ?? functions.get(label.replace(/^(?:__nm_|_)/, ""));
}

function trace_function_unit(unit: string[], site: string, out: string[]): void {
	const inside = new Set<string>();
	for (let i = 1; i < unit.length; i++) {
		const m = LABEL_RE.exec(strip(unit[i]));
		if (m) inside.add(m[1]);
	}
	const leaves = (target: string): boolean => !inside.has(target) && !/^\d+[bf]$/.test(target);
	const leave = hook("_nomen_trace_leave_a64", site);

	out.push(unit[0], ...hook("_nomen_trace_enter_a64", site));
	// Conditional jumps out go through a stub after the function.
	const stubs: string[] = [];
	let falls_through = true;
	for (const line of unit.slice(1)) {
		const op = line_op(line);
		if (!op) {
			const code = strip(line);
			if (LABEL_RE.test(code)) falls_through = true;
			else if (DATA_RE.test(code)) falls_through = false;
			out.push(line);
			continue;
		}
		const target = strip(line)
			.split(/[\s,]+/)
			.pop()!;
		if (is_conditional_branch(op) && leaves(target)) {
			const stub = `${site.slice(1)}_exit_${stubs.length}`;
			const code = strip(line);
			out.push(`${code.slice(0, code.length - target.length)}L${stub}`);
			stubs.push(`L${stub}:`, ...leave, `b ${target}`);
		} else {
			if (op === "ret" || op === "br" || (op === "b" && leaves(target))) out.push(...leave);
			out.push(line);
		}
		falls_through = !is_unconditional_exit(op);
	}
	// Running on into the next function is a way out too.
	if (falls_through) {
		out.push(...leave);
		if (stubs.length > 0) {
			out.push(`b L${site.slice(1)}_next`);
			stubs.push(`L${site.slice(1)}_next:`);
		}
	}
	out.push(...stubs);
}
