import add_error from "../add_error.ts";
import ParameterNode from "../nodes/ParameterNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import type ParseStatus from "./ParseStatus.ts";
import { parse_type_argument } from "./utils/parse_func_type.ts";

/** Does `value` start like a type name (word-shaped)? Used to disambiguate
 *  the `ptr T` pointer marker from a local variable named `ptr`. */
function is_word_token(value: string): boolean {
	return /^[A-Za-z_]\w*$/.test(value);
}
import accept from "./utils/accept.ts";
import consume from "./utils/consume.ts";
import consume_comptime_name, { comptime_splice_ahead } from "./utils/consume_comptime_name.ts";
import expect from "./utils/expect.ts";
import expect_close_angle from "./utils/expect_close_angle.ts";
import get_index from "./utils/get_index.ts";
import parse_qualified_name from "./utils/parse_qualified_name.ts";
import peek_current from "./utils/peek_current.ts";

function parse_type_base(status: ParseStatus): Type {
	// `#self` in a type position — the conformer's own type inside a trait
	// default signature (`func eq = (self, #self other, out bool)`). The
	// internal name is substituted per conformer at binding time
	// (utils/trait_defaults.ts) before anything checks or builds it, so no
	// emitted type ever carries the marker.
	if (peek_current(status) === "#" && !comptime_splice_ahead(status)) {
		const start = get_index(status);
		consume(status); // #
		const word = consume(status);
		if (word !== "self") {
			add_error(
				status,
				"unknown_comptime_type",
				`unknown comptime type '#${word}' — only '#self' and '#{...}' splices are defined`,
				start,
			);
			return new Type("");
		}
		const type = new Type("#self");
		type.start = start;
		return type;
	}
	// Tuple type: `[T1, T2, ...]`
	if (peek_current(status) === "[") {
		const start = get_index(status);
		accept("[", status);
		// Anonymous enum type: `[.ok(int), .error]` — a case list whose
		// entries start with `.` (a tuple element can never start with `.`).
		let type: Type;
		if (peek_current(status) === ".") {
			type = parse_anon_enum_type(status);
		} else {
			const tuple_types: Type[] = [];
			if (peek_current(status) !== "]") {
				tuple_types.push(parse_type(status));
				while (accept(",", status)) {
					// Allow trailing comma
					if (peek_current(status) === "]") break;
					tuple_types.push(parse_type(status));
				}
			}
			expect("]", status);
			// Variadic tuple type: follows `...` prefix handled by caller
			type = new Type("tuple");
			type.start = start;
			type.tuple_types = tuple_types;
			// Variadic tuple marker — caller may set is_array via the ... prefix
			if (accept("?", status)) {
				type.is_nullable = true;
			}
		}
		// `[T1, T2][]` / `[.ok, .err][]` — an array whose element is a
		// tuple / anonymous enum (both materialize to a struct, so the
		// single storage_kind holds).
		apply_array_suffix(type, status);
		if (type.elem) {
			add_error(
				status,
				"nested_arrays_tuples",
				`nested arrays of tuples/enums are not supported — an element cannot be both a tuple and an array`,
				start,
			);
		}
		return type;
	}

	// `ptr T` — a raw typed pointer, only legal in library `unsafe` code
	// (the checker enforces the unsafe context; the parser only parses it).
	// Only a pointer MARKER when a type name follows (`var ptr = 5` keeps
	// `ptr` available as an inferred-local name).
	const is_pointer =
		peek_current(status) === "ptr" && is_word_token(status.tokens[status.i + 1]?.value ?? "");
	if (is_pointer) {
		consume(status);
	}
	const is_view = accept("view", status);
	const is_ref = accept("ref", status);
	const start = get_index(status);
	// `Controls::Button` — qualified references flatten to the bare name
	// A `#{...}` splice in a `#for` arm keeps its template as the type's name
	// until the loop expands (splice_type in check/utils/comptime.ts).
	const { base: base_in, qualifier } = comptime_splice_ahead(status)
		? { base: consume_comptime_name(status) ?? "", qualifier: undefined }
		: parse_qualified_name(status, consume(status), start);
	// The unsigned float family is retired: it enforced nothing beyond its
	// literals (a `ufloat` happily holds `2.0 - 4.0`), so the float family
	// is the fix. Recover as the mapped float type so the rest of the
	// declaration checks clean.
	const RETIRED_FLOAT_TYPES: Record<string, string> = {
		ufloat: "float",
		ufloat32: "float32",
		ufloat64: "float64",
	};
	let base = base_in;
	const retired = RETIRED_FLOAT_TYPES[base];
	if (retired) {
		add_error(status, "retired_name", `'${base}' has retired — use '${retired}'`, start);
		base = retired;
	}
	// `Self` is reserved (and undocumented) — the struct's own type spells
	// `#self` (the placeholder trait signatures and generated members use).
	// Rejecting here catches the trait-declaration path, whose body-less
	// signatures the checker never resolves, with one clear message.
	if (base === "Self") {
		add_error(
			status,
			"self_type_spelling",
			`'Self' is not a type — spell the struct's own type as '#self'`,
			start,
		);
	}
	const type = new Type(base);
	if (qualifier) type.qualifier = qualifier;
	type.start = start;
	if (is_view) type.is_view = true;
	if (is_ref) type.is_ref = true;
	if (accept("<", status)) {
		type.type_args = [parse_type_argument(status)];
		while (accept(",", status)) {
			type.type_args.push(parse_type_argument(status));
		}
		expect_close_angle(status);
	}
	// Variable-mode enum (PERF_PLAN item 13): `Enum.case` — a case-qualified
	// type (`Res.ok`, `Option<int>.some`). The type's name flattens to the
	// mangled mono form (`Res_ok`) — the same flattening generic
	// instantiations use — and `case_enum`/`case_name` record the base enum
	// + case so the checker can validate them and materialize the
	// single-case mono (see resolve_case_enum_type). Over a GENERIC enum the
	// name stays the bare generic (the `Option_int` mono must materialize
	// first — mono-of-a-mono order), so the checker derives the mangled
	// form after the generic mono exists.
	if (accept(".", status)) {
		const case_start = get_index(status);
		const case_name = consume(status);
		if (!/^[A-Za-z_]\w*$/.test(case_name)) {
			add_error(status, "invalid_enum_case", `Invalid enum case name: ${case_name}`, case_start);
		} else {
			type.case_enum = type.name;
			type.case_name = case_name;
			if (!type.type_args?.length) {
				// Double-underscore join: the mangled mono name must not collide
				// with the BASE enum's C tag constants (`Res_err`/`Res_ok` —
				// `Res_ok` would steal the constant's identifier in the emitted
				// C), nor with generic-mono spellings (`Result_int_string`).
				type.name = `${type.name}__${case_name}`;
			}
		}
	}
	if (accept("?", status)) {
		type.is_nullable = true;
	}
	apply_array_suffix(type, status);
	if (is_pointer) {
		// A pointer is a bare machine word — no views/refs/arrays of
		// pointers, and no pointer-to-array. (Pointer-to-pointer would also
		// parse here as `ptr ptr T`; reject it with the same rule.)
		if (type.is_view || type.is_ref || type.is_array || type.is_pointer) {
			add_error(
				status,
				"ptr_type_cannot_combined",
				`ptr type cannot be combined with view/ref/array or another ptr`,
				start,
			);
		}
		type.is_pointer = true;
		type.is_view = undefined;
		type.is_ref = undefined;
		type.storage_kind = undefined;
		type.is_nullable = undefined;
		type.length = undefined;
	}
	// `Array<T>` is the generic heap `Array` struct (monomorphized to
	// `Array_<T>`), NOT a raw `T[]` stack array. Keep `is_array` (so the whole
	// array dispatch/bounds/for-of machinery applies) but mark it
	// `is_array_heap` so the check/build can distinguish it deterministically
	// from a raw `T[]`/`T[N]` annotation and from an array-literal VALUE (both
	// stay plain `is_array` without the flag). This replaces the old
	// order-dependent "does the mono struct exist?" build-time gate — see the
	// ROADBLOCKS `Array<T>.set` entry.
	if (type.is_array === undefined && type.name === "Array" && type.type_args?.length === 1) {
		const elem = type.type_args[0];
		// `Array<int>?`: the `?` is the ARRAY's own (the array may be null);
		// below, `is_nullable` is re-read as the element's nullability.
		if (type.is_nullable) {
			type.is_nullable_array = true;
		}
		if (elem.name === "func" && elem.func_params === undefined) {
			add_error(
				status,
				"func_type_cannot_array",
				`a func type cannot be an array or container element type`,
				start,
			);
		}
		if (elem.is_array) {
			// `Array<Array<int>>` / `Array<int[]>` / `Array<Array<Array<int>>>` —
			// a nested array. Nested arrays are HEAP-OF-POINTERS at every level:
			// a level whose slots hold row references lowers as a heap
			// `Array_<T>`-shaped buffer of `Array_<T>*` pointers (the inner
			// buffer's inline storage is variable-size, so it can only be
			// referenced, never embedded). The spelling flattens onto `elem`,
			// which may itself carry a chain for three-plus levels.
			if (!elem.is_array_heap) {
				elem.is_array_heap = true;
			}
			type.name = elem.name;
			type.elem = elem;
			type.is_array = true;
			type.is_array_heap = true;
			type.is_nullable = undefined;
			type.type_args = undefined;
			return type;
		}
		// `Array<[int, string]>` — the element is a tuple. The tuple has no
		// name of its own (it materializes to a generated struct at check
		// time), so the flattening below would collapse it to the bare name
		// "tuple" and lose the element types. Carry the tuple shape on the
		// array type instead; materialize_type turns the pair into the
		// materialized `_Tuple_...` struct name (preserving heap storage).
		if (elem.name === "tuple" && elem.tuple_types?.length) {
			type.name = elem.name;
			type.tuple_types = elem.tuple_types;
			type.is_array = true;
			type.is_array_heap = true;
			type.is_nullable = elem.is_nullable;
			type.type_args = undefined;
			return type;
		}
		type.name = elem.name;
		type.is_array = true;
		type.is_array_heap = true;
		type.is_nullable = elem.is_nullable;
		// Keep a GENERIC element's own args (`Array<Box<Cell>>` → name Box,
		// args [Cell]): materialize_type flattens the element to its mono
		// name once the mono can be materialized (check time).
		type.type_args = elem.type_args;
	}
	// `Func<T1, ..., Tn>` — REMOVED syntax (the alias spelling of a func
	// type). One clear retirement error; the desugar still runs so nothing
	// downstream cascades (the `class` retirement pattern).
	if (type.name === "Func" && type.type_args?.length) {
		add_error(
			status,
			"func_generic_removed",
			`Func<...> has been removed — spell func types as 'func (params, out result)'`,
			start,
		);
		if (type.is_array || type.is_pointer || type.is_view || type.is_ref) {
			add_error(
				status,
				"func_type_cannot_combine",
				`Func<...> cannot be combined with '[]'/'ptr'/'view'/'ref'`,
				start,
			);
			return type;
		}
		const args = type.type_args;
		const func_type = new Type("func");
		func_type.start = type.start;
		// `Func<...>?` — the nullable marker carries onto the func type.
		if (type.is_nullable) {
			func_type.is_nullable = true;
		}
		// Always a (possibly empty) array: consumers detect a func-typed
		// binding/value by `func_params !== undefined`.
		func_type.func_params = [];
		for (let i = 0; i < args.length - 1; i++) {
			if (args[i].name === "void") {
				add_error(
					status,
					"void_type_argument",
					`'void' is only allowed as the result (last) type argument of Func<...>`,
					start,
				);
				continue;
			}
			const param = new ParameterNode(start, "");
			if (args[i].name === "func") {
				// A nested func parameter carries its signature on the
				// ParameterNode (the convention every consumer reads).
				param.type = new Type("func");
				param.func_params = args[i].func_params;
				param.func_return_type = args[i].func_return_type;
			} else {
				param.type = args[i];
			}
			func_type.func_params.push(param);
		}
		const result = args[args.length - 1];
		if (result.name !== "void") func_type.func_return_type = result;
		return func_type;
	}
	return type;
}

