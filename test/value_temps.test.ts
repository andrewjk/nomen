import { output_batch } from "./output_batch.ts";

// Temporaries made inside an expression (an array `??` fallback, a branch's
// string, a while condition's arrays) are built when needed and freed once.

const batch = output_batch("value_temps");

const options = { raw: true, js: true };

const helpers = `import System
struct Pt {
	pub var x = 0
}
mv struct Nm {
	pub mv s = "dflt"
}
mv struct Hl {
	pub mv Array<int> xs = []
}
func say = (int n, out int) {
	Console.write("\\{n} ")
	return n
}
func word = (int n, out string) {
	return "w" + n.to_string()
}
func size = (string s, out int) {
	return s.length
}
func pt = (int n, out Pt) {
	return [ .. Pt(), x = n ]
}
func nm = (string s, out Nm) {
	return [ .. Nm(), s = s + "" ]
}
func two = (string a, string b, out string) {
	return a + b
}
func yes = (int n, out bool) {
	return n > 0
}
func opta = (int n, out Array<int>?) {
	if n > 1 {
		return null
	}
	return [n, n]
}
func arr = (int n, out Array<int>) {
	return [n, n, n]
}
func words = (int n, out Array<string>) {
	return [word(n), word(n + 1)]
}
func wopt = (int n, out Array<string>?) {
	if n > 1 {
		return null
	}
	return [word(n)]
}
func ostr = (int n, out string?) {
	if n > 1 {
		return null
	}
	return word(n)
}
func mkp = (int n, out Pt?) {
	if n > 1 {
		return null
	}
	return [ .. Pt(), x = n ]
}
func mkopt = (int n, out int?) {
	if n > 2 {
		return null
	}
	return n
}
func pick = (Array<int>? xs, out int) {
	const t = xs ?? arr(say(6))
	return t.length
}
func give = (int n, out Array<int>) {
	return opta(n) ?? arr(say(n))
}
func ga = (int n, out Array<int>) {
	const z = opta(n)
	const f = arr(n)
	return z ?? f
}
func gb = (int n, out Array<int>) {
	const z = opta(n)
	return z ?? arr(n)
}
func gc = (int n, out Array<int>) {
	const z = opta(n)
	const t = z ?? arr(n)
	return t
}
func fa = (int n, out int) {
	var i = 0
	while arr(say(i)).length == 3 {
		if i == n {
			return i
		}
		i += 1
	}
	return -1
}
func fr = (bool c, out string) {
	return (if c -> "a" else -> word(3))
}
func fb = (bool c, out string) {
	return (if c -> "a" else -> word(3))
}
func fp = (bool c, out string) {
	return (if c -> "a" else -> word(3)) + "!"
}
func br = (bool c, out string) {
	return "<" + (if c -> "lit" else -> word(say(9))) + ">"
}
`;

function run(name: string, body: string, expected: string): void {
	const path = "value_temps_" + name.replaceAll(/\W+/g, "_");
	batch.test(name, `${helpers}pub func main = () {\n${body}\n}\n`, path, expected, options);
}

// Array `??` fallbacks run only when needed, and are freed.
run(
	"array fallback (len)",
	`	const y = opta(1)
	const z = opta(2)
	const a = (y ?? arr(say(3))).length
	const b = (z ?? arr(say(4))).length
	Console.write("\\{a} \\{b}\\n")`,
	"4 2 3\n",
);
run(
	"array fallback (decl)",
	`	const y = opta(1)
	const z = opta(2)
	const a = y ?? arr(say(3))
	const b = z ?? arr(say(4))
	Console.write("\\{a.length} \\{b.at_or(0, 0)} \\{pick(y)} \\{pick(z)}\\n")`,
	"4 6 2 4 2 3\n",
);
run(
	"array fallback (leftcall)",
	`	const a = (opta(say(1)) ?? arr(say(3))).length
	const b = opta(say(2)) ?? arr(say(4))
	Console.write("\\{a} \\{b.length}\\n")`,
	"1 2 4 2 3\n",
);
run(
	"array fallback (lit)",
	`	const y = opta(1)
	const z = opta(2)
	const a = (y ?? [say(3), 5]).length
	const b = (z ?? [say(4), 5, 6]).length
	const c = (z ?? [7, 5, 6, 8]).length
	Console.write("\\{a} \\{b} \\{c}\\n")`,
	"4 2 3 4\n",
);
run(
	"array fallback (strs)",
	`	const y = wopt(1)
	const z = wopt(2)
	const a = y ?? words(say(3))
	const b = z ?? words(say(4))
	Console.write("\\{a.at_or(0, "-")} \\{b.at_or(1, "-")} \\{(z ?? [word(say(5))]).at_or(0, "-")}\\n")`,
	"4 5 w1 w5 w5\n",
);
run(
	"array fallback (give)",
	`	const a = give(1)
	const b = give(2)
	Console.write("\\{a.length} \\{b.length}\\n")`,
	"2 2 3\n",
);
run(
	"array fallback (wh2)",
	`	var i = 0
	const z = opta(2)
	while i < 3 && (z ?? arr(say(i))).length == 3 {
		i += 1
	}
	Console.write("\\{i}\\n")`,
	"0 1 2 3\n",
);

