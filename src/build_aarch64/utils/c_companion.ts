import type BuildStatus from "../../build_c/BuildStatus.ts";
import { runtime_declarations } from "../../build_c/runtime_split.ts";
import { c_member_name } from "../../build_c/utils/c_member_name.ts";
import c_type from "../../build_c/utils/c_type.ts";
import { rename_apple_tags } from "../../build_common/apple_tags.ts";
import emission_label from "../../build_common/emission_label.ts";
import { is_fixed_array, layout_header_size } from "../../build_common/layout.ts";
import {
	is_load_deep_copy_container,
	mono_struct_name,
	mono_type_name,
} from "../../build_common/mono_name.ts";
import { is_nullable_scalar_type } from "../../build_common/nullable_scalar.ts";
import { has_flag_name, is_nullable_struct_type } from "../../build_common/nullable_struct.ts";
import { escape_asciz } from "../../build_common/string_escapes.ts";
import string_literal_length from "../../build_common/string_literal_length.ts";
import { packed_own_fields, packed_trait_extra_fields } from "../../build_common/struct_packing.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import { is_overloaded, mangled_label } from "../../check/utils/function_overload.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import EnumNode from "../../nodes/EnumNode.ts";
import FunctionNode from "../../nodes/FunctionNode.ts";
import ParameterNode from "../../nodes/ParameterNode.ts";
import StructNode from "../../nodes/StructNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import { is_macho_platform } from "../asm_macho_labels.ts";
import { FIBER_HEADER_C, POOL_HEADER_C } from "../build_spawn_node.ts";
import { get_enum_sret_size, get_struct_size } from "./struct_layout.ts";

export interface CompanionFunction {
	func: FunctionNode;
	struct_name?: string;
	raw_code: string;
	/** The C body is emitted under a `_c`-suffixed label: the aarch64 side
	 *  emits a thunk under the bare label that bridges the C ABI to the Nomen
	 *  call ABI (float params/returns move x bits to/from the d file — see
	 *  check_c_fallback). */
	bridge_c_abi?: boolean;
}

/**
 * The label a companion-C (`#c`) function's body is emitted under — the same
 * shape the aarch64 side derives for thunks and call sites.
 */
export function companion_function_label(
	func: FunctionNode,
	struct_name: string | undefined,
	status: BuildStatus,
): string {
	if (struct_name) {
		const struct = structs_named(status.structs, struct_name).at(0);
		if (struct && is_overloaded(struct, func.name)) {
			return mangled_label(func, struct_name);
		}
		return `${struct_name}_${func.name.replace(/#/g, "")}`;
	}
	// A nested function's symbol is its emission label (`outer_dims`), as the
	// asm side calls it: two functions may each nest a same-named one.
	return func.name === "main" ? "_nomen_main" : emission_label(func);
}

/**
 * Mach-O reserves leading-`L` symbols for assembler-local labels: clang's
 * assembler refuses `bl L…` to an undefined symbol (local labels can't be
 * external), and clang's compiler drops L-prefixed `__asm__` bindings from
 * the object symbol table entirely. A struct named `LevelIndicator` (or any
 * L-leading function) with companion-C methods therefore binds its
 * companion symbols under a `_`-prefixed alias — and build.ts rewrites the
 * asm-side references to match. ELF has no such rule (its local labels start
 * with `.L`).
 */
export function sanitize_companion_label(label: string, platform: string | undefined): string {
	return is_macho_platform(platform) && label.startsWith("L") ? `_${label}` : label;
}

const COMPANION_OBJC_RE = /\bobjc_msgSend\b|\bobjc_getClass\b|\bsel_registerName\b/;

/**
 * Generate the complete C companion file: includes, struct typedefs, and
 * function definitions for every collected companion-C function.
 */
