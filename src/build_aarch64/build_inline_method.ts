import type BuildStatus from "../build_c/BuildStatus.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { is_float_type } from "../built_in_types.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import type ParameterNode from "../nodes/ParameterNode.ts";
import RawNode from "../nodes/RawNode.ts";
import StructNode from "../nodes/StructNode.ts";
import { build_body_with_cursor } from "./emit_nir.ts";
import { extract_nomen_naked_asm } from "./naked_inline.ts";
import { asm_code_len, emit_asm } from "./utils/code_buffer.ts";
import { emit_owning_buffer_inline_aarch64 } from "./utils/owning_buffer_specialize.ts";
import { install_raw_reload_plan, type RawParamReloadLine } from "./utils/raw_reload.ts";
import { allocate_stack_space } from "./utils/stack_var.ts";
import { emit_owning_array_string_specialize } from "./utils/string_pair.ts";
import { get_enum_sret_size } from "./utils/struct_layout.ts";

let inline_counter = 0;

/**
 * Whether `param` is a mutable (`var`, or a monomorphized `mv T`) param
 * whose value arrives BY VALUE in its ABI register: a scalar, pointer or
 * data-less enum — not a struct/class/trait/enum-with-data (those arrive as
 * an address and keep the callee-saved register path), a `ref`, an array or
 * a nullable/view pair.
 *
 * The read/write emitters treat a name that is both in
 * function_param_regs and function_param_vars as POINTER-TO-STORAGE
 * (`ldr x0, [reg]`), so such a param must not be parked by value in a
 * register: the splice homes it in a frame slot instead, exactly as the
 * standalone prologue (build_function_node) homes every scalar param —
 * reads load the slot and writes stay local to the splice.
 */
function is_by_value_var_param(param: ParameterNode, status: BuildStatus): boolean {
	if (param.declaration !== "var" || param.is_self_param || param.is_variadic) return false;
	const t = param.type;
	if (!t || t.is_ref || t.is_array || t.is_nullable || t.is_view) return false;
	if (t.name === "string") return false;
	if (structs_named(status.structs, t.name).find((s) => !s.is_simple_type)) return false;
	if (status.traits.find((tr) => tr.name === t.name)) return false;
	if (status.enums.find((e) => e.name === t.name && e.has_associated_data)) return false;
	return true;
}

/**
 * Home a by-value `var` param (is_by_value_var_param) in a fresh 8-byte
 * frame slot and return its offset. The slot is always a full, aligned
 * word holding the whole register: the body's reads load the declared
 * width, and its writes may store either the declared width or a full word
 * (the assignment emitter sizes a param store without a declaration as 8
 * bytes), so a narrower slot would take a misaligned or overlapping store.
 */
function home_by_value_var_param(
	param: ParameterNode,
	reg: string,
	status: BuildStatus,
	inline_reloads: RawParamReloadLine[],
): number {
	const offset = allocate_stack_space(status, 8, 8);
	status.stack_offsets!.set(param.name, offset);
	emit_asm(status, `str ${reg}, [x29, #${offset}]\n`);
	inline_reloads.push({ reg, asm: `ldr ${reg}, [x29, #${offset}]` });
	status.function_param_vars!.add(param.name);
	return offset;
}

export function reset_inline_counter() {
	inline_counter = 0;
}

/** The stack of method splices currently being emitted (ASM_PLAN_7
 *  tranche 7): a nested call to the method being spliced — recursion —
 *  must take the `bl` path, or the splice would recurse at compile time.
 *  Keyed `Struct.method`; splice discipline is single-entry (a method
 *  never splices into itself transitively either). */
const active_splices = new Set<string>();

export function inline_splice_active(struct_name: string, func_name: string): boolean {
	return active_splices.has(`${struct_name}.${func_name}`);
}

/** How many inline splices are currently open (build_access_node passes
 *  this to is_auto_inline_method as the admission depth, so the emit-time
 *  chain cap agrees with the plan-time recursion). */
export function inline_splice_depth(): number {
	return active_splices.size;
}

export function begin_inline_splice(struct_name: string, func_name: string): void {
	active_splices.add(`${struct_name}.${func_name}`);
}

export function end_inline_splice(struct_name: string, func_name: string): void {
	active_splices.delete(`${struct_name}.${func_name}`);
}

function is_raw_only(func: FunctionNode): boolean {
	return func.statements.every((s) => s.node_type === "raw");
}

function extract_aarch64_asm(func: FunctionNode): string {
	let asm = "";
	for (const stmt of func.statements) {
		const raw = stmt as RawNode;
		if (raw.value) {
			if (asm) asm += "\n";
			asm += raw.value;
		}
	}
	return asm;
}

function count_x19_reads(asm: string): number {
	// Count real instruction operands only — asm comments (e.g. the
	// `// x19 = self` prologue notes in core raw bodies) mention registers
	// without reading them.
	const code = asm
		.split("\n")
		.map((l) => l.replace(/\/\/.*$/, ""))
		.join("\n");
	const matches = code.match(/\bx19\b/g);
	return matches ? matches.length : 0;
}

/**
 * Call-site self-marshal elision (ASM_PLAN_2 tranche F): a raw-only
 * inline method whose body never reads self — no `x19`, and `x0` only
 * ever as a write-destination — needs neither the call-site's
 * `str x0, [sp], …` self spill, its restore, nor a receiver in x0 at
 * all (BigInt `mul_wide_hi`/`get_at`/`set_at`/`div128`). Stores keep
 * x0 out of the dest-only treatment (`str x0, [x1]` READS x0); a line
 * mentioning x0 anywhere besides a single leading destination operand
 * counts as a read.
 */
