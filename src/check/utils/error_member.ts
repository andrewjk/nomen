import type Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";

/**
 * The case a composed error set gives a member: the member enum's SOURCE
 * name, as written in the `!` set — a function-local member's type carries
 * its label (`run_LoadError`).
 */
export function member_case_name(member: Type, status: CheckStatus): string {
	const declared = status.enums.findLast((e) => e.name === member.name);
	return declared?.source_name ?? member.name;
}
