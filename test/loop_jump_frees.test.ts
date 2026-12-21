import { output_batch } from "./output_batch.ts";

// A `break` or `continue` frees what the scopes it leaves own, and the pass
// that doesn't jump still frees it at the end.

const batch = output_batch("loop_jump_frees");

const options = { raw: true, js: true };

const helpers = `import System
func word = (int n, out string) {
	return "w" + n.to_string()
}
func arr = (int n, out Array<int>) {
	return [n, n, n]
}
func words = (int n, out Array<string>) {
	return [word(n), word(n + 1)]
}
mv enum Sh {
	case circle(string name)
	case none
}
mv struct Bx {
	pub mv string s = ""
}
func bx = (int n, out Bx) {
	return [ .. Bx(), s = word(n) ]
}
func size = (string s, out int) {
	return s.length
}
`;

function run(name: string, body: string, expected: string): void {
	const path = "loop_jump_frees_" + name.replaceAll(/\W+/g, "_");
	batch.test(name, `${helpers}pub func main = () {\n${body}\n}\n`, path, expected, options);
}

run(
	"break leaves a body array",
	`	const c = size("ab") == 2
	while c {
		const a = arr(3)
		if a.length == 3 {
			break
		}
	}
	Console.write("k\\n")`,
	"k\n",
);

run(
	"continue leaves body arrays",
	`	const c = size("ab") == 2
	var i = 0
	while i < 3 {
		i += 1
		const a = words(i)
		const b = arr(i)
		if a.length == b.length - 1 {
			continue
		}
	}
	Console.write("k\\n")`,
	"k\n",
);

run(
	"break leaves nested-scope arrays",
	`	const c = size("ab") == 2
	for i of 0..3 {
		const a = words(i)
		if i == 1 {
			const b = words(i)
			if b.length == 2 {
				break
			}
		}
	}
	Console.write("k\\n")`,
	"k\n",
);

run(
	"break after an array made in an if condition",
	`	const c = size("ab") == 2
	while c {
		if arr(3).length == 3 {
			break
		}
	}
	Console.write("k\\n")`,
	"k\n",
);

run(
	"break with an array and a string array",
	`	var i = 0
	while true {
		const a = arr(i)
		const w = words(i)
		i += 1
		if a.length + w.length == 5 && i > 2 {
			break
		}
	}
	Console.write("\\{i}\\n")`,
	"3\n",
);

run(
	"continue from a nested scope",
	`	for i of 0..4 {
		const a = arr(i)
		if i < 2 {
			const b = words(i)
			if b.length == 2 {
				continue
			}
		}
		Console.write("\\{a.at_or(0, 0)} ")
	}
	Console.write("\\n")`,
	"2 3 \n",
);

run(
	"break with an enum payload",
	`	var i = 0
	while true {
		const e = Sh.circle(word(i))
		i += 1
		if i > 2 {
			break
		}
	}
	Console.write("\\{i}\\n")`,
	"3\n",
);

run(
	"break with a tuple of a string",
	`	var i = 0
	while true {
		const p = [word(i), i]
		i += 1
		if i > 2 {
			break
		}
	}
	Console.write("\\{i}\\n")`,
	"3\n",
);

run(
	"break with a capturing closure",
	`	var i = 0
	while true {
		const s = word(i)
		const f = (int n, out int) => n + s.length
		i += 1
		if f(i) > 4 {
			break
		}
	}
	Console.write("\\{i}\\n")`,
	"3\n",
);

run(
	"break with a class box and owning structs",
	`	var i = 0
	while true {
		const s = word(i)
		const b = Box<Bx>(bx(i))
		const c = bx(i)
		i += 1
		if i > 2 && s.length + b.s.length + c.s.length > 0 {
			break
		}
	}
	Console.write("\\{i}\\n")`,
	"3\n",
);

run(
	"continue with a class box and an array",
	`	for i of 0..3 {
		const s = word(i)
		const b = Box<Bx>(bx(i))
		const a = arr(i)
		if a.length == 3 && s.length > 0 {
			continue
		}
		Console.write("no")
	}
	Console.write("k\\n")`,
	"k\n",
);

run(
	"a tuple per pass",
	`	for i of 0..3 {
		const p = [word(i), i]
		Console.write("\\{p._1} ")
	}
	Console.write("\\n")`,
	"0 1 2 \n",
);

run(
	"a tuple outside a loop",
	`	const p = [word(1), 1]
	Console.write("\\{p._1}\\n")`,
	"1\n",
);

run(
	"a tuple freed on break and per pass",
	`	var i = 0
	while i < 9 {
		const p = [word(i), i]
		i += 1
		if i > 2 {
			break
		}
	}
	Console.write("k\\n")`,
	"k\n",
);

run(
	"a tuple read before break",
	`	var i = 0
	while true {
		const p = [word(i), i]
		i += 1
		if i > 2 {
			Console.write("\\{p._1} ")
			break
		}
	}
	Console.write("k\\n")`,
	"2 k\n",
);

run(
	"a string freed on break and per pass",
	`	var i = 0
	while true {
		const p = word(i)
		i += 1
		if i > 2 {
			break
		}
	}
	Console.write("k\\n")`,
	"k\n",
);
