import BaseNode from "./BaseNode.ts";
import type FunctionNode from "./FunctionNode.ts";
import ParameterNode from "./ParameterNode.ts";
import Type from "./Type.ts";

export default class EnumNode extends BaseNode {
	visibility: "pub" | "private" | "internal";
	name: string;
	/** `start` (the `case` keyword's offset) and `doc` are set for parsed
	 *  cases so doc comments can document them; generated cases have
	 *  neither. */
	cases: {
		name: string;
		params: ParameterNode[];
		tag_index?: number;
		start?: number;
		doc?: string;
	}[];
	/** True when this enum is defined in the appended System library source. */
	is_library?: boolean;
	/** Declared `mv enum` (STRUCT_PLAN_3 B1a): bindings mv instead of
	 *  copy. */
	is_owning?: boolean;
	/** Type parameter names (e.g. ["T", "E"] in `enum Result<T, E>`). */
	type_params: string[];
	/** True when type_params is non-empty (set during check). */
	is_generic?: boolean;
	/**
	 * True when declared with the `checked` modifier (`pub checked enum Result<T, E>`).
	 * A checked enum's values may not be silently discarded: a statement-position
	 * call whose result type is a checked enum is a compile error. Callers must
	 * bind the value (e.g. `var _ = f.close()`) or match on it. Copied onto
	 * monomorphized instantiations by `monomorphize_enum`.
	 */
	checked?: boolean;
	/** True when declared with the `error` keyword (`error FetchError { ... }`)
	 * — the third specialized declaration next to `enum` and `bitset`. An
	 * error enum IS an enum (cases, payloads, match, shorthand all inherited);
	 * the keyword adds exactly two semantics: always `checked` (stamped below
	 * in check_enum_node — no opt-out), and `!`-eligible (only error enums may
	 * appear after `!` in a `T ! E` result type). Copied onto monomorphized
	 * instantiations by `monomorphize_enum` alongside `checked`.
	 */
	is_error?: boolean;
	/**
	 * Compile-time pragmas parsed INSIDE the body — `#if`/`#switch` target
	 * selection and `#for` loops generating cases (`#{case.name}` templates).
	 * Expands at the enum's own check, exactly like a struct's
	 * (see StructNode.member_pragmas).
	 */
	member_pragmas?: BaseNode[];
	/**
	 * ERRORS_PLAN composed sets: set on the GENERATED anon enum that fills
	 * the E slot of a `T ! E1, E2` result — its cases carry whole member
	 * enums, tagged by origin. Distinguishes it from an anonymous error set
	 * (`T ! [.notfound, ...]`), where the generated anon enum IS the error
	 * enum (`is_error` is stamped instead).
	 */
	is_composed_error_set?: boolean;
	/** Set on monomorphized instantiations: the generic template's name. */
	template_name?: string;
	/** Set on monomorphized instantiations: the concrete type args. */
	template_args?: Type[];
	/**
	 * The source-level name when `name` was rewritten to a scope-unique
	 * emission label (see `assign_type_label` in check_block_node). Undefined
	 * for top-level enums, whose source name IS their emission name.
	 */
	source_name?: string;
	/**
	 * A comptime name splice for the enum's own name — `enum #{w} { ... }`
	 * inside a file-scope `#for` (declaration generation). The template as
	 * written; the expansion folds it into `name`.
	 */
	comptime_name?: string;
	/**
	 * Variable-mode enum (PERF_PLAN item 13): set on a synthesized
	 * single-case mono (`Res.ok` → enum `Res_ok` whose cases are [ok]).
	 * `parent_enum` names the base enum; every case carries the ORIGINAL
	 * declaration index in `tag_index` so tags stay consistent with the
	 * base (a case-mono value's tag equals the base case's tag).
	 */
	is_case_mono?: boolean;
	parent_enum?: string;
	/** Methods declared in the body (`func area = (self, out int)`). The
	 *  checker hoists each into a free function `<Enum>__<name>` taking the
	 *  enum as its first parameter (enum_methods.ts); `e.area()` calls it. */
	functions: FunctionNode[];
	/** Traits the enum conforms to (`enum Shape: Stringable { ... }`). */
	traits: string[];
	/** Set once enum_methods.ts has hoisted the methods and synthesized the
	 *  derived ones (idempotent across nested block checks). */
	methods_hoisted?: boolean;

	constructor(
		start: number,
		visibility: "pub" | "private" | "internal",
		name: string,
		cases?: { name: string; params: ParameterNode[] }[],
	) {
		super("enum", start);
		this.visibility = visibility;
		this.name = name;
		this.cases = cases || [];
		this.type_params = [];
		this.functions = [];
		this.traits = [];
	}

	get has_associated_data(): boolean {
		return this.cases.some((c) => c.params.length > 0);
	}
}
