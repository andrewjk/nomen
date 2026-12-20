import { output_batch } from "./output_batch.ts";

// What only runs on some paths (`x ?? f(g())`, `x?.m(g())`, `a && b().m()`)
// keeps its arguments and receivers to itself.

const batch = output_batch("lazy_operands");

const options = { raw: true, js: true };

const helpers = `import System
struct Pt {
	pub var x = 0
	pub func add = (self, int a, out int) {
		return self.x * 10 + a
	}
	pub func name = (self, int a, out string) {
		return "n" + a.to_string()
	}
	pub func next = (self, int a, out Pt) {
		return [ .. Pt(), x = a ]
	}
}
func say = (int n, out int) {
	Console.write("\\{n} ")
	return n
}
func opt = (int n, out int?) {
	if n > 1 {
		return null
	}
	return n
}
func mk = (int n, out Pt?) {
	say(n)
	if n > 1 {
		return null
	}
	return [ .. Pt(), x = n ]
}
mv struct Kl {
	pub var v = 0
	pub func add = (self, int a, out int) {
		return self.v * 10 + a
	}
}
func opts = (int n, out string?) {
	if n > 1 {
		return null
	}
	return "o" + n.to_string()
}
func optk = (int n, out Kl?) {
	if n > 1 {
		return null
	}
	return [ .. Kl(), v = n ]
}
func kl = (int n, out Kl) {
	return [ .. Kl(), v = n ]
}
func pt = (int n, out Pt) {
	return [ .. Pt(), x = n ]
}
func word = (int n, out string) {
	return "w" + n.to_string()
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
func optf = (int n, out float?) {
	if n > 1 {
		return null
	}
	return 1.5
}
func flt = (float f, out float) {
	Console.write("f ")
	return f
}
func half = (float f, out float) {
	return f / 2.0
}
func show = (int n, out string) {
	return "[" + n.to_string() + "]"
}
func val = (int n, out int) {
	return n
}
func ret = (int n, out int?) {
	const p = mk(n)
	return p?.add(say(9))
}
mv struct Gr {
	pub mv string name = ""
	pub func get = (self, int n, out string) {
		return self.name + n.to_string() + "x"
	}
}
func gr = (int n, out Gr?) {
	if n > 1 {
		return null
	}
	return [ .. Gr(), name = "n" + "" ]
}
func kl2 = (int n, out Box<Kl>) {
	Console.write("k\\{n} ")
	var k = Kl()
	k.v = n
	return Box<Kl>(mv k)
}
func dbl = (int n, out int) {
	return n * 2
}
`;

function run(name: string, body: string, expected: string): void {
	const path = "lazy_operands_" + name.replaceAll(/\W+/g, "_");
	batch.test(
		name,
		`${helpers}pub func main = () {
${body}
}
`,
		path,
		expected,
		options,
	);
}

run(
	"a scalar fallback",
	`	const a = opt(1) ?? dbl(say(3))
	const b = opt(2) ?? dbl(say(4))
	Console.write("\\{a} \\{b}\\n")`,
	"4 1 8\n",
);

run(
	"a string fallback",
	`	const a = opts(1) ?? word(say(3))
	const b = opts(2) ?? word(say(4))
	Console.write("\\{a} \\{b}\\n")`,
	"4 o1 w4\n",
);

run(
	"a fallback on a variable",
	`	const s = opts(1)
	const z = opts(2)
	const a = s ?? word(say(3))
	const b = z ?? word(say(4))
	Console.write("\\{a} \\{b} \\{z ?? word(say(5))}\\n")`,
	"4 5 o1 w4 w5\n",
);

run(
	"a fallback on a chain",
	`	const z = mk(2)
	const b = z?.name(1) ?? word(say(4))
	Console.write("\\{b}\\n")`,
	"2 4 w4\n",
);

run(
	"a struct fallback",
	`	const a = mk(1) ?? pt(say(3))
	const b = mk(2) ?? pt(say(4))
	Console.write("\\{a.x} \\{b.x}\\n")`,
	"1 2 4 1 4\n",
);

run(
	"an owning struct fallback",
	`	const a = optk(1) ?? kl(say(3))
	const b = optk(2) ?? kl(say(4))
	Console.write("\\{a.v} \\{b.v}\\n")`,
	"4 1 4\n",
);

run(
	"a fallback on a chained field",
	`	const p = mk(1)?.x ?? dbl(say(3))
	Console.write("\\{p}\\n")`,
	"1 1\n",
);

run(
	"a chained call yielding a string",
	`	const a = mk(1)?.name(say(3))
	const b = mk(2)?.name(say(4))
	Console.write("\\{a ?? "-"} \\{b ?? "-"}\\n")`,
	"1 3 2 n3 -\n",
);

run(
	"chained calls",
	`	const a = mk(1)?.next(say(3))
	const b = mk(2)?.next(say(4))
	const c = mk(1)?.next(say(5))?.add(say(6))
	const d = mk(2)?.next(say(5))?.add(say(6))
	Console.write("\\{a?.x ?? 0} \\{b?.x ?? 0} \\{c ?? 0} \\{d ?? 0}\\n")`,
	"1 3 2 1 5 6 2 3 0 56 0\n",
);

run(
	"float fallbacks",
	`	const float? q = optf(2)
	const a = q ?? half(flt(3.0))
	const b = optf(1) ?? half(flt(4.0))
	Console.write("\\{a + (optf(2) ?? half(flt(8.0)))} \\{b}\\n")`,
	"f f 5.5 1.5\n",
);

run(
	"receivers after && and ||",
	`	var i = 0
	if i == 1 && kl2(i).add(2) > 0 {
		Console.write("bad ")
	}
	if i == 0 || kl2(7).add(2) > 0 {
		Console.write("ok ")
	}
	while i < 4 && i.to_string() != "1" && kl2(i).add(2) > 0 {
		Console.write("b ")
		i += 1
	}
	while pt(i).add(1) < 31 {
		i += 1
	}
	i = 0
	while kl2(i).add(1) != 21 {
		i += 1
	}
	Console.write("\\{i}\\n")`,
	"ok k0 b k0 k1 k2 2\n",
);

run(
	"chains inside other expressions",
	`	const z = mk(2)
	const s = "<" + (z?.name(say(4)) ?? word(say(5))) + ">"
	var o = mk(1)
	o = mk(1)
	const n = o?.name(say(4) + 1)
	Console.write("\\{s} \\{n ?? word(say(6))} \\{show(o?.add(say(7)) ?? dbl(say(8)))}\\n")
	if o?.add(say(1)) != null && (z?.add(say(2)) == null) {
		Console.write("\\{ret(1) ?? -1} \\{ret(2) ?? -1}\\n")
	}`,
	"2 5 1 1 4 7 <w5> n5 [17]\n1 1 9 2 19 -1\n",
);

run(
	"fallbacks inside arguments",
	`	const m = optk(2) ?? kl(val(opt(2) ?? dbl(say(4))))
	const g = gr(2)
	const e = g?.get(say(1)) ?? word(say(2))
	const h = gr(1)?.get(say(1)) ?? word(say(2))
	Console.write("\\{m.v} \\{e} \\{h}\\n")`,
	"4 2 1 8 w2 n1x\n",
);
