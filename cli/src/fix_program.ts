import fs from "node:fs";
import path from "node:path";

import type QuickFix from "../../src/check/utils/QuickFix.ts";
import type CompileError from "../../src/types/CompileError.ts";
import type ParseResult from "../../src/types/ParseResult.ts";
import { find_file_markers } from "./format_errors.ts";

/** A replacement of `[start, end)` in the joined source. */
export interface Edit {
	start: number;
	end: number;
	text: string;
}

/** A fix that was applied, at the position its diagnostic had at the time. */
export interface AppliedFix {
	diagnostic: CompileError;
	title: string;
	/** The joined source the diagnostic's position refers to. */
	source: string;
}

export interface FixResult {
	parsed: ParseResult;
	applied: AppliedFix[];
	/** Fixes tried and undone, since they led to an error nothing can fix. */
	undone: AppliedFix[];
	/** The new text of each file that changed, by absolute path. */
	files: Map<string, string>;
}

/** Most checks one run may make, so a pair of fixes can't undo each other forever. */
const MAX_CHECKS = 100;

export function fix_edit(fix: QuickFix): Edit | undefined {
	if (fix.insert_offset !== undefined && fix.insert_text !== undefined) {
		return { start: fix.insert_offset, end: fix.insert_offset, text: fix.insert_text };
	}
	if (
		fix.replace_start !== undefined &&
		fix.replace_end !== undefined &&
		fix.replace_text !== undefined
	) {
		return { start: fix.replace_start, end: fix.replace_end, text: fix.replace_text };
	}
	return undefined;
}

/** Whether `--fix` may apply `fix` unasked: a changed signature is a promise to
 *  callers (or widens what a function may do), so it is only offered. */
export function is_safe_fix(fix: QuickFix | undefined): fix is QuickFix {
	return !!fix && !fix.changes_signature;
}

interface Candidate {
	diagnostic: CompileError;
	fix: QuickFix;
	edit: Edit;
	key: string;
}

/**
 * Apply every safe fix to the joined program `input`, checking it again after
 * each batch. A fix that leaves more errors nothing can fix (`mv x` where `x`
 * is read later) is undone and not tried again: a failed batch is halved until
 * the fix to blame is alone. `can_edit` says which files belong to the user.
 * Nothing is written: the caller gets the new text of each changed file.
 */
export function fix_program(
	input: string,
	check: (source: string) => ParseResult,
	can_edit: (file: string) => boolean,
): FixResult {
	const texts = new ProgramTexts(input, can_edit);
	const applied: AppliedFix[] = [];
	const undone: AppliedFix[] = [];
	const rejected = new Set<string>();
	let source = input;
	let parsed = check(source);
	let limit = Infinity;
	for (let checks = 1; checks < MAX_CHECKS; checks++) {
		const batch = candidates(parsed, source, texts, rejected).slice(0, limit);
		if (!batch.length) break;
		const next_source = apply_edits(
			source,
			batch.map((c) => c.edit),
		);
		const next = check(next_source);
		if (stuck_errors(next) > stuck_errors(parsed)) {
			if (batch.length === 1) {
				rejected.add(batch[0].key);
				undone.push(as_applied(batch[0], parsed));
				limit = Infinity;
			} else {
				limit = Math.ceil(batch.length / 2);
			}
			continue;
		}
		texts.apply(
			source,
			batch.map((c) => c.edit),
		);
		for (const c of batch) applied.push(as_applied(c, parsed));
		source = next_source;
		parsed = next;
		limit = Infinity;
	}
	return { parsed, applied, undone, files: texts.changed() };
}

function as_applied(c: Candidate, parsed: ParseResult): AppliedFix {
	return { diagnostic: c.diagnostic, title: c.fix.title, source: parsed.source };
}

/** Errors with no safe fix. One a fix uncovers doesn't count if it has a fix too. */
function stuck_errors(parsed: ParseResult): number {
	return parsed.errors.filter((e) => !is_safe_fix(e.quick_fix)).length;
}

