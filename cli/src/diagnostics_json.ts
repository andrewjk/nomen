import { error_code_url } from "../../src/error_codes.ts";
import type CompileError from "../../src/types/CompileError.ts";
import { fix_edit, is_safe_fix, type AppliedFix } from "./fix_program.ts";
import { source_locator, type SourceLocation } from "./format_errors.ts";

/** Raised when a field changes meaning or goes away, not when one is added. */
const FORMAT_VERSION = 1;

interface JsonNote extends Partial<SourceLocation> {
	message: string;
}

interface JsonEdit extends SourceLocation {
	end_line: number;
	end_column: number;
	text: string;
}

interface JsonDiagnostic extends Partial<SourceLocation> {
	severity: "error" | "warning";
	code: string;
	message: string;
	url: string;
	notes?: JsonNote[];
	fix?: { title: string; safe: boolean; edits: JsonEdit[] };
}

interface JsonFixed extends Partial<SourceLocation> {
	code: string;
	title: string;
}

/**
 * The report `nomen check --json` prints. Checking a folder checks each file in
 * it as an entry, and those share modules, so a diagnostic is kept once.
 */
export class JsonReport {
	private diagnostics = new Map<string, JsonDiagnostic>();
	private fixed: JsonFixed[] = [];
	private checked = 0;

	add(source: string, errors: CompileError[], warnings: CompileError[]): void {
		this.checked++;
		const locate = source_locator(source);
		for (const e of errors) this.keep(to_json(e, "error", locate));
		for (const w of warnings) this.keep(to_json(w, "warning", locate));
	}

	add_fixed(applied: AppliedFix[]): void {
		for (const { diagnostic, title, source } of applied) {
			const at = source_locator(source)(diagnostic.start);
			this.fixed.push({ code: diagnostic.code, ...at, title });
		}
	}

	render(): string {
		const diagnostics = [...this.diagnostics.values()];
		const errors = diagnostics.filter((d) => d.severity === "error").length;
		const report = {
			version: FORMAT_VERSION,
			// Checking nothing isn't passing.
			ok: errors === 0 && this.checked > 0,
			files_checked: this.checked,
			errors,
			warnings: diagnostics.length - errors,
			diagnostics,
			fixed: this.fixed,
		};
		return JSON.stringify(report, null, 2);
	}

	private keep(diagnostic: JsonDiagnostic): void {
		const { severity, code, message, file, line, column } = diagnostic;
		const key = JSON.stringify([severity, code, message, file, line, column]);
		if (!this.diagnostics.has(key)) this.diagnostics.set(key, diagnostic);
	}
}

function to_json(
	e: CompileError,
	severity: "error" | "warning",
	locate: (offset: number) => SourceLocation | undefined,
): JsonDiagnostic {
	const notes: JsonNote[] = [];
	if (e.spawned_at !== undefined) {
		notes.push({ message: "spawned by '#for'", ...locate(e.spawned_at) });
	}
	for (const inst of e.instantiated ?? []) {
		notes.push({ message: `instantiated with ${inst.with}`, ...locate(inst.at) });
	}
	const edit = e.quick_fix && fix_edit(e.quick_fix);
	const start = edit && locate(edit.start);
	const end = edit && locate(edit.end);
	return {
		severity,
		code: e.code,
		message: e.message,
		...locate(e.start),
		url: error_code_url(e.code),
		...(notes.length ? { notes } : {}),
		...(edit && start && end
			? {
					fix: {
						title: e.quick_fix!.title,
						safe: is_safe_fix(e.quick_fix),
						edits: [{ ...start, end_line: end.line, end_column: end.column, text: edit.text }],
					},
				}
			: {}),
	};
}
