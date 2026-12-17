import type QuickFix from "../check/utils/QuickFix.ts";
import type { ErrorCode } from "../error_codes.ts";

export default interface CompileError {
	/**
	 * The diagnostic's stable code (src/error_codes.ts): it names the kind of
	 * error, links to its entry on the errors page, and never changes when the
	 * message is reworded.
	 */
	code: ErrorCode;
	message: string;
	start: number;
	line: number;
	column: number;
	/**
	 * Secondary location (two-location diagnostics): when the error was
	 * raised on code a compile-time `#for` expansion generated, the source
	 * offset of the generating `#for` statement (`node.spawn_of`). Resolved
	 * to `spawned_line`/`spawned_column` alongside the primary position and
	 * rendered as a "spawned by `#for`" note, so a diagnostic inside an arm
	 * is recognizable as generated code and points back at its loop.
	 */
	spawned_at?: number;
	spawned_line?: number;
	spawned_column?: number;
	/**
	 * When the error was raised while checking a specialized generic body,
	 * the calls that instantiated it, innermost first: each call's source
	 * offset and its bindings (`T = Cat`). `line`/`column` are filled in
	 * alongside the primary position and rendered as "instantiated with"
	 * notes, so the reader can find the call that caused the error.
	 */
	instantiated?: { at: number; with: string; line?: number; column?: number }[];
	/**
	 * Structured editor edit. Two families: declared-field-set diagnostics
	 * (FIELD_EFFECTS.md — add or extend the field set (`{ … }`) on a `ref`
	 * parameter), and ownership-spelling diagnostics (insert or rewrite the
	 * `mv` keyword). Offsets share `start`'s coordinate space. The CLI ignores
	 * it; the VSCode extension turns it into a quick fix.
	 */
	quick_fix?: QuickFix;
}
