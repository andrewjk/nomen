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

// A branch string inside an expression is freed.
run(
	"branch string (g1)",
	`	const c = opta(1) != null
	const g = (if !c -> "g" else -> word(5))
	Console.write("\\{g}\\n")`,
	"w5\n",
);
run(
	"branch string (g2)",
	`	const c = opta(1) != null
	const string d = (if c -> "d" else -> word(5))
	Console.write("\\{d}\\n")`,
	"d\n",
);
run(
	"branch string (g3)",
	`	const c = opta(1) != null
	const e = [ .. Nm(), s = (if c -> "e" else -> word(6)) ]
	Console.write("\\{e.s}\\n")`,
	"e\n",
);
run(
	"branch string (g4)",
	`	const c = opta(1) != null
	var k = "k"
	k = (if c -> word(7) else -> "kk")
	k = (if c -> "kkk" else -> word(8))
	Console.write("\\{k}\\n")`,
	"kkk\n",
);
run(
	"branch string (g5)",
	`	const c = opta(1) != null
	const s = if c -> "x" + (if !c -> "two" else -> word(1)) else -> "no"
	Console.write("\\{s}\\n")`,
	"xw1\n",
);
run(
	"branch string (g6)",
	`	const c = opta(1) != null
	const s = "<" + (if c -> (if !c -> "q" else -> word(2)) else -> "r") + ">"
	Console.write("\\{s}\\n")`,
	"<w2>\n",
);
run(
	"branch string (g7)",
	`	const c = opta(1) != null
	const s = word(1)
	const v = (if c -> s else -> word(8)) + "!"
	Console.write("\\{v}\\n")`,
	"w1!\n",
);
run(
	"branch string (g8)",
	`	const c = opta(1) != null
	const s = word(1)
	const w = (if c -> "a" else -> "b") + (if !c -> s else -> "c")
	Console.write("\\{w}\\n")`,
	"ac\n",
);
run("branch string (g9)", `	Console.write("\\{br(true)} \\{br(false)}\\n")`, "9 <lit> <w9>\n");
run(
	"branch string (ga)",
	`	const c = opta(1) != null
	if (if c -> word(1) else -> "q") == "w1" && "w1" == (if c -> word(1) else -> "q") {
		Console.write("eq\\n")
	}`,
	"eq\n",
);
run(
	"branch string (gb)",
	`	const c = opta(1) != null
	Console.write("\\{size((if c -> word(123) else -> "q"))}\\n")`,
	"4\n",
);
run(
	"branch string (gc)",
	`	const c = opta(1) != null
	Console.write("\\{(if c -> word(4) else -> "q")}\\n")`,
	"w4\n",
);
run(
	"branch string (gd)",
	`	const c = opta(1) != null
	Console.write("\\{(if c -> word(4) else -> "q").length}\\n")`,
	"2\n",
);
run(
	"branch string (ge)",
	`	for i of 0..3 {
		const z = "x" + (switch {
			case i == 1 -> "one"
			case i == 2 -> word(i)
			case _ -> "none"
		})
		Console.write("\\{z} ")
	}
	Console.write("\\n")`,
	"xnone xone xw2 \n",
);
run(
	"branch string (cat)",
	`	const c = opta(1) != null
	const s = "x" + (if c -> "two" else -> word(9))
	const u = "x" + (if !c -> "two" else -> word(say(9)))
	const v = (if c -> s else -> word(8)) + "!"
	const w = (if c -> "a" else -> "b") + (if !c -> s else -> "c")
	Console.write("\\{s} \\{u} \\{v} \\{w} \\{br(true)} \\{br(false)}\\n")`,
	"9 9 xtwo xw9 xtwo! ac <lit> <w9>\n",
);
run(
	"branch string (nest)",
	`	const c = opta(1) != null
	const s = if c -> "x" + (if !c -> "two" else -> word(say(1))) else -> "no"
	const u = "<" + (if c -> (if !c -> "q" else -> word(2)) else -> "r") + ">"
	const n = 1 + (if c -> size(word(say(22))) else -> 0)
	const m = if c -> 2 * (if c -> 3 else -> 4) else -> 9
	const p = (if c -> pt(3) else -> pt(4)).x
	const f = 1.5 + (if c -> 2.0 else -> 3.0)
	const g = (if !c -> "g" else -> word(5))
	const string d = (if c -> "d" else -> word(5))
	const e = [ .. Nm(), s = (if c -> "e" else -> word(6)) ]
	var k = "k"
	k = (if c -> word(7) else -> "kk")
	k = (if c -> "kkk" else -> word(8))
	Console.write("\\{s} \\{u} \\{n} \\{m} \\{p} \\{f} \\{g} \\{d} \\{e.s} \\{k}\\n")`,
	"1 22 xw1 <w2> 4 6 3 3.5 w5 d e kkk\n",
);
run(
	"branch string (num)",
	`	const c = opta(1) != null
	const n = 1 + (if c -> size(word(22)) else -> 0)
	const m = if c -> 2 * (if c -> 3 else -> 4) else -> 9
	const p = (if c -> pt(3) else -> pt(4)).x
	const f = 1.5 + (if c -> 2.0 else -> 3.0)
	const fs = 1.5 * (switch {
		case !c -> 2.0
		case _ -> 3.0
	})
	const a = (if c -> arr(2) else -> arr(3)).length
	const b = (if c -> 4 else -> 5)
	const float g = (if c -> 4.5 else -> 5.5)
	const e = nm("z").s.copy()
	Console.write("\\{n} \\{m} \\{p} \\{f} \\{fs} \\{a} \\{b} \\{g} \\{e}\\n")`,
	"4 6 3 3.5 4.5 3 4 4.5 z\n",
);
run(
	"branch string (ord)",
	`	const c = say(0) == 0
	const a = say(1) + size((if c -> word(say(2)) else -> "q"))
	const b = two(word(say(3)), (if c -> word(say(4)) else -> "q"))
	const d = word(say(5)) + (if c -> word(say(6)) else -> "q") + word(say(7))
	Console.write("\\{a} \\{b} \\{d}\\n")`,
	"0 1 2 3 4 5 6 7 3 w3w4 w5w6w7\n",
);
run(
	"branch string (r1)",
	`	const c = size("ab") == 2
	Console.write("\\{fr(true)} \\{fr(false)} \\{fb(c)} \\{fb(!c)} \\{fp(c)} \\{fp(!c)}\\n")`,
	"a w3 a w3 a! w3!\n",
);
run(
	"branch string (r2)",
	`	const c = size("ab") == 2
	const xs = [(if fr(true) == "a" -> "p" else -> word(1)), (if fr(false) == "a" -> "p" else -> word(1))]
	Console.write("\\{xs.at_or(0, "")} \\{xs.at_or(1, "")}\\n")`,
	"p w1\n",
);
run(
	"branch string (lazy)",
	`	const c = say(0) == 0
	if c && (if c -> word(say(1)) else -> "q") == "w1" {
		Console.write("y ")
	}
	if !c && (if c -> word(say(2)) else -> "q") == "w1" {
		Console.write("n ")
	}
	const m = ostr(1) ?? (if c -> word(say(3)) else -> "q")
	const n = ostr(2) ?? (if c -> word(say(4)) else -> "q")
	for i of 0..2 {
		const s = (if i == 0 -> "lit" else -> word(i)) + "."
		Console.write("\\{s} ")
	}
	Console.write("\\{m} \\{n}\\n")`,
	"0 1 y 4 lit. w1. w1 w4\n",
);

