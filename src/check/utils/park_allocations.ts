import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/**
 * Take the pending hoisted temps out of `status.allocations`, leaving it
 * empty. The array is emptied in place, never replaced: a loop body's status
 * is cloned from the loop's and shares this array, and a replaced array would
 * leave the parked temps in the loop's copy, which emits them before the loop.
 */
export function park_allocations(status: CheckStatus): DeclarationNode[] {
	return status.allocations.splice(0);
}

/** Put parked temps back ahead of any added since, in place. */
export function restore_allocations(status: CheckStatus, parked: DeclarationNode[]): void {
	status.allocations.unshift(...parked);
}
