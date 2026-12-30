import path from "node:path";

import { error_code_url } from "../../src/error_codes.ts";
import type CompileError from "../../src/types/CompileError.ts";

interface FileMarker {
	abs_path: string;
	joined_line: number;
}

// Scan the joined source for `// file://<abs path>` headers inserted by join(),
// recording the 1-based joined-source line number each header sits on.
export function find_file_markers(source: string): FileMarker[] {
	const markers: FileMarker[] = [];
	let line = 1;
	let i = 0;
	while (i < source.length) {
		const nl = source.indexOf("\n", i);
		const end = nl === -1 ? source.length : nl;
		const match = source.slice(i, end).match(/^\/\/ file:\/\/(.+)$/);
		if (match) markers.push({ abs_path: match[1], joined_line: line });
		if (nl === -1) break;
		line += 1;
		i = nl + 1;
	}
	return markers;
}

// A file under the working directory shows relative to it; anything else (a
// linked System library file) shows its absolute path.
function display_path(abs_path: string): string {
	const rel = path.relative(process.cwd(), abs_path);
	return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : abs_path;
}

// Width of the token an error points at, so the caret can underline the whole
// identifier rather than a single column. Falls back to 1.
function token_width(line_text: string, start: number): number {
	let width = 0;
	while (start + width < line_text.length && /\w/.test(line_text[start + width])) {
		width += 1;
	}
	return width || 1;
}

const TAB_WIDTH = 4;

// Visual column (0-based) for a 1-based char column, expanding tabs.
function visual_start(line_text: string, col: number): number {
	let v = 0;
	for (let k = 0; k < col - 1 && k < line_text.length; k++) {
		v += line_text[k] === "\t" ? TAB_WIDTH : 1;
	}
	return v;
}

function shown(place: number | undefined): string {
	return place === undefined ? "?" : String(place);
}

export interface SourceLocation {
	file: string;
	line: number;
	column: number;
}

/** Maps offsets in the joined `source` to a file, line and column (1-based, in
 *  UTF-16 units). Undefined for an offset that isn't in a file. */
export function source_locator(source: string): (offset: number) => SourceLocation | undefined {
	const line_starts = [0];
	for (let i = source.indexOf("\n"); i >= 0; i = source.indexOf("\n", i + 1)) {
		line_starts.push(i + 1);
	}
	const markers = find_file_markers(source);
	return (offset) => {
		if (!(offset >= 0 && offset <= source.length)) return undefined;
		const line = line_starts.findLastIndex((start) => start <= offset) + 1;
		const marker = markers.findLast((m) => m.joined_line < line);
		if (!marker) return undefined;
		return {
			file: display_path(marker.abs_path),
			line: line - marker.joined_line,
			column: offset - line_starts[line - 1] + 1,
		};
	};
}

/** `file:line:col` for an error in the joined `source` (the joined-program
 *  `line:col` when no file marker precedes it). */
export function error_location(source: string, e: CompileError): string {
	const line = e.line ?? 0;
	const markers = find_file_markers(source);
	for (let m = markers.length - 1; m >= 0; m--) {
		if (markers[m].joined_line < line) {
			const rel = display_path(markers[m].abs_path);
			return `${rel}:${line - markers[m].joined_line}:${shown(e.column)}`;
		}
	}
	return `${shown(e.line)}:${shown(e.column)}`;
}

export default function render_errors(source: string, errors: CompileError[]): string {
	return render_messages(source, errors, "Error");
}

/** Render `messages` with a `Warning:`/`Error:` label and matching summary. */
export function render_warnings(source: string, warnings: CompileError[]): string {
	return render_messages(source, warnings, "Warning");
}

// The link to the diagnostic's entry on the errors page.
function see_line(message: CompileError): string[] {
	return message.code ? [` See: ${error_code_url(message.code)}`] : [];
}

function render_messages(
	source: string,
	messages: CompileError[],
	severity: "Error" | "Warning",
): string {
	if (!messages.length) return "";
	const lines = source.split("\n");
	const markers = find_file_markers(source);

	// Map a joined-source line back to the originating file + in-file line
	// (the same walk the primary location uses below).
	function locate(joined_line: number): { rel_path: string; file_line: number } {
		for (let m = markers.length - 1; m >= 0; m--) {
			if (markers[m].joined_line < joined_line) {
				return {
					file_line: joined_line - markers[m].joined_line,
					rel_path: display_path(markers[m].abs_path),
				};
			}
		}
		return { rel_path: "", file_line: joined_line };
	}

	const blocks: string[] = [];
	for (const message of messages) {
		const line_text = lines[message.line - 1] ?? "";

		// Map the joined-source line back to the originating file + in-file line.
		const { rel_path, file_line } = locate(message.line);

		// No source position (a failure from the assembler or linker, not
		// from a line of the program): the message alone, rather than a
		// `File: :0:1` pointing at nothing.
		if (markers.length > 0 && rel_path === "") {
			blocks.push([`${severity}: ${message.message}`, ...see_line(message)].join("\n"));
			continue;
		}

		const gutter = " ".repeat(String(file_line).length);
		const col = Math.max(1, message.column);
		const display_line = line_text.replace(/\t/g, " ".repeat(TAB_WIDTH));
		const squiggle = "~".repeat(token_width(line_text, col - 1));

		// Two-location diagnostics: an error raised on `#for`-generated code
		// notes the loop that unrolled it, resolved through the same file
		// markers as the primary location.
		const note =
			message.spawned_line !== undefined
				? ` note: spawned by '#for' at ${locate(message.spawned_line).rel_path}:${locate(message.spawned_line).file_line}:${Math.max(1, message.spawned_column ?? 1)}`
				: "";
		// An error inside a specialized generic body names the call(s) that
		// instantiated it, innermost first.
		const instantiation_notes = (message.instantiated ?? [])
			.filter((inst) => inst.line !== undefined)
			.map((inst) => {
				const at = locate(inst.line!);
				return ` note: instantiated with ${inst.with} at ${at.rel_path}:${at.file_line}:${Math.max(1, inst.column ?? 1)}`;
			});

		blocks.push(
			[
				`${severity}: ${message.message}`,
				` File: ${rel_path}:${file_line}:${col}`,
				...(note ? [note] : []),
				...instantiation_notes,
				`${gutter} |`,
				`${file_line} | ${display_line}`,
				`${gutter} | ${" ".repeat(visual_start(line_text, col))}${squiggle}`,
				...see_line(message),
			].join("\n"),
		);
	}

	const label = messages.length === 1 ? severity.toLowerCase() : `${severity.toLowerCase()}s`;
	return `\n${blocks.join("\n\n")}\n\n${messages.length} ${label} found.\n`;
}