export function generate_companion(functions: CompanionFunction[], status: BuildStatus): string {
	let out = "";

	// --- Includes ---
	// The UI frameworks are only needed by companion-C bodies. Importing
	// them unconditionally pulls MacTypes.h (`Point`, `Rect`, …) into every
	// companion, colliding with the generated struct typedefs when a program
	// has no UI bodies at all (e.g. a companion that only carries the
	// concurrency runtime). Bodies that don't talk to the ObjC runtime (the
	// terminal, random, TLS and crypto primitives) declare what they call
	// themselves, so only one that does pulls the frameworks in — the same
	// test the C backend's build_needs_objc makes.
	const uses_objc =
		functions.some((f) => COMPANION_OBJC_RE.test(f.raw_code)) ||
		COMPANION_OBJC_RE.test(status.file_scope_c ?? "");
	if (uses_objc && (status.platform === "macos" || status.platform === "ios")) {
		out += `#import <Foundation/Foundation.h>\n`;
		out += `#include <objc/runtime.h>\n`;
		out += `#include <objc/message.h>\n`;
		if (status.platform === "macos") {
			out += `#import <Cocoa/Cocoa.h>\n`;
		} else {
			out += `#import <UIKit/UIKit.h>\n`;
		}
	}
	out += `#include <stdint.h>\n`;
	out += `#include <stdlib.h>\n`;
	// The fat-string/view value types shared with the asm side (a 16-byte
	// composite rides a register pair per AAPCS64, matching the compiler's
	// pair ABI).
	out += `typedef struct { void* ptr; long long len; } nomen_view;\n`;
	out += `typedef struct { char* ptr; long long len; } nomen_string;\n`;
	// Standard libc headers commonly needed by companion function bodies.
	// These are included at file scope (not inside function bodies) because
	// headers defining types (e.g. regex.h's regex_t) are guarded and only
	// expand once, so per-function includes would leave later functions
	// without the type definitions.
	out += `#include <stdio.h>\n`;
	out += `#include <string.h>\n`;
	out += `#include <regex.h>\n`;
	if (
		status.file_scope_c?.includes("pthread") ||
		// The system companion's runtime declarations name pthread types.
		status.emit_mode === "system"
	) {
		out += `#include <pthread.h>\n`;
	}
	out += "\n";

	// Forward-declare the audit wrapper functions when audit mode is on.
	// The pool infrastructure uses nomen_malloc_wrap/nomen_free_wrap (after
	// wrapping in build.ts), but they're defined in a separate audit_runtime.o.
	if (status.audit) {
		out += `void *nomen_malloc_wrap(__SIZE_TYPE__);\n`;
		out += `void *nomen_calloc_wrap(__SIZE_TYPE__, __SIZE_TYPE__);\n`;
		out += `void *nomen_realloc_wrap(void *, __SIZE_TYPE__);\n`;
		out += `void nomen_free_wrap(void *);\n`;
		out += `void *nomen_strdup_wrap(const char *);\n`;
		out += `void nomen_audit_check(void);\n`;
		out += "\n";
	}

	// --- Concurrency runtime ---
	// The precompiled system object holds Coroutine's static wrappers
	// (Coroutine.yield / is_coroutine / set_cooperative), which branch into the
	// runtime; every companion must therefore define the pool + fiber
	// symbols, whether or not this program uses concurrency itself.
	// Deduped against any runtime text already queued in file_scope_c.
	// System-object builds carry only the library's companion-C bodies:
	// their object is linked next to every program's own companion, which
	// defines the runtime. Those bodies may CALL runtime entries
	// (__nomen_io_wait, waitq park/wake, …), so the system companion
	// declares the runtime instead of defining it — exactly one copy per
	// process, resolved against the user companion at link.
	// A whole program (emit_mode "all") has no system object: code that uses
	// the runtime queued it into file_scope_c as it was emitted
	// (ensure_concurrency_runtime_a64), and a program that never does
	// skips the ~1,300 lines of runtime C that clang would compile at -O3.
	if (status.emit_mode === "system") {
		out += runtime_declarations(POOL_HEADER_C + FIBER_HEADER_C);
		out += "\n";
	} else if (status.emit_mode === "user") {
		if (!status.pool_runtime_emitted) {
			out += POOL_HEADER_C;
			status.pool_runtime_emitted = true;
		}
		if (!status.fiber_runtime_emitted) {
			out += FIBER_HEADER_C;
			status.fiber_runtime_emitted = true;
		}
	}

	// --- Enum + struct definitions ---
	// Emit both kinds in dependency order: a struct may contain an enum by
	// value (needs the enum first) and an enum payload may contain a struct by
	// value (needs the struct first), so a fixed two-pass order cannot work.
	// Independent types keep enums-before-structs. Enum case names keep the
	// `Enum_case` form (only referenced by index from assembly) and type names
	// are `nm_`-prefixed (see `nm`) to dodge system-header collisions.
	const enum_nodes = status.enums.filter((e) => !e.is_generic);
	const struct_nodes = status.structs.filter((s) => !s.is_simple_type && !s.is_generic);
	const node_kind = new Map<string, "enum" | "struct" | "bitset">();
	for (const e of enum_nodes) node_kind.set(e.name, "enum");
	for (const st of struct_nodes) node_kind.set(st.name, "struct");
	for (const b of status.bitsets) node_kind.set(b.name, "bitset");
	if (uses_objc) {
		out += rename_apple_tags([...node_kind.keys(), ...status.traits.map((t) => t.name)]);
	}
	const deps = new Map<string, Set<string>>();
	for (const e of enum_nodes) {
		const d = new Set<string>();
		for (const c of e.cases) {
			for (const p of c.params) {
				if (node_kind.has(p.type.name) && p.type.name !== e.name) d.add(p.type.name);
			}
		}
		deps.set(e.name, d);
	}
	for (const st of struct_nodes) {
		const d = new Set<string>();
		for (const f of st.fields) {
			if (f.type.is_view || f.type.storage_kind === "heap_array") continue;
			// A generic field type keys its registered mono (`List<int>` →
			// `List_int`) — the same name the member type lowers to (the bare
			// generic is not in struct_nodes, so the dep would be dropped and
			// the mono typedef never emitted).
			const field_type = mono_struct_name(f.type, status);
			// A CLASS-typed field member is a POINTER (`struct X *`) — the tag
			// forward-declares it, so no ordering edge (mono-resolving the
			// generic spelling would otherwise create a pointer-edge cycle:
			// Node → Box<Node> → Node). Only by-VALUE members order.
			const field_struct = structs_named(status.structs, field_type).find((s) => !s.is_simple_type);
			if (field_struct?.is_class) continue;
			if (node_kind.has(field_type) && field_type !== st.name) d.add(field_type);
		}
		deps.set(st.name, d);
	}
	const emitted = new Set<string>();
	const visiting = new Set<string>();
	const node_list = [...enum_nodes, ...struct_nodes, ...status.bitsets];
	const by_name = new Map<string, (typeof node_list)[number]>(node_list.map((n) => [n.name, n]));
	const visit = (name: string) => {
		if (emitted.has(name) || visiting.has(name)) return;
		visiting.add(name);
		for (const dep of deps.get(name) ?? []) visit(dep);
		visiting.delete(name);
		emitted.add(name);
		const node = by_name.get(name);
		if (!node) return;
		if (node_kind.get(name) === "enum") {
			out += generate_enum_definition(node as EnumNode, status);
		} else if (node_kind.get(name) === "bitset") {
			out += `typedef unsigned long ${nm(name)};\n`;
		} else {
			out += generate_struct_definition(node as StructNode, status);
		}
	};
	for (const n of node_list) visit(n.name);
	out += "\n";

	// --- File-scope C code (pool infrastructure, #scope: file blocks) ---
	if (status.file_scope_c) {
		out += status.file_scope_c;
		out += "\n";
	}

	// --- Function definitions ---
	out += generate_c_functions(functions, status);

	return out;
}

