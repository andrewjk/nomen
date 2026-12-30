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
