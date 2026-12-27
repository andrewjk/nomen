/**
 * A structured edit the editor can apply to resolve a diagnostic. Offsets are
 * source offsets, same coordinate space as `CompileError.start`. The language
 * server offers it as a quick fix (matching by message + start offset),
 * `nomen check --json` prints it, and `nomen check --fix` applies it unless it
 * changes a signature.
 */
export default interface QuickFix {
	title: string;
	/** The edit changes what a function promises its callers, so a person (or
	 *  agent) has to choose it: `nomen check --fix` leaves it alone. */
	changes_signature?: true;
	/** The parameter this edit modifies (its first token's offset) — field-set fixes. */
	param_start?: number;
	/** Insert `insert_text` at this offset (creating a new set). */
	insert_offset?: number;
	insert_text?: string;
	/** Replace [replace_start, replace_end) with `replace_text`. */
	replace_start?: number;
	replace_end?: number;
	replace_text?: string;
}
