import type ParseStatus from "../ParseStatus.ts";
import accept from "./accept.ts";
import consume from "./consume.ts";
import consume_name from "./consume_name.ts";
import expect_close_angle from "./expect_close_angle.ts";

/**
 * A struct's or function's type parameters, after the `<`: names, each with
 * optional trait bounds (`<TK: Hashable + Equatable, TV>`). The two lists stay
 * parallel; an unbounded parameter's bounds are empty.
 */
export default function parse_type_params(
	node: { type_params: string[]; type_param_bounds: string[][] },
	status: ParseStatus,
): void {
	do {
		node.type_params.push(consume_name(status));
		const bounds: string[] = [];
		if (accept(":", status)) {
			do bounds.push(consume(status));
			while (accept("+", status));
		}
		node.type_param_bounds.push(bounds);
	} while (accept(",", status));
	expect_close_angle(status);
}
