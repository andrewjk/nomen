import { output_batch } from "./output_batch.ts";

// `at = if …` where `at` is a `ref` parameter or an element's borrow: the C
// backend put the `if` where a value goes, and aarch64 stored nothing.

const batch = output_batch("branch_through_ref");

function run(name: string, helpers: string, body: string, expected: string): void {
	batch.test(
		name,
		`import System\n${helpers}\npub func main = () {\n${body}\n}\n`,
		"branch_through_ref_" + name.replaceAll(/\W+/g, "_"),
		expected,
		{ raw: true, js: true },
	);
}

run(
	"numbers and bools",
	`func whole = (ref int at, bool yes, int end) {
	at = if yes -> end + 1 else -> (if end == 3 -> at + 30 else -> 40)
}
func small = (ref int8 at, int kind, int8 other) {
	at = match kind {
		case 1 -> other
		case _ -> at
	}
}
func part = (ref float at, bool yes) {
	at = if yes -> at + 5.5 else -> 6.5
}
func flag = (ref bool at, int k) {
	at = if k > 1 -> k == 3 else -> false
}`,
	`	var a = 1
	whole(ref a, true, 5)
	whole(ref a, false, 3)
	var int8 b = 0
	const int8 other = 3
	small(ref b, 1, other)
	small(ref b, 2, 9)
	var c = 1.0
	part(ref c, true)
	var d = false
	flag(ref d, 3)
	Console.write("\\{a} \\{b} \\{c} \\{d}\\n")`,
	"36 3 6.5 true\n",
);

run(
	"a string",
	`func name = (ref string at, bool yes) {
	at = if yes -> "a \\{at}" else -> "b"
}`,
	`	var s = "x \\{1}"
	for i of 0..3 {
		name(ref s, i != 1)
		Console.write("\\{s}\\n")
	}`,
	"a x 1\nb\na b\n",
);

run(
	"an enum and structs",
	`enum Color {
	case red
	case green
}
struct Pair {
	pub var int a
	pub var int b
}
mv struct Holder {
	pub mv items = List<int>()
	pub mv name = "n"
}
func make = (int k, out Holder) {
	var made = Holder()
	made.items.push(k)
	made.name = "made \\{k}"
	return made
}
func paint = (ref Color at, bool yes) {
	at = if yes -> Color.green else -> Color.red
}
func pair = (ref Pair at, bool yes) {
	at = if yes -> Pair(1, at.b) else -> Pair(2, 3)
}
func hold = (ref Holder at, bool yes) {
	at = if yes -> make(7) else -> make(8)
}`,
	`	var c = Color.red
	paint(ref c, true)
	var p = Pair(5, 9)
	pair(ref p, true)
	var h = make(1)
	hold(ref h, true)
	hold(ref h, false)
	Console.write("\\{c == Color.green} \\{p.a} \\{p.b} \\{h.items.at_or(0, 0)} \\{h.name}\\n")`,
	"true 1 9 8 made 8\n",
);

run(
	"the items of a list",
	"",
	`	var n = [5, 6]
	for ref x of n {
		x = if x == 5 -> 50 else -> 60
	}
	var s = ["a", "b"]
	for ref x of s {
		x = if x == "a" -> "\\{x}\\{x}" else -> "z"
	}
	const first = s.at_or(0, "")
	const last = s.at_or(1, "")
	Console.write("\\{n.at_or(0, 0)} \\{n.at_or(1, 0)} \\{first} \\{last}\\n")`,
	"50 60 aa z\n",
);
