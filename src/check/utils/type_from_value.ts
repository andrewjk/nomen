import { is_int_literal } from "../../int_literal.ts";
import Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";
import { maybe_record_capture } from "./captures.ts";
import { functions_named } from "./functions_named.ts";
import resolve_declared_type from "./resolve_declared_type.ts";

export default function type_from_value(
	value: string,
	status: CheckStatus,
	qualifier?: string,
	start?: number,
): Type {
	// `unsafe`-code generic constants: inside a generic struct's method, the
	// per-instantiation element size and representation flags are compile-time
	// constants named after the type parameter (`T_SIZE`, `T_NEEDS_STRDUP`,
	// `T_FAT`). The monomorphizer substitutes them with literals; here they
	// just need a type so the generic form of the body checks. Library-only:
	// these expose core representation facts (element layout, string-ness),
	// so a user generic's `T_SIZE` stays an unknown value.
	// Literals first: they are the commonest values here, and every lookup
	// below scans a whole table (every function, every enum) to miss them.
	const literal = literal_type(value);
	if (literal) return literal;

	for (const tp of status.type_params) {
		if (
			value === `${tp}_SIZE` ||
			value === `${tp}_NEEDS_STRDUP` ||
			value === `${tp}_FAT` ||
			value === `${tp}_IS_VALUE_STRUCT` ||
			value === `${tp}_IS_NUMBER` ||
			value === `${tp}_IS_PLAIN` ||
			value === `${tp}_TAKES_OWNERSHIP` ||
			value === `${tp}_ENUM_OWNS` ||
			value === `${tp}_BOX_OWNS` ||
			value === `${tp}_HAS_COPY` ||
			value === `${tp}_COPY_SHARES` ||
			value === `${tp}_HAS_EQ` ||
			value === `${tp}_HAS_ORDER`
		) {
			const in_library = status.stack.some(
				(n) => n.node_type === "func" && (n as { is_library?: boolean }).is_library,
			);
			if (in_library) {
				if (value.endsWith("_SIZE")) return new Type("int", true);
				return new Type("bool", true);
			}
			return new Type("");
		}
	}

	// Is it a value that's been declared in a var/const or param?
	const decl_index = status.values.findLastIndex((v) => v.name === value);
	const decl_value = decl_index >= 0 ? status.values[decl_index] : undefined;
	if (decl_value) {
		// A reference to an ENCLOSING function's value from a closure lambda is
		// a capture; recording here covers every reference form (reads, method
		// receivers, assignment targets) — see check/utils/captures.ts.
		maybe_record_capture(value, decl_value, decl_index, status, start);
		return decl_value.type;
	}

	// Is it a declared struct/enum/bitset? Resolve by SOURCE name so a nested
	// type on a scope-unique emission label still resolves here (and only
	// while its declaring function is in scope).
	const declared = resolve_declared_type(value, status, qualifier);
	if (declared) {
		return new Type(declared.name);
	}

	const func_value = functions_named(status, value).at(-1);
	if (func_value) {
		return new Type("func");
	}

	// Is it an enum/bitset shorthand? (e.g. Direction_east)
	const may_be_case = value.includes("_");
	for (const e of may_be_case ? status.enums : []) {
		if (has_case_prefix(value, e.name)) {
			const case_name = value.substring(e.name.length + 1);
			if (e.cases.some((c) => c.name === case_name)) {
				return new Type(e.name);
			}
		}
	}
	for (const b of may_be_case ? status.bitsets : []) {
		if (has_case_prefix(value, b.name)) {
			const case_name = value.substring(b.name.length + 1);
			if (b.cases.includes(case_name)) {
				return new Type(b.name);
			}
		}
	}

	return new Type("");
}

/** The type of a literal (`null`, `true`, `"text"`, `'c'`, `42`, `1.5`), or
 *  undefined for anything else. No declared name can look like one. */
export function literal_type(value: string): Type | undefined {
	if (value === "null") {
		const t = new Type("null", true);
		t.is_nullable = true;
		return t;
	} else if (value === "true" || value === "false") {
		return new Type("bool", true);
	} else if (value.startsWith('"') && value.endsWith('"')) {
		return new Type("string", true);
	} else if (value.startsWith("'") && value.endsWith("'")) {
		return new Type("char", true);
	} else if (is_int_literal(value)) {
		return new Type("int", true);
	} else if (
		/^(\+|-)*\d+.\d+([eE](\+|-)?\d+)?$/.test(value) ||
		/^(\+|-)*\d+[eE](\+|-)?\d+$/.test(value)
	) {
		return new Type("float", true);
	}
	return undefined;
}

/** Does `value` start with `name` followed by `_` (an enum/bitset case
 *  shorthand like `Direction_east`)? Allocation-free: this runs once per
 *  declared enum for every unresolved value. */
function has_case_prefix(value: string, name: string): boolean {
	return (
		value.length > name.length + 1 && value.charCodeAt(name.length) === 95 && value.startsWith(name)
	);
}
