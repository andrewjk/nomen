import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// `List<Box<T>>.copy()` clones every wrapper (and the pointee's owned
// fields), so the copy and the source share nothing — on aarch64, C (audit
// leak-checked) and JS. A struct with a `List<Box<T>>` field gets a
// synthesized `copy()` that does the same.

test("List<Box<T>>.copy() clones the boxes", async () => {
	await build_and_check_output(
		`
import System

mv struct P {
	mv string name
	var int n
}

pub func main = (Init init) {
	var l = List<Box<P>>()
	l.push(Box<P>(P("a" + "1", 1)))
	l.push(Box<P>(P("b" + "2", 2)))
	var c = l.copy()
	for i of 0..l.length {
		var b = l.at_or_panic(i)
		b.n += 10
		b.name = "z" + "z"
	}
	for b of c {
		Console.write("\\{b.name}:\\{b.n} ")
	}
	for b of l {
		Console.write("\\{b.name}:\\{b.n} ")
	}
	Console.write("\\{c.length}\\n")
}
`,
		"list_box_elements_copy",
		"a1:1 b2:2 zz:11 zz:12 2\n",
		true,
		{ js: true, audit: true },
	);
});

test("List<Box<int>>.copy() with set on the source", async () => {
	await build_and_check_output(
		`
import System

pub func main = (Init init) {
	var l = List<Box<int>>()
	l.push(Box<int>(1))
	l.push(Box<int>(2))
	l.set_or_panic(0, Box<int>(5))
	const c = l.copy()
	l.set_or_panic(1, Box<int>(7))
	Console.write("\\{l.at_or_panic(0)} \\{l.at_or_panic(1)} \\{c.at_or_panic(0)} \\{c.at_or_panic(1)}\\n")
}
`,
		"list_box_elements_int",
		"5 7 5 2\n",
		true,
		{ js: true, audit: true },
	);
});

test("a struct with a List<Box<T>> field gets copy()", async () => {
	await build_and_check_output(
		`
import System

mv struct P {
	mv string name
	var int n
}

mv struct S {
	mv List<Box<P>> xs
}

pub func main = (Init init) {
	var l = List<Box<P>>()
	l.push(Box<P>(P("a" + "1", 1)))
	l.push(Box<P>(P("b" + "2", 2)))
	var s = S(mv l)
	const t = s.copy()
	s.xs.set_or_panic(0, Box<P>(P("q", 0)))
	var b = s.xs.at_or_panic(1)
	b.n = 9
	for x of t.xs {
		Console.write("\\{x.name}:\\{x.n} ")
	}
	for x of s.xs {
		Console.write("\\{x.name}:\\{x.n} ")
	}
	Console.write("\\n")
}
`,
		"list_box_elements_struct",
		"a1:1 b2:2 q:0 b2:9 \n",
		true,
		{ js: true, audit: true },
	);
});
