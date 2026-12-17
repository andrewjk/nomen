import add_error from "../../add_error.ts";
import type ParseStatus from "../ParseStatus.ts";
import get_index from "./get_index.ts";

export default function expect(value: string, status: ParseStatus, advance = true): boolean {
	if (status.i < status.tokens.length) {
		let token = status.tokens[status.i].value;
		if (token === value) {
			status.i += advance ? 1 : 0;
			return true;
		} else {
			add_error(status, "expected_token", `Expected ${value}`, get_index(status));
		}
	} else {
		const last = status.tokens.at(-1);
		add_error(status, "expected_token", "Expected token", last ? last.i + last.value.length : 0);
	}
	return false;
}
