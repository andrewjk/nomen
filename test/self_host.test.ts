import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { output_batch } from "./output_batch.ts";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("self_host");

// Miscompiles found by building the Nomen port of the compiler (compiler/).
// The programs have file-scope globals, so they each need a program of their own.

// The receiver is a field of a borrowed record, and the argument is a call:
// the receiver was saved to a temporary by value, so the push was lost.
batch.test(
	"a method on a field of a borrow, given a call, changes the owner",
	`import System

mv struct Holder {
	pub mv items = List<int>()
	pub mv name = ""
	pub var node = 0
}

mv struct Arena {
	mv holders = List<Box<Holder>>()

	pub func add = (ref self, out int) {
		self.holders.push(Box<Holder>(Holder()))
		return self.holders.length - 1
	}

	pub func holder = (self, int id, ref out Box<Holder>) {
		return self.holders.at_or_panic(id)
	}
}

var arena = Arena()

func make = (int start, string name, out int) => start + name.length

func pick = (bool dot, out int) {
	const id = arena.add()
	var name = ""
	var node = 0
	if dot {
		name = "abc".copy()
		node = make(7, name)
	} else {
		const other = "def".copy()
		name = "ghi".copy()
		node = make(9, name) + other.length
	}
	arena.holder(id).name = mv name
	arena.holder(id).node = node
	return id
}

pub func main = () {
	var values = List<int>()
	values.push(4)
	const id = pick(true)
	arena.holder(id).items.push(values.at_or_panic(0))
	Console.write_line("\\{arena.holder(id).items.length} \\{arena.holder(id).node} \\{pick(false)}")
}`,
	"borrowed_field_receiver",
	"1 10 1\n",
	{ raw: true, alone: true },
);

// An `int` assigned from a call that took a string: aarch64 recorded the int
// as a heap string and freed it at the end of the scope.
batch.test(
	"an int from a call that takes a string is not freed",
	`import System

mv struct Holder {
	pub mv name = ""
	pub var node = 0
}

var total = 0

func word = (int n, mv out string) => "w\\{n}"

func keep = (int start, mv string text, out int) {
	total += start + text.length
	return total
}

func note = (int start, string a, string b, out int) {
	const first = keep(start, a.copy())
	const second = keep(start, b.copy())
	return keep(first + second, "")
}

func pick = (bool dot, ref Holder holder) {
	var name = ""
	var node = 0
	if dot {
		name = word(1)
		node = keep(7, ".\\{name}")
	} else {
		const other = word(22)
		name = word(3)
		node = note(9, other, name)
	}
	holder.name = mv name
	holder.node = node
}

pub func main = () {
	var holder = Holder()
	pick(true, ref holder)
	pick(false, ref holder)
	Console.write_line("\\{holder.name} \\{holder.node}")
}`,
	"int_from_string_call",
	"w3 88\n",
	{ raw: true, alone: true },
);

// `continue` and `break` freed the strings of an element that the list owns.
batch.test(
	"leaving a loop from a test on a list element doesn't free the element",
	`import System

mv struct Binding {
	mv name = ""
	var moved = false
}

func add = (ref List<Binding> bindings, string name) {
	var binding = Binding()
	binding.name = name.copy()
	bindings.push(mv binding)
}

pub func main = () {
	var bindings = List<Binding>()
	add(ref bindings, "a")
	add(ref bindings, "_")
	add(ref bindings, "b")
	for i of 0..bindings.length {
		if bindings.at_or_panic(i).name == "_" {
			continue
		}
		Console.write_line(bindings.at_or_panic(i).name)
	}
	for i of 0..bindings.length {
		if bindings.at_or_panic(i).name == "_" {
			break
		}
		Console.write_line(bindings.at_or_panic(i).name)
	}
}`,
	"loop_exit_borrowed_element",
	"a\nb\na\n",
	{ raw: true },
);

// The free that only an audit build declares was called in every build.
test("a string global is freed without the audit runtime", () => {
	const source = `import System

var kept = ""

func keep = (string name) {
	kept = name.copy()
}

pub func main = () {
	keep("a")
	keep("b")
	Console.write_line(kept)
}
`;
	const parsed = parse_raw(source, { arch: "c" });
	expect(parsed.errors).toEqual([]);
	const built = build(parsed.root, { arch: "c" });
	expect(built.code).toContain("_nm_owns_kept");
	expect(built.code).not.toContain("nomen_free_wrap");
});

