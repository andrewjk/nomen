import { output_batch } from "./output_batch.ts";

// An array from an `if`/`match` arm: a literal arm is an owned copy, and
// the join owns the elements of a `string` array.

const batch = output_batch("branch_arrays");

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
`;

function run(name: string, body: string, expected: string): void {
	const path = "branch_arrays_" + name.replaceAll(/\W+/g, "_");
	batch.test(name, `${helpers}pub func main = () {\n${body}\n}\n`, path, expected, options);
}

run(
	"a string array from a call",
	`	const c = size("ab") == 2
	const a = words(1)
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w1\n",
);

run(
	"a string array from a branch",
	`	const c = size("ab") == 2
	const a = if c -> words(1) else -> words(2)
	Console.write("\\{a.length}\\n")`,
	"2\n",
);

run(
	"a literal of strings beside a call arm",
	`	const c = size("ab") == 2
	const a = if !c -> words(1) else -> ["x", "y"]
	Console.write("\\{a.at_or(1, "")}\\n")`,
	"y\n",
);

run(
	"a literal of a call beside a call arm",
	`	const c = size("ab") == 2
	const a = if !c -> words(1) else -> [word(4)]
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w4\n",
);

run(
	"a match literal arm of a call",
	`	const c = size("ab") == 2
	const a = match size("x") {
		case 1 -> [word(4)]
		case _ -> words(1)
	}
	Console.write("\\{a.at_or(0, "")}\\n")`,
	"w4\n",
);

run(
	"a method on a branch of string arrays",
	`	const c = size("ab") == 2
	const w = (if c -> words(1) else -> words(2)).at_or(0, "---")
	Console.write("\\{w} \\{size((if c -> words(1) else -> words(2)).at_or(0, "---"))}\\n")`,
	"w1 2\n",
);

run(
	"int literal arms beside a call arm",
	`	const c = size("ab") == 2
	const a = if c -> arr(2) else -> [1]
	const b = if !c -> arr(2) else -> [7, 8]
	Console.write("\\{a.length} \\{b.length}\\n")`,
	"3 2\n",
);
