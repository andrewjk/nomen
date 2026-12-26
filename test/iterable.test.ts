import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch.ts";
import { parse_program } from "./parse_with_imports.ts";

// `for x of it` over an `Iterable<T>` asks it for one item at a time. The items
// of `split` and `lines` are views of the string.

describe("looping over an Iterable", () => {
	const batch = output_batch("iterable");

	batch.test(
		"split and lines give each piece as a view",
		`
const doc = "id,name\\r\\n1,ann\\n\\n2,bob\\n".to_string()
for line of doc.lines() {
	for field of line.split(",") {
		Console.write("[\\{field.to_string()}]")
	}
	Console.write("|")
}
for part of "a::b::::c".split("::") {
	Console.write("(\\{part.to_string()})")
}
Console.write_line("")
for text of ["", "a", ",", "a,b,,c,"] {
	Console.write("\\{text.split(",").to_list().length} ")
}
Console.write_line("\\{"abc".split("").to_list().at_or_panic(0)} \\{"".lines().to_list().length}")
`,
		"iterable_split",
		"[id][name]|[1][ann]|[]|[2][bob]|(a)(b)()(c)\n1 1 2 5 abc 0\n",
	);

	// The pieces point into the string being split, so one made in place has to
	// live as long as they do.
	batch.test(
		"a string made in place outlives its pieces",
		`
func read = (mv out string) => "one two".to_string()
func parts = (bool many, out int) {
	if many && read().split(" ").to_list().length == 2 {
		return read().split("n").to_list().length
	}
	return 0
}
for word of read().split(" ") {
	Console.write("\\{word.to_string()} ")
}
for i of 0..2 {
	for word of (read() + i.to_string()).split(" ") {
		if word.length == 4 {
			break
		}
		Console.write("\\{i}\\{word.to_string()} ")
	}
}
var words = read().trim().split(" ")
Console.write("\\{words.next().to_string()} \\{read().lines().next().to_string()} ")
Console.write_line("\\{parts(true)} \\{parts(false)}")
`,
		"iterable_temporary",
		"one two 0one 1one one one two 2 0\n",
	);

	batch.test(
		"continue, break and an update work, and a variable can be looped over twice",
		`
const parts = "a,bb,c,dd,e".split(",")
var n = 0
for p of parts; n += 1 {
	if p.length == 2 {
		continue
	}
	Console.write("\\{n}\\{p.to_string()} ")
}
for p of parts {
	if p == "c" {
		break
	}
	Console.write("\\{p.to_string()} ")
}
Console.write_line("")
`,
		"iterable_control",
		"0a 2c 4e a bb \n",
	);

	batch.test(
		"a type of your own, by value or owning memory",
		`
struct Countdown: Iterable<int> {
	var int left
	func has_next = (self, out bool) => self.left > 0
	func next = (ref self {}, out int) {
		self.left -= 1
		return self.left + 1
	}
}
mv struct Labels: Iterable<string> {
	mv string text
	var left = 2
	func has_next = (self, out bool) => self.left > 0
	func next = (ref self {}, out string) {
		self.left -= 1
		return self.text + self.left.to_string()
	}
}
for n of Countdown(3) {
	Console.write("\\{n} ")
}
var labels = Labels("a".copy())
for l of labels {
	Console.write("\\{l} ")
}
for l of Labels("b".copy()) {
	Console.write("\\{l} ")
}
Console.write_line("\\{labels.left}")
`,
		"iterable_own_type",
		"3 2 1 a1 a0 b1 b0 0\n",
	);

	batch.test(
		"views are parsed and looked up without a copy",
		`
var ages = Map<string, int>()
var names = Set<string>()
var list = List<string>()
var sorted = SortedMap<string, int>()
for line of "ann=36\\nbob=x\\nann=4".lines() {
	var fields = line.split("=")
	view name = fields.next()
	view text = fields.next()
	const age = ages.get_or(name, 0) + int.parse(text)
	ages.set(name.to_string(), age)
	names.add(name.to_string())
	list.push(name.to_string())
	sorted.set(name.to_string(), age)
	Console.write("\\{ages.has(name)} \\{names.has(name)} \\{list.index_of(name)} \\{sorted.get_or(name, -1)} ")
	Console.write_line("\\{int.parse_or_null(text) == null} \\{float.parse(text)}")
}
var key = "ann,".split(",")
ages.remove(key.next())
Console.write_line("\\{ages.length} \\{float.parse("inf,1".split(",").next())}")
`,
		"iterable_lookups",
		"true true 0 36 false 36.0\ntrue true 1 0 true 0.0\ntrue true 0 40 false 4.0\n1 inf\n",
	);

	batch.test(
		"a map copies a view key only when it is new",
		`
var counts = Map<string, int>()
var weights = Map<string, float>()
const text = "b,a,b,c,b,a".to_string()
for word of text.split(",") {
	counts.add(word, 1)
	weights.add(word, 0.5)
}
if text.length > 3 {
	counts.add(text.slice(0, 1), 10)
}
counts.add("zz", 4)
counts.add("b".copy(), 1)
for i of 0..40 {
	const key = "k" + (i % 20).to_string()
	view part = key.slice(0, key.length)
	counts.add(part, i)
}
Console.write("\\{counts.length} \\{counts.get("b")} \\{counts.get("a")} \\{weights.get("b")} ")
Console.write_line("\\{counts.get("k0")} \\{counts.get("k19")}")
`,
		"iterable_lent_key",
		"24 14 2 1.5 20 58\n",
	);

	batch.test(
		"a guard between two variables proves a slice",
		`
const text = "one, two".to_string()
var start = 0
for i of 0..text.length {
	if text.at(i) < 'a' {
		if start >= 0 && start < i {
			Console.write("\\{text.slice(start, i).to_string()} ")
		}
		start = i + 1
	}
}
Console.write_line("\\{start}")
`,
		"iterable_guard",
		"one 5\n",
	);
});