/** The fixes to try next, in source order: one per edit, none overlapping. */
function candidates(
	parsed: ParseResult,
	source: string,
	texts: ProgramTexts,
	rejected: Set<string>,
): Candidate[] {
	const found: Candidate[] = [];
	for (const diagnostic of [...parsed.errors, ...parsed.warnings]) {
		if (!is_safe_fix(diagnostic.quick_fix)) continue;
		const edit = fix_edit(diagnostic.quick_fix);
		if (!edit || !texts.editable(source, edit)) continue;
		const key = `${diagnostic.line}:${diagnostic.code}:${diagnostic.message}`;
		if (rejected.has(key)) continue;
		found.push({ diagnostic, fix: diagnostic.quick_fix, edit, key });
	}
	found.sort((a, b) => a.edit.start - b.edit.start || a.edit.end - b.edit.end);
	const out: Candidate[] = [];
	for (const c of found) {
		const last = out.at(-1)?.edit;
		// Two edits at one place wait for the next check, or are the same edit.
		if (last && (c.edit.start < last.end || c.edit.start === last.start)) continue;
		out.push(c);
	}
	return out;
}

function apply_edits(source: string, edits: Edit[]): string {
	let out = source;
	for (const e of [...edits].sort((a, b) => b.start - a.start)) {
		out = out.slice(0, e.start) + e.text + out.slice(e.end);
	}
	return out;
}

/**
 * The files behind a joined program. The joiner blanks some lines (a test's
 * `main`, an import of the file itself), so its text isn't always the file's.
 * An edit is allowed only where the lines it touches are the same in both.
 */
class ProgramTexts {
	private files = new Map<string, { original: string; text: string }>();

	constructor(input: string, can_edit: (file: string) => boolean) {
		for (const marker of find_file_markers(input)) {
			if (!can_edit(marker.abs_path)) continue;
			const text = fs.readFileSync(marker.abs_path, "utf8");
			this.files.set(marker.abs_path, { original: text, text });
		}
	}

	editable(source: string, edit: Edit): boolean {
		return this.locate(source, edit) !== undefined;
	}

	apply(source: string, edits: Edit[]): void {
		const by_file = new Map<string, Edit[]>();
		for (const edit of edits) {
			const at = this.locate(source, edit)!;
			by_file.set(at.file, [...(by_file.get(at.file) ?? []), at.edit]);
		}
		for (const [file, own] of by_file) {
			const entry = this.files.get(file)!;
			entry.text = apply_edits(entry.text, own);
		}
	}

	changed(): Map<string, string> {
		const out = new Map<string, string>();
		for (const [file, { original, text }] of this.files) {
			if (text !== original) out.set(file, text);
		}
		return out;
	}

	/** `edit` in its file's own offsets. */
	private locate(source: string, edit: Edit): { file: string; edit: Edit } | undefined {
		if (edit.start < 0 || edit.end > source.length) return undefined;
		const markers = find_file_markers(source);
		const line = line_of(source, edit.start);
		const index = markers.findLastIndex((m) => m.joined_line < line);
		if (index < 0) return undefined;
		const { abs_path, joined_line } = markers[index];
		const entry = this.files.get(abs_path);
		if (!entry) return undefined;
		const next = markers[index + 1]?.joined_line;
		const joined = source.split("\n").slice(joined_line, next && next - 1);
		const own = entry.text.split("\n");
		if (last_text_line(joined) !== last_text_line(own)) return undefined;
		const first = line - joined_line - 1;
		const last = line_of(source, edit.end) - joined_line - 1;
		if (last >= joined.length) return undefined;
		for (let i = first; i <= last; i++) if (joined[i] !== own[i]) return undefined;
		const column = edit.start - (source.lastIndexOf("\n", edit.start - 1) + 1);
		const start = own.slice(0, first).reduce((sum, l) => sum + l.length + 1, 0) + column;
		return {
			file: abs_path,
			edit: { start, end: start + (edit.end - edit.start), text: edit.text },
		};
	}
}

function last_text_line(lines: string[]): number {
	return lines.findLastIndex((l) => l.trim() !== "");
}

function line_of(source: string, offset: number): number {
	let line = 1;
	for (let i = source.indexOf("\n"); i >= 0 && i < offset; i = source.indexOf("\n", i + 1)) line++;
	return line;
}

/** Whether `file` is the user's to edit: not the System library or a fetched package. */
export function is_user_file(file: string, lib_dir: string | undefined): boolean {
	if (file.split(path.sep).includes(".nomen")) return false;
	if (!lib_dir) return true;
	const rel = path.relative(path.resolve(lib_dir), file);
	return rel.startsWith("..") || path.isAbsolute(rel);
}