/**
 * Apply the `[]` / `[N]` array suffix(es) to a parsed type. Raw nesting
 * (`int[][]`, `int[][][]`, …) is supported at any depth: every level beyond
 * the first describes the ELEMENT, carried on `Type.elem` as a chain, and
 * every level is HEAP — a nested array is a heap `Array_<T>`-shaped buffer
 * whose slots are `Array_<T>*` row pointers (the row buffer's inline
 * variable-size storage can only be referenced, never embedded). The
 * outermost level keeps a spelled compile-time `length` (`int[2][]`) as a
 * literal-count check; the heap header carries the runtime length.
 */
function apply_array_suffix(type: Type, status: ParseStatus): void {
	if (!accept("[", status)) return;
	type.is_array = true;
	if (peek_current(status) !== "]") {
		type.length = new ValueNode(get_index(status), consume(status));
	}
	expect("]", status);
	// Each further suffix nests one level deeper: the current type becomes
	// the OUTER level and its element is the inner array (heap). All levels
	// of a nested array are heap-of-pointers, so the outer level is heap
	// storage too (a `struct Array_<T>*`, not a raw stack C array).
	while (accept("[", status)) {
		// The recursive row-destroy walk allocates one callee-saved register
		// pair per level (plus one for the innermost owned-slot loop) — five
		// levels (four elem links) is the x19–x28 budget.
		if (nested_chain_depth(type) >= 4) {
			add_error(
				status,
				"nested_arrays_deeper",
				`nested arrays deeper than five levels are not supported`,
				type.start ?? get_index(status),
			);
		}
		const inner = new Type(type.name);
		inner.is_array = true;
		// The inner level is always heap: elements are referenced through
		// `Array_<T>*` pointers, never embedded.
		inner.is_array_heap = true;
		if (peek_current(status) !== "]") {
			inner.length = new ValueNode(get_index(status), consume(status));
		}
		expect("]", status);
		inner.elem = type.elem;
		type.elem = inner;
		// Every level of the chain is heap; the outer keeps its own spelled
		// length (checked against literal counts) but lowers as a pointer.
		type.is_array_heap = true;
	}
	// `int?[][]`: the `?` is the innermost ELEMENT's, so it belongs on the
	// innermost row (as `Array<Array<int?>>` spells it).
	if (type.elem && type.is_nullable) {
		let row = type.elem;
		while (row.elem) row = row.elem;
		row.is_nullable = true;
		type.is_nullable = undefined;
	}
}