// An array `??` result that is kept is a copy.
run(
	"kept array fallback (ret0)",
	`	const b = ga(2)
	Console.write("\\{b.length}\\n")`,
	"3\n",
);
run(
	"kept array fallback (ret1)",
	`	const b = gb(2)
	Console.write("\\{b.length}\\n")`,
	"3\n",
);
run(
	"kept array fallback (ret2)",
	`	const a = gc(1)
	const b = gc(2)
	Console.write("\\{a.length} \\{b.length} \\{ga(1).length} \\{gb(1).length}\\n")`,
	"2 3 2 2\n",
);
run(
	"kept array fallback (let)",
	`	const z = opta(2)
	const c = z == null
	const q = if c -> z ?? arr(5) else -> arr(6)
	Console.write("\\{q.length}\\n")`,
	"3\n",
);
run(
	"kept array fallback (field)",
	`	const z = opta(2)
	const q = [ .. Hl(), xs = z ?? arr(5) ]
	Console.write("\\{q.xs.length}\\n")`,
	"3\n",
);
run(
	"kept array fallback (field2)",
	`	const z = opta(1)
	const t = z ?? arr(3)
	const q = [ .. Hl(), xs = t ]
	Console.write("\\{q.xs.length}\\n")`,
	"2\n",
);
run(
	"kept array fallback (field3)",
	`	const z = opta(1)
	const q = [ .. Hl(), xs = z ?? arr(3) ]
	Console.write("\\{q.xs.length} \\{opta(1) == null} \\{null != opta(2)}\\n")`,
	"2 false false\n",
);
run(
	"kept array fallback (asg)",
	`	const z = opta(2)
	var q = arr(1)
	q = z ?? arr(5)
	const y = arr(7)
	q = z ?? y
	q = (opta(1) ?? y)
	q = z ?? y
	Console.write("\\{q.length} \\{q.at_or(0,0)}\\n")`,
	"3 7\n",
);
run(
	"kept array fallback (asg1)",
	`	const z = opta(2)
	var q = arr(1)
	q = z ?? arr(5)
	Console.write("\\{q.length} \\{q.at_or(0,0)}\\n")`,
	"3 5\n",
);
run(
	"kept array fallback (asg2)",
	`	const y = arr(7)
	var q = arr(1)
	q = (opta(1) ?? y)
	Console.write("\\{q.length} \\{q.at_or(0,0)}\\n")`,
	"2 1\n",
);

// An array made only to compare with null is freed.
run(
	"array compared with null (b5)",
	`	const c = size("ab") == 2
	const b = c && opta(1) != null
	const d = c && opta(2) != null
	const e = !c || opta(2) == null
	Console.write("\\{b} \\{d} \\{e}\\n")`,
	"true false true\n",
);
run(
	"array compared with null (b6)",
	`	const c = size("ab") == 2
	const b = c && mkp(say(1)) != null
	const d = c && mkp(say(2)) != null
	Console.write("\\{b} \\{d}\\n")`,
	"1 2 true false\n",
);
run(
	"array compared with null (b7)",
	`	const c = size("ab") == 2
	Console.write("\\{(opta(2) == null) && c}\\n")`,
	"true\n",
);
run(
	"array compared with null (b8)",
	`	const c = size("ab") == 2
	if c && opta(1) != null && opta(2) == null {
		Console.write("y\\n")
	}`,
	"y\n",
);
run(
	"array compared with null (a4)",
	`	const c = size("ab") == 2
	const z = opta(2)
	for x of z ?? arr(5) {
		Console.write("\\{x} ")
	}
	for x of opta(1) ?? arr(5) {
		Console.write("\\{x} ")
	}
	Console.write("\\n")`,
	"5 5 5 1 1 \n",
);
