import { is_c_word, is_reserved_symbol } from "../../build_common/reserved_names.ts";

/**
 * Maps an Nomen function/variable name to a C-safe name. Nomen allows names that
 * collide with C keywords (e.g. `double`, `abs`) or C stdlib symbols, so we
 * prefix them with `_nomen_` to avoid conflicts.
 */
const C_CONFLICTS = new Set([
	// C keywords
	"auto",
	"break",
	"case",
	"char",
	"const",
	"continue",
	"default",
	"do",
	"double",
	"else",
	"enum",
	"foreign",
	"float",
	"for",
	"goto",
	"if",
	"inline",
	"int",
	"long",
	"register",
	"restrict",
	"return",
	"short",
	"signed",
	"sizeof",
	"static",
	"struct",
	"switch",
	"typedef",
	"union",
	"unsigned",
	"void",
	"volatile",
	"while",
	"_Bool",
	"_Complex",
	"_Imaginary",
	// C stdlib functions that might conflict
	"abs",
	"exit",
	"atexit",
	"abort",
	"atoi",
	"atof",
	"atol",
	"getchar",
	"putchar",
	"puts",
	"gets",
	"system",
	"rand",
	"srand",
	// libc / libm / POSIX symbols the generated C declares through its
	// headers: a user global or free function with one of these names is a
	// "redefinition as different kind of symbol" (or silently binds to the
	// libc one). Names that System's raw C bodies read as parameters
	// (`index`, `free`) are left out: renaming the parameter would strand
	// the raw text.
	"log",
	"log2",
	"log10",
	"exp",
	"exp2",
	"pow",
	"sqrt",
	"cbrt",
	"sin",
	"cos",
	"tan",
	"asin",
	"acos",
	"atan",
	"atan2",
	"sinh",
	"cosh",
	"tanh",
	"floor",
	"ceil",
	"round",
	"trunc",
	"fabs",
	"fmod",
	"fmin",
	"fmax",
	"hypot",
	"dup",
	"dup2",
	"open",
	"close",
	"read",
	"write",
	"pipe",
	"fork",
	"kill",
	"wait",
	"sleep",
	"usleep",
	"time",
	"clock",
	"signal",
	"raise",
	"remove",
	"rename",
	"unlink",
	"link",
	"stat",
	"access",
	"getenv",
	"setenv",
	"malloc",
	"calloc",
	"realloc",
	"printf",
	"sprintf",
	"snprintf",
	"fprintf",
	"scanf",
	"strlen",
	"strcmp",
	"strcpy",
	"strdup",
	"memcpy",
	"memmove",
	"memset",
	"memcmp",
	"qsort",
	"bsearch",
	"random",
	"select",
	"socket",
	"bind",
	"listen",
	"accept",
	"connect",
	"send",
	"recv",
	// Objective-C reserved identifiers (the C backend emits .m files compiled
	// in ObjC mode, where these are built-in types/keywords).
	"id",
	"SEL",
	"IMP",
	"BOOL",
	"nil",
	"Nil",
	"YES",
	"NO",
	"super",
	"autoreleasepool",
	"description",
]);

/** The program's globals whose names are C's: see set_escaped_globals. */
let escaped_globals = new Set<string>();
let in_library = false;

/** The program's own names that start with `_nomen_`, and the C words they
 *  would clash with once escaped: see set_program_names. */
let prefixed_names = new Set<string>();
let clashing_words = new Set<string>();

/**
 * Give the build every name the program declares. `_nomen_` is the escape's
 * own prefix (and the runtime's), so a program name that starts with it is
 * escaped too, and `double` beside `_nomen_double` gets another prefix. An
 * escaped name is never in either set, so escaping one twice changes nothing.
 */
export function set_program_names(names: Set<string>): void {
	prefixed_names = new Set([...names].filter((name) => name.startsWith("_nomen_")));
	clashing_words = new Set(
		[...prefixed_names].map((name) => name.slice("_nomen_".length)).filter((w) => names.has(w)),
	);
}

/** The C spelling of a name that is a C word or the runtime's. */
export function escape_c_word(name: string): string {
	return !in_library && clashing_words.has(name) ? `nmw_${name}` : `_nomen_${name}`;
}

/**
 * Give the build the names of the program's globals. One that C's headers
 * declare (`var y1`) is escaped, with every local that shares its name.
 */
export function set_escaped_globals(names: Iterable<string>): void {
	escaped_globals = new Set([...names].filter(is_reserved_symbol));
	in_library = false;
}

/**
 * Emit library code: it doesn't see the program's globals, and its raw bodies
 * read parameters (`index`, `free`) by their own names.
 */
export function emit_library_code(is_library: boolean | undefined, emit: () => void): void {
	const was_in_library = in_library;
	in_library = !!is_library;
	try {
		emit();
	} finally {
		in_library = was_in_library;
	}
}

export default function c_function_name(name: string): string {
	if (!in_library && escaped_globals.has(name)) return `nmg_${name}`;
	if (!in_library && prefixed_names.has(name)) return `nmw_${name}`;
	if (C_CONFLICTS.has(name) || is_c_word(name)) return escape_c_word(name);
	return name;
}
