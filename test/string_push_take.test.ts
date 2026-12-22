import { output_batch } from "./output_batch";

// Pushing a string that a local owns hands its bytes to the list's new slot
// (string_take_index) where the push used to copy them and free the original.
// Every program runs under the leak and double-free audit.
const batch = output_batch("string_push_take");

batch.test(
	"calls, operators and interpolations are handed over",
	`
func joined = (List<string> xs, out string) {
	var text = ""
	for x of xs {
		text = text + x + "|"
	}
	return text
}

const base = "Hello"
var xs = List<string>()
for i of 0..6 {
	xs.push(base.to_lowercase())
	xs.push(base + "!")
	xs.push("\\{base} \\{i}")
	xs.push(base.substring(i, i + 1))
	xs.push(xs.at_or_panic(0).to_uppercase())
}
Console.write(joined(xs) + "\\{xs.length} \\{base}")
`,
	"push_call_results",
	"hello|Hello!|Hello 0|H|HELLO|hello|Hello!|Hello 1|e|HELLO|hello|Hello!|Hello 2|l|HELLO|hello|Hello!|Hello 3|l|HELLO|hello|Hello!|Hello 4|o|HELLO|hello|Hello!|Hello 5||HELLO|30 Hello",
	{ audit: true },
);

batch.test(
	"a moved name, on every path or only some",
	`
func collect = (int n, out List<string>) {
	var kept = List<string>()
	for i of 0..n {
		var line = "line \\{i}"
		line = line + "."
		if i % 2 == 0 {
			kept.push(mv line)
		}
	}
	var last = "last".to_uppercase()
	if n > 3 {
		kept.push(mv last)
	} else {
		Console.write(last + " ")
	}
	return kept
}

func reuse = (out List<string>) {
	var kept = List<string>()
	var word = "a".to_uppercase()
	for i of 0..3 {
		kept.push(mv word)
		word = "w\\{i}"
	}
	kept.push(mv word)
	return kept
}

const a = collect(5)
const b = collect(2)
const c = reuse()
Console.write("\\{a.length} \\{a.at_or_panic(2)} \\{a.at_or_panic(3)} \\{b.length} ")
Console.write("\\{c.at_or_panic(0)} \\{c.at_or_panic(1)} \\{c.at_or_panic(3)}")
`,
	"push_moved_names",
	"LAST 4 line 4. LAST 1 A w0 w2",
	{ audit: true },
);

batch.test(
	"borrowed strings, literals and parameters keep their bytes",
	`
func keep = (ref List<string> xs, string s) {
	xs.push(s.copy())
	xs.push("literal")
}

func keep_owned = (ref List<string> xs, mv string s) {
	xs.push(mv s)
}

func name = (bool b, out string) {
	if b {
		return "yes"
	}
	return "no".to_uppercase()
}

var xs = List<string>()
var s = "shared".to_uppercase()
keep(ref xs, s)
xs.push(xs.at_or_panic(0))
keep_owned(ref xs, s.copy())
xs.push(name(true))
xs.push(name(false))
var other = xs.at_or_panic(1).copy()
if other.length > 0 {
	other.set(0, 'L')
}
xs.push(mv other)
if s.length > 0 {
	s.set(0, 's')
}
var text = ""
for x of xs {
	text = text + x + " "
}
Console.write("\\{text}\\{s}")
`,
	"push_borrows",
	"SHARED literal SHARED SHARED yes NO Literal sHARED",
	{ audit: true },
);

batch.test(
	"lists in fields, and an argument that changes the list",
	`
mv struct Log {
	mv lines = List<string>()

	func add = (ref self { lines }, string text) {
		self.lines.push(text.trim())
		self.lines.push("<" + text + ">")
	}

	func add_owned = (ref self { lines }, mv string text) {
		self.lines.push(mv text)
	}
}

func grow = (ref List<string> xs, out string) {
	for i of 0..20 {
		xs.push("g\\{i}")
	}
	return "grown \\{xs.length}"
}

var log = Log()
for i of 0..4 {
	log.add(" t\\{i} ")
	log.add_owned("o\\{i}")
}
var xs = List<string>()
xs.push("first".to_uppercase())
xs.push(grow(ref xs))
xs.push(xs.pop().to_uppercase())
Console.write("\\{log.lines.length} \\{log.lines.at_or_panic(9)} \\{log.lines.at_or_panic(10)} \\{log.lines.at_or_panic(11)} ")
Console.write("\\{xs.length} \\{xs.at_or_panic(0)} \\{xs.at_or_panic(20)} \\{xs.at_or_panic(21)}")
`,
	"push_field_lists",
	"12 t3 < t3 > o3 22 FIRST g19 GROWN 21",
	{ audit: true },
);

batch.test(
	"a StableList takes strings too",
	`
var xs = StableList<string>()
for i of 0..600 {
	xs.push("item \\{i}".to_uppercase())
}
Console.write("\\{xs.length} \\{xs.at_or_panic(0)} \\{xs.at_or_panic(599)}")
`,
	"push_stable_list",
	"600 ITEM 0 ITEM 599",
	{ audit: true },
);
