import type BuildStatus from "../build_c/BuildStatus.ts";
import type { AsmVarLocation, DebugState } from "../build_common/debug_info.ts";
import { get_built_in_type } from "../built_in_types.ts";
import type Type from "../nodes/Type.ts";
import { get_field_offset, get_struct_size, layout_fields } from "./utils/struct_layout.ts";

/**
 * AArch64 debug-info post-pass (docs/DEBUGGING.md). Runs on the FINAL
 * assembly text, after every optimization pass and validator, so nothing
 * downstream has to understand the directives it adds:
 *
 * - `.file N "<abs path>.nm"` for every source file the emitter's `.loc`
 *   directives reference (prepended; `.loc` lines come from the emitter).
 * - `.cfi_startproc` / `.cfi_endproc` around every function, with CFA rules
 *   derived from its prologue (`stp`/`str` pushes, `sub sp`, `mov x29, sp`)
 *   so lldb can unwind (`bt`) through Nomen frames.
 * - A DWARF 4 compile unit (`.debug_abbrev` / `.debug_info`): without one
 *   the line table the assembler builds from `.loc` is unreachable. One
 *   `DW_TAG_subprogram` per function names it and records its `.nm`
 *   declaration line.
 * - Variables: the emitter tags each statement's `.loc` with an id
 *   (`// nm_s<id>`) and samples where every user variable lives at that
 *   point (a register allocation, else its `[x29, #off]` frame slot). The
 *   ids become address labels here, and each variable gets a DWARF
 *   location list over the statement ranges — so `frame variable` reads the
 *   right place even while the register allocator holds a value in a
 *   register. Scalars, strings and value structs are typed; the rest are
 *   left out (FOLLOWUP.md).
 */

interface FunctionRange {
	label: string;
	/** Index of the label line. */
	start: number;
	/** Index of the last line belonging to the function. */
	end: number;
}

const SECTION_SWITCH_RE =
	/^\.(data|text|bss|const|cstring|literal\d+|section|const_data|zerofill|rodata)\b/;
const DATA_LABEL_RE =
	/^([A-Za-z_$][\w.$]*):\s*\.(asciz|ascii|quad|double|byte|word|long|short|space|zero|float|int)\b/;

/** Symbol-attribute directives (`.globl f`, `.private_extern f`, …): they
 *  name a real symbol, never a temporary. */
const SYMBOL_DIRECTIVE_RE =
	/^\.(?:globl|global|private_extern|weak_definition|weak_reference|weak|hidden|protected|alt_entry|no_dead_strip)\s+([^\s,]+)/;

/** Whether a section switch enters executable code. */
function is_text_section(t: string): boolean {
	return t === ".text" || /^\.section\s+__TEXT,__text\b/.test(t) || /^\.section\s+\.text\b/.test(t);
}

function strip(line: string): string {
	const i = line.indexOf("//");
	return (i === -1 ? line : line.slice(0, i)).trim();
}

function find_functions(lines: string[], local: string): FunctionRange[] {
	const stripped = lines.map(strip);
	const bl_targets = new Set<string>();
	for (const t of stripped) {
		const m = /^bl\s+([A-Za-z_$][\w.$]*)$/.exec(t);
		if (m) bl_targets.add(m[1]);
	}
	const starts: { label: string; start: number }[] = [];
	let in_text = true;
	for (let i = 0; i < stripped.length; i++) {
		if (SECTION_SWITCH_RE.test(stripped[i])) in_text = is_text_section(stripped[i]);
		const m = /^([A-Za-z_$][\w.$]*):$/.exec(stripped[i]);
		if (!m || !in_text) continue;
		const name = m[1];
		if (name.startsWith(".") || name.startsWith(local) || name.startsWith("l_")) continue;
		// Walk back over the label's symbol directives (`.globl f`,
		// `.private_extern f`, `.weak_definition f`) to its alignment.
		let marker = false;
		for (let j = i - 1; j >= 0; j--) {
			const t = stripped[j];
			if (!t) continue;
			const sym = SYMBOL_DIRECTIVE_RE.exec(t);
			if (sym) {
				if (sym[1] === name) marker = true;
				continue;
			}
			if (t.startsWith(".p2align") || t === ".text") marker = true;
			break;
		}
		if (marker || bl_targets.has(name)) starts.push({ label: name, start: i });
	}
	const ranges: FunctionRange[] = [];
	for (let k = 0; k < starts.length; k++) {
		const limit = k + 1 < starts.length ? starts[k + 1].start : stripped.length;
		let end = starts[k].start;
		for (let i = starts[k].start + 1; i < limit; i++) {
			const t = stripped[i];
			if (SECTION_SWITCH_RE.test(t)) break;
			const dm = DATA_LABEL_RE.exec(t);
			if (dm && !dm[1].startsWith(local)) break;
			if (!t || t.startsWith(".p2align") || SYMBOL_DIRECTIVE_RE.test(t) || t.startsWith(".loc")) {
				continue;
			}
			end = i;
		}
		ranges.push({ label: starts[k].label, start: starts[k].start, end });
	}
	return ranges;
}