// The copy of an or-pattern's arm shared the statements of a nested block, so
// the second copy read temporaries that only the first one declared.
batch.test(
	"a nested block in an arm with several patterns",
	`import System

func full = (string a, int n, out string) => "\\{a}\\{n}"
func longer = (string s, int n, out bool) => s.length > n

func go = (string k, int m, out int) {
	match k {
		case "a", "b" {
			{
				if m > 1 && longer(full(k, m), m - 1) {
					return 3
				}
			}
			return 5
		}
		case _ {
			return 0
		}
	}
}

pub func main = () {
	Console.write_line("\\{go("a", 2)} \\{go("b", 2)} \\{go("b", 1)} \\{go("c", 1)}")
}
`,
	"or_pattern_nested_block",
	"3 3 5 0\n",
	{ raw: true },
);

// Freeing the first call's argument overwrote the register the outer '&&'
// tested (aarch64), so the condition went on to its last operand.
batch.test(
	"a chain of && whose operands free their arguments",
	`import System

func full = (string a, int n, out string) => "\\{a}\\{n}"
func longer = (string s, int n, out bool) => s.length > n

func go = (string what, int n, out int) {
	if n > 1 && longer(full(what, n), n) && full(what, n + 1) != "b3" {
		return 7
	}
	return 1
}

pub func main = () {
	Console.write_line("\\{go("a", 2)} \\{go("abc", 2)}")
}
`,
	"and_chain_frees",
	"1 7\n",
	{ raw: true },
);

// C declared a `func ()` parameter as `void`, a nested condition inherited the
// owned-string join around it, and an `if` couldn't be assigned to a string global.
batch.test(
	"plain function parameters, nested conditions and string globals build",
	`import System
var place = "start"
func label = (int n, out int) => n * 2
func pick = (int a, string name, out string) {
	const w = (if a == 5 && label(name.copy().length) == 2 -> "\\{name}!" else -> (if a != 0 && label(name.copy().length) != 0 -> name.copy() else -> "none".copy()))
	return w.copy()
}
func each = (int n, func () body) {
	for i of 0..n {
		body()
	}
}
func twice = (func () body) {
	each(1, func () {
		Console.write_line("in")
	})
	body()
}
func set_place = (bool test, string name) {
	place = (if test -> "\\{name}/test" else -> name.copy())
	place = (if test -> "literal" else -> place.copy())
}
func say = () {
	Console.write_line("said")
}
pub func main = () {
	Console.write_line(pick(5, "a"))
	Console.write_line(pick(1, "ab"))
	Console.write_line(pick(0, "ab"))
	each(2, func () {
		Console.write_line("hi")
	})
	twice(say)
	Console.write_line(place)
	set_place(false, "x")
	Console.write_line(place)
	set_place(true, "x")
	Console.write_line(place)
	Console.write_line(if label(1) == 2 && label(2) == 4 -> "both" else -> "no")
}`,
	"func_params_and_string_joins",
	"a!\nab\nnone\nhi\nhi\nin\nsaid\nstart\nx\nliteral\nboth\n",
	{ raw: true, alone: true },
);

// A global set from a constant became a local of `main`, and a constant set
// from another wasn't a compile-time value.
batch.test(
	"globals and constants set from other constants",
	`import System
const NONE = 0 - 5
var counter = NONE
var other = NONE + 1
const FOUR = 4
const third = FOUR
const name = "n"
const same = "m"
const half = 0.5
const more = half * 3.0 - (half + 1.0)
const wide = third * FOUR
const yes = true
const also = yes
const sum = FOUR + 1
const also_sum = sum
func up = () {
	counter += 1
	other += 1
}
pub func main = () {
	up()
	Console.write_line("\\{counter} \\{other} \\{third} \\{same} \\{more} \\{wide} \\{also} \\{also_sum}")
}`,
	"globals_from_constants",
	"-4 -3 4 m 0.0 16 true 5\n",
	{ raw: true, alone: true },
);