function generate_c_functions(functions: CompanionFunction[], status: BuildStatus): string {
	return functions
		.map((entry) =>
			generate_c_function(
				entry.func,
				entry.struct_name,
				entry.raw_code,
				status,
				entry.bridge_c_abi,
			),
		)
		.join("");
}

/**
 * The companion C that may name the assembly's symbols, for the passes that
 * drop what nothing names: the file-scope code and the functions as they will
 * be written (a constructor installs its type's trait table, which its raw
 * body doesn't say).
 */
export function companion_references(status: BuildStatus): string {
	// Writing the companion itself reports these errors.
	const errors = status.build_errors?.slice();
	const text = generate_c_functions(status.c_companion_functions ?? [], status);
	status.build_errors = errors;
	return (status.file_scope_c ?? "") + text;
}

/**
 * Prefix a Nomen type's C TYPEDEF name with `nm_`. The companion file `#import`s
 * the platform frameworks (Foundation/Cocoa/UIKit), which drag in a large set of
 * system typedefs (e.g. macOS `MacTypes.h` defines `typedef long Size`). If we
 * emitted Nomen's own `typedef struct Size {...} Size;` the typedef name would
 * collide; mangling only the typedef (`typedef struct Size {...} nm_Size;`)
 * sidesteps it while leaving the struct TAG (`Size`) untouched.
 *
 * Keeping the original tag matters: generated C (spawn/trampoline infra in
 * build_spawn_node / build_nursery_spawn) and companion-C raw bodies
 * reference Nomen types as `struct Foo` (the tag), so an unchanged tag means
 * none of that code needs to know about mangling. Codegen-generated references
 * here (fields, params, returns) use the mangled typedef instead.
 *
 * `nm_` (no leading underscore: the C standard reserves `_`+lowercase
 * identifiers at file scope). This is purely cosmetic — the aarch64 assembly
 * never references type names (only function labels, bridged via `__asm__`).
 */