// A while condition builds its temporaries on every check.
run(
	"while condition (wh)",
	`	var i = 0
	while arr(say(i)).at_or(0, 0) != 2 {
		i += 1
	}
	Console.write("\\{i}\\n")`,
	"0 1 2 2\n",
);
run(
	"while condition (whs)",
	`	var i = 0
	while words(say(i)).at_or(0, "") != "w2" {
		i += 1
		if i == 7 {
			break
		}
	}
	while arr(say(i)).length == 3 {
		break
	}
	Console.write("\\{i} \\{fa(1)}\\n")`,
	"0 1 2 2 0 1 2 1\n",
);
run(
	"while condition (whn)",
	`	var i = 1
	while [i, 9].at_or(0, 0) < 4 && mkopt(i - i) != null {
		i += 1
	}
	while [1, 2, 5].at_or(1, 0) < 2 || i < 6 {
		i += 1
	}
	while size("<" + (if i > 7 -> word(100) else -> "a")) < 4; i += 1 {
		if i == 7 {
			continue
		}
	}
	Console.write("\\{i}\\n")`,
	"8\n",
);
run(
	"while condition (l1)",
	`	const c = size("ab") == 2
	var i = 0
	while (if i > 2 -> word(i) else -> "q") == "q" {
		i += 1
	}
	Console.write("\\{i}\\n")`,
	"3\n",
);
run(
	"while condition (cond)",
	`	const z = opta(2)
	const y = opta(1)
	var i = 0
	while i < 3 && (z ?? arr(say(i))).length == 3 {
		i += 1
	}
	if y == null && (z ?? arr(say(7))).length == 3 {
		Console.write("bad ")
	}
	while (z ?? arr(say(i))).at_or(0, 0) != 5 {
		i += 1
	}
	Console.write("\\{i}\\n")`,
	"0 1 2 3 4 5 5\n",
);

