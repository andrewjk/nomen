import { output_batch } from "./output_batch.ts";

// A `string?` from an `if`/`match` arm: the join owns each arm's string,
// and a `null` arm owns nothing.

const batch = output_batch("nullable_branch_strings");

const options = { raw: true, js: true };

const helpers = `import System
func word = (int n, out string) {
	return "w" + n.to_string()
}
func size = (string s, out int) {
	return s.length
}
func opts = (int n, out string?) {
	if n > 1 {
		return null
	}
	return word(n)
}
func pickn = (int n, out string?) {
	return if n == 1 -> opts(1) else -> null
}
func pickm = (int n, out string?) {
	return match n {
		case 1 -> opts(1)
		case 2 -> "lit"
		case _ -> null
	}
}
mv struct Hs {
	pub mv string? s = null
}
`;

function run(name: string, body: string, expected: string): void {
	const path = "nullable_branch_strings_" + name.replaceAll(/\W+/g, "_");
	batch.test(name, `${helpers}pub func main = () {\n${body}\n}\n`, path, expected, options);
}

run(
	"a null arm coalesced to a literal",
	`	const c = size("ab") == 2
	const a = (if c -> opts(1) else -> null) ?? "none"
	Console.write("\\{a}\\n")`,
	"w1\n",
);

run(
	"two nullable arms coalesced to a call",
	`	const c = size("ab") == 2
	const b = (if !c -> opts(1) else -> opts(2)) ?? word(9)
	Console.write("\\{b}\\n")`,
	"w9\n",
);

run(
	"nullable arms in expressions",
	`	const c = size("ab") == 2
	const a = (if !c -> opts(1) else -> null) ?? word(3)
	const b = (if c -> opts(1) else -> opts(2))
	const d = "<" + ((if c -> opts(1) else -> null) ?? "z") + ">"
	Console.write("\\{a} \\{b ?? "-"} \\{d}\\n")`,
	"w3 w1 <w1>\n",
);

run(
	"a nullable arm local and reassignment",
	`	const c = size("ab") == 2
	const s = if c -> opts(1) else -> null
	var string? t = null
	t = (if !c -> opts(1) else -> opts(1))
	Console.write("\\{s ?? "-"} \\{t ?? "-"}\\n")`,
	"w1 w1\n",
);

run(
	"a local from a call arm and a null arm",
	`	const c = size("ab") == 2
	const s = if c -> opts(1) else -> null
	Console.write("\\{s ?? "-"}\\n")`,
	"w1\n",
);

run(
	"a grouped branch assigned",
	`	const c = size("ab") == 2
	var string? t = null
	t = (if !c -> opts(1) else -> opts(1))
	Console.write("\\{t ?? "-"}\\n")`,
	"w1\n",
);

run(
	"a branch assigned",
	`	const c = size("ab") == 2
	var string? t = null
	t = if !c -> opts(1) else -> opts(1)
	Console.write("\\{t ?? "-"}\\n")`,
	"w1\n",
);

run(
	"a string join beside a nullable one",
	`	const c = size("ab") == 2
	const s = if c -> word(1) else -> word(2)
	const string? u = (if c -> opts(2) else -> "lit")
	Console.write("\\{s} \\{u ?? "-"}\\n")`,
	"w1 -\n",
);

run(
	"returned nullable branches",
	`	const c = size("ab") == 2
	Console.write("\\{pickn(1) ?? "-"} \\{pickn(2) ?? "-"} \\{pickm(1) ?? "-"} \\{pickm(2) ?? "-"} \\{pickm(3) ?? "-"}\\n")`,
	"w1 - w1 lit -\n",
);

run(
	"a nullable field assigned a branch",
	`	const c = size("ab") == 2
	var h = Hs()
	h.s = if c -> opts(1) else -> null
	h.s = if !c -> opts(1) else -> opts(2)
	h.s = if c -> opts(1) else -> null
	Console.write("\\{h.s ?? "-"}\\n")`,
	"w1\n",
);

run(
	"nullable reassignments in a loop",
	`	const c = size("ab") == 2
	var string? t = opts(1)
	for i of 0..3 {
		t = if i == 1 -> null else -> opts(1)
		t = match i {
			case 0 -> opts(2)
			case _ -> opts(1)
		}
	}
	Console.write("\\{t ?? "-"}\\n")`,
	"w1\n",
);

run(
	"a null first arm",
	`	const c = size("ab") == 2
	var t = if c -> opts(1) else -> null
	t = (if c -> null else -> opts(1))
	Console.write("\\{t ?? "-"}\\n")`,
	"-\n",
);
