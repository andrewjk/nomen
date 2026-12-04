import { ns_is_ancestor_or_self } from "./namespaces.ts";

/**
 * The package a namespace belongs to: the System library (`System`,
 * `System::…`), a dependency (`Allmark`, `Allmark::…` — its root is in
 * `package_roots`), or the program itself (every other namespace: `""`,
 * `".."`, `Blah::Sub`).
 */
export function package_of(ns: string, package_roots?: ReadonlySet<string>): string {
	const head = ns.split("::")[0];
	if (head === "System") return "System";
	if (package_roots?.has(head)) return head;
	return "";
}

/**
 * Check if an item is visible from the current access scope
 * (docs/SCOPING.md). A name is REACHABLE from the accessor's namespace when
 * it is declared there, in an ancestor (parents are reachable without an
 * import, as in C#), or in a namespace the accessor's file imports. On top
 * of reachability, the visibility narrows who may use it:
 *
 * - `pub` — any reachable accessor, in any package.
 * - `internal` — reachable accessors in the declaring PACKAGE only (the
 *   program, the System library, or one dependency): sibling namespaces
 *   share internals by import; other packages see only `pub`.
 * - unmarked (spelled `"private"` — the retired keyword survives only as
 *   this visibility value) — the declaring namespace and its descendants:
 *   a child namespace uses its parents' unmarked items; parents, siblings
 *   and other packages do not, even with an import.
 *
 * Declarations without a stamped namespace (inline parses with no
 * `// file://` markers) all share the empty namespace and stay visible to
 * each other, preserving pre-scoping behavior for tests and tooling.
 */
export default function is_visible(
	declaring_namespace: string | undefined,
	visibility: "pub" | "private" | "internal",
	accessor_namespace: string | undefined,
	accessor_imports?: Set<string>,
	package_roots?: ReadonlySet<string>,
): boolean {
	if (declaring_namespace === undefined || accessor_namespace === undefined) return true;
	const from_ancestor = ns_is_ancestor_or_self(
		declaring_namespace,
		accessor_namespace,
		package_roots,
	);
	if (visibility === "private") return from_ancestor;
	const reachable = from_ancestor || (accessor_imports?.has(declaring_namespace) ?? false);
	if (visibility === "internal") {
		return (
			reachable &&
			package_of(declaring_namespace, package_roots) ===
				package_of(accessor_namespace, package_roots)
		);
	}
	return reachable;
}
