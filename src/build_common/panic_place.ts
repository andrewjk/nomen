import path from "node:path";

import type BaseNode from "../nodes/BaseNode.ts";
import type RootNode from "../nodes/RootNode.ts";
import { DebugLineMap } from "./debug_info.ts";

interface Places {
	lines: DebugLineMap;
	library_files: Set<string>;
}

const places_of = new WeakMap<BaseNode, Places>();

/**
 * Where a panic at offset `start` is, as `src/main.nm:12`. Undefined for the
 * System library's own panics: its caller's line is the useful one, which only
 * a debug build knows (library_call_places.ts).
 */
export default function panic_place(root: BaseNode, start: number | undefined): string | undefined {
	const places = places_in(root as RootNode);
	const position = places?.lines.lookup(start);
	if (!position || places!.library_files.has(position.file)) return undefined;
	return place_text(position.file, position.line);
}

/** The System library's files, by absolute path. */
export function library_files(root: BaseNode): Set<string> {
	return places_in(root as RootNode)?.library_files ?? new Set();
}

/** A file under the working directory is named relative to it, and any other by
 *  its last part, so a program doesn't hold the path of someone's home folder. */
export function place_text(file: string, line: number): string {
	const relative = path.relative(process.cwd(), file);
	const outside = relative.startsWith("..") || path.isAbsolute(relative);
	const name = outside ? path.basename(file) : relative.split(path.sep).join("/");
	return `${name}:${line}`;
}

/** What a panic prints after its message, escaped as in a source string. */
export function place_suffix(place: string | undefined): string {
	return place ? `\\n  at ${place.replace(/["\\]/g, "\\$&")}` : "";
}

function places_in(root: RootNode): Places | undefined {
	if (root.source === undefined) return undefined;
	let places = places_of.get(root);
	if (!places) {
		const files = root.file_paths ?? [];
		places = {
			lines: new DebugLineMap(root.source, files[0] || undefined),
			library_files: new Set(
				root.statements.flatMap((s) => {
					const { is_library, file_id } = s as BaseNode & { is_library?: boolean };
					const file = is_library && file_id !== undefined ? files[file_id] : undefined;
					return file ? [path.resolve(file)] : [];
				}),
			),
		};
		places_of.set(root, places);
	}
	return places;
}
