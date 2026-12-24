import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

// Trait-typed struct fields (STRUCT_PLAN_3 B5): a `mv Trait` field holds a
// boxed handle — one pointer to a heap instance whose first word is the
// conformer's vtable, the same shape as a trait local or parameter. Calls
// dispatch through the field, a store boxes a value conformer and reclaims
// the displaced instance through `<Trait>_destroy`, and the owning struct's
// destroy frees whatever the field holds.

const batch = output_batch("trait_fields");

const SPEAKERS = `
trait Speaker { func speak = (self, out string) }
mv struct Dog : Speaker {
	mv string name
	func speak = (self, out string) { return "dog " + self.name }
	func #destroy = (ref self) { Console.write("[free \\{self.name}]") }
}
struct Cat : Speaker {
	var int lives
	func speak = (self, out string) { return "cat \\{self.lives}" }
}
mv struct Holder {
	mv Speaker pet
}
`;

describe("trait-typed fields", () => {
	batch.test(
		"construct and dispatch through the field; destroy frees it",
		SPEAKERS +
			`
if true {
	var h = Holder(mv Dog("Rex"))
	Console.write(h.pet.speak())
}
Console.write("|")
`,
		"trait_field_dispatch",
		"dog Rex[free Rex]|",
	);

	batch.test(
		"a value conformer is boxed into the field",
		SPEAKERS +
			`
if true {
	var h = Holder(Cat(7))
	Console.write(h.pet.speak())
}
Console.write("|")
`,
		"trait_field_value_conformer",
		"cat 7|",
	);

	batch.test(
		"reassigning the field reclaims the displaced instance",
		SPEAKERS +
			`
if true {
	var h = Holder(mv Dog("Rex"))
	h.pet = Cat(9)
	Console.write(h.pet.speak())
	h.pet = Dog("Max")
	Console.write(";" + h.pet.speak())
}
Console.write("|")
`,
		"trait_field_reassign",
		"[free Rex]cat 9;dog Max[free Max]|",
	);

	batch.test(
		"a trait local moves into the field",
		SPEAKERS +
			`
if true {
	var Speaker s = Dog("Rex")
	var h = Holder(Cat(1))
	h.pet = mv s
	Console.write(h.pet.speak())
}
Console.write("|")
`,
		"trait_field_move_local",
		"dog Rex[free Rex]|",
	);

	batch.test(
		"the field passes to a borrowed trait parameter",
		SPEAKERS +
			`
func greet = (Speaker s, out string) { return "hi " + s.speak() }
if true {
	var h = Holder(Cat(2))
	Console.write(greet(h.pet))
}
Console.write("|")
`,
		"trait_field_borrow_arg",
		"hi cat 2|",
	);

	batch.test(
		"a trait-typed local borrows the field's handle",
		SPEAKERS +
			`
if true {
	var h = Holder(mv Dog("Rex"))
	var Speaker p = h.pet
	Console.write(p.speak())
}
Console.write("|")
`,
		"trait_field_borrow_local",
		"dog Rex[free Rex]|",
	);

	batch.test(
		"swap moves the handle out and boxes the replacement in",
		SPEAKERS +
			`
if true {
	var h = Holder(mv Dog("Rex"))
	var Speaker old = mv h.pet swap Cat(4)
	Console.write(old.speak() + ";" + h.pet.speak())
}
Console.write("|")
`,
		"trait_field_swap",
		"dog Rex;cat 4[free Rex]|",
	);

	batch.test(
		"a function dispatches through a borrowed owner's trait field",
		SPEAKERS +
			`
func name_of = (Holder h, out string) { return h.pet.speak() }
if true {
	var h = Holder(mv Dog("Rex"))
	Console.write(name_of(h))
}
Console.write("|")
`,
		"trait_field_param_owner",
		"dog Rex[free Rex]|",
	);

	batch.test(
		"a method dispatches through self's trait field (injection shape)",
		`
trait Logger { func log = (self, string msg, out string) }
struct Plain : Logger {
	func log = (self, string msg, out string) { return msg }
}
struct Loud : Logger {
	func log = (self, string msg, out string) { return msg + "!" }
}
mv struct Service {
	mv Logger logger
	func run = (self, out string) { return self.logger.log("ran") }
}
if true {
	var a = Service(Plain())
	var b = Service(Loud())
	Console.write(a.run() + " " + b.run())
}
`,
		"trait_field_injection",
		"ran ran!",
		{ js: true },
	);

	batch.test(
		"a nullable trait field starts null and takes a conformer",
		SPEAKERS +
			`
mv struct Slot {
	mv Speaker? pet
}
if true {
	var s = Slot(null)
	if s.pet == null { Console.write("empty;") }
	s.pet = Cat(1)
	if s.pet != null { Console.write("full;") }
	s.pet = null
	if s.pet == null { Console.write("empty again;") }
}
Console.write("|")
`,
		"trait_field_nullable",
		"empty;full;empty again;|",
	);

	batch.test(
		"a struct with a trait field is destroyed as a List element",
		SPEAKERS +
			`
if true {
	var holders = List<Holder>()
	holders.push(Holder(mv Dog("Rex")))
	holders.push(Holder(Cat(3)))
	Console.write("\\{holders.length};")
}
Console.write("|")
`,
		"trait_field_in_list",
		"2;[free Rex]|",
	);

	batch.test(
		"a List<Trait> field (no copy is synthesized for it)",
		SPEAKERS +
			`
mv struct Zoo {
	mv List<Speaker> pets
}
if true {
	var z = Zoo(List<Speaker>())
	z.pets.push(mv Dog("Rex"))
	z.pets.push(Cat(3))
	for i of 0 .. z.pets.length {
		var Speaker p = z.pets.at(i)
		Console.write(p.speak() + ";")
	}
}
Console.write("|")
`,
		"trait_field_list_field",
		"dog Rex;cat 3;[free Rex]|",
	);

	batch.test(
		"JS: construct, dispatch and reassign a trait field",
		`
trait Shape { func area = (self, out int) }
struct Square : Shape {
	var int side
	func area = (self, out int) { return self.side * self.side }
}
struct Rect : Shape {
	var int w
	var int h
	func area = (self, out int) { return self.w * self.h }
}
mv struct Frame {
	mv Shape shape
}
if true {
	var f = Frame(Square(3))
	Console.write("\\{f.shape.area()};")
	f.shape = Rect(2, 5)
	Console.write("\\{f.shape.area()}")
}
`,
		"trait_field_js",
		"9;10",
		{ js: true },
	);

	batch.test(
		"a conformer redeclares a trait-declared trait field",
		SPEAKERS +
			`
trait Pet { mv Speaker friend }
mv struct Owner : Pet {
	mv Speaker friend
}
if true {
	var o = Owner(mv Dog("Rex"))
	Console.write(o.friend.speak() + ";")
	var Pet p = Owner(Cat(2))
	Console.write(p.friend.speak())
}
Console.write("|")
`,
		"trait_field_in_trait",
		"dog Rex;cat 2[free Rex]|",
	);

	batch.test(
		"a conformer inherits a defaulted trait field",
		SPEAKERS +
			`
trait Pet { mv Speaker friend = Cat(1) }
mv struct Owner : Pet {
	var int id
}
if true {
	var o = Owner(5)
	Console.write(o.friend.speak() + ";")
	o.friend = Dog("Max")
	Console.write(o.friend.speak())
}
Console.write("|")
`,
		"trait_field_inherited_default",
		"cat 1;dog Max[free Max]|",
	);

	batch.test(
		"stores through a trait-typed owner reclaim the displaced handle",
		SPEAKERS +
			`
trait Pet { mv Speaker friend }
mv struct Owner : Pet {
	mv Speaker friend
}
if true {
	var Pet p = Owner(mv Dog("Rex"))
	p.friend = Cat(4)
	Console.write(p.friend.speak() + ";")
	p.friend = Dog("Max")
	Console.write(p.friend.speak())
}
Console.write("|")
`,
		"trait_field_store_through_trait",
		"[free Rex]cat 4;dog Max[free Max]|",
	);

	batch.test(
		"stores and reads through trait-typed parameters",
		SPEAKERS +
			`
trait Pet { mv Speaker friend }
mv struct Owner : Pet {
	mv Speaker friend
}
func rehome = (ref Pet p) {
	p.friend = Cat(5)
}
func describe = (Pet p, out string) {
	return p.friend.speak()
}
if true {
	var o = Owner(mv Dog("Rex"))
	rehome(ref o)
	Console.write(describe(o) + ";")
}
Console.write("|")
`,
		"trait_field_trait_params",
		"[free Rex]cat 5;|",
	);

	batch.test(
		"null-chaining through a nullable trait field",
		SPEAKERS +
			`
mv struct Slot {
	mv Speaker? pet
}
if true {
	var s = Slot(null)
	Console.write((s.pet?.speak() ?? "none") + ";")
	s.pet = Cat(3)
	Console.write(s.pet?.speak() ?? "none")
}
Console.write("|")
`,
		"trait_field_null_chain",
		"none;cat 3|",
	);

	// A trait handle is not Sendable on its own, but an owner moved into a
	// spawned call (or borrowed inside an `async` block) takes its field with it.
	const JOB = `import System
trait Speaker { func speak = (self, out string) }
mv struct Dog : Speaker {
	mv string name
	func speak = (self, out string) { return "dog " + self.name }
	func #destroy = (ref self) { Console.write("[free \\{self.name}]") }
}
mv struct Job {
	mv Speaker pet
}
`;

	batch.test(
		"an owner with a trait field moves into a spawned task",
		JOB +
			`
func take = (mv Job j) {
	Console.write(j.pet.speak() + ";")
}
pub func main = () {
	var j = Job(mv Dog("Rex"))
	async {
		var t = Thread(take(mv j)).start()
		t.wait()
	}
	Console.write("|")
}
`,
		"trait_field_spawn_move",
		"dog Rex;[free Rex]|",
		{ raw: true },
	);

	batch.test(
		"an owner with a trait field is borrowed by a spawned task",
		JOB +
			`
func peek = (Job j) {
	Console.write(j.pet.speak() + ";")
}
pub func main = () {
	var k = Job(mv Dog("Max"))
	async {
		var u = Thread(peek(k)).start()
		u.wait()
	}
	Console.write("|")
}
`,
		"trait_field_spawn_borrow",
		"dog Max;|[free Max]",
		{ raw: true },
	);
});

