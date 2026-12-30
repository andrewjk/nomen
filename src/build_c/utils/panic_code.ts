import { C_PRINT_CALLER } from "../../build_common/library_call_places.ts";
import panic_place, { place_suffix } from "../../build_common/panic_place.ts";
import { escape_c_string } from "../build_value_node.ts";
import type BuildStatus from "../BuildStatus.ts";

/**
 * C that ends the program with a message (its source text, escapes and all) on
 * stderr, and where in the program `start` is. Never through `printf`, which would read a `%` in it as a format.
 * Buffered output goes first, so a log of both streams keeps its order.
 */
export default function panic_code(message: string, start: number, status: BuildStatus): string {
	const place = panic_place(status.root, start);
	const caller = status.debug && !place ? C_PRINT_CALLER : "";
	return `fflush(stdout); fputs(${escape_c_string(`"${message}${place_suffix(place)}\\n"`)}, stderr);\n${caller}exit(EXIT_FAILURE);\n`;
}
