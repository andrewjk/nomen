import { output_batch } from "./output_batch";

const batch = output_batch("owning_arrays");

// Arrays whose elements own memory (`Array<List<int>>`): each element is freed once.
// The harness audits every allocation. (The structs have different names: FOLLOWUP.md,
// "Same-named local structs in two functions".)

batch.test(
	"a loop over an array of owning structs copies each element",
	`
mv struct Item {
	mv s = ""
	mv tags = List<string>()
}
func first = (Array<Item> items, out Item) {
	for i of items {
		return i
	}
	return Item()
}
var a = Item()
a.s = "a".copy()
a.tags.push("t")
const Array<Item> items = [mv a, Item()]
var kept = List<Item>()
for i of items {
	kept.push(mv i)
}
for i of items {
	Console.write_line("\\{i.s} \\{i.tags.length}")
}
for k of kept {
	Console.write_line("\\{k.s} \\{k.tags.length}")
}
const f = first(items)
Console.write_line("\\{kept.length} \\{f.s}")
var l = List<int>()
l.push(1)
const Array<List<int>> lists = [mv l]
for x of lists {
	Console.write_line("\\{x.length}")
}
for x of lists {
	for n of x {
		Console.write_line("\\{n}")
	}
}
`,
	"owning_array_loop",
	["a 1", " 0", "a 1", " 0", "2 a", "1", "1"].join("\n") + "\n",
);

batch.test(
	"an array's element passed to a call is only borrowed",
	`
func size<T> = (T x, out int) {
	return x.length
}
func total = (Array<List<int>> xs, out int) {
	var n = 0
	var i = 0
	while i < xs.length; i += 1 {
		n += size(xs.at(i))
	}
	return n
}
var a = List<int>()
a.push(1)
const Array<List<int>> m = [mv a]
Console.write_line("\\{total(m)}")
Console.write_line("\\{total(m)}")
`,
	"owning_array_element_arg",
	["1", "1"].join("\n") + "\n",
);

batch.test(
	"an array of owning structs is freed once when returned",
	`
mv struct Row {
	mv s = ""
	mv l = List<int>()
}
func early = (bool b, out int) {
	var i = Row()
	i.l.push(1)
	i.s = "abc".copy()
	var j = Row()
	j.l.push(1)
	var Row[2] two = [mv i, mv j]
	if b {
		return two.length
	}
	return 7
}
func rows = (out Array<Row>) {
	var i = Row()
	i.l.push(1)
	i.s = "abc".copy()
	const Array<Row> xs = [mv i, Row()]
	if xs.length > 5 {
		return []
	}
	return xs
}
Console.write_line("\\{early(true)} \\{early(false)}")
const r = rows()
for x of r {
	Console.write_line("\\{x.s} \\{x.l.length}")
}
`,
	"owning_array_return",
	["2 7", "abc 1", " 0"].join("\n") + "\n",
);

batch.test(
	"a field's default can be an array of structs",
	`
mv struct Part {
	mv s = "hi"
	mv l = List<int>()
}
mv struct D {
	pub var Array<List<int>> lists = []
	pub var Array<Part> items = [Part(), Part()]
}
const d = D()
Console.write_line("\\{d.lists.length} \\{d.items.length}")
for i of d.items {
	Console.write_line("\\{i.s} \\{i.l.length}")
}
`,
	"owning_array_field_default",
	["0 2", "hi 0", "hi 0"].join("\n") + "\n",
);
