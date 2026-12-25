import BaseNode from "./BaseNode.ts";
import BranchNode from "./BranchNode.ts";
import type { MatchPattern } from "./MatchPattern.ts";
import type ReturningNode from "./ReturningNode.ts";
import Type from "./Type.ts";

export interface MatchCase {
	match_value: BaseNode;
	branch: BranchNode;
	params?: string[];
	/**
	 * The `params` the arm changes (check_match_node). Such a name is the
	 * payload itself, so the change reaches the matched value; the backends
	 * bind the others as a shallow copy.
	 */
	lent_params?: string[];
	/**
	 * Where each `params` name is written in the source (-1 when it has no
	 * one: a hidden name the pattern lowering made up). The editor index
	 * (lsp/) defines the bindings there; nothing else reads them.
	 */
	param_starts?: number[];
	/**
	 * A pattern beyond the plain `case .x(a, b)` form (or-patterns, nested,
	 * struct and range patterns). Lowered away by the checker
	 * (check/utils/match_patterns.ts) before the arms are checked.
	 */
	pattern?: MatchPattern;
	/** `case <pattern> && <guard>` — the arm matches only when it holds. */
	guard?: BaseNode;
}

export default class MatchNode extends BaseNode implements ReturningNode {
	value: BaseNode;
	cases: MatchCase[];
	else_branch?: BranchNode;
	return_type: Type;
	has_return?: boolean;
	/**
	 * Lowered from `const v = r !! return` (parse/utils/lower_early_exits.ts):
	 * the scrutinee must be a `T ! E` result with a success value.
	 */
	from_early_exit?: boolean;
	value_type?: string;
	/** Parsed from `try expr catch { arms }`: the arms address the RESULT's
	 *  error side (flat error arms), and the checker synthesizes the success
	 *  arm — the value flows through — before lowering the flat arms through
	 *  the same generated-match machinery `match` used to expose. Plain
	 *  matches never set this: their arms must be the scrutinee's own cases. */
	from_try?: boolean;
	/** A `r !! fallback()` lowered to `try r catch { case _ -> fallback() }`
	 *  (check_operation_node) — diagnostics speak of the `!!`. */
	from_coalesce?: boolean;
	/** Set when a lowered `!!` found no result on its left (reported). */
	coalesce_failed?: boolean;
	/** Parsed as a statement (parser-stamped, the SpawnNode convention): the
	 *  try sits on its own line, not captured into a value. Statement position
	 *  lets a UNIT result (`out ! E`) mount — nothing flows, so the synthesized
	 *  success arm is empty and the arms are block branches or `return`s. In
	 *  expression position a unit result is still rejected (its ok path would
	 *  leave the expression unassigned). */
	is_statement?: boolean;
	/** Parsed on its own line (parser-stamped): the arms' `->` values are
	 *  discarded. Otherwise the match is an expression and they are its value. */
	in_statement_position?: boolean;
	/** Case names whose payload TRANSFERS OUT as the match's own value (the
	 *  synthesized `try/catch` success arm). The scrutinee-temp cleanup must
	 *  not free their payloads — the match result owns them now — and the
	 *  join analyses treat the arm value as an owned branch. */
	payload_moved_out?: string[];
	/** This match's id for ReturnNode.hands_over_matches (check_match_node). */
	handover_id?: number;
	/** A variable scrutinee whose tuple payload an arm moved out
	 *  (check_match_node's mark_moved_tuple_bindings): its scope-exit reclaim
	 *  must not free the payload as well. */
	scrutinee_payload_moved?: boolean;

	constructor(
		start: number,
		value: BaseNode,
		cases: MatchCase[] = [],
		else_branch?: BranchNode,
		return_type?: Type,
	) {
		super("match", start);
		this.value = value;
		this.cases = cases;
		this.else_branch = else_branch;
		this.return_type = return_type || new Type("");
		this.has_return = !!return_type;
	}
}