// The old value was freed before the call that makes the new one read it, or
// (a struct field) never freed at all.
batch.test(
	"a call may read the value its result replaces",
	`import System

mv struct Holder {
	pub mv name = "a".copy()
}

mv struct Thing {
	pub mv name = "b".copy()
}

mv struct Outer {
	pub mv holder = Holder()
	pub mv thing = Thing()
	pub mv boxed = Box<Holder>(Holder())
	pub mv Holder? maybe = null
	pub mv name = "c".copy()
}

func remake = (string name, out Holder) {
	var h = Holder()
	h.name = name + "?"
	return h
}

func thing = (string name, out Thing) {
	var h = Thing()
	h.name = name + "?"
	return h
}

func text = (string name, out string) => name + "?"

pub func main = () {
	var h = Holder()
	h = remake(h.name)
	h = remake(h.name)
	Console.write_line("local \\{h.name}")
	var o = Outer()
	o.thing = thing(o.thing.name)
	o.thing = thing(o.thing.name)
	Console.write_line("class \\{o.thing.name}")
	o.boxed = Box<Holder>(remake(o.boxed.name))
	o.boxed = Box<Holder>(remake(o.boxed.name))
	Console.write_line("box \\{o.boxed.name}")
	o.maybe = remake("m")
	o.maybe = remake(if o.maybe != null -> o.maybe.name else -> "none")
	const m = if o.maybe != null -> o.maybe.name.copy() else -> "none".copy()
	Console.write_line("maybe \\{m}")
	o.name = text(o.name)
	o.name = text(o.name)
	Console.write_line("string \\{o.name}")
	var list = List<Holder>()
	list.push(remake("l"))
	list.set_or_panic(0, remake(list.at_or_panic(0).name))
	Console.write_line("list \\{list.at_or_panic(0).name}")
	var t = thing("t")
	t = thing(t.name)
	t = thing(t.name)
	Console.write_line("local class \\{t.name}")
}`,
	"call_reads_replaced_value",
	"local a??\nclass b??\nbox a??\nmaybe m??\nstring c??\nlist l??\nlocal class t???\n",
	{ raw: true, alone: true },
);

// The argument's temporary was freed as if it owned the field's string.
batch.test(
	"a string an if lends to a call isn't freed",
	`import System

mv struct Holder {
	pub mv name = "a".copy()
	pub var on = true
}

mv struct Outer {
	pub mv Holder? maybe = null
	pub mv holder = Holder()
}

func size = (string name, out int) => name.length

pub func main = (Init init) {
	var o = Outer()
	o.holder.name = "h\\{init.args.length > 90}"
	Console.write_line("one \\{size(if o.holder.on -> o.holder.name else -> "none")}")
	var h = Holder()
	h.name = "local\\{init.args.length > 90}"
	Console.write_line("two \\{size(if h.on -> h.name else -> "none")}")
	o.maybe = Holder()
	Console.write_line("three \\{size(if o.maybe != null -> o.maybe.name else -> "none")}")
	const n = size(if o.maybe != null -> o.maybe.name else -> "none")
	Console.write_line("four \\{n}")
}`,
	"branch_lends_string",
	"one 6\ntwo 10\nthree 1\nfour 1\n",
	{ raw: true, alone: true },
);

// A named case became a C `case`, which takes only a constant.
batch.test(
	"a match on a number compares it with constants and variables",
	`import System

const LOW = 5
const HIGH = LOW + 2

func name = (int n, out string) => match n {
	case LOW -> "low"
	case HIGH -> "high"
	case _ -> "other"
}

func show = (int n) {
	match n {
		case LOW {
			Console.write_line("low")
		}
		case HIGH {
			Console.write_line("high")
		}
		case _ {
		}
	}
}

func vary = (int n, int m, out int) => match n {
	case m -> 1
	case _ -> 2
}

pub func main = () {
	Console.write_line("\\{name(5)} \\{name(7)} \\{name(1)}")
	show(7)
	Console.write_line("\\{vary(1, 1)} \\{vary(1, 2)}")
}`,
	"match_named_cases",
	"low high other\nhigh\n1 2\n",
	{ raw: true, alone: true },
);

// `+=` grows the string's own block in C, so it must own one first, and what is
// added may lie inside it.
batch.test(
	"a string appended to keeps what it lent and what it was",
	`import System

mv struct Holder {
	pub mv code = ""

	pub func add = (ref self { code }, string more) {
		self.code += more
		self.code += "\\{more}!"
	}
}

mv struct Plain {
	pub mv name = ""
}

mv struct Page {
	pub mv text = "page"
}

var all = "all"

func grow = (ref string to) {
	to += "-more"
	to += to
}

pub func main = () {
	var a = ""
	var h = Holder()
	var p = Plain()
	var c = Page()
	for i of 0..3 {
		a += "x\\{i}"
		h.code += "y\\{i}"
		h.add("z")
		p.name += "q\\{i}"
		p.name += "r"
		c.text += "s"
		all += "t\\{i}"
		all += "u"
		all += h.code
	}
	a += a
	if a.length > 3 {
		a += a.slice(1, 3)
	}
	a = a + "." + a
	a += ""
	h.code += h.code
	grow(ref a)
	grow(ref h.code)
	grow(ref all)
	Console.write_line("\\{a} \\{h.code} \\{p.name} \\{c.text} \\{all}")
}`,
	"string_append_in_place",
	"x0x1x2x0x1x20x.x0x1x2x0x1x20x-morex0x1x2x0x1x20x.x0x1x2x0x1x20x-more y0zz!y1zz!y2zz!y0zz!y1zz!y2zz!-morey0zz!y1zz!y2zz!y0zz!y1zz!y2zz!-more q0rq1rq2r pagesss allt0uy0zz!t1uy0zz!y1zz!t2uy0zz!y1zz!y2zz!-moreallt0uy0zz!t1uy0zz!y1zz!t2uy0zz!y1zz!y2zz!-more\n",
	{ raw: true, alone: true },
);