/** How many `elem` links a type's nested-array chain carries (0 = flat). */
function nested_chain_depth(type: Type): number {
	let depth = 0;
	let t = type.elem;
	while (t) {
		depth += 1;
		t = t.elem;
	}
	return depth;
}

/**
 * Anonymous enum type: `[.ok(int), .error]`. Each case is `.name` optionally
 * followed by a parenthesized payload type list. The leading `[` has already
 * been consumed by the caller; a leading `.` cannot begin a tuple element, so
 * the two bracket forms are unambiguous.
 */
function parse_anon_enum_type(status: ParseStatus): Type {
	const cases: { name: string; types: Type[] }[] = [];
	if (peek_current(status) !== "]") {
		parse_anon_enum_case(cases, status);
		while (accept(",", status)) {
			// Allow trailing comma
			if (peek_current(status) === "]") break;
			parse_anon_enum_case(cases, status);
		}
	}
	expect("]", status);
	const type = new Type("anon_enum");
	type.enum_cases = cases;
	if (accept("?", status)) {
		type.is_nullable = true;
	}
	return type;
}

function parse_anon_enum_case(cases: { name: string; types: Type[] }[], status: ParseStatus) {
	const start = get_index(status);
	expect(".", status);
	const name = consume(status);
	const types: Type[] = [];
	if (accept("(", status)) {
		if (peek_current(status) !== ")") {
			types.push(parse_type(status));
			while (accept(",", status)) {
				if (peek_current(status) === ")") break;
				types.push(parse_type(status));
			}
		}
		expect(")", status);
	}
	if (cases.some((c) => c.name === name)) {
		add_error(status, "duplicate_enum_case", `Duplicate enum case: ${name}`, start);
	}
	cases.push({ name, types });
}

