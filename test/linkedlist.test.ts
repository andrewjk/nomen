import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";

const batch = output_batch("linkedlist");

describe("LinkedList<T> add and value", () => {
	batch.test(
		"add single element and read back",
		`
var LinkedList<int> list = LinkedList<int>()
list.add(42)
if list.count > 0 {
  var int v = list.first()
  Console.write("\\{v}")
}
`,
		"ll_add_single",
		"42",
	);

	batch.test(
		"add multiple elements preserves order",
		`
var LinkedList<int> list = LinkedList<int>()
list.add(10)
list.add(20)
list.add(30)
for i of 0 .. list.count {
  var int v = list.at(i)
  if i > 0 {
    Console.write(" ")
  }
  Console.write("\\{v}")
}
`,
		"ll_add_order",
		"10 20 30",
	);

	batch.test(
		"length tracks additions",
		`
var LinkedList<int> list = LinkedList<int>()
var int l0 = list.length()
list.add(1)
var int l1 = list.length()
list.add(2)
list.add(3)
var int l3 = list.length()
Console.write("\\{l0} \\{l1} \\{l3}")
`,
		"ll_length",
		"0 1 3",
	);

	batch.test(
		"empty list length is zero",
		`
var LinkedList<int> list = LinkedList<int>()
Console.write("\\{list.length()}")
`,
		"ll_empty_length",
		"0",
	);

	batch.test(
		"add negative values",
		`
var LinkedList<int> list = LinkedList<int>()
list.add(-1)
list.add(-100)
list.add(0)
for i of 0 .. list.count {
  var int v = list.at(i)
  if i > 0 {
    Console.write(" ")
  }
  Console.write("\\{v}")
}
`,
		"ll_negative",
		"-1 -100 0",
	);
});

describe("LinkedList<T> linking", () => {
	batch.test(
		"set_next and traverse linked list",
		`
var LinkedList<int> list = LinkedList<int>()
var int a = list.count
list.add(10)
var int b = list.count
list.add(20)
var int c = list.count
list.add(30)
list.set_next(a, b)
list.set_next(b, c)
var int sum = 0
var int cur = list.head
while cur >= 0 && cur < list.count {
  sum = sum + list.at(cur)
  cur = list.next_at(cur)
}
Console.write("\\{sum}")
`,
		"ll_traverse",
		"60",
	);

	batch.test(
		"next of last element is -1",
		`
var LinkedList<int> list = LinkedList<int>()
list.add(1)
list.add(2)
var int n = list.next_at(1)
Console.write("\\{n}")
`,
		"ll_next_end",
		"-1",
	);

	batch.test(
		"head is 0 after first add",
		`
var LinkedList<int> list = LinkedList<int>()
list.add(99)
Console.write("\\{list.head}")
`,
		"ll_head",
		"0",
	);

	batch.test(
		"head is -1 on empty list",
		`
var LinkedList<int> list = LinkedList<int>()
Console.write("\\{list.head}")
`,
		"ll_head_empty",
		"-1",
	);

	batch.test(
		"partial traversal with gaps",
		`
var LinkedList<int> list = LinkedList<int>()
var int a = list.count
list.add(1)
var int b = list.count
list.add(2)
var int c = list.count
list.add(3)
list.set_next(a, c)
var int sum = 0
var int cur = a
while cur >= 0 && cur < list.count {
  sum = sum + list.at(cur)
  cur = list.next_at(cur)
}
Console.write("\\{sum}")
`,
		"ll_skip",
		"4",
	);
});

describe("LinkedList<T> index before add pattern", () => {
	batch.test(
		"count before add gives correct index",
		`
var LinkedList<int> list = LinkedList<int>()
var int idx0 = list.count
list.add(100)
var int idx1 = list.count
list.add(200)
for i of 0 .. list.count {
  var int v = list.at(i)
  if i > 0 {
    Console.write(" ")
  }
  Console.write("\\{v}")
}
`,
		"ll_index_pattern",
		"100 200",
	);
});

describe("LinkedList<struct> (size-aware primitives)", () => {
	batch.test(
		"store and retrieve multi-word struct elements",
		`
struct Point {
  var int x
  var int y
}

var LinkedList<Point> list = LinkedList<Point>()
list.add(Point(1, 2))
list.add(Point(3, 4))
list.add(Point(5, 6))
for i of 0 .. list.count {
  var Point p = list.at(i)
  if i > 0 {
    Console.write(" ")
  }
  Console.write("\\{p.x},\\{p.y}")
}
`,
		"ll_struct",
		"1,2 3,4 5,6",
	);
});

test("linking to a node that does not exist panics", async () => {
	for (const link of ["set_next(0, 1)", "set_next(0, -2)", "set_previous(0, 99)"]) {
		const input = `
var list = LinkedList<int>()
list.add(7)
list.${link}
`;
		await expect(build_and_check_output(input, "ll_missing_node", "")).rejects.toThrow(
			"index out of range",
		);
	}
});
