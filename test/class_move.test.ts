import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";
import test_error from "./test_error";

const batch = output_batch("class_move");

describe("class ownership transfer (mv keyword)", () => {
	batch.test(
		"returning mv class param transfers ownership",
		`
mv struct Box {
  var int value
}

func identity = (mv Box b, out Box) {
  return b
}

var Box a = Box(42)
var Box b = identity(mv a)
Console.write("\\{b.value}")
`,
		"own_return_param",
		"42",
	);

	batch.test(
		"returning one of two class params only moves the returned one",
		`
mv struct Box {
  var int value
}

func pick = (Box a, mv Box b, out Box) {
  return b
}

var Box x = Box(1)
var Box y = Box(2)
var Box z = pick(x, mv y)
Console.write("\\{x.value}")
Console.write("\\{z.value}")
`,
		"own_return_one_of_two",
		"12",
	);

	batch.test(
		"class param returned through nested function with mv",
		`
mv struct Box {
  var int value
}

func inner = (mv Box b, out Box) {
  return b
}

func outer = (mv Box b, out Box) {
  return inner(mv b)
}

var Box a = Box(42)
var Box result = outer(mv a)
Console.write("\\{result.value}")
`,
		"own_nested_return",
		"42",
	);

	batch.test(
		"class param stored in returned array with mv",
		`
mv struct Cell {
  var int value
}

func store = (mv Box<Cell> b, out Box<Cell>[]) {
  var arr = Array(b)
  return arr
}

var Box<Cell> a = Box<Cell>(Cell(42))
var Box<Cell>[] result = store(mv a)
if result.length > 0 {
  Console.write("\\{result.first().value}")
}
`,
		"own_param_in_array",
		"42",
	);

	batch.test(
		"class in struct field returned from function with mv",
		`
mv struct Box {
  var int value
}

mv struct Holder {
  mv Box content
}

func wrap = (mv Box b, out Holder) {
  return Holder(mv b)
}

var Box a = Box(42)
var Holder h = wrap(mv a)
Console.write("\\{h.content.value}")
`,
		"own_class_in_struct_field",
		"42",
	);

	batch.test(
		"class elements in heap-allocated returned arrays (make_arr)",
		`
mv struct Cell {
  var int value
}

func make_arr = (out Box<Cell>[]) {
  var arr = Array(Box<Cell>(Cell(42)))
  return arr
}

var Box<Cell>[] result = make_arr()
Console.write("\\{result.first().value}")
`,
		"own_stack_array_return",
		"42",
	);

	test("mv at call site requires mv in definition", async () => {
		const input = `
mv struct Box {
  var int value
}

func identity = (Box b, out Box) {
  return b
}

var Box a = Box(42)
var Box b = identity(mv a)
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBe(1);
		expect(parsed.errors.map((e) => e.message)).toContain(
			"Unexpected 'mv' keyword for non-mv parameter 'b'",
		);
	});

	batch.test(
		"class reassigned to new instance frees old instance",
		`
mv struct Box {
  var int value
}

var Box a = Box(1)
a = Box(2)
Console.write("\\{a.value}")
`,
		"class_reassign",
		"2",
	);

	batch.test(
		"class field mutation through shared reference",
		`
mv struct Cell {
  var int value
}

var Box<Cell> a = Box<Cell>(Cell(1))
ref Box<Cell> b = a
b.value = 42
Console.write("\\{a.value}")
`,
		"class_shared_mutate",
		"42",
	);

	batch.test(
		"class in if-scope freed on scope exit",
		`
mv struct Box {
  var int value
}

if 1 == 1 {
  var Box a = Box(42)
  Console.write("\\{a.value}")
}
Console.write("done")
`,
		"class_if_scope",
		"42done",
	);

	batch.test(
		"destroy block runs on class going out of scope",
		`
mv struct Resource {
  var int handle

  func #destroy = (ref self) {
    self.handle = -1
  }
}

func use = () {
  var Resource r = Resource(42)
  Console.write("\\{r.handle}")
}
use()
Console.write("done")
`,
		"class_destroy_scope",
		"42done",
	);

	batch.test(
		"class returned from function and reassigned",
		`
mv struct Box {
  var int value
}

func make = (out Box) {
  return Box(42)
}

var Box a = make()
Console.write("\\{a.value}")
a = make()
Console.write("\\{a.value}")
`,
		"class_return_reassign",
		"4242",
	);

	batch.test(
		"class element in array freed when array goes out of scope",
		`
mv struct Box {
  var int value
}

if 1 == 1 {
  var items = Array(Box(1), Box(2))
  Console.write("\\{items.at(0).value}\\{items.at(1).value}")
}
Console.write("done")
`,
		"class_array_scope_free",
		"12done",
	);

	batch.test(
		"class assigned in inner scope freed after scope",
		`
mv struct Box {
  var int value
}

var Box a = Box(1)
if 1 == 1 {
  var Box inner = Box(2)
  a = mv inner
}
Console.write("\\{a.value}")
`,
		"class_inner_assign",
		"2",
	);

	batch.test(
		"heap-returned array of classes freed at scope exit",
		`
mv struct Cell {
  var int value
}

func make_arr = (out Box<Cell>[]) {
  var arr = Array(Box<Cell>(Cell(1)), Box<Cell>(Cell(2)), Box<Cell>(Cell(3)))
  return arr
}

if 1 == 1 {
  var Box<Cell>[] result = make_arr()
  for i of 0 .. result.length {
    Console.write("\\{result.at(i).value}")
  }
}
Console.write("done")
`,
		"heap_arr_class_scope",
		"123done",
	);

	batch.test(
		"class used after assignment to another variable shares reference",
		`
mv struct Cell {
  var int value
}

var Box<Cell> a = Box<Cell>(Cell(10))
ref Box<Cell> b = a
Console.write("\\{a.value}\\{b.value}")
`,
		"class_shared_ref",
		"1010",
	);

	batch.test(
		"for-each over class array frees elements after loop",
		`
mv struct Box {
  var int value
}

var items = Array(Box(1), Box(2), Box(3))
for b of items {
  Console.write("\\{b.value}")
}
`,
		"foreach_class_free",
		"123",
	);

	batch.test(
		"break in while loop frees class elements in array",
		`
mv struct Box {
  var int value
}

var int i = 0
while i < 3 {
  var items = Array(Box(i))
  if i == 1 {
    i += 1
    break
  }
  Console.write("\\{items.at(0).value}")
  i += 1
}
Console.write("done")
`,
		"break_class_array",
		"0done",
	);

	batch.test(
		"continue in while loop frees class elements in array",
		`
mv struct Box {
  var int value
}

var int i = 0
while i < 3 {
  var items = Array(Box(i))
  i += 1
  if i == 2 {
    continue
  }
  Console.write("\\{items.at(0).value}")
}
Console.write("done")
`,
		"continue_class_array",
		"02done",
	);

	test("mv with struct (non-class) parameter", () => {
		const input = `
struct Point {
  var int x
  var int y
}

func identity = (mv Point p, out Point) {
  return p
}

var Point a = Point(1, 2)
var Point b = identity(mv a)
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"mv is only allowed for class, trait, mv struct or mv enum types, not 'Point'",
				7,
				18,
			),
		]);
	});

	batch.test(
		"multiple mv parameters",
		`
mv struct Box {
  var int value
}

func pick = (mv Box a, mv Box b, out Box) {
  return b
}

var Box x = Box(1)
var Box y = Box(2)
var Box z = pick(mv x, mv y)
Console.write("\\{z.value}")
`,
		"mov_multiple",
		"2",
	);

	batch.test(
		"returning a mv-struct param by value is sound (pass-by-value boundary)",
		`
mv struct Box {
  var int value
}

func share = (Box b, out Box) {
  return b
}

var Box a = Box(42)
var Box b = share(a)
Console.write("\\{a.value},\\{b.value}")
`,
		"return_owning_param_by_value",
		"42,42",
	);

	batch.test(
		"returning class local var is allowed",
		`
mv struct Box {
  var int value
}

func make = (out Box) {
  var Box a = Box(42)
  return a
}

var Box b = make()
Console.write("\\{b.value}")
`,
		"return_class_local",
		"42",
	);

	batch.test(
		"returning a mv-struct param through a grouped expression",
		`
mv struct Box {
  var int value
}

func share = (Box b, out Box) {
  return (b)
}

var Box a = Box(42)
var Box b = share(a)
Console.write("\\{b.value}")
`,
		"return_owning_param_grouped",
		"42",
	);

	batch.test(
		"returning non-class struct param without mv is allowed",
		`
struct Point {
  var int x
  var int y
}

func identity = (Point p, out Point) {
  return p
}

var Point a = Point(1, 2)
var Point b = identity(a)
Console.write("\\{b.x}")
`,
		"return_struct_param",
		"1",
	);

	batch.test(
		"returning class param via function call is allowed",
		`
mv struct Box {
  var int value
}

func identity = (mv Box x, out Box) {
  return x
}

func wrap = (mv Box b, out Box) {
  return identity(mv b)
}

var Box a = Box(42)
var Box b = wrap(mv a)
Console.write("\\{b.value}")
`,
		"return_class_via_call",
		"42",
	);

	batch.test(
		"returning a mv class param that owns a class field",
		`
mv struct Box {
  var int v
}
mv struct Holder {
  mv Box c
}

func id = (mv Holder h, out Holder) {
  return h
}

var Holder a = Holder(mv Box(5))
var Holder b = id(mv a)
Console.write("\\{b.c.v}")
`,
		"return_mov_param_with_field",
		"5",
	);

	batch.test(
		"moved param is reclaimed when a called method only reads the receiver",
		`
mv struct Box {
  var int v
  pub func #init = (ref self, int v) {
    self.v = v
  }
  pub func get = (self, out int) {
    return self.v
  }
}
pub func use_it = (mv Box b) {
  Console.write_line("\\{b.get()}")
}
pub func take = (mv Box b) {
  use_it(mv b)
}
var Box box = Box(5)
take(mv box)
Console.write_line("done")
`,
		"move_param_method_read",
		"5\ndone",
	);
});