/**
 * Type entry point. Parses the base shape, then applies the ERRORS_PLAN
 * result suffix — `T ! E` (a result), `T ! E1, E2` (a composed set), or
 * `T ! [.case, ...]` (an anonymous error set). The wrapper form matters:
 * tuples and anonymous enums return early from the base parser, so a
 * `[T1, T2] ! E` success type would otherwise leave the `!` dangling.
 */
export default function parse_type(status: ParseStatus): Type {
	// `view` and an array suffix share one `storage_kind`, so the array
	// suffix overwrites the view marker: note the spelled `view` up front.
	const spelled_view = peek_current(status) === "view";
	const type = parse_type_base(status);
	if (spelled_view) view_of_array(type, status);
	return apply_result_suffix(type, status);
}

/**
 * `view string[]` / `view Array<string>` — a view of an array's ELEMENTS
 * (what `words.slice(a, b)` yields): a borrowed (ptr, len) slice, not an
 * array. The spelling matters for `string`, where plain `view string` is a
 * view of one string's chars; for other element types it is the same as
 * `view T`. A nested spelling (`view int[][]`) views the rows.
 */
function view_of_array(type: Type, status: ParseStatus): void {
	if (!type.is_array) return;
	if (type.length !== undefined || type.is_nullable_array) {
		add_error(
			status,
			"view_fixed_or_nullable",
			`a view cannot have a fixed length or be nullable — spell 'view ${type.name}[]'`,
			type.start ?? get_index(status),
		);
	}
	type.is_nullable_array = undefined;
	type.length = undefined;
	type.is_view = true;
	type.view_of_elements = true;
}