function nm(name: string): string {
	return "nm_" + name;
}

/**
 * The C type for a field/param/return of the given Nomen type, applying `nm_`
 * to user-defined struct/enum types and falling back to `c_type` for primitives.
 * Generic structs lower to opaque 8-byte pointers (their element type lives in
 * the Nomen `Type`, not in the C layout).
 */
/**
 * The C type for a value stored BY VALUE in an enum payload: classes and
 * traits are heap/shared references (pointers, and never have a companion
 * typedef), everything else follows `companion_type`.
 */
function payload_type(typeName: string, status: BuildStatus): string {
	const struct = structs_named(status.structs, typeName).at(0);
	if (struct?.is_class) return `struct ${typeName} *`;
	if (status.traits.find((t) => t.name === typeName)) return `struct ${typeName} *`;
	return companion_type(typeName, status);
}

function companion_type(typeName: string, status: BuildStatus): string {
	const struct = structs_named(status.structs, typeName).at(0);
	if (struct?.is_generic) return "void *";
	if (struct && !struct.is_simple_type) return nm(typeName);
	if (!struct && status.enums.find((e) => e.name === typeName)) return nm(typeName);
	if (status.bitsets.find((b) => b.name === typeName)) return nm(typeName);
	return c_type(typeName);
}

/**
 * Emit an enum's C type definition. Mirrors the C backend's `build_enum_node`
 * (typedef for simple enums; tag + tagged-union struct for enums with associated
 * data) but with `nm_`-prefixed TYPEDEF names and no constructor functions (those
 * are emitted as assembly in the aarch64 path; the companion only needs types so
 * struct fields / function signatures can reference them). The struct tag keeps
 * the original Nomen name (see `nm`).
 */
function generate_enum_definition(node: EnumNode, status: BuildStatus): string {
	let out = "";
	if (node.has_associated_data) {
		out += `typedef enum { ${node.cases.map((c) => `${node.name}_${c.name}`).join(", ")} } ${nm(node.name)}_tag;\n`;
		out += `struct ${node.name};\n`;
		out += `typedef struct ${node.name}\n{\n`;
		out += `${nm(node.name)}_tag tag;\n`;
		out += `union {\n`;
		for (const c of node.cases) {
			out += `struct { ${c.params.map((p) => `${payload_type(p.type.name, status)} ${c_member_name(p.name)}`).join("; ")}${c.params.length ? ";" : ""} } _${c.name};\n`;
		}
		out += `} _data;\n`;
		out += `} ${nm(node.name)};\n`;
	} else {
		out += `typedef enum { ${node.cases.map((c) => `${node.name}_${c.name}`).join(", ")} } ${nm(node.name)};\n`;
	}
	return out;
}

