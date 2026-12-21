import { output_batch } from "./output_batch.ts";

// An unparenthesised `if` / `match` / `switch` operand is a value, as its
// parenthesised form is.

const batch = output_batch("flow_operands");

const options = { raw: true, js: true };

function run(name: string, body: string, expected: string): void {
	const path = "flow_operands_" + name.replaceAll(/\W+/g, "_");
	batch.test(name, `import System\npub func main = () {\n${body}\n}\n`, path, expected, options);
}

run(
	"switch on the right of an assignment",
	`	var w = 1
	var v = 1
	v = 1 + switch { case w > 0 -> 5 case _ -> 7 }
	Console.write("\\{v}\\n")`,
	"6\n",
);

run(
	"match on the right of a declaration",
	`	var w = 2
	const u = 1 + match w {
		case 1 -> 5
		case _ -> 7
	}
	Console.write("\\{u}\\n")`,
	"8\n",
);

run(
	"match on the left",
	`	var w = 1
	const t = match w {
		case 1 -> 5
		case _ -> 7
	} * 3
	Console.write("\\{t}\\n")`,
	"15\n",
);

run(
	"if on the right",
	`	var w = 0
	const s = 3 + if w > 0 -> 1 else -> 2
	Console.write("\\{s}\\n")`,
	"5\n",
);

run(
	"in a loop with call temps",
	`	var v = 1
	var w = 0
	while w < 3 {
		v = v + w.to_string().length + match w {
			case 1 -> 5
			case _ -> 7
		}
		w += 1
	}
	Console.write("\\{v}\\n")`,
	"23\n",
);
