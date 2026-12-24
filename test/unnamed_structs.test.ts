import { output_batch } from "./output_batch";

const batch = output_batch("unnamed_structs");

// A struct made only to be looked at is freed. Run under --audit.
batch.test(
	"a field of a ??",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}

func f = (int n) {
	Console.write_line("\\{(ow(n) ?? Ow("d\\{n}")).s}")
}

f(1)
f(0)
`,
	"unnamed_structs_s1",
	"o1\nd0\n",
	{ audit: true, js: true },
);

batch.test(
	"a call compared with null",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}

func f = (int n) {
	if ow(n) != null {
		Console.write_line("y")
	}
	Console.write_line("\\{ow(n) == null}")
}

f(1)
f(0)
`,
	"unnamed_structs_s3",
	"y\nfalse\ntrue\n",
	{ audit: true, js: true },
);

batch.test(
	"null tests that may not run, or run again",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}

func f = (int n) {
	const b = n > 5 || ow(n) == null
	var i = 0
	while ow(i) == null {
		i += 1
	}
	Console.write_line("\\{b} \\{i}")
}

f(1)
f(0)
`,
	"unnamed_structs_s4",
	"false 1\ntrue 1\n",
	{ audit: true, js: true },
);

batch.test(
	"methods, chains and arms",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
struct Pt {
	var int x
}
mv struct Plain {
	mv string s
}
func pl = (int n, out Plain?) {
	if n > 0 {
		return Plain("p\\{n}")
	}
	return null
}
mv struct Hold {
	mv Ow? o
	func get = (self, int n, out Ow?) => ow(n)
}
func f = (int n) {
	Console.write_line("\\{(pl(n) ?? Plain("d\\{n}")).s}")
	Console.write_line("\\{pl(n) == null}")
	const h = Hold(ow(n))
	Console.write_line("\\{h.o == null}")
	Console.write_line("\\{h.get(n) == null} \\{(h.get(n) ?? Ow("q")).s.length}")
	const a = ow(n)
	const b = Ow("b")
	Console.write_line("\\{(a ?? b).s}")
	Console.write_line("\\{(ow(0) ?? ow(n) ?? Ow("c\\{n}")).s}")
	const len = if ow(n) == null -> (ow(n) ?? Ow("abc")).s.length else -> 0
	Console.write_line("\\{len}")
	var l = List<Ow?>()
	l.push(ow(n))
	Console.write_line("\\{l.at(0) == null} \\{(l.at(0) ?? Ow("e")).s}")
}

f(1)
f(0)
`,
	"unnamed_structs_s6",
	"p1\nfalse\nfalse\nfalse 2\no1\no1\n0\nfalse o1\nd0\ntrue\ntrue\ntrue 1\nb\nc0\n3\ntrue e\n",
	{ audit: true, js: true },
);

batch.test(
	"elements of a list of nullables",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func show = (Ow a, out int) => a.s.length
func f = (int n) {
	var l = List<Ow?>()
	l.push(ow(n))
	Console.write_line("\\{l.at(0) == null} \\{(l.at(0) ?? Ow("e")).s}")
	const d = Ow("dd")
	Console.write_line("\\{(l.at(0) ?? d).s} \\{show(l.at(0) ?? d)} \\{show(l.at(0) ?? Ow("w"))}")
	var k = Ow("k")
	k = l.at(0) ?? Ow("kk")
	const p = l.at(0) ?? Ow("e")
	Console.write_line("\\{k.s} \\{p.s}")
}

f(1)
f(0)
`,
	"unnamed_structs_k1",
	"false o1\no1 2 2\no1 o1\ntrue e\ndd 2 1\nkk e\n",
	{ audit: true, js: true },
);