/**
 * A struct member's companion C type. A `view T` field is the universal
 * (ptr, len) slice value — every view lowers to nomen_view regardless of its
 * element type. A dynamic `Array<T>` field is one buffer-pointer word (the
 * aarch64 layout's 8 bytes) — never the element by value, which would both
 * mis-size the member and, for `Array<Self>`, name the incomplete typedef.
 * A generic field type with concrete args (`List<ClickBinding> clicks`) keys
 * the registered mono (`List_ClickBinding`) — the bare generic would lower
 * to `void *` and every member access in a raw body would mis-type (mirrors
 * the C backend's mono rewrite).
 */
function member_c_type(type: Type, status: BuildStatus): string {
	if (type.is_view) return "nomen_view";
	if (type.storage_kind === "heap_array") return "void *";
	return payload_type(mono_struct_name(type, status), status);
}

/**
 * A struct member's companion C declaration, sized to the aarch64 layout
 * (build_common/layout.ts) so the typedef's `sizeof` and offsets match
 * what the assembly reads and writes. Two shapes need more than one C
 * member: a fixed-size array field (`float[128] vals`) carries a length
 * header word before its inline elements, and a nullable struct or scalar
 * field is followed by its `_has` flag. Emitting a fixed array as one
 * element, or dropping a flag, under-sizes the typedef — a companion
 * trampoline that copies the struct by value (a `Task<T>` result) then
 * overruns its buffer.
 */
function member_c_decl(field: DeclarationNode, status: BuildStatus): string {
	const type = field.type;
	if (is_fixed_array(type)) {
		const length = parseInt((type.length as unknown as { value: string }).value || "0");
		const element = new Type(type.name);
		element.type_args = type.type_args;
		return `unsigned long long ${field.name}_header;\n${member_c_type(element, status)} ${c_member_name(field.name)}[${length}];\n`;
	}
	let out = `${member_c_type(type, status)} ${c_member_name(field.name)};\n`;
	if (is_nullable_struct_type(type, status) || is_nullable_scalar_type(type, status)) {
		out += `unsigned char ${has_flag_name(field.name)};\n`;
	}
	return out;
}

function generate_struct_definition(struct: StructNode, status: BuildStatus): string {
	let out = `typedef struct ${struct.name}\n{\n`;
	// The Box wrapper is headerless (see layout_header_size).
	if (layout_header_size(struct) > 0) out += `void *_vt;\n`;
	// Members in PACKED layout order — companion-C raw bodies read these
	// fields through C's naturally-aligned layout of THIS typedef, so the
	// member order must match the aarch64 offset walk (`layout_fields`).
	for (const field of packed_own_fields(struct)) {
		out += member_c_decl(field, status);
	}
	for (const field of packed_trait_extra_fields(struct, status.traits)) {
		out += `${member_c_type(field.type, status)} ${c_member_name(field.name)};\n`;
	}
	out += `} ${nm(struct.name)};\n`;
	return out;
}