export function naked_inline_skips_self(func: FunctionNode): boolean {
	if (!is_raw_only(func)) return false;
	const asm = extract_aarch64_asm(func);
	if (/\bx19\b/.test(asm)) return false;
	for (const rawLine of asm.split("\n")) {
		const line = rawLine.replace(/\/\/.*$/, "").trim();
		if (!line || line.endsWith(":") || line.startsWith(".")) continue;
		const count = (line.match(/\bx0\b/g) ?? []).length;
		if (count === 0) continue;
		const mnemonic = line.split(/[\s,]/)[0];
		const first = line.replace(/^\w+\s+/, "");
		const dest_only =
			count === 1 && /^x0\b/.test(first) && mnemonic !== "str" && mnemonic !== "stur";
		if (!dest_only) return false;
	}
	return true;
}

function build_naked_inline(struct_node: StructNode, func: FunctionNode, status: BuildStatus) {
	let asm = extract_aarch64_asm(func);
	const standalone_return_label = `.return_${struct_node.name}_${func.name.replace(/#/g, "")}`;
	asm = asm.replaceAll(`b ${standalone_return_label}`, "");
	build_naked_inline_from_asm(struct_node, func, status, asm);
}

/// Splice a pre-resolved raw-text body (a hand-written `#arch: aarch64`
/// block, or a naked-compiled plain-Nomen body from naked_inline.ts).
function build_naked_inline_from_asm(
	struct_node: StructNode,
	func: FunctionNode,
	status: BuildStatus,
	asm: string,
) {
	// The raw body is written for the standalone convention (x19 = self),
	// but the inline call site holds the receiver in x0. One x19 read can
	// be rewritten to x0 (cheapest); a body that reads x19 several times
	// (e.g. Array.at's per-width load arms) cannot — an arm may read x19
	// after x0 was already clobbered (the struct-element copy arm does
	// `mov x0, x8` first), so a blanket rewrite is unsound. Instead,
	// emulate the standalone prologue at the splice site: save the caller's
	// x19 (callee-saved, possibly holding a live value), install x0 into
	// x19, run the body, restore. A zero-read body needs neither.
	const x19_reads = count_x19_reads(asm);
	let prologue = "";
	let epilogue = "";
	if (x19_reads === 1) {
		asm = asm.replace(/\bx19\b/g, "x0");
	} else if (x19_reads > 1) {
		prologue = `str x19, [sp, #-16]!\nmov x19, x0\n`;
		epilogue = `ldr x19, [sp], #16\n`;
	}

	// Local labels in the raw body (`.L…`) are defined once per emission —
	// splicing the same body at multiple inline sites would define them
	// twice and fail to assemble. Rename every `.L…` token with a per-site
	// suffix (definitions and branch targets alike, consistently).
	// The suffix is `__ni<N>` (not `_<N>`): a bare numeric suffix collides
	// with a SIBLING method's mono-renamed width-arm labels — inlined `at`'s
	// `.L_Array__at_end` at site 1 became `.L_Array__at_end_1`, which is
	// exactly `at_end`'s own `.L_at_end_1` after rename_local_labels. The
	// letter-led `__ni` token is compiler-reserved and can't be produced
	// from a source label by the renamer.
	const site = inline_counter++;
	asm = asm.replace(/(\.L[A-Za-z0-9_]+)/g, `$1__ni${site}`);

	emit_asm(status, prologue + asm + "\n" + epilogue);
}