// A trait-declared field sits at a different offset in each conformer. A
// read or write through a trait-typed value finds it through the conformer
// (aarch64: an offset word in the vtable; C: the get/set accessors), not at
// the trait's own layout offset, which only matched a conformer that
// declared the field first.
describe("trait-declared fields through trait-typed values", () => {
	batch.test(
		"int field after other fields, through borrowed and ref params",
		`
trait Counted { var int count }
struct Big : Counted {
	var int id
	var int extra
	var int count
}
struct Small : Counted {
	var int count
}
func bump_count = (ref Counted c) {
	c.count = c.count + 10
	c.count += 1
}
func read_count = (Counted c, out int) {
	return c.count
}
var b = Big(1, 2, 3)
var s = Small(4)
bump_count(ref b)
bump_count(ref s)
Console.write("\\{read_count(b)};\\{read_count(s)};\\{b.id}\\{b.extra}")
`,
		"trait_decl_field_int_params",
		"14;15;12",
	);

	batch.test(
		"int field through a trait-typed local",
		`
trait Tallied { var int tally }
struct Sheet : Tallied {
	var int id
	var int tally
}
if true {
	var Tallied t = Sheet(1, 5)
	t.tally = t.tally * 2
	Console.write("\\{t.tally}")
}
`,
		"trait_decl_field_int_local",
		"10",
	);

	batch.test(
		"string field after another field",
		`
trait Named { mv string name }
mv struct Person : Named {
	var int age
	mv string name
}
func rename_named = (ref Named n) {
	n.name = "Bo"
}
func show_named = (Named n, out string) {
	return n.name + ":" + n.name.length.to_string()
}
if true {
	var p = Person(3, "Al")
	Console.write(show_named(p) + ";")
	rename_named(ref p)
	Console.write(show_named(p) + ";\\{p.age}")
}
`,
		"trait_decl_field_string",
		"Al:2;Bo:2;3",
	);

	batch.test(
		"a write into a struct-valued trait field",
		`
struct Spot {
	var int x
	var int y
}
trait Located { var Spot pos }
struct Pin : Located {
	var int id
	var Spot pos
}
func shift_pos = (ref Located l) {
	l.pos.x = l.pos.x + 100
}
func pos_sum = (Located l, out int) {
	return l.pos.x + l.pos.y
}
var p = Pin(7, Spot(1, 2))
shift_pos(ref p)
Console.write("\\{pos_sum(p)};\\{p.id}")
`,
		"trait_decl_field_struct",
		"103;7",
	);

	batch.test(
		"a trait-typed field after other fields",
		SPEAKERS +
			`
trait Pet { mv Speaker friend }
mv struct Owner : Pet {
	var int id
	mv string tag
	mv Speaker friend
}
mv struct Other : Pet {
	mv Speaker friend
}
func give_cat = (ref Pet p) {
	p.friend = Cat(5)
}
func friend_says = (Pet p, out string) {
	return p.friend.speak()
}
if true {
	var o = Owner(3, "t", mv Dog("Rex"))
	var q = Other(Cat(8))
	give_cat(ref o)
	Console.write(friend_says(o) + ";" + friend_says(q) + ";\\{o.id}" + o.tag)
	var Pet tp = Owner(4, "u", Cat(9))
	Console.write(";" + tp.friend.speak())
	tp.friend = Dog("Max")
	Console.write(";" + tp.friend.speak())
}
Console.write("|")
`,
		"trait_decl_field_trait_typed",
		"[free Rex]cat 5;cat 8;3t;cat 9;dog Max[free Max]|",
	);

	batch.test(
		"a field of a trait-typed field",
		`
trait Ticked { var int ticks }
struct Clock : Ticked {
	var int id
	var int ticks
}
mv struct Tower {
	mv Ticked inner
}
if true {
	var w = Tower(Clock(1, 6))
	w.inner.ticks = w.inner.ticks + 1
	Console.write("\\{w.inner.ticks}")
}
`,
		"trait_decl_field_through_field",
		"7",
	);

	batch.test(
		"a nullable int field: null checks, stores and clears",
		`
trait Scored { var int? score }
struct Game : Scored {
	var int id
	var int? score
}
struct Quiz : Scored {
	var int? score
}
func show_score = (Scored s, out string) {
	if s.score == null {
		return "none"
	}
	return (s.score ?? -1).to_string()
}
func set_score = (ref Scored s, int v) {
	s.score = v
}
func clear_score = (ref Scored s) {
	s.score = null
}
var g = Game(9, null)
var q = Quiz(5)
Console.write(show_score(g) + ";" + show_score(q) + ";")
set_score(ref g, 42)
clear_score(ref q)
Console.write(show_score(g) + ";" + show_score(q) + ";\\{g.id}")
`,
		"trait_decl_field_nullable_int",
		"none;5;42;none;9",
	);

	batch.test(
		"a nullable string field",
		`
trait Tagged { mv string? tag }
mv struct Item : Tagged {
	var int id
	mv string? tag
}
func tag_of = (Tagged t, out string) {
	return t.tag ?? "-"
}
func retag = (ref Tagged t) {
	t.tag = "new"
}
if true {
	var i = Item(1, null)
	Console.write(tag_of(i) + ";")
	retag(ref i)
	Console.write(tag_of(i) + ";\\{i.id}")
}
`,
		"trait_decl_field_nullable_string",
		"-;new;1",
	);

	batch.test(
		"a nullable struct field, null-chained",
		`
struct Mark {
	var int x
	var int y
}
trait Aimed { var Mark? target }
struct Turret : Aimed {
	var int id
	var Mark? target
}
func aim_x = (Aimed a, out int) {
	return a.target?.x ?? -1
}
func aim_at = (ref Aimed a) {
	a.target = Mark(3, 4)
}
var t = Turret(2, null)
Console.write("\\{aim_x(t)};")
aim_at(ref t)
Console.write("\\{aim_x(t)};\\{t.id}")
`,
		"trait_decl_field_nullable_struct",
		"-1;3;2",
	);

	batch.test(
		"a trait-declared array field through a trait value: lengths, elements, stores",
		`
trait Bag {
	var int[] nums
	var int n
	mv string label
	mv string[] words
}
mv struct A : Bag {
	var int[] nums
	var int n
	mv string label
	mv string[] words
}
mv struct B : Bag {
	var int pad
	mv string extra
	mv string label
	mv string[] words
	var int n
	var int[] nums
}
mv struct Hold {
	var int k
	mv Bag bag
}

func g = (ref Bag b) {
	b.nums = [6, 6]
	b.words = ["n\\{b.n}"]
	Console.write_line("\\{b.nums.length} \\{b.words.length}")
}
func f = (Bag b) {
	Console.write_line("\\{b.nums.length} \\{b.n} \\{b.label} \\{b.words.length}")
	var t = 0
	for i of 0..b.nums.length {
		t += b.nums.at(i)
	}
	Console.write_line("\\{t}")
}
f(A([1, 2, 3], 4, "a", ["x", "y"]))
f(B(9, "ex", "b", ["p", "q", "r"], 5, [10, 20, 30, 40]))
const h = Hold(1, B(9, "ex", "b", ["p", "q", "r"], 5, [10, 20, 30, 40]))
Console.write_line("\\{h.bag.nums.length} \\{h.bag.words.length} \\{h.bag.label.length}")
var Bag l = B(9, "ex", "b", ["p", "q", "r"], 5, [10, 20, 30, 40])
g(ref l)
Console.write_line("\\{l.nums.length} \\{l.words.length} \\{l.label.length}")
`,
		"trait_field_arrays",
		"3 4 a 2\n6\n4 5 b 3\n100\n4 3 1\n2 1\n2 1 1\n",
		{ audit: true, js: true },
	);

	batch.test(
		"a trait-declared fixed-size array field through a trait value",
		`
trait Bag {
	var int[] nums
	var int n
	mv string label
	mv string[] words
	var int[3] fix = [7, 8, 9]
}
mv struct A : Bag {
	var int[] nums
	var int n
	mv string label
	mv string[] words
	var int[3] fix = [7, 8, 9]
}
mv struct B : Bag {
	var int[3] fix = [1, 2, 3]
	var int pad
	mv string extra
	mv string label
	mv string[] words
	var int n
	var int[] nums
}
mv struct Hold {
	var int k
	mv Bag bag
}

func f = (Bag b) {
	Console.write_line("\\{b.nums.length} \\{b.n} \\{b.label} \\{b.words.length}")
	var t = 0
	for i of 0..b.nums.length {
		t += b.nums.at(i)
	}
	Console.write_line("\\{t} \\{b.fix.length} \\{b.fix.at(1)}")
}
f(A([1, 2, 3], 4, "a", ["x", "y"]))
f(B(9, "ex", "b", ["p", "q", "r"], 5, [10, 20, 30, 40]))
const h = Hold(1, B(9, "ex", "b", ["p", "q", "r"], 5, [10, 20, 30, 40]))
Console.write_line("\\{h.bag.nums.length} \\{h.bag.words.length} \\{h.bag.label.length}")
const Bag l = B(9, "ex", "b", ["p", "q", "r"], 5, [10, 20, 30, 40])
Console.write_line("\\{l.nums.length} \\{l.words.length} \\{l.label.length}")
`,
		"trait_field_fixed_array",
		"3 4 a 2\n6 3 8\n4 5 b 3\n100 3 2\n4 3 1\n4 3 1\n",
		{ audit: true, js: true },
	);

	batch.test(
		"+= on a trait-declared string field through a trait value",
		`
trait Named {
	mv string label
	var int n
}
mv struct A : Named {
	mv string label
	var int n
}
mv struct V : Named {
	var int pad
	var int n
	mv string label
}
mv struct K : Named {
	var int z
	mv string label
	var int n
}
mv struct Hold {
	mv Named it
}
func add = (ref Named x, string s) {
	x.label += s
	x.label += "\\{x.n}!"
	x.n += 1
	x.label += x.label
}
var Named a = A("a", 4)
add(ref a, "+")
a.label += "lit"
Console.write_line("\\{a.label} \\{a.n}")
var h = Hold(A("h", 1))
h.it.label += "x"
h.it.label += "y\\{h.it.n}"
Console.write_line(h.it.label)
var Named k = K(1, "k", 0)
k.label += "z\\{k.n}"
Console.write_line(k.label)
`,
		"trait_field_string_append",
		"a+4!a+4!lit 5\nhxy1\nkz0\n",
		{ audit: true, js: true },
	);
});
