import add_error from "../../add_error.ts";
import type CheckStatus from "../CheckStatus.ts";

/**
 * The System traits the compiler gives meaning to BY NAME: conformance to
 * one triggers a compiler contract (a representation, a construction, a
 * borrow or ownership fact, an operation lowering). The checks read a
 * struct's trait names, so a user type declared under one of these names
 * would trigger the contract too (a user `trait BoxReferable<T>` made its
 * conformers boxes). Only the System library may declare them.
 *
 * `App` (System::Controls) is also read by name, but only to find a UI
 * program's handlers: user code names its own `App` struct freely.
 */
export const COMPILER_MARKER_TRAITS: ReadonlySet<string> = new Set([
	"Appendable",
	"AsyncScoped",
	"BoxReferable",
	"ChannelElement",
	"Copyable",
	"Disposable",
	"Drainable",
	"Enumerable",
	"Equatable",
	"Hashable",
	"Indexable",
	"Iterable",
	"OrderedElement",
	"Sendable",
	"SlotBorrowable",
	"Spawnable",
	"StableIndexable",
	"WeakReferable",
]);

/**
 * Reject a user declaration (trait, struct or enum) that takes a compiler
 * marker's name. Runs at gather, on the source name, before any label.
 */
export function check_reserved_marker_name(
	node: { name: string; start: number; is_library?: boolean },
	status: CheckStatus,
): void {
	if (node.is_library || !COMPILER_MARKER_TRAITS.has(node.name)) return;
	add_error(
		status,
		"reserved_trait_name",
		`'${node.name}' is reserved for System's '${node.name}' trait, which the compiler gives a meaning — choose another name`,
		node.start,
	);
}
