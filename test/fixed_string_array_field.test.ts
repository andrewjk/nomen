import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";

// A fixed `string[N]` field of an mv struct owns every element, like a
// dynamic `Array<string>` field: construction copies literals in, `set` frees
// the element it displaces, destroy frees them all, and `copy()` gives the
// copy its own elements. The audit runtime flags a leak or a bad free.
const prelude = `import System

mv struct Names {
	var string[2] names = ["ada", "grace"]
}

mv struct Owned {
	var string[2] names = ["ada".copy(), "grace"]
}

mv struct Pair {
	var string[2] names
}

mv struct Outer {
	mv inner = Owned()
}
`;

const cases: Record<string, [string, string]> = {
	literal_and_copied_default: [
		`pub func main = () {
	const n = Owned()
	Console.write_line(n.names.at(0) + n.names.at(1))
}`,
		"adagrace\n",
	],
	set_frees_the_displaced_element: [
		`pub func main = () {
	var n = Names()
	n.names.set(0, "z".copy())
	n.names.set(0, "y".copy())
	n.names.set(1, "lit")
	Console.write_line(n.names.at(0) + n.names.at(1))
}`,
		"ylit\n",
	],
	constructor_argument: [
		`pub func main = () {
	var string[2] row = ["p".copy(), "q"]
	const n = Pair(mv row)
	const m = Pair(["r", "s".copy()])
	Console.write_line(n.names.at(0) + n.names.at(1) + m.names.at(0) + m.names.at(1))
}`,
		"pqrs\n",
	],
	whole_field_assignment: [
		`pub func main = () {
	var n = Names()
	n.names = ["x", "y".copy()]
	Console.write_line(n.names.at(0) + n.names.at(1))
}`,
		"xy\n",
	],
	whole_local_assignment: [
		`pub func main = () {
	var string[2] a = ["a", "b"]
	a = ["c", "d".copy()]
	var string[2] b = ["e", "f"]
	b = a
	for s of b {
		Console.write(s)
	}
	Console.write_line("")
}`,
		"cd\n",
	],
	nested_struct: [
		`pub func main = () {
	var o = Outer()
	o.inner.names.set(1, "x".copy())
	Console.write_line(o.inner.names.at(0) + o.inner.names.at(1))
}`,
		"adax\n",
	],
	list_elements: [
		`pub func main = () {
	var xs = List<Owned>()
	xs.push(Owned())
	xs.push(Owned())
	var ps = List<Pair>()
	ps.push(Pair(["x", "y"]))
	const qs = ps.copy()
	Console.write_line(xs.at(1).names.at(0))
	for p of qs {
		Console.write_line(p.names.at(1))
	}
}`,
		"ada\ny\n",
	],
	custom_init_return_and_reassign: [
		`mv struct Custom {
	var string[2] names = ["c", "d"]
	mv string first

	func #init = (ref self, string f) {
		self.first = f.copy()
		self.names.set(0, f)
	}
}

func make = (out Owned) {
	var o = Owned()
	o.names.set(1, "".copy())
	return o
}

pub func main = () {
	const c = Custom("e")
	var n = Owned()
	n = Owned()
	const m = make()
	Console.write_line(c.names.at(0) + c.names.at(1) + n.names.at(1) + m.names.at(0) + "[" + m.names.at(1) + "]")
}`,
		"edgraceada[]\n",
	],
	copy_owns_its_elements: [
		`pub func main = () {
	const n = Owned()
	var m = n.copy()
	m.names.set(1, "x".copy())
	const p = Pair(["a", "b"])
	const q = p.copy()
	Console.write_line(n.names.at(0) + n.names.at(1) + m.names.at(0) + m.names.at(1) + q.names.at(1))
}`,
		"adagraceadaxb\n",
	],
};

for (const [name, [body, out]] of Object.entries(cases)) {
	for (const arch of ["c", "aarch64"] as const) {
		test(`${name.replaceAll("_", " ")} (${arch})`, async () => {
			await build_and_check_output(
				`${prelude}\n${body}\n`,
				`fixed_string_array_field_${name}_${arch}`,
				out,
				true,
				{ arches: [arch] },
			);
		});
	}
}
