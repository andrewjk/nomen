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
});
