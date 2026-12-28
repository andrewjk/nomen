import { escape_c_string } from "../build_value_node.ts";

/**
 * C that ends the program with a message (its source text, escapes and all) on
 * stderr. Never through `printf`, which would read a `%` in it as a format.
 * Buffered output goes first, so a log of both streams keeps its order.
 */
export default function panic_code(message: string): string {
	return `fflush(stdout); fputs(${escape_c_string(`"${message}\\n"`)}, stderr);\nexit(EXIT_FAILURE);\n`;
}