export default function build_inline_method(
	struct_node: StructNode,
	func: FunctionNode,
	status: BuildStatus,
) {
	// Array<string>'s at/set/first/at_end return or store the fat (ptr, len)
	// pair — specialize before the raw T-generic body would splice a
	// single-word load / sret copy.
	if (process.env.NOMEN_DBG_ARRAY) {
		console.error(`DBG inline_method struct=${struct_node.name} func=${func.name}`);
	}
	if (
		struct_node.name === "Array_string" &&
		["at", "set", "first", "at_end"].includes(func.name) &&
		emit_owning_array_string_specialize(func.name, status, "x0")
	) {
		return;
	}
	// Specialize Buffer_<T> store_T / replace_T for mv value struct
	// elements (deep-copy string fields instead of plain shallow copy).
	if (emit_owning_buffer_inline_aarch64(struct_node, func.name, status)) return;

	const is_self_param = func.params[0]?.is_self_param;
	const self_is_var = is_self_param && func.params[0]?.declaration === "var";
	const needs_x19 = is_self_param && !self_is_var;

	// Raw-only inline funcs (e.g. `Math.sqrt`) emit a fixed asm snippet that
	// references the parameter registers (x0, x1, …) directly — the same
	// registers `build_access_node` already loaded the args into. The general
	// inline path below would needlessly shuffle each param into a callee-saved
	// register (x19/x20/…) that the raw body never reads, adding a
	// save/mv/restore triple per parameter. `build_naked_inline` just emits
	// the raw asm verbatim (with an x19→x0 rewrite when the body references
	// self), so prefer it for every raw-only inline func regardless of whether
	// it has a self parameter.
	if (is_raw_only(func)) {
		build_naked_inline(struct_node, func, status);
		return;
	}
	// Naked expansion of allocation-free leaf bodies (CORE_RAW.md revisit
	// condition): the plain-Nomen body compiles to standalone-convention
	// asm and splices exactly like a hand-written raw block — no param
	// parking, no frame, no slots. Null for anything the whitelist refuses;
	// the general splice below stays the fallback.
	const nomen_naked = extract_nomen_naked_asm(func, struct_node.name, status);
	if (process.env.NAKED_DBG && func.name === "get") {
		console.error("NAKED-DBG", struct_node.name, "→", nomen_naked === null ? "REFUSED" : "OK");
	}
	if (nomen_naked !== null) {
		build_naked_inline_from_asm(struct_node, func, status, nomen_naked);
		return;
	}

	const old_scoped_declarations = status.scoped_declarations;
	const old_stack_offsets = status.stack_offsets;
	const old_param_regs = status.function_param_regs;
	const old_param_vars = status.function_param_vars;
	// The inline body's locals live in a FRESH name→slot map: sharing the
	// caller's map let a body local with the same name as a caller local
	// (e.g. `var JsonNode n` inside the spliced `set_kind` vs the caller's
	// `var int n` node index) overwrite the caller's binding, so the caller
	// reloaded the inline local's slot after the splice. Stack space keeps
	// accumulating through the shared stack_size, so offsets stay unique.
	status.stack_offsets = new Map();
	// The caller's param types must not type-resolve the inlined body's
	// same-named names (see the function_param_types reset below).
	const old_param_types = status.function_param_types;
	const old_local_types = status.function_local_types;
	const old_return_label = status.function_return_label;
	const old_ref_params = status.function_ref_params;
	const old_ref_slot_vars = status.ref_slot_vars;
	const old_struct_return_buffer = status.struct_return_buffer;
	const old_return_buffer_offset = status.return_buffer_stack_offset;
	const old_function_return_type = status.function_return_type;
	const old_inline_return_is_float = status.inline_return_is_float;
	// The spliced body is a `func` block, but not main's: building it inside
	// main must not emit main's exit hook (__nomen_daemon_exit) mid-body.
	const old_entry_main_body = status.entry_main_body;
	status.entry_main_body = false;
	// A float result rides d0 at every spliced return (as it does for an
	// inlined free function, below): the return label copies it to x0 too.
	const method_rt = func.return_type;
	status.inline_return_is_float =
		!!method_rt &&
		is_float_type(method_rt.name) &&
		!method_rt.is_pointer &&
		!method_rt.is_array &&
		!method_rt.is_nullable;
	const old_register_allocations = status.register_allocations;
	// The site-allocation table joins the save/restore set: the splice
	// clears it (the body must not read the caller's per-site register
	// bindings), and a LEAKED clear would strip every later statement in
	// the enclosing function of its planned registers — slot-resident
	// emission for the rest of the body (pidigits receipt: mul_to/div_to
	// loops lost register residency after the first spliced call, +40%
	// at n=20000).
	const old_nir_site_allocs = status.nir_site_allocs;
	// Destination hints are consume-once state owned by the CALL SITE's
	// assignment/declaration (the target's planned register). The spliced
	// body must not see them: its root ops would consume the hint and
	// emit interior temps into the caller's callee-saved target (x23-x28)
	// — clobbering whatever the enclosing loop planned there AND skipping
	// the call's own x0->target writeback (the container-grid hang: the
	// child-walk induction lived in x23; the spliced get's `i + 1`
	// consumed the hint and destroyed it mid-loop). Clear inside; the
	// caller's writeback mov runs after the splice as designed.
	const old_int_dest_hint = status.int_dest_hint;
	const old_float_dest_hint = status.float_dest_hint;
	status.int_dest_hint = undefined;
	status.float_dest_hint = undefined;
	const old_buffer_data_cache = status.buffer_data_cache;
	const old_buffer_fold_cache = status.buffer_fold_cache;
	const old_array_ptr_cache = status.array_ptr_cache;
	// The inline body's returns run emit_heap_slots_cleanup_for_return, which
	// frees EVERY frame on the cleanup stack. On the shared stack that would
	// free the OUTER function's live anchors (double-free once a later inline
	// return walks them again) — an inlined body owns only its own frames, so
	// swap in a fresh stack. `moved` is swapped for the same reason: marks made
	// inside the body must not leak out (and vice versa).
	const old_heap_cleanup_stack = status.heap_cleanup_stack;
	const old_moved = status.moved;
	// Mirror build_inline_function: hide the outer function's enclosing
	// scope frames so the inlined method's returns don't destroy the
	// caller's live locals.
	const old_outer_scope_declarations = status.outer_scope_declarations;
	// The inlined body's returns must be attributed to the INLINED method,
	// not the caller: build_return_node's string-ownership logic keys on
	// current_struct/current_function_name (e.g. borrow normalization
	// strdups a `load_T` borrow when the enclosing function is
	// heap-returning — an inlined `List<string>.at` inside `at_or` used to
	// inherit `at_or`'s classification and strdup twice, leaking one copy).
	// return_assign/join_needs_owned_string belong to the caller's join
	// slot too — the body's returns must not store through them.
	const old_current_struct = status.current_struct;
	const old_current_function_name = status.current_function_name;
	const old_return_assign = status.return_assign;
	const old_join_needs_owned_string = status.join_needs_owned_string;
	// A hoisted receiver/arg temp (`_recv_N`/`_param_N`) attached to a body
	// statement is per-SITE state: each inline emission needs its own copy
	// (own stack slot, own anchor). The per-build dedupe set would emit it
	// only at the first site (the standalone body or an earlier inline),
	// leaving later sites referencing a stack offset that isn't in their
	// swapped stack_offsets map.
	const old_emitted_allocations = status.emitted_allocations;
	// An inlined body's `return` leaves the METHOD, not the caller's
	// `async { }` block: start the nursery depth at the current stack so
	// the return path joins none of the caller's nurseries (joining there
	// waited on — and released — every task spawned so far, each time the
	// method was called inside the block).
	const old_function_nursery_depth = status.function_nursery_depth;
	status.function_nursery_depth = status.nursery_stack?.length ?? 0;
	// An unrolled caller's induction constants name the CALLER's locals:
	// a same-named local in the inlined body (`var int i = pos`) is not
	// the induction. (Arguments still see the copy's value in its home.)
	const old_induction_const = status.induction_const;
	status.induction_const = undefined;

	const return_label = `.inline_ret_${inline_counter++}`;
	status.function_return_label = return_label;

	status.scoped_declarations = [];
	status.outer_scope_declarations = [];
	status.function_return_type = undefined;
	status.struct_return_buffer = undefined;
	status.return_buffer_stack_offset = undefined;
	status.buffer_data_cache = undefined;
	status.buffer_fold_cache = undefined;
	status.array_ptr_cache = undefined;
	status.heap_cleanup_stack = [];
	status.moved = new Set();
	status.current_struct = struct_node;
	status.current_function_name = func.name;
	status.return_assign = undefined;
	status.join_needs_owned_string = undefined;
	status.emitted_allocations = new Set();
	// The caller's whole-function/loop promotions must not be visible inside
	// the inline body: the body's own params and locals can carry the same
	// names, and a read (emit_var_load checks register_allocations FIRST)
	// would grab the caller's register instead of the inline value. Clearing
	// also stops an inline loop promotion from mutating the caller's map
	// without a matching prologue save. The caller's CLAIMED registers stay
	// blocked via callee_saved_regs_used, which the loop pass avoids.
	status.register_allocations = undefined;
	status.nir_site_allocs = undefined;

	if (needs_x19) {
		emit_asm(status, `str x19, [sp, #-16]!\n`);
		emit_asm(status, `mov x19, x0\n`);
	}

	const param_regs = ["x0", "x1", "x2", "x3", "x4", "x5", "x6", "x7"];
	const callee_saved = ["x19", "x20", "x21", "x22"];
	let callee_idx = 0;
	if (needs_x19) {
		callee_idx = 1;
	}
	// Raw `#arch: aarch64` reload plan for a MIXED inline body (see
	// utils/raw_reload.ts): the splice site's x-registers hold the args, and
	// any control flow between the parking below and a raw statement
	// clobbers them. Callee-parked params reload from their register; sp-push
	// params reload from their push slot (statement-level pushes are
	// balanced, so the offsets are fixed across the body).
	const inline_reloads: RawParamReloadLine[] = [];
	const inline_push_slots: { reg: string; push_index: number }[] = [];
	let inline_push_count = needs_x19 ? 1 : 0;

	status.function_param_regs = new Map();
	status.function_param_vars = new Set();
	status.function_ref_params = new Set();
	status.ref_slot_vars = new Set();
	// Inline params live in callee-saved registers / spill slots (never
	// stack_offsets), so an inline body's loops never resolve param types —
	// swap in a FRESH map so the caller's types can't bleed into a
	// same-named name here, then record the INLINED function's own param
	// types: its loop promotion resolves param types through this map, and
	// a typeless float param falls into the ""→int pool default (the
	// mandelbrot mbrot ci/cr receipt, re-entering through this door).
	status.function_param_types = new Map();
	for (const p of func.params) {
		if (p.type) status.function_param_types.set(p.name, p.type);
	}
	// Same isolation for the local-type registry: the body's declares record
	// into a fresh map so the caller's same-named locals can't gate this
	// body's loop promotion (and vice versa).
	status.function_local_types = new Map();

	if (needs_x19) {
		status.function_param_regs.set("self", "x19");
	}
	if (process.env.AMI_HOMES && func.name === "get") {
		console.log(
			`HOMES-DBG get: needs_x19=${needs_x19} self_is_var=${self_is_var} code_tail=${JSON.stringify(status.code.slice(-120))}`,
		);
	}

	const saved_stack_slots: string[] = [];
	// Frame slots homing borrowed `string` params, for the splice-slot marker.
	const homed_slots: number[] = [];
	// ABI register index: a fat `string` param takes two (ptr, len), so the
	// params after it arrive one register further on.
	let abi = 0;

	for (let pi = 0; pi < func.params.length; pi++) {
		const param = func.params[pi];
		const i = abi++;
		if (param.is_self_param && !self_is_var) continue;
		// A borrowed `string` (or `view string`) is homed in a frame slot,
		// exactly as the standalone prologue homes it: the body then reads
		// `s.length` / `s as ptr char` through the slot (the free-function
		// splice does the same).
		if (param.type.name === "string" && !param.type.is_ref && !param.type.is_array) {
			abi++;
			const offset = allocate_stack_space(status, 16, 16);
			status.stack_offsets.set(param.name, offset);
			emit_asm(status, `str ${param_regs[i]}, [x29, #${offset}]\n`);
			emit_asm(status, `str ${param_regs[i + 1]}, [x29, #${offset + 8}]\n`);
			homed_slots.push(offset, offset + 8);
			continue;
		}
		if (is_by_value_var_param(param, status) && i < param_regs.length) {
			homed_slots.push(home_by_value_var_param(param, param_regs[i], status, inline_reloads));
			continue;
		}
		// Enum-with-data args arrive as a pointer to the tag+payload blob —
		// same convention as struct args. A class arg is a heap pointer the
		// body reads as a value, so it stays in the callee-saved register path
		// (don't exclude it — see build_function_node for the full rationale).
		const is_struct_type =
			!!structs_named(status.structs, param.type.name).find((s) => !s.is_simple_type) ||
			!!(param.type.is_array
				? undefined
				: status.enums.find((e) => e.name === param.type.name && e.has_associated_data));
		if (is_struct_type && callee_idx < callee_saved.length) {
			const saved_reg = callee_saved[callee_idx++];
			if (saved_reg !== "x19" || !needs_x19) {
				emit_asm(status, `str ${saved_reg}, [sp, #-16]!\n`);
				inline_push_count++;
			}
			emit_asm(status, `mov ${saved_reg}, ${param_regs[i]}\n`);
			status.function_param_regs.set(param.name, saved_reg);
			if (i < param_regs.length) {
				inline_reloads.push({
					reg: param_regs[i],
					asm: `mov ${param_regs[i]}, ${saved_reg}`,
				});
			}
		} else if (!is_struct_type) {
			if (param.type.is_ref || callee_idx >= callee_saved.length) {
				emit_asm(status, `str ${param_regs[i]}, [sp, #-16]!\n`);
				saved_stack_slots.push(param.name);
				if (i < param_regs.length) {
					inline_push_slots.push({
						reg: param_regs[i],
						push_index: inline_push_count,
					});
				}
				inline_push_count++;
			} else {
				const saved_reg = callee_saved[callee_idx++];
				if (saved_reg !== "x19" || !needs_x19) {
					emit_asm(status, `str ${saved_reg}, [sp, #-16]!\n`);
					inline_push_count++;
				}
				emit_asm(status, `mov ${saved_reg}, ${param_regs[i]}\n`);
				status.function_param_regs.set(param.name, saved_reg);
				if (i < param_regs.length) {
					inline_reloads.push({
						reg: param_regs[i],
						asm: `mov ${param_regs[i]}, ${saved_reg}`,
					});
				}
			}
		}
		if (param.declaration === "var") {
			status.function_param_vars.add(param.name);
		}
		if (param.type.is_ref) {
			status.function_ref_params!.add(param.name);
		}
	}

	// An ARRAY-typed return (`out Array<T>`) is a heap buffer POINTER in x0 —
	// never sret, even when the element type is a struct. An enum-with-data
	// return uses sret like a struct (see build_function_node).
	const return_struct =
		!func.return_type?.is_array &&
		!func.return_type?.is_pointer &&
		(!!structs_named(status.structs, func.return_type?.name).find(
			(s) => !s.is_simple_type && !s.is_class,
		) ||
			get_enum_sret_size(func.return_type?.name, status) !== undefined);
	if (return_struct) {
		status.function_return_type = func.return_type;
		status.struct_return_buffer = "x8";
		// x8 (the caller's sret destination) is caller-saved: any struct-
		// returning call inside the inline body sets its own x8, so spill the
		// incoming value to a frame slot — the return path reloads it before
		// the final struct copy (mirrors the standalone-function prologue).
		const return_buffer_stack_offset = allocate_stack_space(status, 8, 8);
		emit_asm(status, `str x8, [x29, #${return_buffer_stack_offset}]\n`);
		status.return_buffer_stack_offset = return_buffer_stack_offset;
	}

	// Snapshot the code length so the raw-body return-label rewrite below
	// only touches asm emitted for THIS inline body. A whole-buffer
	// replaceAll used to rewrite the standalone version's own return
	// branches (emitted earlier, e.g. `b .return_List_int_at` inside
	// `List_int_at` itself) into jumps to this inline site's label — the
	// standalone function fell into a random caller's code (segfault) —
	// and prefix-mangled sibling labels (`b .return_List_int_at_or` became
	// `b .inline_ret_N_or`, an undefined symbol).
	const code_length_before_body = asm_code_len(status);

	// Finalize the sp-push reloads: at any statement boundary in the body,
	// push #p (0-based) sits at [sp, #16*(total-1-p)].
	for (const entry of inline_push_slots) {
		inline_reloads.push({
			reg: entry.reg,
			asm: `ldr ${entry.reg}, [sp, #${16 * (inline_push_count - 1 - entry.push_index)}]`,
		});
	}
	if (return_struct && status.return_buffer_stack_offset !== undefined) {
		inline_reloads.push({
			reg: "x8",
			asm: `ldr x8, [x29, #${status.return_buffer_stack_offset}]`,
		});
	}
	const old_raw_param_reloads = status.raw_param_reloads;
	install_raw_reload_plan(status, inline_reloads);

	if (homed_slots.length > 0) {
		emit_asm(status, `// splice_slots ${return_label} ${homed_slots.join(" ")}\n`);
	}

	build_body_with_cursor(func, status);

	status.raw_param_reloads = old_raw_param_reloads;

	// A raw block inside a (mixed) inline body may still branch to the
	// function's standalone return label — rewrite those to the inline
	// label. The trailing newline anchors the match so a method whose name
	// extends this one (`at` vs `at_or`) is never caught by prefix.
	const standalone_return_label = `.return_${struct_node.name}_${func.name.replace(/#/g, "")}`;
	const body = status.code.slice(code_length_before_body);
	status.code =
		status.code.slice(0, code_length_before_body) +
		body.replaceAll(`b ${standalone_return_label}\n`, `b ${return_label}\n`);

	emit_asm(status, `${return_label}:\n`);
	// Every spliced return left a float result in d0; call sites read x0 or
	// d0 as they would after a real call, so fill both (`m.kern()` read the
	// last field load's x0 instead of `cell - advance`).
	if (status.inline_return_is_float) emit_asm(status, `fmov x0, d0\n`);

	for (let i = saved_stack_slots.length - 1; i >= 0; i--) {
		emit_asm(status, `add sp, sp, #16\n`);
	}

	for (let ci = callee_idx - 1; ci >= 0; ci--) {
		if (callee_saved[ci] === "x19" && needs_x19) continue;
		emit_asm(status, `ldr ${callee_saved[ci]}, [sp], #16\n`);
	}
	if (needs_x19) {
		emit_asm(status, `ldr x19, [sp], #16\n`);
	}

	status.scoped_declarations = old_scoped_declarations;
	status.function_param_regs = old_param_regs;
	status.function_param_vars = old_param_vars;
	status.function_param_types = old_param_types;
	status.function_local_types = old_local_types;
	status.function_ref_params = old_ref_params;
	status.ref_slot_vars = old_ref_slot_vars;
	status.function_return_label = old_return_label;
	status.stack_offsets = old_stack_offsets;
	status.struct_return_buffer = old_struct_return_buffer;
	status.return_buffer_stack_offset = old_return_buffer_offset;
	status.function_return_type = old_function_return_type;
	status.inline_return_is_float = old_inline_return_is_float;
	status.entry_main_body = old_entry_main_body;
	status.register_allocations = old_register_allocations;
	status.nir_site_allocs = old_nir_site_allocs;
	status.int_dest_hint = old_int_dest_hint;
	status.float_dest_hint = old_float_dest_hint;
	status.buffer_data_cache = old_buffer_data_cache;
	status.buffer_fold_cache = old_buffer_fold_cache;
	status.array_ptr_cache = old_array_ptr_cache;
	status.heap_cleanup_stack = old_heap_cleanup_stack;
	status.moved = old_moved;
	status.outer_scope_declarations = old_outer_scope_declarations;
	status.current_struct = old_current_struct;
	status.current_function_name = old_current_function_name;
	status.return_assign = old_return_assign;
	status.join_needs_owned_string = old_join_needs_owned_string;
	status.emitted_allocations = old_emitted_allocations;
	status.function_nursery_depth = old_function_nursery_depth;
	status.induction_const = old_induction_const;
}

