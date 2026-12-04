import { describe, expect, test } from "vite-plus/test";

import { parse_raw } from "./parse_with_imports";

// Block comments nest, so a `/*` in a comment's text (an ARN like `cluster/*`
// in a doc comment) opens an inner comment that wants its own `*/`. The
// comment then swallowed the rest of the file, ending in a link error. It's
// now an error at the inner opener.
describe("block comments", () => {
	const comment_errors = (source: string) =>
		parse_raw(source)
			.errors.filter((e) => e.message.startsWith("Unterminated block comment"))
			.map((e) => [e.line, e.column]);

	test("a stray `/*` in a doc comment is reported where it opens", () => {
		const source = `import System

/** docs for cluster/* here */
pub func main = () {
	Console.write_line("hi")
}
`;
		expect(comment_errors(source)).toEqual([[3, 21]]);
	});

	test("an unclosed comment is reported at its start", () => {
		const source = `import System

pub func main = () {
	Console.write_line("hi")
}
/* trailing
`;
		expect(comment_errors(source)).toEqual([[6, 1]]);
	});

	test("balanced nested comments and doc comments are fine", () => {
		const source = `import System

/* a /* nested */ comment */
/** docs **/
pub func main = () {
	Console.write_line("hi")
}
`;
		expect(parse_raw(source).errors).toEqual([]);
	});
});