const SAVE_REG_RE = /^(x(?:19|2[0-8]|29|30)|fp|lr)$/;

function cfi_reg(r: string): string | undefined {
	if (r === "fp") r = "x29";
	if (r === "lr") r = "x30";
	return SAVE_REG_RE.test(r) ? "w" + r.slice(1) : undefined;
}

/**
 * CFI directives keyed by the line index they follow, derived from the
 * prologue that starts at `start + 1`.
 */
function prologue_cfi(lines: string[], range: FunctionRange): Map<number, string[]> {
	const out = new Map<number, string[]>();
	let cfa = 0;
	const add = (i: number, d: string) => {
		const list = out.get(i) ?? [];
		list.push(d);
		out.set(i, list);
	};
	for (let i = range.start + 1, n = 0; i <= range.end && n < 200; i++) {
		const t = strip(lines[i]).replace(/\s+/g, " ");
		if (!t || t.startsWith(".") || /^[\w.$]+ = [\w.$]+$/.test(t)) continue;
		if (t.endsWith(":")) break;
		n++;
		let m = /^stp (\w+), (\w+), \[sp, #-(\d+)\]!$/.exec(t);
		if (m) {
			cfa += Number(m[3]);
			add(i, `.cfi_def_cfa_offset ${cfa}`);
			const a = cfi_reg(m[1]);
			const b = cfi_reg(m[2]);
			if (a) add(i, `.cfi_offset ${a}, -${cfa}`);
			if (b) add(i, `.cfi_offset ${b}, -${cfa - 8}`);
			continue;
		}
		m = /^str (\w+), \[sp, #-(\d+)\]!$/.exec(t);
		if (m) {
			cfa += Number(m[2]);
			add(i, `.cfi_def_cfa_offset ${cfa}`);
			const a = cfi_reg(m[1]);
			if (a) add(i, `.cfi_offset ${a}, -${cfa}`);
			continue;
		}
		m = /^sub sp, sp, #(\d+)$/.exec(t);
		if (m) {
			cfa += Number(m[1]);
			add(i, `.cfi_def_cfa_offset ${cfa}`);
			continue;
		}
		if (/^mov (x29|fp), sp$/.test(t)) {
			add(i, `.cfi_def_cfa w29, ${cfa}`);
			break;
		}
		m = /^add (?:x29|fp), sp, #(\d+)$/.exec(t);
		if (m) {
			add(i, `.cfi_def_cfa w29, ${cfa - Number(m[1])}`);
			break;
		}
		// Anything else that moves sp, transfers control or redefines x29
		// ends what the prologue analysis can describe.
		if (
			/\bsp\b.*\]!|\[sp\], #|^\w+ sp,|^(b|bl|blr|br|ret|cbz|cbnz|b\.\w+)\b|^\w+ (x29|fp),/.test(t)
		) {
			break;
		}
	}
	return out;
}

/**
 * Mach-O folds a label difference (`.long A-B`, the DWARF ranges) to a
 * constant only when no non-temporary symbol lies between A and B. The
 * emitter's `.`-prefixed local labels (`.for_0`, `.return_1`) and raw
 * library asm's internal labels (`end_0`) are ordinary symbols there, so
 * rename every label that no symbol directive names (`.globl`,
 * `.private_extern`, `.weak_definition`, …) and that is not a function
 * entry to an assembler temporary (`L` prefix) — definitions and references
 * alike. Behavior is unchanged; the labels simply leave the symbol table.
 */
function make_labels_temporary(lines: string[], entries: Set<string>): void {
	const defined = new Set<string>();
	const exported = new Set<string>();
	for (const line of lines) {
		const m = /^\s*([A-Za-z_.$][\w.$]*):/.exec(line);
		if (m) defined.add(m[1]);
		// Symbol-attribute directives need a real (non-temporary) symbol.
		const g = SYMBOL_DIRECTIVE_RE.exec(line.trim());
		if (g) exported.add(g[1]);
	}
	for (const name of defined) {
		if (exported.has(name) || entries.has(name) || /^(L|l_)/.test(name)) defined.delete(name);
	}
	if (!defined.size) return;
	const token = /(^|[^\w.$])([A-Za-z_.$][\w.$]*)/g;
	for (let i = 0; i < lines.length; i++) {
		// Quoted strings (`.asciz "end_0"`) keep their text.
		lines[i] = lines[i]
			.split(/("(?:[^"\\]|\\.)*")/)
			.map((part, j) =>
				j % 2
					? part
					: part.replace(token, (whole, pre: string, name: string) =>
							defined.has(name) ? `${pre}Lnm${name.startsWith(".") ? "" : "_"}${name}` : whole,
						),
			)
			.join("");
	}
}

function uleb(value: number): number[] {
	const bytes: number[] = [];
	do {
		let byte = value & 0x7f;
		value >>>= 7;
		if (value !== 0) byte |= 0x80;
		bytes.push(byte);
	} while (value !== 0);
	return bytes;
}

function sleb(value: number): number[] {
	const bytes: number[] = [];
	for (;;) {
		const byte = value & 0x7f;
		value >>= 7;
		const done = (value === 0 && (byte & 0x40) === 0) || (value === -1 && (byte & 0x40) !== 0);
		bytes.push(done ? byte : byte | 0x80);
		if (done) return bytes;
	}
}

const bytes = (list: number[]): string[] => list.map((b) => `.byte ${b}`);

function asciz(s: string): string {
	return `.asciz "${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** DWARF location expression for a sampled variable location. */
function location_expr(loc: AsmVarLocation): number[] | undefined {
	if ("slot" in loc) return [0x91, ...sleb(loc.slot)]; // DW_OP_fbreg
	const m = /^([xwd])(\d+)$/.exec(loc.reg);
	if (!m) return undefined;
	const n = Number(m[2]);
	if (m[1] === "d") return [0x90, ...uleb(64 + n)]; // DW_OP_regx v<n>
	return n <= 31 ? [0x50 + n] : undefined; // DW_OP_reg<n>
}

type DwarfType =
	| { kind: "base"; name: string; encoding: number; size: number }
	| { kind: "struct"; name: string; size: number; members: DwarfMember[] }
	| { kind: "pointer"; to: string };

interface DwarfMember {
	name: string;
	offset: number;
	type: string;
}

/**
 * The type table: Nomen types described for the debugger, keyed by a stable
 * name. Built lazily as variables reference them.
 */
class TypeTable {
	types = new Map<string, DwarfType>();

	constructor(private status: BuildStatus) {}

	/** Key of the described type, or undefined when it can't be described. */
	describe(type: Type): string | undefined {
		if (type.is_array || type.is_view || type.is_ref || type.is_pointer) return undefined;
		if (type.is_nullable || type.type_args?.length || type.tuple_types?.length) return undefined;
		return this.named(type.name);
	}

	private named(name: string): string | undefined {
		if (this.types.has(name)) return name;
		const builtin = get_built_in_type(name);
		if (builtin) {
			if (builtin.kind === "string") return this.string_type();
			if (builtin.kind === "func" || !builtin.bytes) return undefined;
			const encoding =
				builtin.kind === "float"
					? 0x04 // DW_ATE_float
					: builtin.kind === "bool"
						? 0x02 // DW_ATE_boolean
						: builtin.kind === "char"
							? 0x08 // DW_ATE_unsigned_char
							: builtin.signed
								? 0x05 // DW_ATE_signed
								: 0x07; // DW_ATE_unsigned
			this.types.set(name, { kind: "base", name, encoding, size: builtin.bytes });
			return name;
		}
		const struct = this.status.structs.find((s) => s.name === name);
		if (!struct || struct.is_generic || struct.is_simple_type) return undefined;
		const desc: DwarfType = {
			kind: "struct",
			name,
			size: get_struct_size(name, this.status),
			members: [],
		};
		// Registered before the members so self-referencing fields resolve.
		this.types.set(name, desc);
		for (const field of layout_fields(struct, this.status)) {
			if (!field.type) continue;
			const member_type = this.describe(field.type);
			if (!member_type) continue;
			desc.members.push({
				name: field.name,
				offset: get_field_offset(name, field.name, this.status),
				type: member_type,
			});
		}
		if (!struct.is_class) return name;
		const ptr = `${name}*`;
		this.types.set(ptr, { kind: "pointer", to: name });
		return ptr;
	}

	private string_type(): string {
		if (!this.types.has("string")) {
			this.types.set("%char", { kind: "base", name: "char", encoding: 0x06, size: 1 });
			this.types.set("%char*", { kind: "pointer", to: "%char" });
			this.types.set("%len", { kind: "base", name: "long", encoding: 0x05, size: 8 });
			this.types.set("string", {
				kind: "struct",
				name: "string",
				size: 16,
				members: [
					{ name: "ptr", offset: 0, type: "%char*" },
					{ name: "len", offset: 8, type: "%len" },
				],
			});
		}
		return "string";
	}
}

interface Subprogram {
	id: number;
	name: string;
	file?: number;
	line?: number;
	vars: { name: string; is_param: boolean; type: string; loclist: string }[];
}

export function add_aarch64_debug_info(
	code: string,
	state: DebugState,
	generated_file: string,
	status: BuildStatus,
): string {
	const platform = status.platform;
	const mach_o = !platform || platform === "macos" || platform === "ios";
	const local = mach_o ? "L" : ".L";
	const lines = code.split("\n");
	if (mach_o) {
		const entries = new Set(find_functions(lines, local).map((f) => f.label));
		make_labels_temporary(lines, entries);
	}
	const functions = find_functions(lines, local);
	if (!functions.length) return code;

	// Every function opens with an explicit `.loc`: a recorded Nomen
	// function at its declaration line, anything else (runtime helpers, raw
	// library routines) at line 0 ("no source") so it never inherits the
	// previous function's last statement line.
	if (!state.files.size) state.files.set(state.map.entry_file, 1);
	const entry_file = 1;

	// Statement ids → the first line carrying them (unrolling may duplicate
	// a statement; later copies stay unlabelled).
	const statement_lines = new Map<number, number>();
	for (let i = 0; i < lines.length; i++) {
		const m = /^\s*\.loc\b.*\/\/ nm_s(\d+)\s*$/.exec(lines[i]);
		if (m && !statement_lines.has(Number(m[1]))) statement_lines.set(Number(m[1]), i);
	}

	const after = new Map<number, string[]>();
	const before = new Map<number, string[]>();
	const push = (map: Map<number, string[]>, i: number, items: string[]) => {
		const list = map.get(i) ?? [];
		list.push(...items);
		map.set(i, list);
	};
	for (const [id, i] of statement_lines) push(before, i, [`${local}nm_s${id}:`]);

	const types = new TypeTable(status);
	const loc_lists: string[] = [];
	const subprograms: Subprogram[] = [];
	functions.forEach((range, id) => {
		const record = state.functions.get(range.label);
		const begin = `${local}nm_fbeg${id}`;
		const end = `${local}nm_fend${id}`;
		const loc = record ? `.loc ${record.file} ${record.line} 0` : `.loc ${entry_file} 0 0`;
		push(after, range.start, [begin + ":", ".cfi_startproc", loc]);
		for (const [i, items] of prologue_cfi(lines, range)) push(after, i, items);
		push(after, range.end, [end + ":", ".cfi_endproc"]);
		const sp: Subprogram = {
			id,
			name: record?.name ?? range.label.replace(/^_/, ""),
			file: record?.file,
			line: record?.line,
			vars: [],
		};
		subprograms.push(sp);
		if (!record) return;

		// The function's statements in physical order (passes may have
		// dropped some), each covering the code up to the next one.
		const samples = record.samples
			.map((s) => ({ ...s, line: statement_lines.get(s.id) }))
			.filter((s) => s.line !== undefined && s.line > range.start && s.line <= range.end)
			.sort((a, b) => a.line! - b.line!);
		for (const [name, type] of record.types) {
			const type_key = types.describe(type);
			if (!type_key) continue;
			const entries: string[] = [];
			for (let k = 0; k < samples.length; k++) {
				const where = samples[k].locs.get(name);
				if (!where) continue;
				const expr = location_expr(where);
				if (!expr) continue;
				const from = `${local}nm_s${samples[k].id}`;
				const to = k + 1 < samples.length ? `${local}nm_s${samples[k + 1].id}` : end;
				entries.push(`.quad ${from}-${begin}`, `.quad ${to}-${begin}`);
				entries.push(`.short ${expr.length}`, ...bytes(expr));
			}
			if (!entries.length) continue;
			const label = `${local}nm_loc${loc_lists.length}`;
			// A base-address selection entry makes the ranges function-relative:
			// a difference against the CU's first function would cross other
			// functions' symbols, which Mach-O cannot fold to a constant.
			loc_lists.push(label + ":", ".quad -1", `.quad ${begin}`, ...entries, ".quad 0", ".quad 0");
			sp.vars.push({ name, is_param: record.params.has(name), type: type_key, loclist: label });
		}
	});

	const out: string[] = [];
	for (const [file, n] of [...state.files].sort((a, b) => a[1] - b[1])) {
		out.push(`.file ${n} "${file.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`);
	}
	for (let i = 0; i < lines.length; i++) {
		const b = before.get(i);
		if (b) out.push(...b);
		out.push(lines[i]);
		const a = after.get(i);
		if (a) out.push(...a);
	}

	out.push(...debug_sections(state, subprograms, types, loc_lists, generated_file, mach_o, local));
	return out.join("\n") + "\n";
}

