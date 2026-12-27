import fs from "node:fs";
import path from "node:path";

import { resolve_src_module, strip_main_functions } from "../../src/join.ts";
import type { Library } from "../../src/lib.ts";
import { package_containing, packages_for, type ProjectPackages } from "../../src/packages.ts";
import { resolve_linked_types } from "../../src/parse.ts";
import { contains, empty_dependencies } from "./dependencies.ts";
import type { Dependencies } from "./dependencies.ts";

/** A slice of the combined parse source that came from one file on disk. */
export interface SourceSegment {
	start: number;
	end: number;
	path: string;
}

export interface SourceMap {
	/** The full source handed to `parse` (document + siblings + library). */
	source: string;
	/** The document's own text, always at offset 0 of `source`. */
	doc_end: number;
	/** Everything the user wrote (document + sibling modules). */
	user_end: number;
	segments: SourceSegment[];
	/** The files and folders this source was read from. */
	dependencies: Dependencies;
}

export interface FilePosition {
	path: string;
	line: number;
	character: number;
	end_line: number;
	end_character: number;
}

/**
 * Build the source that `parse` will see for `document`, along with a map from
 * offsets in that source back to the files they came from.
 *
 * The layout mirrors `parse`: the document's live text, then its sibling
 * modules (and, for user code, the parent folder's modules too), then the
 * library source resolved by `resolve_linked_types`.
 */
export function build_source_map(
	file_path: string,
	text: string,
	library: Library | undefined,
): SourceMap {
	const segments: SourceSegment[] = [{ start: 0, end: text.length, path: file_path }];

	let user_source = text;
	const read = empty_dependencies(library?.dir);
	const { siblings, dependencies } = read_siblings(file_path, text, library, read);
	for (const sibling of siblings) {
		const start = user_source.length + 1;
		user_source += "\n" + sibling.text;
		segments.push({ start, end: start + sibling.text.length, path: sibling.path });
	}
	// Dependency files go last, each behind a `// file://` marker, exactly as
	// the compiler's joiner emits them: the marker gives the file its own
	// namespace (`Allmark`, `Allmark::types`), so visibility and the package
	// boundary match the CLI. The unmarked user text before them stays the
	// document's file (id 0).
	for (const dep of dependencies) {
		const marker = `${FILE_MARKER}${dep.path}\n`;
		const start = user_source.length + 1 + marker.length;
		user_source += "\n" + marker + dep.text;
		segments.push({ start, end: start + dep.text.length, path: dep.path });
	}

	let source = user_source;
	if (library) {
		source = resolve_linked_types(user_source, library, file_path);
		if (source.length > user_source.length) {
			add_library_segments(segments, source, user_source.length + 1, library);
		}
	}

	return {
		source,
		doc_end: text.length,
		user_end: user_source.length,
		segments,
		dependencies: read,
	};
}

/** Map a combined-source offset to the file and line/column it came from. */
export function map_offset(
	map: SourceMap,
	start: number,
	length: number,
): FilePosition | undefined {
	const segment = map.segments.find((s) => start >= s.start && start < s.end);
	if (!segment) return undefined;
	const text = read_file(segment.path);
	if (text === undefined) return undefined;
	const offset = start - segment.start;
	if (offset > text.length) return undefined;
	const position = position_at(text, offset);
	const end = position_at(text, Math.min(offset + length, text.length));
	return {
		path: segment.path,
		line: position.line,
		character: position.character,
		end_line: end.line,
		end_character: end.character,
	};
}

export function position_at(text: string, offset: number): { line: number; character: number } {
	let line = 0;
	let line_start = 0;
	for (let i = 0; i < offset; i++) {
		if (text[i] === "\n") {
			line += 1;
			line_start = i + 1;
		}
	}
	return { line, character: offset - line_start };
}

const FILE_MARKER = "// file://";

