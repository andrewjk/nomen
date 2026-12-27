import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

// An array owns its strings, so a `view string` element of a literal is copied
// in. Wrong, that is a C type error, or on aarch64 a free of someone else's
// buffer, which prints the right text and only shows in the audit.
describe("a returned view in an array literal", () => {
	const batch = output_batch("view_in_literal");

	const DOC = `mv struct Doc {
	mv string text
	pub func all = (self, out view string) {
		return self.text.slice(0, self.text.length)
	}
}
func print_all = (string[] xs) {
	for x of xs { Console.write("\\{x} ") }
	Console.write_line("")
}
func print_pack = (...string[] xs) {
	for x of xs { Console.write("\\{x} ") }
	Console.write_line("")
}
func pair = (Doc d, out string[]) {
	return [d.all(), "x"]
}
mv struct Holder {
	mv string[2] xs
}
`;
	const run = (name: string, body: string, output: string) =>
		batch.test(
			name,
			`${DOC}
func test = () {
	const doc = Doc("abc".copy())
	${body}
	Console.write(doc.text)
}
test()
`,
			`view_in_literal_${name.replaceAll(/\W+/g, "_")}`,
			`${output}abc`,
			{ audit: true, js: true },
		);

	run(
		"a method's view",
		`const t = [doc.all(), "x"]\n\tfor x of t { Console.write_line(x) }`,
		"abc\nx\n",
	);
	run(
		"a declared type",
		`const Array<string> t = [doc.all()]\n\tConsole.write_line(t.at(0))`,
		"abc\n",
	);
	run(
		"a view variable",
		`view v = doc.all()\n\tconst t = [v, "x"]\n\tConsole.write_line(t.at(0))`,
		"abc\n",
	);
	run(
		"a slice",
		`const t = [doc.text.slice(0, doc.text.length)]\n\tConsole.write_line(t.at(0))`,
		"abc\n",
	);
	run("an argument", `print_all([doc.all(), "x"])`, "abc x \n");
	run("packed arguments", `print_pack(doc.all(), "x")`, "abc x \n");
	run("a return", `const t = pair(doc)\n\tConsole.write_line(t.at_or(0, "none"))`, "abc\n");
	run("a loop's list", `for x of [doc.all(), "x"] { Console.write_line(x) }`, "abc\nx\n");
	run(
		"rows",
		`const t = [[doc.all()], ["x"]]\n\tfor r of t { for x of r { Console.write_line(x) } }`,
		"abc\nx\n",
	);
	run(
		"a field",
		`const h = Holder([doc.all(), "x"])\n\tfor x of h.xs { Console.write_line(x) }`,
		"abc\nx\n",
	);
	run(
		"a branch",
		`const t = [if doc.text.length > 2 -> doc.all() else -> "no", "x"]\n\tConsole.write_line(t.at(0))`,
		"abc\n",
	);
	run(
		"a view variable from a branch",
		`view v = if doc.text.length > 5 -> doc.all() else -> "no"\n\tConsole.write_line(v.to_string())`,
		"no\n",
	);
});
