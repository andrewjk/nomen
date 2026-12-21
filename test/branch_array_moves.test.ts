import { expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch.ts";
import parse_with_imports from "./parse_with_imports.ts";

// An `mv xs` arm moves the array only on its own path: the donor is
// cleared there, and freed at scope exit otherwise.

const batch = output_batch("branch_array_moves");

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
	const path = "branch_array_moves_" + name.replaceAll(/\W+/g, "_");
	batch.test(name, `${helpers}pub func main = () {\n${body}\n}\n`, path, expected, options);
}

run(
	"a moved string array arm",
	`	const c = size("ab") == 2
	var w = words(5)
	const a = if c -> mv w else -> words(2)
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w5\n",
);

run(
	"a moved int array arm",
	`	const c = size("ab") == 2
	var w = arr(5)
	const a = if !c -> mv w else -> arr(2)
	Console.write("\\{a.length}\\n")`,
	"3\n",
);

run(
	"a moved arm taken",
	`	const c = size("ab") == 2
	var w = words(5)
	const a = if c -> mv w else -> words(2)
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w5\n",
);

run(
	"a moved arm not taken",
	`	const c = size("ab") == 2
	var w = words(5)
	const a = if !c -> mv w else -> words(2)
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w2\n",
);

run(
	"a moved arm assigned",
	`	const c = size("ab") == 2
	var w = arr(5)
	var a = arr(1)
	a = if !c -> mv w else -> arr(2)
	Console.write("\\{a.length}\\n")`,
	"3\n",
);

run(
	"a moved string arm assigned",
	`	const c = size("ab") == 2
	var w = words(5)
	var a = words(1)
	a = if c -> mv w else -> words(2)
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w5\n",
);

run(
	"a copied arm",
	`	const c = size("ab") == 2
	const w = words(5)
	const a = if c -> w.copy() else -> words(2)
	Console.write("\\{a.length} \\{w.length}\\n")`,
	"2 2\n",
);

test("a branch arm read of an array local can't be bound", () => {
	const parsed = parse_with_imports(`var Array<string> w = ["x"]
const c = w.length == 1
const a = match 1 {
	case 1 -> if c -> ["y"] else -> w
	case _ -> ["q"]
}
Console.write("\\{a.length} \\{w.length}")`);
	expect(parsed.errors[0]?.code).toBe("binding_shares_buffer");
});