function debug_sections(
	state: DebugState,
	subprograms: Subprogram[],
	types: TypeTable,
	loc_lists: string[],
	generated_file: string,
	mach_o: boolean,
	local: string,
): string[] {
	const section = (name: string) =>
		mach_o ? `.section __DWARF,__${name},regular,debug` : `.section .${name},"",@progbits`;
	const DW_FORM_addr = 0x01;
	const DW_FORM_data1 = 0x0b;
	const DW_FORM_data2 = 0x05;
	const DW_FORM_data4 = 0x06;
	const DW_FORM_string = 0x08;
	const DW_FORM_udata = 0x0f;
	const DW_FORM_ref4 = 0x13;
	const DW_FORM_sec_offset = 0x17;
	const DW_FORM_exprloc = 0x18;
	const DW_FORM_flag_present = 0x19;
	const abbrev = (code: number, tag: number, children: boolean, attrs: [number, number][]) => {
		const out = [code, tag, children ? 1 : 0];
		for (const [a, f] of attrs) out.push(a, f);
		out.push(0, 0);
		return bytes(out);
	};
	const variable_attrs: [number, number][] = [
		[0x03, DW_FORM_string], // name
		[0x49, DW_FORM_ref4], // type
		[0x02, DW_FORM_sec_offset], // location (loclist)
	];
	const a: string[] = [section("debug_abbrev"), `${local}nm_abbrev:`];
	a.push(
		...abbrev(1, 0x11, true, [
			[0x25, DW_FORM_string], // producer
			[0x13, DW_FORM_data2], // language
			[0x03, DW_FORM_string], // name
			[0x1b, DW_FORM_string], // comp_dir
			[0x10, DW_FORM_sec_offset], // stmt_list
			[0x11, DW_FORM_addr], // low_pc
			[0x55, DW_FORM_sec_offset], // ranges
		]),
		...abbrev(2, 0x2e, true, [
			[0x11, DW_FORM_addr],
			[0x12, DW_FORM_data4],
			[0x40, DW_FORM_exprloc], // frame_base
			[0x03, DW_FORM_string],
			[0x3a, DW_FORM_udata], // decl_file
			[0x3b, DW_FORM_udata], // decl_line
			[0x3f, DW_FORM_flag_present], // external
		]),
		...abbrev(3, 0x2e, false, [
			[0x11, DW_FORM_addr],
			[0x12, DW_FORM_data4],
			[0x40, DW_FORM_exprloc],
			[0x03, DW_FORM_string],
			[0x3f, DW_FORM_flag_present],
		]),
		...abbrev(4, 0x34, false, variable_attrs), // DW_TAG_variable
		...abbrev(5, 0x05, false, variable_attrs), // DW_TAG_formal_parameter
		...abbrev(6, 0x24, false, [
			[0x03, DW_FORM_string],
			[0x3e, DW_FORM_data1], // encoding
			[0x0b, DW_FORM_data1], // byte_size
		]),
		...abbrev(7, 0x13, true, [
			[0x03, DW_FORM_string],
			[0x0b, DW_FORM_udata], // byte_size
		]),
		...abbrev(8, 0x0d, false, [
			[0x03, DW_FORM_string],
			[0x49, DW_FORM_ref4],
			[0x38, DW_FORM_udata], // data_member_location
		]),
		...abbrev(9, 0x0f, false, [
			[0x49, DW_FORM_ref4],
			[0x0b, DW_FORM_data1],
		]),
		".byte 0",
	);

	const entry = state.map.entry_file || generated_file;
	const slash = entry.lastIndexOf("/");
	const comp_dir = slash > 0 ? entry.slice(0, slash) : ".";
	const info_base = `${local}nm_info`;
	const type_label = new Map<string, string>();
	[...types.types.keys()].forEach((key, i) => type_label.set(key, `${local}nm_ty${i}`));
	const ref = (key: string) => `.long ${type_label.get(key)}-${info_base}`;
	const info: string[] = [section("debug_info"), `${info_base}:`];
	info.push(
		`.long ${local}nm_info_end-${local}nm_info_start`,
		`${local}nm_info_start:`,
		".short 4",
		mach_o ? ".long 0" : `.long ${local}nm_abbrev`,
		".byte 8",
		".byte 1",
		asciz("nomen"),
		// DW_LANG_C99: lldb's expression evaluator treats the frames as C.
		".short 0x000c",
		asciz(entry),
		asciz(comp_dir),
		mach_o ? ".long 0" : `.long ${local}nm_line_start`,
		// low_pc 0 plus a range list of the subprograms: a CU-wide
		// high_pc span would cross function symbols, which Mach-O cannot
		// fold into a constant, while absolute range entries just relocate.
		".quad 0",
		mach_o ? ".long 0" : `.long ${local}nm_ranges`,
	);
	const loc_base = `${local}nm_debug_loc`;
	for (const sp of subprograms) {
		info.push(sp.line !== undefined ? ".byte 2" : ".byte 3");
		info.push(`.quad ${local}nm_fbeg${sp.id}`);
		info.push(`.long ${local}nm_fend${sp.id}-${local}nm_fbeg${sp.id}`);
		// DW_OP_reg29: the frame base is x29 (sp after the prologue).
		info.push(".byte 1", ".byte 0x6d");
		info.push(asciz(sp.name));
		if (sp.line === undefined) continue;
		info.push(...bytes(uleb(sp.file ?? 1)), ...bytes(uleb(sp.line)));
		for (const v of sp.vars) {
			info.push(v.is_param ? ".byte 5" : ".byte 4", asciz(v.name), ref(v.type));
			info.push(mach_o ? `.long ${v.loclist}-${loc_base}` : `.long ${v.loclist}`);
		}
		info.push(".byte 0");
	}
	for (const [key, t] of types.types) {
		info.push(`${type_label.get(key)}:`);
		if (t.kind === "base") {
			info.push(".byte 6", asciz(t.name), `.byte ${t.encoding}`, `.byte ${t.size}`);
		} else if (t.kind === "pointer") {
			info.push(".byte 9", ref(t.to), ".byte 8");
		} else {
			info.push(".byte 7", asciz(t.name), ...bytes(uleb(t.size)));
			for (const m of t.members) {
				info.push(".byte 8", asciz(m.name), ref(m.type), ...bytes(uleb(m.offset)));
			}
			info.push(".byte 0");
		}
	}
	info.push(".byte 0", `${local}nm_info_end:`);
	const loc = [section("debug_loc"), `${loc_base}:`, ...loc_lists];
	const ranges = [section("debug_ranges"), `${local}nm_ranges:`];
	for (const sp of subprograms) {
		ranges.push(`.quad ${local}nm_fbeg${sp.id}`, `.quad ${local}nm_fend${sp.id}`);
	}
	ranges.push(".quad 0", ".quad 0");
	const line = [section("debug_line"), `${local}nm_line_start:`];
	return ["", ...a, ...info, ...loc, ...ranges, ...line];
}
