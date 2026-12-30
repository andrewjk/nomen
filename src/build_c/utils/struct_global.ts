import { mono_type_name } from "../../build_common/mono_name.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import { struct_needs_destroy_by_name } from "../build_auto_free.ts";
import type BuildStatus from "../BuildStatus.ts";
import c_function_name from "./c_function_name.ts";

/**
 * Root `var` globals that own a struct value. Any function can give one a new
 * value, which frees the old one, or move the value out, after which there is
 * nothing to free. So the "moved" flag that such a local has
 * (BuildStatus.c_mv_owns_flags) is at file scope for a global.
 */
export interface StructGlobal {
	decl: DeclarationNode;
	flag: string;
}

/** Whether a variable of this type has a "moved" flag. */
export function has_moved_flag(decl: DeclarationNode, status: BuildStatus): boolean {
	const struct = decl.type?.name
		? structs_named(status.structs, mono_type_name(decl.type)).find(
				(s) => !s.is_simple_type && !s.is_generic,
			)
		: undefined;
	return (
		struct?.is_owning === true &&
		!struct.name.startsWith("_Tuple_") &&
		!struct.name.startsWith("_Anon_") &&
		!decl.type.is_nullable &&
		struct_needs_destroy_by_name(struct.name, status)
	);
}

export function declare_struct_global(decl: DeclarationNode, status: BuildStatus): void {
	if (!has_moved_flag(decl, status)) return;
	const flag = `_mv_owns_${c_function_name(decl.name)}`;
	status.headers += `unsigned char ${flag};\n`;
	status.struct_globals ??= new Map();
	status.struct_globals.set(decl.name, { decl, flag });
}

/** The global that `name` means here, if it has a flag. */
export function struct_global_named(name: string, status: BuildStatus): StructGlobal | undefined {
	const global = status.struct_globals?.get(name);
	return global && status.c_mv_owns_flags?.get(name) === global.flag ? global : undefined;
}

/**
 * The flags a function's body starts out knowing: those of the globals. (The
 * library's own functions can't name one, though they may use the same name.)
 */
export function global_moved_flags(
	status: BuildStatus,
	is_library: boolean | undefined,
): Map<string, string> {
	const flags = new Map<string, string>();
	if (is_library) return flags;
	for (const [name, { flag }] of status.struct_globals ?? []) flags.set(name, flag);
	return flags;
}
