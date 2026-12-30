import type Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";
import type_name from "./type_name.ts";

/**
 * The case a composed error set gives a member: the member enum's SOURCE
 * name, as written in the `!` set — a function-local member's type carries
 * its label (`run_LoadError`).
 */
export function member_case_name(member: Type, status: CheckStatus): string {
	const declared = status.enums.findLast((e) => e.name === member.name);
	return declared?.source_name ?? member.name;
}

/**
 * The error enums a `!` error type stands for, as diagnostics show them: the
 * members of a composed set, by source name, or the one enum itself.
 */
export function shown_errors(type: Type, status: CheckStatus): string {
	const declared = status.enums.findLast((e) => e.name === type.name);
	if (declared?.is_composed_error_set) return declared.cases.map((c) => c.name).join(", ");
	return declared?.source_name ?? type_name(type);
}
