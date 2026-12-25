import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("queue");

function messages(body: string): string[] {
	return parse_with_imports(body).errors.map((e) => e.message);
}

describe("Queue", () => {
	batch.test(
		"both ends, in order, across a wrap and a growth",
		`
var q = Queue<int>()
for i of 0..4 {
	q.push(i)
}
// Move the front along, so the next ones wrap and the growth has to unwrap them.
Console.write("\\{q.pop_or_null() ?? -1} \\{q.pop_or_null() ?? -1};")
for i of 4..9 {
	q.push(i)
}
q.push_front(-5)
for x of q {
	Console.write(" \\{x}")
}
Console.write("; \\{q.pop_back_or_null() ?? -1} \\{q.length}")
Console.write(" \\{q.at_or_null(1) ?? -1} \\{q.at_or_null(7) ?? -1} \\{q.at_or_panic(6)}")
q.clear()
Console.write("; \\{q.length} \\{q.pop_or_null() ?? -1} \\{q.pop_back_or_null() ?? -1}")
q.push_front(1)
q.push_front(0)
q.push(2)
if q.length > 0 {
	Console.write(" \\{q.first()}")
}
while q.length > 0 {
	Console.write(" \\{q.pop()}")
}
`,
		"queue_order",
		"0 1; -5 2 3 4 5 6 7 8; 8 7 2 -1 7; 0 -1 -1 0 0 1 2",
		{ js: true },
	);

	batch.test(
		"random operations match a list",
		`
var q = Queue<int>()
var xs = List<int>()
var seed = 12345
var bad = 0
for step of 0..4000 {
	seed = (seed * 1103515245 + 12345) & 0x7fffffff
	// Mostly adds for a while, then mostly removes.
	var kind = (seed >> 8) % 6
	if (step / 500) % 2 == 1 && kind < 4 {
		kind = 4 + kind % 2
	}
	switch {
		case kind < 3 {
			q.push(step)
			xs.push(step)
		}
		case kind == 3 {
			q.push_front(step)
			xs.insert(0, step)
		}
		case kind == 4 {
			const got = q.pop_or_null() ?? -1
			var want = -1
			if xs.length > 0 {
				want = xs.remove_at_or_panic(0)
			}
			if got != want {
				bad += 1
			}
		}
		case _ {
			const got = q.pop_back_or_null() ?? -1
			var want = -1
			if xs.length > 0 {
				want = xs.pop()
			}
			if got != want {
				bad += 1
			}
		}
	}
	if q.length != xs.length {
		bad += 1
	}
}
for i of 0..xs.length {
	if xs.at(i) != q.at_or_panic(i) {
		bad += 1
	}
}
Console.write("\\{bad} \\{q.length == xs.length}")
`,
		"queue_random",
		"0 true",
		{ js: true },
	);

	batch.test(
		"strings, structs, boxes, traits and lists",
		`
trait Shape {
	func area = (self, out int)
}
mv struct Sq: Shape {
	var int side
	pub func area = (self, out int) {
		return self.side * self.side
	}
}
mv struct Person {
	mv string name
	mv List<int> scores
}
var names = Queue<string>()
for i of 0..6 {
	names.push("n\\{i}")
	if i % 2 == 1 {
		const gone = names.pop_or_null() ?? "none"
		Console.write("\\{gone} ")
	}
}
const copied = names.copy()
names.clear()
for x of copied {
	Console.write("\\{x} ")
}
var people = Queue<Person>()
people.push(Person("ann", List<int>()))
people.push_front(Person("bob", List<int>()))
for ref p of people {
	p.name = "\\{p.name}!"
}
const all = people.copy()
if people.length > 0 {
	const p = people.pop()
	Console.write("\\{p.name}\\{p.scores.length} ")
}
Console.write("\\{all.length} \\{people.length} ")
var shapes = Queue<Shape>()
shapes.push(Sq(2))
shapes.push(Sq(3))
if shapes.length > 0 {
	const s = shapes.pop()
	Console.write("\\{s.area()} ")
}
for s of shapes {
	Console.write("\\{s.area()} ")
}
var boxes = Queue<Box<int>>()
boxes.push(Box<int>(5))
boxes.push(Box<int>(6))
const twice = boxes.copy()
Console.write("\\{boxes.length + twice.length} ")
var lists = Queue<List<int>>()
var inner = List<int>()
inner.push(7)
lists.push(mv inner)
for ref l of lists {
	Console.write("\\{l.length} ")
}
var maybe = Queue<int?>()
maybe.push(null)
maybe.push(4)
Console.write("\\{maybe.length}")
`,
		"queue_owning",
		"n0 n1 n2 n3 n4 n5 bob!0 2 1 4 9 4 1 2",
		{ js: true },
	);

	test("at needs an index the compiler can prove", () => {
		const read = (guard: string) =>
			messages(`func f = (ref Queue<int> q) {\n\tif ${guard} {\n\t\tconst x = q.at(0)\n\t}\n}`);
		expect(read("q.length > 0")).toEqual([]);
		expect(read("q.length > -1").length).toBeGreaterThan(0);
	});

	test("pop on an empty queue panics", async () => {
		const input = `
var q = Queue<int>()
q.push(1)
q.pop()
Console.write("\\{q.pop()}")
`;
		await expect(build_and_check_output(input, "queue_pop_empty", "")).rejects.toThrow(
			"queue is empty",
		);
	});

	test("a queue can't change while a loop goes over it", () => {
		const found = messages(`var q = Queue<int>()\nfor x of q {\n\tq.push(x)\n}`);
		expect(found.length).toBeGreaterThan(0);
	});

	test("a queue of trait objects can't be copied", () => {
		const found = messages(
			`trait A {\n\tfunc f = (self, out int)\n}\nvar q = Queue<A>()\nconst r = q.copy()`,
		);
		expect(found.length).toBeGreaterThan(0);
	});
});

