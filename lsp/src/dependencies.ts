import path from "node:path";

import { find_project_root, MANIFEST_FILE, PACKAGES_DIR } from "../../src/packages.ts";

/** What a document's analysis read from disk, or looked for and didn't find. */
export interface Dependencies {
	/** Modules read, and the files its missing imports would resolve to. */
	files: Set<string>;
	/** Folders whose every `.nm` file is part of the analysis. */
	folders: Set<string>;
	/** Set when an import resolved to nothing: installing a package may fix it. */
	unresolved: boolean;
	library_dir?: string;
}

export function empty_dependencies(library_dir?: string): Dependencies {
	return { files: new Set(), folders: new Set(), unresolved: false, library_dir };
}

/**
 * Whether a change to `changed` (edited, created or deleted) can alter the
 * analysis of the document at `file_path`. The document's own file can't: the
 * client sends its live text.
 */
export function is_affected_by(file_path: string, deps: Dependencies, changed: string): boolean {
	if (changed === file_path) return false;
	const dir = path.dirname(changed);
	if (deps.library_dir && contains(deps.library_dir, changed)) return true;
	if (deps.files.has(changed)) return true;
	const is_manifest = path.basename(changed) === MANIFEST_FILE;
	if (is_manifest) {
		// The search for the project, its packages and its System library
		// reads each folder above the document, and a `core/` in each.
		if (contains(dir, file_path)) return true;
		if (path.basename(dir) === "core" && contains(path.dirname(dir), file_path)) return true;
	} else if (deps.folders.has(dir)) {
		return true;
	}
	if (!deps.unresolved && !is_manifest) return false;
	const root = find_project_root(file_path);
	return !!root && contains(path.join(root, PACKAGES_DIR), changed);
}

/** Whether `child` is somewhere below `parent`. */
export function contains(parent: string, child: string): boolean {
	const rel = path.relative(parent, child);
	return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}
