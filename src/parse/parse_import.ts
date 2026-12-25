import path from "node:path";

import add_error from "../add_error.ts";
import { type Library, library_dir_prefixes } from "../lib.ts";
import ImportNode from "../nodes/ImportNode.ts";
import RootNode from "../nodes/RootNode.ts";
import type ParseStatus from "./ParseStatus.ts";
import accept from "./utils/accept.ts";
import consume from "./utils/consume.ts";
import get_index from "./utils/get_index.ts";
import { report_moved_namespace } from "./utils/moved_namespace.ts";
import parse_qualified_name from "./utils/parse_qualified_name.ts";

export default function parse_import(status: ParseStatus) {
	const start = get_index(status);
	accept("import", status);
	// Handle `import System::Controls` (tokens: System, ::, Controls)
	const { segments } = parse_qualified_name(status, consume(status), start, false);
	if (consume_hyphenated_name(status, segments, start)) return;
	const imp = new ImportNode(start, segments.join("::"));

	if (status.library) {
		validate_import_path(status, segments, start);
	}

	// TODO: Move this into add_to_parent somehow
	const parent = status.stack.at(-1)!;
	switch (parent.node_type) {
		case "root": {
			(parent as RootNode).imports.push(imp);
			break;
		}
		default: {
			add_error(status, "import_cannot_appear", "Import cannot appear here", imp.start);
		}
	}
}

/**
 * `import render-console`: a namespace is a folder whose name must be an
 * identifier, so a hyphenated folder can't be imported (the `-` would
 * otherwise parse as a stray operator: "Unknown value: -"). Consumes the
 * rest of the hyphenated name on the import's line and reports the rename
 * to make; returns whether it did.
 */
function consume_hyphenated_name(status: ParseStatus, segments: string[], start: number): boolean {
	const tokens = status.tokens;
	const is_adjacent = (k: number) =>
		k < tokens.length && tokens[k].i === tokens[k - 1].i + tokens[k - 1].value.length;
	if (tokens[status.i]?.value !== "-" || !is_adjacent(status.i)) return false;
	let name = segments.join("::");
	while (
		tokens[status.i]?.value === "-" &&
		is_adjacent(status.i) &&
		is_adjacent(status.i + 1) &&
		/^\w+$/.test(tokens[status.i + 1].value)
	) {
		name += `-${tokens[status.i + 1].value}`;
		status.i += 2;
	}
	const folder = name.split("::").at(-1)!;
	const renamed = folder.replace(/-/g, "_");
	add_error(
		status,
		"namespace_folder_not_identifier",
		`Can't import '${name}': namespace folder names must be identifiers --> rename the folder '${folder}' to '${renamed}' and use 'import ${name.replace(/-/g, "_")}'`,
		start,
	);
	return true;
}

/**
 * A `System`-rooted import path must mirror the library's file layout — a
 * namespace directory (`System::Controls`), a module file
 * (`System::Controls::Geometry`), or the root itself. Anything else
 * (`import System::Contrls`) is a typo that would otherwise silently import
 * nothing, so it is a compile error. Non-`System` imports name project files
 * (`import combined`, `import types::CharChange`) resolved by the module
 * joiner, not the library index, so they are left alone.
 */
function validate_import_path(status: ParseStatus, segments: string[], start: number) {
	if (segments.some((s) => !s)) return;
	if (segments[0] !== "System") return;
	if (segments.length === 1) return;
	// Imports name NAMESPACE directories — module files are invisible to
	// imports (`import System::Controls`, never
	// `import System::Controls::Geometry`) — docs/SCOPING.md.
	if (library_dir_prefixes(status.library!).has(segments.slice(1).join("/"))) return;
	if (report_moved_namespace(status, segments.join("::"), start)) return;
	const ns = module_file_namespace(status.library!, segments);
	if (ns !== undefined) {
		add_error(
			status,
			"import_not_namespace",
			`Can't import ${segments.join("::")}: imports name namespaces (folders), not module files or types --> use 'import ${ns}'`,
			start,
		);
		return;
	}
	add_error(status, "unknown_import_path", `Unknown import path: ${segments.join("::")}`, start);
}

/**
 * The namespace that holds the module file (`System::Text::Regex` ->
 * `System/Text/Regex.nm`) or library type (`System::Controls::Size`, declared
 * in `System/Controls/Geometry.nm`) an import path names, spelled as the
 * import to write instead (`System::Text`); undefined when it names neither.
 */
function module_file_namespace(library: Library, segments: string[]): string | undefined {
	const system_root = path.resolve(library.dir, "System");
	const rel = segments.slice(1).join("/");
	const parent = segments.slice(1, -1).join("/");
	const last = segments.at(-1);
	for (const entry of [...library.types.values(), ...library.functions.values()]) {
		const file = path.relative(system_root, entry.path).split(path.sep).join("/");
		if (file.startsWith("..")) continue;
		const dir = path.posix.dirname(file);
		const names_file = file.replace(/\.nm$/, "") === rel;
		const names_type = entry.name === last && (dir === "." ? "" : dir) === parent;
		if (names_file || names_type) {
			return dir === "." ? "System" : `System::${dir.split("/").join("::")}`;
		}
	}
	return undefined;
}