function generate_c_function(
	func: FunctionNode,
	struct_name: string | undefined,
	raw_code: string,
	status: BuildStatus,
	bridge_c_abi = false,
): string {
	// --- Determine function label ---
	const func_label = companion_function_label(func, struct_name, status);

	// A `#init` follows the aarch64 constructor convention — class OR struct
	// (STRUCT_PLAN_3 R tranche 4): the caller provides the instance address in
	// x0 (a malloc'd instance for a class, the value slot for a struct) and
	// the init function is void, mutating `self` in place (the body writes
	// `self->field = ...`). It must NOT be treated as a struct-returning
	// function (no `_c` suffix, no thunk) — it emits under the bare `X_init`
	// name that the asm `bl` targets, with the C params shifted by the
	// leading `self` exactly as the asm caller's x0 sret slot shifts them.
	const is_class_init =
		func.name === "#init" && !!(struct_name && structs_named(status.structs, struct_name).at(0));

	// --- Build return type prefix ---
	const return_type = is_class_init ? "void" : func.return_type?.name || "void";
	const return_struct = is_class_init
		? undefined
		: structs_named(status.structs, return_type).find((s) => !s.is_simple_type);
	// Use the mangled typedef (`nm_Foo`) for struct/enum returns; primitives pass
	// through `companion_type` unchanged. The typedef is always in scope here
	// (every struct/enum is defined above the function bodies).
	let return_prefix = return_struct ? nm(return_type) : companion_type(return_type, status);
	return_prefix += ` `;

	// Companion bodies see the same fat ABI as everywhere else (see
	// docs/MEMORY.md): a `string` return is the `nomen_string` value the
	// body builds itself — `(nomen_string){ ptr, len }` — and string params
	// pass their `.ptr` half at C/ObjC boundaries. AAPCS returns the
	// 16-byte pair in (x0, x1), exactly what the assembly caller expects.

	// Struct-returning functions get a `_c` suffix because the aarch64
	// assembly emits a thunk (under the bare name) that bridges the x8
	// struct-return convention to the standard ARM64 register-return ABI.
	// Enum-with-data returns share the x8 sret convention on the asm side,
	// so they need the same bridging when the C ABI would return the value
	// in registers (≤ 16 bytes; larger C returns already ride the hidden
	// x8 sret pointer, matching the asm convention naturally). Float
	// params/returns need the same `_c` relocation for the d-file bridge
	// (`bridge_c_abi`, computed by check_c_fallback).
	const return_enum_size = return_struct ? undefined : get_enum_sret_size(return_type, status);
	const return_struct_size = return_struct ? get_struct_size(return_type, status) : 0;
	const needs_thunk =
		(return_struct && return_struct_size <= 16) ||
		(return_enum_size !== undefined && return_enum_size <= 16);
	const symbol_label = sanitize_companion_label(
		needs_thunk || bridge_c_abi ? `${func_label}_c` : func_label,
		status.platform,
	);

	// --- Build parameter list ---
	// A by-value string takes an x-register PAIR. When one starts in x7, the
	// Nomen call ABI splits it: ptr in x7, len in the first stack slot (see
	// build_function_call_node's positional slots). AAPCS64 would put a
	// 16-byte composite that doesn't fit in the remaining registers wholly on
	// the stack, so the C body would read the len as the ptr. Declare that
	// one string as its two halves instead — `char *` in x7, `long` on the
	// stack, exactly where the caller put them — and rebuild it first thing
	// in the body. (Later params are on the stack on both sides, in order.)
	// The float bridge reshuffles registers in a thunk, so its slots differ;
	// it keeps the plain declaration.
	const params = func.params;
	let param_list = "";
	let split_string: string | undefined;
	let slot = 0;
	for (let i = 0; i < params.length; i++) {
		if (i > 0) param_list += ", ";
		const param = params[i];
		const declared = generate_c_param(param, status);
		const by_value_string =
			declared === `${companion_type(param.type.name, status)} ${param.name}` &&
			companion_type(param.type.name, status) === "nomen_string" &&
			!param.is_variadic;
		if (by_value_string && slot === 7 && !bridge_c_abi) {
			split_string = param.name;
			param_list += `char *_${param.name}_ptr, long _${param.name}_len`;
		} else {
			param_list += declared;
		}
		slot += by_value_string || param.is_variadic ? 2 : 1;
	}
	if (params.length === 0) {
		param_list += `void`;
	}

	let out = `// ${func_label}\n`;

	// On macOS, C functions get a leading `_` in the symbol table, but the
	// aarch64 assembly references them without. Emit an asm label to force
	// the unmangled symbol name so the linker can resolve `bl FuncName`.
	out += `${return_prefix}${symbol_label}(${param_list}) __asm__("${symbol_label}");\n`;

	// --- Function definition ---
	out += `${return_prefix}${symbol_label}(${param_list})\n{\n`;
	if (split_string) {
		out += `nomen_string ${split_string} = { _${split_string}_ptr, _${split_string}_len };\n`;
	}

	// --- Constructor prologue: _vt install + literal-default seeding ---
	// The ASM-side struct ctor installs the trait-vtable pointer at offset 0
	// and seeds every defaulted field (build_struct_node). A `use_c` ctor has
	// no asm side, so the companion body must do both or the instance
	// dispatches through a garbage `_vt` and reads uninitialized defaults.
	// Default seeding supports the LITERAL shapes (string/scalar/bool/null) —
	// the only shapes the UI controls carry; anything else is a build error
	// naming the field (arbitrary default expressions would need the whole
	// asm default-emitter family in C).
	if (func.name === "#init" && struct_name) {
		const ctor_struct = structs_named(status.structs, struct_name).at(0);
		if (ctor_struct && !ctor_struct.is_simple_type) {
			if (ctor_struct.traits.length > 0) {
				// The asm symbol is `_<Struct>_traits` (.globl in vtable_data);
				// C identifiers get one leading underscore on Mach-O, so the
				// C-side identifier drops the prefix.
				out += `extern void *${struct_name}_traits;\n`;
				out += `self->_vt = (void *)&${struct_name}_traits;\n`;
			} else if (!ctor_struct.is_class) {
				// Constructed stamp (mirrors build_init_function): word 0
				// non-zero marks a constructed instance so a mv Buffer's
				// per-slot destroy can skip zeroed empty slots.
				out += `self->_vt = (void *)1;\n`;
			}
			for (const field of ctor_struct.fields) {
				if (!field.value) continue;
				let seeded: string | undefined;
				if (field.value.node_type === "func_call" && (field.value as any).params?.length === 0) {
					// A zero-arg constructor-call default on a System container:
					// seed the constructed zero shape directly (see
					// emit_zero_ctor_field_default — a companion→asm ctor call
					// cannot link).
					seeded = emit_zero_ctor_field_default(
						field.type.name,
						field.type.type_args,
						`self->${field.name}`,
						status,
						new Set<string>(),
					);
				}
				if (!seeded) seeded = emit_ctor_field_default(ctor_struct, field);
				if (!seeded) {
					if (!status.build_errors) status.build_errors = [];
					status.build_errors.push({
						code: "use_c_constructor_default",
						message: `mv struct '${struct_name}' has a use_c constructor and field '${field.name}' has a non-literal default — assign it in the #init body`,
						start: func.start,
					});
					continue;
				}
				out += seeded;
			}
		}
	}

	// --- _self copy for struct methods (non-ref, non-destroy, non-init) ---
	const self_param = params[0];
	if (
		struct_name &&
		self_param?.is_self_param &&
		!self_param?.is_ref &&
		func.name !== "#destroy" &&
		func.name !== "#init"
	) {
		const struct = structs_named(status.structs, struct_name).at(0);
		if (struct && !struct.is_simple_type) {
			out += `${nm(struct_name)} _self = *self;\n`;
		}
	}

	// --- Raw body ---
	out += raw_code;
	out += `\n}\n\n`;

	return out;
}

