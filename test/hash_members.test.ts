import { describe, expect, test } from "vite-plus/test";

import { parse_program } from "./parse_with_imports";
import test_error from "./test_error";

// A struct's `#` members are the compiler's: #init, #destroy, #handle and the
// #op_ operators. Any other `#name` is one clear error at the name, not a
// broken `#{...}` name splice with follow-on errors.

function program(member: string): string {
	return `import System

struct P {
	var int v
	${member}
}

pub func main = () {
	const p = P(1)
	Console.write_line("\\{p.v}")
}
`;
}

describe("unknown # members", () => {
	test("an unknown # method", () => {
		const input = program(`func #frob = (self) {
	}`);
		expect(parse_program(input).errors).toEqual([
			test_error(
				input,
				"'#frob' isn't a member the compiler knows — the '#' members are #init, #destroy, #handle and the #op_ operators (a name splice is '#{dotted.path}')",
				5,
				7,
			),
		]);
	});

	test("with a visibility", () => {
		const input = program(`pub func #frob = (self) {
	}`);
		expect(parse_program(input).errors.map((e) => e.message)).toEqual([
			"'#frob' isn't a member the compiler knows — the '#' members are #init, #destroy, #handle and the #op_ operators (a name splice is '#{dotted.path}')",
		]);
	});

	test("an unknown operator", () => {
		const input = program(`func #op_frob = (self, P other, out bool) {
		return true
	}`);
		expect(parse_program(input).errors).toEqual([
			test_error(
				input,
				"'#op_frob' isn't an operator the compiler knows — the operators are #op_add, #op_sub, #op_mul, #op_div, #op_mod, #op_as, #op_eq, #op_ne, #op_cmp",
				5,
				7,
			),
		]);
	});

	test("the known members still parse", () => {
		const input = program(`func #op_eq = (self, P other, out bool) {
		return self.v == other.v
	}`);
		expect(parse_program(input).errors).toEqual([]);
	});
});
