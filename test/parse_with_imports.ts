import path from "node:path";

import { get_library } from "../src/lib";
import parse from "../src/parse";

const system = get_library(path.resolve(import.meta.dirname, "../core"));

/**
 * Whether a test's check skips the System library bodies its program never
 * names, as `nomen build` does (src/compile_program.ts): checking them all
 * costs more than checking the test. test/library_check.test.ts checks every
 * body once instead. The JS backend builds from the checked bodies, so it
 * needs them all, and NOMEN_SKIP_DEAD_LIBRARY=0 turns the skip off.
 *
 * A test that builds the result must build again from a full check when the
 * build reports `skipped_reached` (build_and_check_output and output_batch do).
 */
export function skips_dead_library(arch?: string): boolean {
	return arch !== "js" && process.env.NOMEN_SKIP_DEAD_LIBRARY !== "0";
}

/** `parse`, except that a check against a library skips the bodies the program
 *  never names. For tests that check a program as user code. */
export function parse_skipping(...[source, library, file_path, options]: Parameters<typeof parse>) {
	return parse(source, library, file_path, {
		skip_dead_library: skips_dead_library(options?.arch),
		...options,
	});
}

export default function parse_with_imports(
	source: string,
	options?: {
		allow_user_raw?: boolean;
		arch?: string;
		platform?: string;
		skip_dead_library?: boolean;
	},
) {
	let source_to_parse = `
import System
pub func main = () {
${source}
}
`;
	return parse(source_to_parse, system, undefined, {
		allow_internal: true,
		skip_dead_library: skips_dead_library(options?.arch),
		...options,
	});
}

/** Parse a complete program (its imports and `pub func main` included) as-is. */
export function parse_program(
	source: string,
	options?: {
		allow_internal?: boolean;
		allow_user_raw?: boolean;
		arch?: string;
		platform?: string;
		reserved_type_names?: Iterable<string>;
		skip_dead_library?: boolean;
	},
) {
	return parse(source, system, undefined, {
		allow_internal: true,
		skip_dead_library: skips_dead_library(options?.arch),
		...options,
	});
}

export function parse_raw(
	source: string,
	options?: { arch?: string; platform?: string; skip_dead_library?: boolean },
	file_path?: string,
) {
	// The raw-splicing machinery tests hand-write user-shaped programs with
	// raw blocks; production builds never set allow_user_raw, so real
	// user code cannot reach raw pointer manipulation.
	return parse(source, system, file_path, {
		allow_user_raw: true,
		allow_internal: true,
		skip_dead_library: skips_dead_library(options?.arch),
		...options,
	});
}
