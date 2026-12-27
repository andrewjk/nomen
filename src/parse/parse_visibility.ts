import add_error from "../add_error.ts";
import parse_bitset from "./parse_bitset.ts";
import parse_declaration from "./parse_declaration.ts";
import parse_enum from "./parse_enum.ts";
import parse_extend from "./parse_extend.ts";
import parse_function from "./parse_function.ts";
import parse_named_type, { starts_named_type } from "./parse_named_type.ts";
import parse_struct from "./parse_struct.ts";
import parse_trait from "./parse_trait.ts";
import type ParseStatus from "./ParseStatus.ts";
import class_retired_error from "./utils/class_retired_error.ts";
import consume from "./utils/consume.ts";
import get_index from "./utils/get_index.ts";
import peek_current from "./utils/peek_current.ts";
import peek_next from "./utils/peek_next.ts";
import private_retired_error from "./utils/private_retired_error.ts";

export default function parse_visibility(
	visibility: "pub" | "private" | "internal",
	status: ParseStatus,
) {
	// Visibility is two-valued: `pub` (everywhere) and `internal` (this
	// library). An unmarked declaration is already the tightest scope — a
	// file-scoped root declaration — so `private` retired (it named the
	// default): using it is one clear error, then the declaration continues
	// unmarked (no cascade). Struct, enum and extend members default `pub`;
	// trait members are exported with their contract.
	if (visibility === "private") {
		private_retired_error(status);
	}
	const next = peek_next(status);
	switch (next) {
		case "const":
		case "var":
		case "view":
		case "ref": {
			if (visibility === "internal" && status.stack.at(-1)?.node_type === "trait") {
				add_error(
					status,
					"trait_field_modifier",
					`Trait fields cannot be ${visibility}`,
					get_index(status),
				);
				consume(status);
			} else {
				parse_declaration(visibility, next, status);
			}
			break;
		}
		case "mv": {
			// `mv` doubles as the declared-ownership modifier
			// (`pub mv struct X` / `pub mv enum X`). When the token after
			// `mv` is a type-declaration keyword, parse the type
			// declaration; otherwise `mv` is the transfer binding prefix.
			// `pub mv error = X()` is a field named with a keyword (the
			// declaration reports the reserved word), not a type.
			const kind =
				status.tokens[status.i + 3]?.value === "=" ? undefined : status.tokens[status.i + 2]?.value;
			if (kind === "struct" || kind === "enum" || kind === "error") {
				consume(status); // the visibility — parse_* takes it as a param
				consume(status); // mv
				if (kind === "struct") {
					parse_struct(visibility, status, true);
				} else {
					parse_enum(visibility, status, true, kind === "error");
				}
				break;
			}
			if (visibility === "internal" && status.stack.at(-1)?.node_type === "trait") {
				add_error(
					status,
					"trait_field_modifier",
					`Trait fields cannot be ${visibility}`,
					get_index(status),
				);
				consume(status);
			} else {
				parse_declaration(visibility, "mv", status);
			}
			break;
		}
		case "readonly": {
			parse_declaration(visibility, "var", status, true);
			break;
		}
		case "struct": {
			parse_struct(visibility, status);
			break;
		}
		case "class": {
			// STRUCT_PLAN_3 Phase R: `class` has retired — one clear
			// error, then the declaration continues as a `mv
			// struct` (no cascade).
			consume(status); // the visibility — parse_struct takes it as a param
			class_retired_error(status);
			parse_struct(visibility, status, true);
			break;
		}
		case "extend": {
			parse_extend(visibility, status);
			break;
		}
		case "enum": {
			parse_enum(visibility, status);
			break;
		}
		case "error": {
			// ERRORS_PLAN: `<visibility> error FetchError { ... }` — an
			// always-checked, `!`-eligible enum declaration.
			parse_enum(visibility, status, false, true);
			break;
		}
		case "checked": {
			// `<visibility> checked enum/bitset …` — the parse_* functions
			// consume the visibility, then the `checked` modifier, then the
			// kind keyword. Disambiguate on the token after `checked`.
			const next2 = status.tokens[status.i + 2]?.value;
			if (next2 === "enum") {
				parse_enum(visibility, status);
			} else if (next2 === "bitset") {
				parse_bitset(visibility, status);
			} else {
				add_error(
					status,
					"expected_enum_bitset",
					`Expected enum or bitset after checked`,
					get_index(status),
				);
				consume(status);
			}
			break;
		}
		case "bitset": {
			parse_bitset(visibility, status);
			break;
		}
		case "type": {
			if (starts_named_type(status, status.i + 1)) {
				parse_named_type(visibility, status);
				break;
			}
			visibility_not_allowed(status);
			break;
		}
		case "trait": {
			parse_trait(visibility, status);
			break;
		}
		case "func": {
			if (visibility === "internal" && status.stack.at(-1)?.node_type === "trait") {
				add_error(
					status,
					"trait_function_modifier",
					`Trait functions cannot be ${visibility}`,
					get_index(status),
				);
				consume(status);
			} else {
				parse_function(visibility, status);
			}
			break;
		}
		case "final": {
			// `<visibility> final func …` — a finisher (FunctionNode.is_final).
			if (status.tokens[status.i + 2]?.value === "func") {
				consume(status); // the visibility
				consume(status); // final
				parse_function(visibility, status, undefined, false, false, false, true);
			} else {
				add_error(
					status,
					"expected_func_after_final",
					"Expected func after final",
					get_index(status),
				);
				consume(status);
			}
			break;
		}
		case "inline": {
			consume(status);
			// `<visibility> inline func …` — consume the `inline` marker too
			// (for the bare statement-level form, current is already `func`).
			if (peek_current(status) === "inline") {
				consume(status);
			}
			// `<visibility> inline unsafe func …` — the unsafe marker may sit
			// between the modifiers.
			let unsafe_fn = false;
			if (peek_current(status) === "unsafe") {
				consume(status);
				unsafe_fn = true;
			}
			if (peek_current(status) === "func") {
				parse_function(visibility, status, undefined, true, false, unsafe_fn);
			} else {
				add_error(
					status,
					"expected_func_after_inline",
					"Expected func after inline",
					get_index(status),
				);
			}
			break;
		}
		case "foreign": {
			consume(status);
			// `<visibility> foreign func …` — a body-less declaration whose
			// body is a C-library symbol call. Library-only (checker-enforced).
			if (peek_current(status) === "func") {
				parse_function(visibility, status, undefined, false, true);
			} else {
				add_error(
					status,
					"expected_func_after_foreign",
					"Expected func after foreign",
					get_index(status),
				);
			}
			break;
		}
		case "unsafe": {
			consume(status);
			// `<visibility> unsafe func …` — the whole body is an unsafe
			// context (ptr values, indexing, pointer casts). Library-only:
			// the lockdown boundary check runs in parse_function.
			if (peek_current(status) === "unsafe") {
				consume(status);
			}
			if (peek_current(status) === "inline") {
				consume(status);
				if (peek_current(status) === "func") {
					parse_function(visibility, status, undefined, true, false, true);
				} else {
					add_error(
						status,
						"expected_func_after_inline",
						"Expected func after inline",
						get_index(status),
					);
				}
				break;
			}
			if (peek_current(status) === "func") {
				parse_function(visibility, status, undefined, false, false, true);
			} else {
				add_error(
					status,
					"expected_func_after_unsafe",
					"Expected func after unsafe",
					get_index(status),
				);
			}
			break;
		}
		case "#": {
			const next2 = status.tokens[status.i + 2]?.value;
			if (next2 === "init") {
				consume(status); // consume pub
				consume(status); // consume #
				consume(status); // consume init
				parse_function(visibility, status, "#init");
			} else if (next2 === "destroy") {
				consume(status); // consume pub
				consume(status); // consume #
				consume(status); // consume destroy
				parse_function(visibility, status, "#destroy");
			} else if (next2 === "handle") {
				consume(status); // consume pub
				consume(status); // consume #
				consume(status); // consume handle
				parse_function(visibility, status, "#handle");
			} else {
				add_error(
					status,
					"expected_member_after_pub",
					`Expected #init, #destroy or #handle after pub`,
					get_index(status),
				);
				consume(status);
			}
			break;
		}

		default: {
			visibility_not_allowed(status);
		}
	}
}

function visibility_not_allowed(status: ParseStatus): void {
	add_error(
		status,
		"visibility_not_allowed",
		`Visibility can only be set for const, var, mv, readonly, struct, trait, type or func`,
		get_index(status),
	);
	consume(status);
}
