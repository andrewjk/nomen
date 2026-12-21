import { expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch.ts";
import parse_with_imports from "./parse_with_imports.ts";

// Assigning an `if`/`match` to an array local: the arms join into a temp,
// and the displaced array is freed.

const batch = output_batch("branch_array_stores");

const options = { raw: true, js: true };

const helpers = `import System
func word = (int n, out string) {
	return "w" + n.to_string()
}
func size = (string s, out int) {
	return s.length
}
func arr = (int n, out Array<int>) {
	return [n, n, n]
}
func words = (int n, out Array<string>) {
	return [word(n), word(n + 1)]
}
func words2 = (int n, out string[]) {
	return [word(n), word(n + 1)]
}
`;

function run(name: string, body: string, expected: string): void {
	const path = "branch_array_stores_" + name.replaceAll(/\W+/g, "_");
	batch.test(name, `${helpers}pub func main = () {\n${body}\n}\n`, path, expected, options);
}

run(
	"a string array",
	`	const c = size("ab") == 2
	var a = words(3)
	a = if c -> words(1) else -> words(2)
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w1\n",
);

run(
	"int arrays with literal arms",
	`	const c = size("ab") == 2
	var a = arr(3)
	a = if c -> arr(1) else -> [5]
	a = (if !c -> arr(1) else -> [5, 6])
	Console.write("\\{a.length}\\n")`,
	"2\n",
);

run(
	"a match in a loop",
	`	const c = size("ab") == 2
	var a = words(3)
	for i of 0..3 {
		a = match i {
			case 0 -> words(i)
			case _ -> [word(i)]
		}
	}
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w2\n",
);

run(
	"a match with a literal arm",
	`	const c = size("ab") == 2
	var a = words(3)
	a = match size("x") {
		case 0 -> words(1)
		case _ -> [word(1)]
	}
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w1\n",
);

run(
	"a match of calls",
	`	const c = size("ab") == 2
	var a = words(3)
	a = match size("x") {
		case 0 -> words(1)
		case _ -> words(2)
	}
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w2\n",
);

run(
	"an if with a literal arm",
	`	const c = size("ab") == 2
	var a = words(3)
	a = if !c -> words(1) else -> [word(1)]
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w1\n",
);

run(
	"an if in a loop",
	`	const c = size("ab") == 2
	var a = words(3)
	for i of 0..3 {
		a = if i == 0 -> words(i) else -> words(i + 1)
	}
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w3\n",
);

test("a branch arm read of an array local can't be stored", () => {
	const parsed = parse_with_imports(`var Array<string> w = ["x"]
const c = w.length == 1
var Array<string> a = ["z"]
a = (if c -> ["y"] else -> w)
Console.write("\\{a.length} \\{w.length}")`);
	expect(parsed.errors.map((e) => e.code)).toEqual(["array_store_shares_buffer"]);
});