let inline_fn_depth = 0;
const MAX_INLINE_DEPTH = 2;

export function build_inline_function(func: FunctionNode, status: BuildStatus) {
	if (inline_fn_depth >= MAX_INLINE_DEPTH) return false;

	inline_fn_depth++;

	const old_scoped_declarations = status.scoped_declarations;
	const old_stack_offsets = status.stack_offsets;
	const old_param_regs = status.function_param_regs;
	const old_param_vars = status.function_param_vars;
	// The inline body's locals live in a FRESH name→slot map: sharing the
	// caller's map let a body local with the same name as a caller local
	// (e.g. `var JsonNode n` inside the spliced `set_kind` vs the caller's
	// `var int n` node index) overwrite the caller's binding, so the caller
	// reloaded the inline local's slot after the splice. Stack space keeps
	// accumulating through the shared stack_size, so offsets stay unique.
	status.stack_offsets = new Map();
	// The caller's param types must not type-resolve the inlined body's
	// same-named names (see the function_param_types reset below).
	const old_param_types = status.function_param_types;
	const old_local_types = status.function_local_types;
	const old_return_label = status.function_return_label;
	const old_ref_params = status.function_ref_params;
	const old_ref_slot_vars = status.ref_slot_vars;
	const old_struct_return_buffer = status.struct_return_buffer;
	const old_return_buffer_offset = status.return_buffer_stack_offset;
	const old_function_return_type = status.function_return_type;
	const old_inline_return_is_float = status.inline_return_is_float;
	// The spliced body is a `func` block, but not main's: building it inside
	// main must not emit main's exit hook (__nomen_daemon_exit) mid-body.
	const old_entry_main_body = status.entry_main_body;
	status.entry_main_body = false;
	const old_register_allocations = status.register_allocations;
	// See build_inline_method: the site-allocation table joins the
	// save/restore set (a leaked clear strips the rest of the enclosing
	// function of its planned registers).
	const old_nir_site_allocs = status.nir_site_allocs;
	// Destination hints are consume-once state owned by the CALL SITE's
	// assignment/declaration (the target's planned register). The spliced
	// body must not see them: its root ops would consume the hint and
	// emit interior temps into the caller's callee-saved target (x23-x28)
	// — clobbering whatever the enclosing loop planned there AND skipping
	// the call's own x0->target writeback (the container-grid hang: the
	// child-walk induction lived in x23; the spliced get's `i + 1`
	// consumed the hint and destroyed it mid-loop). Clear inside; the
	// caller's writeback mov runs after the splice as designed.
	const old_int_dest_hint = status.int_dest_hint;
	const old_float_dest_hint = status.float_dest_hint;
	status.int_dest_hint = undefined;
	status.float_dest_hint = undefined;
	const old_buffer_data_cache = status.buffer_data_cache;
	const old_buffer_fold_cache = status.buffer_fold_cache;
	const old_array_ptr_cache = status.array_ptr_cache;
	// See build_inline_method: an inlined body's returns must only clean up
	// anchors the body itself created — swap in a fresh cleanup stack (and a
	// fresh `moved` set) so the outer function's live anchors survive.
	const old_heap_cleanup_stack = status.heap_cleanup_stack;
	const old_moved = status.moved;
	// See build_inline_method: an inlined body's returns must only clean up
	// anchors the body itself created — swap in a fresh cleanup stack (and a
	// fresh `moved` set) so the outer function's live anchors survive.
	const old_outer_scope_declarations = status.outer_scope_declarations;
	// See build_inline_method: the body's returns are attributed to the
	// inlined function (not the caller), and hoisted per-site temps
	// re-emit at every inline site.
	const old_current_struct = status.current_struct;
	const old_current_function_name = status.current_function_name;
	const old_return_assign = status.return_assign;
	const old_join_needs_owned_string = status.join_needs_owned_string;
	const old_emitted_allocations = status.emitted_allocations;
	// An inlined body's `return` leaves the METHOD, not the caller's
	// `async { }` block: start the nursery depth at the current stack so
	// the return path joins none of the caller's nurseries (joining there
	// waited on — and released — every task spawned so far, each time the
	// method was called inside the block).
	const old_function_nursery_depth = status.function_nursery_depth;
	status.function_nursery_depth = status.nursery_stack?.length ?? 0;
	// An unrolled caller's induction constants name the CALLER's locals:
	// a same-named local in the inlined body (`var int i = pos`) is not
	// the induction. (Arguments still see the copy's value in its home.)
	const old_induction_const = status.induction_const;
	status.induction_const = undefined;

	const return_label = `.inline_fn_ret_${inline_counter++}`;
	// Free functions have no `current_struct` for the return node to recover
	// the declared type from: tell it a float result rides d0.
	const rt = func.return_type;
	status.inline_return_is_float =
		!!rt && is_float_type(rt.name) && !rt.is_pointer && !rt.is_array && !rt.is_nullable;
	status.function_return_label = return_label;

	status.scoped_declarations = [];
	// The inline body's returns clean `all_scope_frames` — the outer
	// function's enclosing scope frames (pushed by enter_scope_frame around
	// the call site, e.g. a loop body) must NOT be visible, or the inlined
	// return destroys the caller's live locals mid-expression (e.g. an
	// inlined `base_code(c)` inside main's read loop freeing `data` before
	// the store into it).
	status.outer_scope_declarations = [];
	status.function_return_type = undefined;
	status.struct_return_buffer = undefined;
	status.return_buffer_stack_offset = undefined;
	status.buffer_data_cache = undefined;
	status.buffer_fold_cache = undefined;
	status.array_ptr_cache = undefined;
	status.heap_cleanup_stack = [];
	status.moved = new Set();
	status.current_struct = undefined;
	status.current_function_name = func.name;
	status.return_assign = undefined;
	status.join_needs_owned_string = undefined;
	status.emitted_allocations = new Set();
	// See build_inline_method: the caller's register promotions must not leak
	// into the inline body (same-named params/locals would read the caller's
	// register; an inline loop would mutate the caller's map unsaved).
	status.register_allocations = undefined;
	status.nir_site_allocs = undefined;

	const param_regs = ["x0", "x1", "x2", "x3", "x4", "x5", "x6", "x7"];
	const callee_saved = ["x19", "x20", "x21", "x22"];
	let callee_idx = 0;

	status.function_param_regs = new Map();
	status.function_param_vars = new Set();
	status.function_ref_params = new Set();
	status.ref_slot_vars = new Set();
	// Inline params live in callee-saved registers / spill slots (never
	// stack_offsets), so an inline body's loops never resolve param types —
	// swap in a FRESH map so the caller's types can't bleed into a
	// same-named name here, then record the INLINED function's own param
	// types: its loop promotion resolves param types through this map, and
	// a typeless float param falls into the ""→int pool default (the
	// mandelbrot mbrot ci/cr receipt, re-entering through this door).
	status.function_param_types = new Map();
	for (const p of func.params) {
		if (p.type) status.function_param_types.set(p.name, p.type);
	}
	// Same isolation for the local-type registry (see build_inline_method).
	status.function_local_types = new Map();

	const saved_stack_slots: string[] = [];

	// Raw `#arch: aarch64` reload plan for the inline body (see the method
	// path above): callee-parked params reload from their register, sp-push
	// params from their fixed push slot.
	const inline_reloads: RawParamReloadLine[] = [];
	const inline_push_slots: { reg: string; push_index: number }[] = [];
	let inline_push_count = 0;

	// Frame slots homing string/ref params, for the splice-slot marker
	// (asm_splice_slots.ts moves them into spare registers).
	const homed_slots: number[] = [];
	// ABI register index: a fat `string` param takes two (ptr, len).
	let abi = 0;
	for (let pi = 0; pi < func.params.length; pi++) {
		const param = func.params[pi];
		if (param.is_self_param) continue;
		const i = abi++;
		// A borrowed `string` and a `ref` scalar are homed in frame slots,
		// exactly as the standalone prologue homes them (build_function_node):
		// the body then reads them as it would there — `s.at(i)` through the
		// slot (string_at_inline_base), `pos` through the stored address
		// (function_ref_params). Both regs are below 8 (the scanner caps the
		// ABI count).
		if (param.type.name === "string" && !param.type.is_ref && !param.type.is_array) {
			abi++;
			const offset = allocate_stack_space(status, 16, 16);
			status.stack_offsets.set(param.name, offset);
			emit_asm(status, `str ${param_regs[i]}, [x29, #${offset}]\n`);
			emit_asm(status, `str ${param_regs[i + 1]}, [x29, #${offset + 8}]\n`);
			homed_slots.push(offset, offset + 8);
			continue;
		}
		if (param.type.is_ref && !param.type.is_array) {
			const offset = allocate_stack_space(status, 8, 8);
			status.stack_offsets.set(param.name, offset);
			emit_asm(status, `str ${param_regs[i]}, [x29, #${offset}]\n`);
			status.function_ref_params!.add(param.name);
			homed_slots.push(offset);
			continue;
		}
		if (is_by_value_var_param(param, status) && i < param_regs.length) {
			homed_slots.push(home_by_value_var_param(param, param_regs[i], status, inline_reloads));
			continue;
		}
		const is_struct_type = !!structs_named(status.structs, param.type.name).find(
			(s) => !s.is_simple_type,
		);
		if (is_struct_type && callee_idx < callee_saved.length) {
			const saved_reg = callee_saved[callee_idx++];
			emit_asm(status, `str ${saved_reg}, [sp, #-16]!\n`);
			inline_push_count++;
			emit_asm(status, `mov ${saved_reg}, ${param_regs[i]}\n`);
			status.function_param_regs.set(param.name, saved_reg);
			if (i < param_regs.length) {
				inline_reloads.push({
					reg: param_regs[i],
					asm: `mov ${param_regs[i]}, ${saved_reg}`,
				});
			}
		} else if (!is_struct_type) {
			if (param.type.is_ref || callee_idx >= callee_saved.length) {
				emit_asm(status, `str ${param_regs[i]}, [sp, #-16]!\n`);
				saved_stack_slots.push(param.name);
				if (i < param_regs.length) {
					inline_push_slots.push({
						reg: param_regs[i],
						push_index: inline_push_count,
					});
				}
				inline_push_count++;
			} else {
				const saved_reg = callee_saved[callee_idx++];
				emit_asm(status, `str ${saved_reg}, [sp, #-16]!\n`);
				inline_push_count++;
				emit_asm(status, `mov ${saved_reg}, ${param_regs[i]}\n`);
				status.function_param_regs.set(param.name, saved_reg);
				if (i < param_regs.length) {
					inline_reloads.push({
						reg: param_regs[i],
						asm: `mov ${param_regs[i]}, ${saved_reg}`,
					});
				}
			}
		}
		if (param.declaration === "var") {
			status.function_param_vars.add(param.name);
		}
		if (param.type.is_ref) {
			status.function_ref_params!.add(param.name);
		}
	}

	// An ARRAY-typed return is a heap buffer POINTER in x0 — never sret. An
	// enum-with-data return uses sret like a struct (see build_function_node).
	const return_struct =
		!func.return_type?.is_array &&
		!func.return_type?.is_pointer &&
		(!!structs_named(status.structs, func.return_type?.name).find(
			(s) => !s.is_simple_type && !s.is_class,
		) ||
			get_enum_sret_size(func.return_type?.name, status) !== undefined);
	if (return_struct) {
		status.function_return_type = func.return_type;
		status.struct_return_buffer = "x8";
		// See build_inline_method: spill the caller's x8 sret pointer so an
		// inner struct-returning call can't clobber it before the return copy.
		const return_buffer_stack_offset = allocate_stack_space(status, 8, 8);
		emit_asm(status, `str x8, [x29, #${return_buffer_stack_offset}]\n`);
		status.return_buffer_stack_offset = return_buffer_stack_offset;
	}

	// Finalize the sp-push reloads: at any statement boundary in the body,
	// push #p (0-based) sits at [sp, #16*(total-1-p)].
	for (const entry of inline_push_slots) {
		inline_reloads.push({
			reg: entry.reg,
			asm: `ldr ${entry.reg}, [sp, #${16 * (inline_push_count - 1 - entry.push_index)}]`,
		});
	}
	if (return_struct && status.return_buffer_stack_offset !== undefined) {
		inline_reloads.push({
			reg: "x8",
			asm: `ldr x8, [x29, #${status.return_buffer_stack_offset}]`,
		});
	}
	const old_raw_param_reloads = status.raw_param_reloads;
	install_raw_reload_plan(status, inline_reloads);

	if (homed_slots.length > 0) {
		emit_asm(status, `// splice_slots ${return_label} ${homed_slots.join(" ")}\n`);
	}

	// The body's own loop claims on the caller-saved extension pool die
	// with the splice (their values are stored back to the splice's dead
	// locals): release them so the host's later loops can claim them again
	// instead of falling back to callee-saved registers.
	const old_caller_claimed = status.nir_caller_saved_claimed
		? new Set(status.nir_caller_saved_claimed)
		: undefined;
	status.free_splice_depth = (status.free_splice_depth ?? 0) + 1;
	build_body_with_cursor(func, status);
	status.free_splice_depth -= 1;
	status.nir_caller_saved_claimed = old_caller_claimed;

	status.raw_param_reloads = old_raw_param_reloads;

	emit_asm(status, `${return_label}:\n`);
	// Every spliced return left a float result in d0 (inline_return_is_float
	// below); call sites read x0 or d0 as they would after a real call, so
	// fill both.
	if (status.inline_return_is_float) emit_asm(status, `fmov x0, d0\n`);

	for (let i = saved_stack_slots.length - 1; i >= 0; i--) {
		emit_asm(status, `add sp, sp, #16\n`);
	}

	for (let ci = callee_idx - 1; ci >= 0; ci--) {
		emit_asm(status, `ldr ${callee_saved[ci]}, [sp], #16\n`);
	}

	status.scoped_declarations = old_scoped_declarations;
	status.function_param_regs = old_param_regs;
	status.function_param_vars = old_param_vars;
	status.function_param_types = old_param_types;
	status.function_local_types = old_local_types;
	status.function_ref_params = old_ref_params;
	status.ref_slot_vars = old_ref_slot_vars;
	status.function_return_label = old_return_label;
	status.stack_offsets = old_stack_offsets;
	status.struct_return_buffer = old_struct_return_buffer;
	status.return_buffer_stack_offset = old_return_buffer_offset;
	status.function_return_type = old_function_return_type;
	status.inline_return_is_float = old_inline_return_is_float;
	status.entry_main_body = old_entry_main_body;
	status.register_allocations = old_register_allocations;
	status.nir_site_allocs = old_nir_site_allocs;
	status.int_dest_hint = old_int_dest_hint;
	status.float_dest_hint = old_float_dest_hint;
	status.buffer_data_cache = old_buffer_data_cache;
	status.buffer_fold_cache = old_buffer_fold_cache;
	status.array_ptr_cache = old_array_ptr_cache;
	status.heap_cleanup_stack = old_heap_cleanup_stack;
	status.moved = old_moved;
	status.outer_scope_declarations = old_outer_scope_declarations;
	status.current_struct = old_current_struct;
	status.current_function_name = old_current_function_name;
	status.return_assign = old_return_assign;
	status.join_needs_owned_string = old_join_needs_owned_string;
	status.emitted_allocations = old_emitted_allocations;
	status.function_nursery_depth = old_function_nursery_depth;
	status.induction_const = old_induction_const;

	inline_fn_depth--;
	return true;
}