// The library portion is the unique library file sources joined with "\n" (see
// `resolve_types_with_deps`), each preceded by a `// file://<path>` marker
// line, so walking it and matching each file's source in turn recovers the
// file each declaration came from. Unmarked files (older layouts) are
// matched by content alone.
function add_library_segments(
	segments: SourceSegment[],
	source: string,
	base: number,
	library: Library,
): void {
	const files = new Map<string, string>();
	const by_path = new Map<string, string>();
	for (const type of library.types.values()) {
		if (!type.source.length) continue;
		if (!files.has(type.source)) files.set(type.source, type.path);
		if (!by_path.has(type.path)) by_path.set(type.path, type.source);
	}
	const ordered = [...files].sort((a, b) => b[0].length - a[0].length);

	let pos = base;
	while (pos < source.length) {
		if (source.startsWith(FILE_MARKER, pos)) {
			const line_end = source.indexOf("\n", pos);
			if (line_end === -1) break;
			const file_path = source.slice(pos + FILE_MARKER.length, line_end);
			const start = line_end + 1;
			const text = by_path.get(file_path);
			// The source between this marker and the next is this file's text.
			let end = text !== undefined && source.startsWith(text, start) ? start + text.length : -1;
			if (end === -1) {
				const next = source.indexOf("\n" + FILE_MARKER, start);
				end = next === -1 ? source.length : next;
			}
			segments.push({ start, end, path: file_path });
			pos = end + 1;
			continue;
		}
		const match = ordered.find(([text]) => source.startsWith(text, pos));
		if (!match) break;
		segments.push({ start: pos, end: pos + match[0].length, path: match[1] });
		pos += match[0].length + 1;
	}
}

interface SiblingSource {
	path: string;
	text: string;
}

// Every other `.nm` file in the same folder, so editor features see the same
// declarations the compiler sees when it concatenates a folder. For user code
// (files outside the resolved library), the parent folder's `.nm` files are
// pulled in too — library files resolve their parent folder through the
// library dependency walker (`resolve_linked_types`) instead, so reading them
// here would only duplicate declarations parse already inlines. Finally, the
// files named by the document's (and siblings') own project-relative imports
// (`import types::CharChange`, old-style `import types/CharChange`) are pulled
// in transitively, mirroring the compiler's module joiner — without this,
// types from subfolder modules have no definitions for hover/go-to-definition
// and silently-missing imports produce no diagnostics.
function read_siblings(
	file_path: string,
	doc_text: string,
	library: Library | undefined,
	read: Dependencies,
): { siblings: SiblingSource[]; dependencies: SiblingSource[] } {
	const packages = packages_for(file_path);
	const dependencies: SiblingSource[] = [];
	const self_dir = path.dirname(file_path);
	const self_base = path.basename(file_path);
	const seen = new Set<string>([file_path]);

	const siblings: SiblingSource[] = [];
	// `base` is the folder project-relative imports resolve against. It
	// mirrors the compiler joiner's `folder_path`: the entry's own folder
	// for the document and its siblings, but the module root for files
	// pulled in under a namespace import or the test `src/` module (so
	// `import types` in `src/parse/parseLine.nm` finds `src/types/`). Files
	// discovered through an import inherit the base they were found from.
	const pending: { dir: string; text: string; base: string }[] = [];
	const push_file = (dir: string, full: string, text: string, base: string = dir) => {
		if (seen.has(full)) return;
		seen.add(full);
		read.files.add(full);
		// A dependency is a library: its `main` would collide with ours.
		if (packages.installed.size && package_containing(full, packages)) {
			text = strip_main_functions(text);
			dependencies.push({ path: full, text });
		} else {
			siblings.push({ path: full, text });
		}
		pending.push({ dir, text, base });
	};

	const add_siblings_in = (dir: string, exclude_base: string) => {
		read.folders.add(dir);
		let names: string[];
		try {
			names = fs.readdirSync(dir);
		} catch {
			return;
		}
		for (const name of names.sort()) {
			if (!name.endsWith(".nm")) continue;
			if (name === exclude_base) continue;
			const full = path.join(dir, name);
			if (seen.has(full)) continue;
			const text = read_file(full);
			if (text === undefined) continue;
			push_file(dir, full, text);
		}
	};

	add_siblings_in(self_dir, self_base);

	const parent_dir = path.dirname(self_dir);
	const is_library_file = !!library?.dir && contains(library.dir, file_path);
	if (parent_dir !== self_dir && !is_library_file) {
		add_siblings_in(parent_dir, "");
	}
	// A `*.test.nm` file can reference the program's `pub` declarations: pull
	// in the `src/` module (with `main` stripped, since the test harness
	// generates its own), mirroring how the compiler joins test sources. The
	// src files are queued (not just inlined) so the loop below follows THEIR
	// imports too — otherwise everything the top-level src files pull from
	// subfolders (rulesets, parsers, renderers) stays unknown.
	let test_src_dir: string | undefined;
	if (!is_library_file && self_base.endsWith(".test.nm")) {
		test_src_dir = resolve_src_module(self_dir);
		// Either place a `src/` module can be, whether or not it exists yet.
		read.folders.add(path.join(self_dir, "src"));
		read.folders.add(path.join(parent_dir, "src"));
		if (test_src_dir) {
			let names: string[];
			try {
				names = fs.readdirSync(test_src_dir);
			} catch {
				names = [];
			}
			for (const name of names.sort()) {
				if (!name.endsWith(".nm")) continue;
				const full = path.join(test_src_dir, name);
				if (seen.has(full)) continue;
				const text = read_file(full);
				if (text === undefined) continue;
				push_file(test_src_dir, full, strip_main_functions(text), test_src_dir);
			}
		}
	}

	// Follow project-relative imports transitively, starting from the
	// document's live text (which may be newer than disk). `System` imports
	// resolve through the library walker instead.
	pending.push({ dir: self_dir, text: doc_text, base: self_dir });
	while (pending.length > 0) {
		const current = pending.shift()!;
		for (const { full, base } of project_imports(current.base, current.text, packages, read)) {
			if (seen.has(full)) continue;
			let text = read_file(full);
			if (text === undefined) {
				read.files.add(full);
				read.unresolved = true;
				continue;
			}
			// The compiler strips `main` from everything under the test's
			// src module; mirror that for files found through its imports.
			if (test_src_dir && contains(test_src_dir, full)) {
				text = strip_main_functions(text);
			}
			push_file(path.dirname(full), full, text, base);
		}
	}
	return { siblings, dependencies };
}

