import { output_batch } from "./output_batch";

// A `ref` binding's slot holds a pointer to its element. The in-place forms
// of push and set build a value straight into the container's slot, and took
// the address of that pointer for the container's own.
const batch = output_batch("push_through_ref");

const TYPES = `
mv struct Leaf {
	mv name = ""
}

mv struct Row {
	mv tags = List<string>()
	mv kids = List<Leaf>()
	mv more = StableList<string>()
	mv seen = Map<string, string>()
}

func make_name = (int n, out string) {
	return "n\\{n}"
}

func make_leaf = (int n, out Leaf) {
	var l = Leaf()
	l.name = "leaf\\{n}"
	return l
}
`;

batch.test(
	"a list field of a ref binding",
	`${TYPES}
var rows = StableList<Row>()
rows.push(mv Row())
for i of 0..3 {
	if rows.length > 0 {
		ref r = rows.at(0)
		r.tags.push(make_name(i))
	}
	if rows.length > 0 {
		ref r = rows.at(0)
		r.tags.push("u".copy())
	}
	if rows.length > 0 {
		var s = make_name(i + 10)
		ref r = rows.at(0)
		r.tags.push(mv s)
	}
	if rows.length > 0 {
		ref r = rows.at(0)
		r.kids.push(make_leaf(i))
	}
	if rows.length > 0 {
		ref r = rows.at(0)
		var l = make_leaf(i + 10)
		r.kids.push(mv l)
	}
	if rows.length > 0 {
		ref r = rows.at(0)
		r.more.push(make_name(i))
	}
	if rows.length > 0 {
		ref r = rows.at(0)
		r.seen.set(make_name(i), make_name(i + 20))
	}
}
if rows.length > 0 {
	ref r = rows.at(0)
	Console.write("\\{r.tags.length} \\{r.tags.at_or_panic(0)} \\{r.tags.at_or_panic(7)} \\{r.tags.at_or_panic(8)} ")
	Console.write("\\{r.kids.length} \\{r.kids.at_or_panic(4).name} \\{r.kids.at_or_panic(5).name} ")
	Console.write("\\{r.more.length} \\{r.more.at_or_panic(2)} \\{r.seen.length} \\{r.seen.get_or("n2", "none")}")
}
`,
	"push_ref_field",
	"9 n0 u n12 6 leaf2 leaf12 3 n2 3 n22",
	{ audit: true },
);

batch.test(
	"a ref binding that is the list",
	`${TYPES}
var lists = StableList<List<string>>()
lists.push(mv List<string>())
if lists.length > 0 {
	ref xs = lists.at(0)
	xs.push(make_name(1))
}
if lists.length > 0 {
	ref xs = lists.at(0)
	xs.push("u".copy())
}
if lists.length > 0 {
	ref xs = lists.at(0)
	xs.push("a" + make_name(2))
}
if lists.length > 0 {
	var s = make_name(3)
	ref xs = lists.at(0)
	xs.push(mv s)
}
if lists.length > 0 {
	ref xs = lists.at(0)
	Console.write("\\{xs.length} \\{xs.at_or_panic(0)} \\{xs.at_or_panic(1)} \\{xs.at_or_panic(2)} \\{xs.at_or_panic(3)}")
}
`,
	"push_ref_list",
	"4 n1 u an2 n3",
	{ audit: true },
);
