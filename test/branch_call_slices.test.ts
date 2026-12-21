import { output_batch } from "./output_batch.ts";

// `string[]` call results as `if` arms join as owned heap arrays, and a
// `var` holding one frees it when reassigned.

const batch = output_batch("branch_call_slices");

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
	const path = "branch_call_slices_" + name.replaceAll(/\W+/g, "_");
	batch.test(name, `${helpers}pub func main = () {\n${body}\n}\n`, path, expected, options);
}

run(
	"call arms",
	`	const c = size("ab") == 2
	const a = (if c -> words2(1) else -> words2(2))
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w1\n",
);

run(
	"call arms, second taken",
	`	const c = size("ab") == 2
	const a = if !c -> words2(1) else -> words2(2)
	Console.write("\\{a.at_or(0, "")} \\{a.length}\\n")`,
	"w2 2\n",
);

run(
	"a call arm and a literal arm",
	`	const c = size("ab") == 2
	const a = if c -> words2(1) else -> ["k"]
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w1\n",
);

run(
	"a call result reassigned",
	`	var a = words2(7)
	a = words2(1)
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w1\n",
);

run(
	"a call result reassigned from a branch",
	`	const c = size("ab") == 2
	var a = words2(7)
	a = if !c -> words2(1) else -> words2(2)
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w2\n",
);