// A lowered `&&` used as a receiver.
run(
	"lowered && as a receiver (a5)",
	`	const c = size("ab") == 2
	const z = opta(2)
	Console.write("\\{z == null} \\{(opta(2) == null) && opta(1) != null}\\n")`,
	"true true\n",
);
run(
	"lowered && as a receiver (b1)",
	`	const c = size("ab") == 2
	Console.write("\\{c && opta(1) != null}\\n")`,
	"true\n",
);
run(
	"lowered && as a receiver (b3)",
	`	const c = size("ab") == 2
	Console.write("\\{(c == true) && mkp(say(1)) != null}\\n")`,
	"1 true\n",
);
run(
	"lowered && as a receiver (b4)",
	`	const c = size("ab") == 2
	Console.write("\\{c && yes(size(word(1)))}\\n")`,
	"true\n",
);
run(
	"lowered && as a receiver (c1)",
	`	const c = size("ab") == 2
	Console.write("\\{(if c -> 1 else -> 2)} \\{(if c -> 1.5 else -> 2.5)} \\{c && yes(size(word(1))) || yes(say(2))}\\n")`,
	"1 1.5 true\n",
);
run(
	"lowered && as a receiver (c2)",
	`	const c = size("ab") == 2
	const d = !(c && yes(size(word(1))))
	const e = (c && yes(size(word(1)))) == (c || yes(say(1)))
	Console.write("\\{d} \\{e} \\{!(c && yes(say(0)))}\\n")`,
	"0 false true true\n",
);
run(
	"lowered && as a receiver (d1)",
	`	const c = size("ab") == 2
	var r0 = say(3)
	var int[8] a5 = [1, 2, 3, 4, 5, 6, 7, 8]
	const v = (switch { case ((a5.at(r0 & 7) as int32) <= (5 as int32)) && ((switch { case r0 != 1 -> 1 case _ -> 2 }) >= 1) -> 7 case _ -> 8 })
	Console.write("\\{v}\\n")`,
	"3 7\n",
);
run(
	"lowered && as a receiver (d2)",
	`	const c = size("ab") == 2
	var r0 = say(3)
	var int[8] a5 = [1, 2, 3, 4, 5, 6, 7, 8]
	const v = (a5.at(r0 & 7) <= 5) && ((if r0 != 1 -> 1 else -> 2) >= 1)
	Console.write("\\{v}\\n")`,
	"3 true\n",
);
