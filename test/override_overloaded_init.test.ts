import path from "node:path";

import { expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";

// A base-bearing override literal `[ .. T(args), f = v ]` is rewritten into
// its checked base call. With several `#init`s the call must keep the
// overload's label (and every other check stamp), and the "is a T(...)
// parameter" rule follows the `#init` the base resolved to.

const pair = `import System

mv struct Pair {
	mv string a = "default"
	mv string b = "bee"
	var int n = 0

	#init = (ref self, string s) {
		self.b = s.copy()
	}

	#init = (ref self, int n) {
		self.n = n
		self.b = "n"
	}
}
`;

test("override literals construct with an overloaded #init", async () => {
	await build_and_check_output(
		`${pair}
func make = (out Pair) {
	return [ .. Pair("r"), a = "ret" ]
}

pub func main = (Init init) {
	var p = [ .. Pair("x"), a = "override" ]
	Console.write("\\{p.a} \\{p.b}\\n")
	var q = [ .. Pair(5), a = "o2" ]
	Console.write("\\{q.a} \\{q.b} \\{q.n}\\n")
	q = [ .. Pair("y"), a = "o3" ]
	Console.write("\\{q.a} \\{q.b}\\n")
	const r = make()
	Console.write("\\{r.a} \\{r.b}\\n")
}
`,
		"override_overloaded_init",
		"override x\no2 n 5\no3 y\nret r\n",
		true,
		{ js: true, audit: true },
	);
});

test("the #init-parameter rule follows the resolved overload", () => {
	const system = get_library(path.resolve("core"));
	const parse_errors = (body: string) =>
		parse(`${pair}\npub func main = () {\n${body}\n}\n`, system, undefined, {
			allow_internal: true,
		}).errors.map((e) => e.message);
	expect(parse_errors(`\tconst q = [ .. Pair(5), n = 6 ]`)).toEqual([
		"'n' is a Pair(...) parameter, not a [ ... ] override",
	]);
	expect(parse_errors(`\tconst p = [ .. Pair("x"), n = 6 ]`)).toEqual([]);
});
