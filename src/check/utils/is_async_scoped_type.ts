import { structs_named } from "../../build_common/structs_named.ts";
import type CheckStatus from "../CheckStatus.ts";

/**
 * Is this type tied to the `async` block it was made in? A type is
 * `AsyncScoped` when it declares the trait (`Task<T>` does, and user types
 * may opt in), or when any field's type is (a struct holding a `Task`).
 * The compiler checks the trait, never the name `Task`.
 *
 * Specialized generics (`Task_int`) carry their generic's traits; cycles are
 * guarded by `visited`.
 */
export default function is_async_scoped_type(
	type_name: string | undefined,
	status: CheckStatus,
	visited: Set<string> = new Set(),
): boolean {
	if (!type_name || visited.has(type_name)) return false;
	visited.add(type_name);
	const struct = structs_named(status.structs, type_name).at(0);
	if (!struct) return false;
	if (struct.traits.includes("AsyncScoped")) return true;
	return struct.fields.some(
		(f) => !f.type.is_array && is_async_scoped_type(f.type.name, status, visited),
	);
}
