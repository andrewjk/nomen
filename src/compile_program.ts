import build from "./build.ts";
import type { Library } from "./lib.ts";
import parse from "./parse.ts";
import type BuildResult from "./types/BuildResult.ts";
import type ParseResult from "./types/ParseResult.ts";

type ParseOptions = NonNullable<Parameters<typeof parse>[3]>;
type BuildOptions = NonNullable<Parameters<typeof build>[1]>;

/**
 * Parse and check a whole program, skipping the bodies of System library
 * functions nothing live names (check/utils/dead_library.ts) when it is
 * checked for a native backend. Library bodies hold no user errors, so a
 * skip changes no diagnostic of the program's; should a skip ever surface
 * an error (a missed implicit call), the program is checked again in full
 * and that check's diagnostics are the answer.
 *
 * Build the tree with build_program, which handles a skip the build finds
 * wrong.
 */
export function parse_program(
	source: string,
	library: Library | undefined,
	file_path: string | undefined,
	options: ParseOptions = {},
): ParseResult {
	// The JS backend knows nothing of skipped bodies. NOMEN_SKIP_DEAD_LIBRARY=0
	// turns the skip off, to compare against a full compile.
	if (!library || options.arch === "js" || process.env.NOMEN_SKIP_DEAD_LIBRARY === "0") {
		return parse(source, library, file_path, options);
	}
	const parsed = parse(source, library, file_path, { ...options, skip_dead_library: true });
	if (!parsed.errors.length) return parsed;
	return parse(source, library, file_path, { ...options, skip_dead_library: false });
}

/**
 * Build a program parse_program checked. The liveness its skip rests on
 * is by name, so it can miss a function the compiler calls implicitly;
 * the build then still references the skipped function's label
 * (BuildResult.skipped_reached), and the program is checked and built
 * again without skipping — `parsed` is then the new tree, and `result`
 * is absent if that check reports errors.
 */
export function build_program(
	parsed: ParseResult,
	source: string,
	library: Library | undefined,
	file_path: string | undefined,
	parse_options: ParseOptions,
	build_options: BuildOptions,
): { parsed: ParseResult; result?: BuildResult } {
	const result = build(parsed.root, build_options);
	if (!result.skipped_reached) return { parsed, result };
	const full = parse(source, library, file_path, { ...parse_options, skip_dead_library: false });
	if (full.errors.length) return { parsed: full };
	return { parsed: full, result: build(full.root, build_options) };
}

/** parse_program then build_program; `result` is absent on errors. */
export default function compile_program(
	source: string,
	library: Library | undefined,
	file_path: string | undefined,
	parse_options: ParseOptions,
	build_options: BuildOptions,
): { parsed: ParseResult; result?: BuildResult } {
	const options = { ...parse_options, arch: build_options.arch ?? "c" };
	const parsed = parse_program(source, library, file_path, options);
	if (parsed.errors.length) return { parsed };
	return build_program(parsed, source, library, file_path, options, build_options);
}