function errors(body: string): string[] {
	const source = `
import System
pub func main = (Init init) {
	var doc = "a,b".to_string() + init.args.length.to_string()
	${body}
}
`;
	return parse_program(source).errors.map((e) => e.message);
}

describe("what an Iterable loop rejects", () => {
	test("the body can't change what the items point into", () => {
		expect(errors(`for f of doc.split(",") {\ndoc = "q" + doc\n}`)).toEqual([
			expect.stringMatching(/^This loop changes 'doc' while its items are read from there/),
		]);
		expect(errors(`for f of doc.split(",") {\ndoc = "q" + doc\nbreak\n}`)).toEqual([]);
	});

	test("an item can't outlive what it points into", () => {
		expect(
			errors(`
	var view string last = ""
	{
		const own = doc + "x"
		for f of own.split(",") {
			last = f
		}
	}
	Console.write(last.to_string())`),
		).toEqual([expect.stringMatching(/borrow escapes its scope/)]);
	});

	test("`for ref` isn't available", () => {
		expect(errors(`for ref f of doc.split(",") {\n}`)).toEqual([
			expect.stringMatching(/^'ref' iteration isn't available for TextSplit/),
		]);
	});

	test("a view still can't be stored as a string", () => {
		const body = `var m = Map<string, int>()\nvar l = List<string>()\n`;
		const message = [expect.stringMatching(/^cannot pass a 'view string'/)];
		expect(errors(`${body}for f of doc.split(",") {\nm.set(f, 1)\n}`)).toEqual(message);
		expect(errors(`${body}for f of doc.split(",") {\nl.push(f)\n}`)).toEqual(message);
	});

	test("a guard's fact ends when either variable changes", () => {
		for (const change of ["a = i + 1", "a += 1"]) {
			const found = errors(
				`var a = 0\nfor i of 0..doc.length {\nif a >= 0 && a < i {\n${change}\nview w = doc.slice(a, i)\n}\n}`,
			);
			expect(found.some((m) => m.startsWith("Parameter constraint cannot be verified"))).toBe(true);
		}
	});
});
