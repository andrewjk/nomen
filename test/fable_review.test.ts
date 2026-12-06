import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Bugs from the black-box review in docs/FABLE_REVIEW.md (one test per
// finding, named by its number there).

const helpers = `func id = (int x, out int) => x
func ids = (string x, out string) => x.copy()
`;

function program(body: string, decls = ""): string {
	return `import System

${helpers}${decls}
pub func main = () {
${body}
}
`;
}

describe("fable review", () => {
	test("15: string * a negative count is empty", async () => {
		await build_and_check_output(
			program(`	const n = id(-2)
	Console.write("[\\{"ab" * n}] [\\{"ab" * id(0)}] [\\{"ab" * id(2)}]")`),
			"fable_15_string_mul_negative",
			"[] [] [abab]",
			true,
			{ audit: true, js: true },
		);
	});

	test("13: JSON numbers with fractions and exponents", async () => {
		await build_and_check_output(
			`import System
import System::Text

mv struct A {
	var count = 0
	var ratio = 0.0
	mv user = ""
}

pub func main = () {
	var a = A()
	json_decode_into("{\\"count\\": 1.5, \\"user\\": \\"x\\"}", ref a)
	var b = A()
	json_decode_into("{\\"ratio\\": 2e3, \\"user\\": \\"y\\"}", ref b)
	var c = A()
	json_decode_into("{\\"ratio\\": 0.3, \\"count\\": 99999999999999999999, \\"user\\": \\"z\\"}", ref c)
	var d = A()
	json_decode_into("{\\"ratio\\": -1.5E-2, \\"count\\": -2e1, \\"user\\": \\"w\\"}", ref d)
	Console.write("\\{a.count} \\{a.user} \\{b.ratio} \\{b.user} \\{c.ratio} \\{c.count} \\{c.user} \\{d.ratio} \\{d.count} \\{d.user}")
}
`,
			"fable_13_json_numbers",
			"1 x 2000.0 y 0.3 9223372036854775807 z -0.015 -20 w",
			true,
			{ audit: true, js: true },
		);
	});
});