/**
 * The C statement seeding a defaulted field in a companion constructor, or
 * `undefined` when the default is not a literal shape. Mirrors the ASM-side
 * ctor's default seeding for the shapes a `use_c` constructor can express:
 * string literals borrow static storage (a function-static C literal — never
 * strdup'd, matching the ASM literal-pair store), scalar/bool literals store
 * directly. Nullable and computed defaults are rejected — the caller turns
 * that into a build error naming the field.
 */
function emit_ctor_field_default(
	struct_node: StructNode,
	field: DeclarationNode,
): string | undefined {
	const value = field.value?.node_type === "value" ? (field.value as ValueNode).value : undefined;
	if (value === undefined || typeof value !== "string") return undefined;
	if (field.type.is_nullable) return undefined;
	if (field.type.name === "string" && !field.type.is_view) {
		const length = string_literal_length(value);
		const label = `_${struct_node.name}_${field.name}_default`;
		return (
			`static const char ${label}[] = ${escape_asciz(value)};\n` +
			`self->${field.name} = (nomen_string){ (char *)${label}, ${length} };\n`
		);
	}
	if (value === "true" || value === "false") {
		return `self->${field.name} = ${value === "true" ? 1 : 0};\n`;
	}
	if (/^-?\d+$/.test(value)) {
		return `self->${field.name} = ${value};\n`;
	}
	return undefined;
}