// Only main freed what a global held, so a list it was given in another function
// stayed allocated once the global was given a new one.
batch.test(
	"a global list given a new value in a function frees the old one",
	`import System

mv struct Pair {
	pub mv string name
	pub mv items = List<int>()
}

var shared = List<int>()
var seen = Set<int>()
var pairs = List<Box<Pair>>()
var pair = Pair("first".copy())

struct Filler {
	pub var int size

	pub func fill = (self) {
		shared = List<int>()
		shared.push(self.size)
	}
}

func make = (int n, out List<int>) {
	var list = List<int>()
	list.push(n)
	return list
}

func reset = (int n) {
	shared = List<int>()
	shared.push(n)
	seen = Set<int>()
	seen.add(n)
	pairs = List<Box<Pair>>()
	pairs.push(Box<Pair>(Pair("boxed".copy())))
	pair = Pair("pair \\{n}")
	pair.items.push(n)
	shared = make(shared.length)
	shared = shared.copy()
	var mine = make(n)
	mine.push(n)
	shared = mv mine
}

func take = (mv List<int> list, out int) => list.length

func give = (out int) => take(mv shared)

pub func main = () {
	const filler = Filler(4)
	var total = 0
	for i of 0..5 {
		reset(i)
		if i % 2 == 0 {
			total += give()
		}
		reset(i)
		filler.fill()
	}
	Console.write_line("\\{total} \\{shared.length} \\{seen.length} \\{pairs.length} \\{pair.name}")
}`,
	"global_struct_reassigned",
	"6 1 1 1 pair 4\n",
	{ raw: true, alone: true },
);

// Whether another file's global has been checked yet depends on the order the files are joined in.
batch.test(
	"a parameter shadows a global declared above it",
	`import System

pub var found = 5

func collect = (int n, ref List<int> found) {
	found.push(n)
}

func twice = (int found, out int) => found * 2

func bump = (ref int found) {
	found += 1
}

pub func main = () {
	var list = List<int>()
	collect(3, ref list)
	bump(ref found)
	Console.write_line("\\{list.length} \\{twice(4)} \\{twice(found)} \\{found}")
}
`,
	"parameter_shadows_global",
	"1 8 12 6\n",
	{ raw: true, alone: true },
);

batch.test(
	"a copied global is known above its declaration",
	`import System

pub func main = () {
	Console.write_line("\\{words} \\{more.length}")
	words = "c".copy()
	Console.write_line(words)
}

pub var words = "a".copy()
pub var more = (words + "b").copy()
`,
	"copied_global_above",
	"a 2\nc\n",
	{ raw: true, alone: true },
);

batch.test(
	"match arms can call functions that return nothing",
	`import System

func early = (int n) {
	if n == 0 {
		return
	}
	Console.write_line("early")
}

func pick = (int n) {
	match n {
		case 1 -> early(n)
		case 2 -> later(n)
		case _ {
		}
	}
	switch {
		case n > 1 -> early(n)
		case _ -> later(n)
	}
}

pub func main = () {
	pick(1)
	pick(2)
}

func later = (int n) {
	Console.write_line("later")
}
`,
	"arms_return_nothing",
	"early\nlater\nlater\nearly\n",
	{ raw: true },
);

batch.test(
	"a global of a generic type is known above its declaration",
	`import System

struct Point {
	var x = 1
}

mv struct Pool<T> {
	mv items = List<T>()
	var count = 0
}

pub func main = () {
	points.items.push(Point())
	points.count += 1
	numbers.push(4)
	names.set("a", 2)
	Console.write_line("\\{points.items.length} \\{points.count} \\{numbers.length} \\{names.length}")
}

pub var points = Pool<Point>()
pub var numbers = List<int>()
pub var names = Map<string, int>()
`,
	"generic_global_above",
	"1 1 1 1\n",
	{ raw: true, alone: true },
);
