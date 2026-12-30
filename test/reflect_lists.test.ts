import { output_batch } from "./output_batch";

const batch = output_batch("reflect_lists");

// What JSON's list support is built on, each on its own.

batch.test(
	"an array field of small elements passed as an argument",
	`
mv struct D {
	pub var Array<bool> flags = [true, false]
	pub var Array<int32> small = [1, 2, 3]
}
func count = (Array<bool> flags, out int) {
	return flags.length
}
func total = (Array<int32> xs, out int) {
	var n = 0
	for x of xs {
		n += x
	}
	return n
}
const d = D()
Console.write_line("\\{count(d.flags)} \\{total(d.small)}")
`,
	"array_field_arg",
	["2 6"].join("\n") + "\n",
);

batch.test(
	"a ref parameter after a type parameter",
	`
func bump<T> = (T x, type E, ref int n) {
	n += META.name(E).length
}
var n = 1
bump("a", int, ref n)
Console.write_line("\\{n > 0}")
`,
	"ref_after_type",
	["true"].join("\n") + "\n",
);

batch.test(
	"a generic call takes its type from an array element",
	`
func show<T> = (T x) {
	Console.write_line("\\{META.name(T)} \\{x}")
}
func each<E> = (Array<E> xs) {
	for i of 0..xs.length {
		show(xs.at(i))
	}
}
const Array<int> a = [1]
show(a.at(0))
each(a)
const Array<string> b = ["x"]
show(b.at(0))
each(b)
`,
	"infer_array_element",
	["int 1", "int 1", "string x", "string x"].join("\n") + "\n",
);

batch.test(
	"List.truncate drops the end and keeps the rest",
	`
var xs = List<string>()
xs.push("a")
xs.push("b")
xs.push("c")
if xs.length >= 1 {
	xs.truncate(1)
}
Console.write_line("\\{xs.length} \\{xs.at(0)}")
xs.push("d")
Console.write_line("\\{xs.length}")
var ns = List<int>()
ns.push(1)
ns.push(2)
ns.truncate(0)
Console.write_line("\\{ns.length}")
`,
	"list_truncate",
	["1 a", "2", "0"].join("\n") + "\n",
	{ js: true },
);

batch.test(
	"META.generic_name, field.is_array and field.array_depth",
	`
func kind<T> = (T x) {
	Console.write_line("[\\{META.generic_name(T)}]")
}
mv struct P {
	var int n
	pub var Array<int> xs
	pub var Array<Array<int>> grid
}
func arrays<T> = (T x) {
	#for field of META.info(T).fields {
		if field.is_array {
			Console.write_line("\\{field.name} \\{field.array_depth}")
		}
		if field.array_depth == 2 {
			Console.write_line("rows")
		}
		if field.array_depth == 0 {
			Console.write_line("none")
		}
	}
}
kind(List<int>())
kind(1)
arrays(P(1, [2], [[3]]))
`,
	"generic_name",
	["[List]", "[]", "none", "xs 1", "grid 2", "rows"].join("\n") + "\n",
);
