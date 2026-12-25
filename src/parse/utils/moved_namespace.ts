import add_error from "../../add_error.ts";
import type ParseStatus from "../ParseStatus.ts";

/** Library namespaces that were split up, with what to import instead. */
const MOVED_NAMESPACES = new Map([
	[
		"System::Stream",
		{
			now: ["System::IO", "System::Net"],
			hint: "use 'import System::IO' for File, FileLock and Directory, and 'import System::Net' for Tcp, Tls and Http",
		},
	],
]);

/** Report `name` if it is a namespace that no longer exists; returns whether it was. */
export function report_moved_namespace(status: ParseStatus, name: string, start: number): boolean {
	const moved = MOVED_NAMESPACES.get(name);
	if (!moved) return false;
	add_error(
		status,
		"namespace_moved",
		`${name} was split into ${moved.now.join(" and ")} --> ${moved.hint}`,
		start,
	);
	return true;
}

/**
 * The namespaces an import of a moved one grants, so that the import is the
 * only error in a program that still uses the old name.
 */
export function moved_namespace_grants(name: string): string[] {
	return MOVED_NAMESPACES.get(name)?.now ?? [];
}