/**
 * Project-relative import targets in `text`, as `./`-rooted file paths.
 * Mirrors the compiler's module joiner: `import System` / `import System::…`
 * are library imports (skipped), anything else names a project file where
 * both `::` and `/` separate path segments (`import types::CharChange` and
 * the old `import types/CharChange` both mean `./types/CharChange.nm`).
 * Segments are trimmed (`Types:: Diff` from older formatter versions), and
 * a trailing segment naming a namespace directory (`import Types` for
 * `./Types/*.nm`) expands to every `.nm` file directly inside it. An import
 * whose first segment names an installed dependency (`import Allmark`,
 * `import Allmark::types`) resolves against that package's module root,
 * which then becomes the base for the imported files' own imports.
 */
function project_imports(
	base_dir: string,
	text: string,
	packages: ProjectPackages,
	read: Dependencies,
): { full: string; base: string }[] {
	const targets: { full: string; base: string }[] = [];
	const re = /^import(.*)$/gm;
	let match: RegExpExecArray | null;
	while ((match = re.exec(text)) !== null) {
		const trimmed = match[1].trim();
		if (!trimmed || trimmed === "System" || trimmed.startsWith("System::")) continue;
		let segments = trimmed
			.split("::")
			.map((s) => s.trim())
			.filter((s) => s.length > 0);
		if (!segments.length) continue;
		let base = base_dir;
		const pkg = packages.installed.get(segments[0]);
		if (pkg) {
			base = pkg.root;
			segments = segments.slice(1);
		}
		const rel = segments.join("/");
		if (!rel && !pkg) continue;
		// The import may name a folder, now or once it is created.
		read.folders.add(path.resolve(base, rel));
		let is_dir = false;
		try {
			is_dir = fs.statSync(path.resolve(base, rel)).isDirectory();
		} catch {
			// Not a directory — fall through to file resolution below.
		}
		if (is_dir) {
			let names: string[];
			try {
				names = fs.readdirSync(path.resolve(base, rel));
			} catch {
				continue;
			}
			for (const name of names.sort()) {
				if (!name.endsWith(".nm")) continue;
				targets.push({ full: path.resolve(base, rel, name), base });
			}
			continue;
		}
		targets.push({ full: path.resolve(base, `${rel}.nm`), base });
	}
	return targets;
}

const file_cache = new Map<string, { mtime: number; text: string }>();

/** Read a file, re-reading only when its mtime changes. */
export function read_file(file_path: string): string | undefined {
	try {
		const mtime = fs.statSync(file_path).mtimeMs;
		const cached = file_cache.get(file_path);
		if (cached && cached.mtime === mtime) return cached.text;
		const text = fs.readFileSync(file_path, "utf8");
		file_cache.set(file_path, { mtime, text });
		return text;
	} catch {
		return undefined;
	}
}