function apply_result_suffix(type: Type, status: ParseStatus): Type {
	// ERRORS_PLAN: `T ! E` — the result-type form, or a composed set
	// `T ! E1, E2, ...` (comma-separated like a trait list). Pure sugar over
	// the core generic: the type becomes `Result<T, E>` — for a SET, the E
	// slot is ONE anonymous enum over the whole member enums (tagged by
	// origin, cases named by member type name; the anon-enum machinery sorts
	// cases canonically, so `! A, B` ≡ `! B, A`). `is_result_form` marks the
	// `!` spelling (parse_function reads it on the `out` slot to enable
	// bare-return lifting and to stamp the member list; elsewhere it is
	// inert). The E gate (error enums only) is enforced at check time.
	if (accept("!", status)) {
		const bang_start = type.start ?? get_index(status);
		if (type.name === "void") {
			add_error(
				status,
				"void_result_success",
				`'void' cannot be a '!' success type — spell the unit result form \`out ! E\` instead`,
				bang_start,
			);
		} else if (type.name === "Result") {
			add_error(
				status,
				"nested_result",
				`a '!' result cannot wrap another result — spell Result<Result<T, E>, E2> explicitly if that is meant`,
				bang_start,
			);
		}
		const err_slot = parse_error_set(status);
		return make_result_type(type, err_slot, bang_start);
	}
	return type;
}

/**
 * Parse the error side of a `!` form: one enum, a comma-separated composed
 * set, or an anonymous error set (`[.case, ...]`). Returns the E-slot type —
 * the named/anon enum itself for a single member, or the generated
 * origin-tagged anon enum for a composed set.
 */
export function parse_error_set(status: ParseStatus, bang_start?: number): Type {
	const err_types: Type[] = [parse_type(status)];
	// (In a function type the next parameter can follow: `func (int ! E, out int)`.)
	const ends = () => ["out", "mv", "ref"].includes(status.tokens[status.i + 1]?.value);
	while (peek_current(status) === "," && !ends()) {
		consume(status);
		const member = parse_type(status);
		if (err_types.some((t) => t.name === member.name)) {
			add_error(
				status,
				"duplicate_error_type",
				`Duplicate error type: ${member.name}`,
				member.start ?? get_index(status),
			);
		}
		err_types.push(member);
	}
	if (err_types.length === 1) {
		// A single anonymous enum member (`! [.notfound, .network]`) IS the
		// error enum — it materializes to its generated mono like any
		// anonymous enum. No marker: the checker treats an unmarked anon E
		// slot as an anonymous error set.
		return err_types[0];
	}
	for (const member of err_types) {
		if (member.name === "anon_enum") {
			add_error(
				status,
				"anonymous_error_set",
				`an anonymous error set cannot join a composed set — name the error enum instead`,
				member.start ?? bang_start ?? get_index(status),
			);
		}
	}
	const composed = new Type("anon_enum");
	composed.start = bang_start ?? get_index(status);
	composed.enum_cases = err_types.map((m) => ({ name: m.name, types: [m] }));
	composed.is_composed_error_set = true;
	return composed;
}

/**
 * Build the result type for the `!` forms: `Result<T, E>` for `T ! E`, and
 * `UnitResult<E>` for the unit form (`out ! E`) — a function that returns
 * nothing but may fail.
 */
export function make_result_type(ok_type: Type | undefined, err_type: Type, start: number): Type {
	const result_type = new Type(ok_type ? "Result" : "UnitResult");
	result_type.start = start;
	result_type.type_args = ok_type ? [ok_type, err_type] : [err_type];
	result_type.is_result_form = true;
	return result_type;
}
