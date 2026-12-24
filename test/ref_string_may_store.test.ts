import { output_batch } from "./output_batch";

const batch = output_batch("ref_string_may_store");

// A string that starts as a literal, passed `ref` to functions that store a
// new one only sometimes, or through a function value. Run under --audit.
batch.test(
	"a heap string is freed only when it is replaced",
	`
func maybe = (ref string s, int n) {
	if n > 0 {
		s = "m\\{n}"
	}
}
func show = (int n) {
	var s = "a\\{n}"
	maybe(ref s, n)
	Console.write_line(s)
}
show(1)
show(-1)
`,
	"keeps",
	"m1\na-1\n",
	{ audit: true, js: true },
);

batch.test(
	"a stored string is freed and a kept literal isn't",
	`
func apply = (ref string s, func (string, out string) f) {
	s = f(s)
}
func maybe = (ref string s, int n) {
	if n > 0 {
		s = "m\\{n}"
	}
}
func maybe_lit = (ref string s, int n) {
	if n > 0 {
		s = "lit"
	}
}
func chain = (ref string s, int n) {
	maybe(ref s, n)
}
func rename = (ref string s) {
	s = "r"
}
func applyr = (ref string s, func (ref string) f) {
	f(ref s)
}
func grow = (ref string s) {
	s = s + "z"
}
func show = (int n) {
	var s = "a"
	apply(ref s, (x) => x + "!")
	Console.write_line(s)
	var t = "b"
	maybe(ref t, n)
	Console.write_line(t)
	maybe(ref t, n + 1)
	Console.write_line(t)
	var u = "c"
	maybe_lit(ref u, n)
	Console.write_line(u)
	var v = "d"
	chain(ref v, n)
	Console.write_line(v)
	var w = "e"
	applyr(ref w, rename)
	Console.write_line(w)
	applyr(ref w, rename)
	Console.write_line(w)
	var i = 0
	var l = "f"
	while i < 3 {
		applyr(ref l, grow)
		i += 1
	}
	Console.write_line(l)
	var k = "h"
	if n > 0 {
		applyr(ref k, rename)
	}
	k = k + "+"
	Console.write_line(k)
}
show(1)
show(-1)
`,
	"stores",
	"a!\nm1\nm2\nlit\nm1\nr\nr\nfzzz\nr+\na!\nb\nb\nc\nd\nr\nr\nfzzz\nh+\n",
	{ audit: true, js: true },
);