describe("PriorityQueue", () => {
	batch.test(
		"smallest first, and first in for equal priorities",
		`
var p = PriorityQueue<string, int>()
Console.write("\\{p.pop_or_null() ?? "none"} \\{p.first_priority_or_null() ?? -1};")
for i of 0..12 {
	p.push("v\\{i}", (i * 5) % 4)
}
Console.write(" \\{p.first_or_null() ?? "none"} \\{p.first_priority_or_null() ?? -1};")
var q = p.copy()
while p.length > 0 {
	const at = p.first_priority()
	const v = p.pop()
	Console.write(" \\{at}\\{v}")
}
q.clear()
q.push("last", 2)
q.push("next", 1)
Console.write("; \\{q.length}")
if q.length > 0 {
	Console.write(" \\{q.first()}")
}
`,
		"pq_order",
		"none -1; v0 0; 0v0 0v4 0v8 1v1 1v5 1v9 2v2 2v6 2v10 3v3 3v7 3v11; 2 next",
		{ js: true },
	);

	batch.test(
		"random pushes and pops come out in order",
		`
struct Item {
	var int priority
	var int arrival
}
var p = PriorityQueue<int, int>()
var left = List<Item>()
var seed = 99
var bad = 0
for step of 0..3000 {
	seed = (seed * 1103515245 + 12345) & 0x7fffffff
	if (seed >> 8) % 5 < 3 {
		const priority = (seed >> 12) % 20
		p.push(step, priority)
		left.push(Item(priority, step))
	} else {
		var best = -1
		for i of 0..left.length {
			if best < 0 || left.at(i).priority < left.at_or_panic(best).priority {
				best = i
			}
		}
		var want = -1
		if best >= 0 {
			want = left.remove_at_or_panic(best).arrival
		}
		if (p.pop_or_null() ?? -1) != want {
			bad += 1
		}
	}
}
var before = -1
while p.length > 0 {
	const priority = p.first_priority()
	if priority < before {
		bad += 1
	}
	before = priority
	p.pop()
}
Console.write("\\{bad} \\{p.length}")
`,
		"pq_random",
		"0 0",
		{ js: true },
	);

	batch.test(
		"string, float and struct priorities, and values that own memory",
		`
mv struct Version {
	mv string label
	var int major
	func #op_cmp = (self, Version other, out int) {
		return self.major - other.major
	}
}
mv struct Job {
	mv string name
	mv List<int> steps
}
var words = PriorityQueue<int, string>()
words.push(1, "pear")
words.push(2, "apple")
words.push(3, "fig")
while words.length > 0 {
	Console.write("\\{words.first_priority()}\\{words.pop()} ")
}
var times = PriorityQueue<string, float>()
times.push("late", 2.5)
times.push("early", -0.5)
Console.write("\\{times.pop_or_null() ?? ""} ")
var jobs = PriorityQueue<Job, Version>()
for i of 0..6 {
	jobs.push(Job("j\\{i}", List<int>()), Version("v\\{i}", (i * 5) % 6))
}
var again = jobs.copy()
for _ of 0..3 {
	if jobs.length > 0 {
		const label = jobs.first_priority().label.copy()
		const job = jobs.pop()
		Console.write("\\{job.name}\\{label} ")
	}
}
again.clear()
Console.write("\\{jobs.length} \\{again.length}")
`,
		"pq_owning",
		"apple2 fig3 pear1 early j0v0 j5v5 j4v4 3 0",
		{ js: true },
	);

	test("pop on an empty priority queue panics", async () => {
		const input = `
var p = PriorityQueue<int, int>()
Console.write("\\{p.pop()}")
`;
		await expect(build_and_check_output(input, "pq_pop_empty", "")).rejects.toThrow(
			"queue is empty",
		);
	});

	test("the priority must be ordered", () => {
		const message = (shown: string) =>
			`PriorityQueue compares '${shown}' with '<', which '${shown}' doesn't define — use a number, char, string or a struct that declares '#op_cmp'`;
		expect(messages("var p = PriorityQueue<int, bool>()")).toEqual([message("bool")]);
		expect(messages("var p = PriorityQueue<int, int?>()")).toEqual([message("int?")]);
		expect(messages("struct P {\n\tvar int x\n}\nvar p = PriorityQueue<int, P>()")).toEqual([
			message("P"),
		]);
	});
});

describe("JS lowering of library containers", () => {
	batch.test(
		"loops and borrows read a LinkedList and a Tree",
		`
var l = LinkedList<string>()
l.add("a")
l.add("b")
for x of l {
	Console.write("\\{x} ")
}
ref y = l.at(1)
Console.write("\\{y} ")
y = "c"
Console.write("\\{l.at_or_null(1) ?? "-"} ")
var t = Tree<string>()
t.add("root")
for x of t {
	Console.write("\\{x}")
}
`,
		"js_container_borrows",
		"a b b c root",
		{ js: true },
	);

	batch.test(
		"a negated method call in a generic struct",
		`
mv struct Bag<T> {
	mv List<T> xs
	pub func is_empty_plus = (self, int k, out bool) {
		return self.xs.length + k == 0
	}
	pub func full = (self, out bool) {
		return !self.is_empty_plus(0)
	}
}
var b = Bag<int>(List<int>())
Console.write("\\{b.full()} ")
b.xs.push(1)
Console.write("\\{b.full()}")
`,
		"js_generic_not",
		"false true",
		{ js: true },
	);
});
