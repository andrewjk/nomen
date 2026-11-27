import type BaseNode from "./BaseNode.ts";

/**
 * A `match` arm pattern beyond the plain one-level `case .x(a, b)` form:
 * guards (`case .rect(w, h) && w == h`), or-patterns (`case .a, .b`),
 * nested and struct patterns (`case .some(.circle(r))`, `case [x = 0, y]`)
 * and range patterns (`case 1..10`). The checker lowers a match that uses
 * any of them into nested plain matches and `if`s
 * (check/utils/match_patterns.ts), so the backends never see a pattern.
 */
export type MatchPattern =
	/** `_` — matches anything, binds nothing. */
	| { kind: "wild"; start: number }
	/** A name in a nested position — matches anything, binds it. */
	| { kind: "bind"; name: string; start: number }
	/** A literal (or, at the top level, a constant expression): `==`. */
	| { kind: "value"; node: BaseNode; start: number }
	/** `lo..hi` (exclusive) or `lo..=hi` (inclusive). */
	| { kind: "range"; low: BaseNode; high: BaseNode; inclusive: boolean; start: number }
	/** An enum case: `.name`, `Enum.name`, with optional sub-patterns. */
	| { kind: "case"; case_node: BaseNode; name: string; args?: MatchPattern[]; start: number }
	/** A struct by field name: `[x = 0, y]` (`y` binds the field `y`). */
	| { kind: "struct"; fields: { name: string; pattern: MatchPattern }[]; start: number }
	/** `p1, p2, ...` — any alternative matches (top level only). */
	| { kind: "or"; alts: MatchPattern[]; start: number };
