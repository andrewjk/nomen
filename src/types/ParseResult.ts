import RootNode from "../nodes/RootNode.ts";
import type CompileError from "./CompileError.ts";

export default interface ParseResult {
	ok: boolean;
	root: RootNode;
	errors: CompileError[];
	warnings: CompileError[];
	/**
	 * The source the error/warning positions refer to: the input plus the
	 * System library files linked onto its end. Render diagnostics against
	 * this, not the input — a position in a linked library file lies past
	 * the input's last line.
	 */
	source: string;
}
