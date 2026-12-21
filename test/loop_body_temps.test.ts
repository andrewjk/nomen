import { output_batch } from "./output_batch.ts";

// A loop body statement's hoisted call-argument temps stay inside the loop
// when a later `||` / `if` / `match` in the same statement parks them.

const batch = output_batch("loop_body_temps");

const options = { raw: true, js: true };

const helpers = `import System
func f2 = (int a, int b, int c, out int) {
	return a + b + c
}
`;

function run(name: string, body: string, expected: string): void {
	const path = "loop_body_temps_" + name.replaceAll(/\W+/g, "_");
	batch.test(name, `${helpers}pub func main = () {\n${body}\n}\n`, path, expected, options);
}

run(
	"|| after call temps",
	`	const x = 2
	var v = 1
	for i of 0..3 {
		v = (f2((switch { case i >= x -> 0 case _ -> x }), v, (i * x)) ^ (switch { case (x != 3) || (i > 0) -> 1 case _ -> i }))
	}
	Console.write("\\{v}\\n")`,
	"10\n",
);

run(
	"if after call temps",
	`	const x = 2
	var v = 1
	for i of 0..3 {
		v = f2((switch { case i >= x -> 0 case _ -> x }), v, (i * x)) + (if i > 1 -> 1 else -> 2)
	}
	Console.write("\\{v}\\n")`,
	"16\n",
);

run(
	"match after call temps",
	`	const x = 2
	var v = 1
	var w = 0
	while w < 3 {
		v = f2((switch { case w >= x -> 0 case _ -> x }), v, (w * x)) + (match w {
			case 1 -> 5
			case _ -> 7
		})
		w += 1
	}
	Console.write("\\{v}\\n")`,
	"30\n",
);