/**
 * The zero-arg CONSTRUCTOR-call field default (`var List<ClickBinding>
 * clicks = List<ClickBinding>()`) in a use_c ctor's companion prologue:
 * the System containers' zero-arg init is exactly stamp/traits + zeroed
 * fields (every container field default is a literal zero or a nested
 * container ctor call), so seed that shape DIRECTLY. A companion→asm call
 * (`List_T_init(&self->f)`) is not available here — method labels are
 * file-local outside system builds, so the companion object could not link
 * the reference. Returns undefined for anything unsupported (a custom
 * zero-arg init could have side effects; the caller's build error names
 * the field). `seen` guards the container nesting (List → Buffer).
 */
function emit_zero_ctor_field_default(
	type_name: string,
	type_args: Type[] | undefined,
	target: string,
	status: BuildStatus,
	seen: Set<string>,
): string | undefined {
	const resolved =
		type_args?.length && structs_named(status.structs, mono_type_name(type_name, type_args)).length
			? mono_type_name(type_name, type_args)
			: type_name;
	if (!is_load_deep_copy_container(resolved, status)) return undefined;
	const struct = structs_named(status.structs, resolved).at(0);
	if (!struct || struct.is_generic || struct.is_simple_type || struct.is_class) return undefined;
	// A custom zero-arg init can run arbitrary statements — only the
	// auto-init (all fields defaulted, no body) is provably the zero shape.
	if (struct.functions.some((f) => f.name === "#init" && f.has_body)) return undefined;
	if (seen.has(resolved)) return "";
	seen.add(resolved);
	let out = "";
	if (struct.traits.length > 0) {
		// The asm symbol is `_<T>_traits` (.globl in vtable_data); the C-side
		// identifier drops the Mach-O underscore — the same spelling the
		// ctor's own `_vt` install above uses.
		out += `extern void *${resolved}_traits;\n`;
		out += `${target}._vt = (void *)&${resolved}_traits;\n`;
	} else {
		out += `${target}._vt = (void *)1;\n`;
	}
	for (const f of struct.fields) {
		if (f.type.is_nullable) return undefined;
		const fv = f.value?.node_type === "value" ? (f.value as ValueNode).value : undefined;
		if (f.value?.node_type === "func_call") {
			const nested = emit_zero_ctor_field_default(
				f.type.name,
				f.type.type_args,
				`${target}.${f.name}`,
				status,
				seen,
			);
			if (nested === undefined) return undefined;
			out += nested;
			continue;
		}
		// The zero-arg call type-checks only when every field is defaulted,
		// so an absent default cannot occur here.
		if (typeof fv !== "string") return undefined;
		if (f.type.name === "string" && !f.type.is_view && fv.startsWith('"')) {
			// A string-typed default that is not the zero pair is NOT the
			// zero shape — unsupported (no container carries one today).
			return undefined;
		}
		if (fv !== "0") return undefined;
		out += `${target}.${f.name} = 0;\n`;
	}
	return out;
}

function generate_c_param(param: ParameterNode, status: BuildStatus): string {
	const struct_type = structs_named(status.structs, param.type.name).at(0);
	const trait_type = status.traits.find((t) => t.name === param.type.name);
	const is_struct =
		(param.is_self_param || struct_type || trait_type) && !struct_type?.is_simple_type;

	let out = "";
	if (param.is_variadic) {
		out += `long _${param.name}_len, `;
	}
	// Struct/enum params use the mangled typedef (`nm_Foo`); the typedef is in
	// scope above the function bodies. Pointer-ness is decided separately below.
	out += companion_type(param.type.name, status);
	if (is_struct || param.declaration === "var" || param.type.is_ref || param.type.is_array) {
		out += ` *`;
	} else {
		out += ` `;
	}
	out += param.name;
	return out;
}
