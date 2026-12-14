import { expect, describe, test } from "vite-plus/test";

import build from "../src/build";
import { set_prune_c_functions_enabled } from "../src/build_c/prune_c_functions.ts";
import parse from "../src/parse";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";
import test_error from "./test_error";

const batch = output_batch("enum");

describe("enum build", () => {
	batch.test(
		"simple enum usage",
		`
enum Direction {
  case north
  case south
  case east
  case west
}

var direction = Direction.north
Console.write("\\{direction}")
`,
		"enum_simple",
		"0",
	);

	batch.test(
		"enum access different cases",
		`
enum Direction {
  case north
  case south
  case east
  case west
}

const d = Direction.south
Console.write("\\{d}")
`,
		"enum_different_case",
		"1",
	);

	batch.test(
		"enum with associated data",
		`
enum Result {
  case ok
  case fail(int code)
}

var result = Result.fail(42)
Console.write("\\{result}")
`,
		"enum_associated",
		"1",
	);

	batch.test(
		"reassign enum variable",
		`
enum Direction {
  case north
  case south
  case east
  case west
}

var direction = Direction.north
direction = Direction.south
Console.write("\\{direction}")
`,
		"enum_reassign",
		"1",
	);

	batch.test(
		"compare enum with equals",
		`
enum Direction {
  case north
  case south
  case east
  case west
}

var direction = Direction.north
if direction == Direction.north {
  Console.write("north")
} else {
  Console.write("other")
}
`,
		"enum_compare_equals",
		"north",
	);

	batch.test(
		"compare enum with not equals",
		`
enum Direction {
  case north
  case south
  case east
  case west
}

var direction = Direction.south
if direction != Direction.north {
  Console.write("not north")
} else {
  Console.write("north")
}
`,
		"enum_compare_not_equals",
		"not north",
	);

	batch.test(
		"enum in if else expression",
		`
enum Direction {
  case north
  case south
}

var direction = Direction.north
const label = if direction == Direction.north -> "N"
              else -> "S"
Console.write(label)
`,
		"enum_if_expression",
		"N",
	);

	batch.test(
		"multiple enums in same scope",
		`
enum Color {
  case red
  case green
  case blue
}

enum Size {
  case small
  case large
}

var color = Color.green
var size = Size.large
if color == Color.green {
  Console.write("green")
}
if size == Size.large {
  Console.write("large")
}
`,
		"enum_multiple",
		"greenlarge",
	);

	batch.test(
		"pub enum",
		`
pub enum Status {
  case active
  case inactive
}

var s = Status.active
Console.write("\\{s}")
`,
		"enum_pub",
		"0",
	);

	batch.test(
		"enum with multiple associated data fields",
		`
enum Shape {
  case circle(int radius)
  case rect(int width, int height)
}

var shape = Shape.rect(10, 20)
Console.write("\\{shape}")
`,
		"enum_multi_associated",
		"1",
	);

	batch.test(
		"enum with all cases having data",
		`
mv enum Message {
  case quit
  case walk(int x, int y)
  case write(string text)
}

var msg = Message.quit
Console.write("\\{msg}")
`,
		"enum_all_data_cases",
		"0",
	);

	batch.test(
		"enum change and check",
		`
enum TrafficLight {
  case red
  case yellow
  case green
}

var light = TrafficLight.red
if light == TrafficLight.red {
  light = TrafficLight.green
}
if light == TrafficLight.green {
  Console.write("go")
} else {
  Console.write("stop")
}
`,
		"enum_change_and_check",
		"go",
	);

	batch.test(
		"enum shorthand in var declaration",
		`
enum Direction {
  case north
  case south
  case east
  case west
}

var Direction dir = .east
Console.write("\\{dir}")
`,
		"enum_shorthand_decl",
		"2",
	);

	batch.test(
		"enum shorthand in assignment",
		`
enum Direction {
  case north
  case south
  case east
  case west
}

var direction = Direction.north
direction = .south
Console.write("\\{direction}")
`,
		"enum_shorthand_assign",
		"1",
	);

	batch.test(
		"enum shorthand in comparison",
		`
enum Direction {
  case north
  case south
  case east
  case west
}

var direction = Direction.north
if direction == .north {
  Console.write("north")
} else {
  Console.write("other")
}
`,
		"enum_shorthand_compare",
		"north",
	);

	batch.test(
		"enum shorthand in if expression",
		`
enum Direction {
  case north
  case south
}

var direction = Direction.north
const label = if direction == .north -> "N"
              else -> "S"
Console.write(label)
`,
		"enum_shorthand_if_expr",
		"N",
	);

	test("enum shorthand C output", () => {
		const input = `
enum Direction {
  case north
  case south
  case east
  case west
}

func main = () {
  var Direction dir = .east
  if dir == .south {
    Console.write("south")
  }
}
`;
		const parsed = parse_with_imports(input);
		// main folds to `return 0` (the value is constant); the enum
		// names live in the enum's helpers, which nothing calls.
		set_prune_c_functions_enabled(false);
		let result;
		try {
			result = build(parsed.root, { arch: "c" });
		} finally {
			set_prune_c_functions_enabled(true);
		}
		expect(parsed.errors).toEqual([]);
		expect(result.code).toContain("Direction_east");
		expect(result.code).toContain("Direction_south");
	});

	batch.test(
		"shorthand enum-with-args assignment (.fixed(50))",
		`
enum Len {
  case auto
  case fixed(int pixels)
}

var Len w = .auto
w = .fixed(50)
Console.write("\\{w}")
`,
		"enum_shorthand_with_args_assign",
		"1",
	);

	batch.test(
		"reassign enum local to a different associated-data case",
		`
enum Len {
  case auto
  case fixed(int pixels)
}

var Len w = .auto
w = Len.fixed(50)
Console.write("\\{w}")
`,
		"enum_reassign_associated_case",
		"1",
	);

	batch.test(
		"reassign enum and read payload via match",
		`
enum Len {
  case auto
  case fixed(int pixels)
}

var Len w = .auto
w = Len.fixed(50)
Console.write("\\{w}")
var int n = match w {
  case .fixed(x) -> x
	case _ -> 0
}
Console.write("\\{n}")
`,
		"enum_reassign_match_payload",
		"150",
	);

	batch.test(
		"enum with associated data as struct field default",
		`
enum Align {
  case start
  case center
  case end
  case stretch
}

struct Box {
  pub var Align a = .stretch
}

var Box b = Box()
Console.write("\\{b.a}")
`,
		"enum_field_default",
		"3",
	);

	batch.test(
		"compare enum with associated data against case constructor",
		`
enum Result {
  case ok
  case fail(int code)
}

var Result r = Result.fail(42)
if r == Result.fail(5) {
  Console.write("error")
} else {
  Console.write("other")
}
`,
		"enum_data_compare_equals",
		"error",
	);

	batch.test(
		"compare enum with associated data against no-payload case",
		`
enum Result {
  case ok
  case fail(int code)
}

var Result r = Result.fail(42)
if r == Result.ok {
  Console.write("ok")
} else {
  Console.write("error")
}
`,
		"enum_data_compare_no_payload",
		"error",
	);

	batch.test(
		"compare enum with associated data with not equals",
		`
enum Result {
  case ok
  case fail(int code)
}

var Result r = Result.ok
if r != Result.fail(1) {
  Console.write("not error")
} else {
  Console.write("error")
}
`,
		"enum_data_compare_not_equals",
		"not error",
	);

	batch.test(
		"enum with associated data equality compares tags only",
		`
enum Result {
  case ok
  case fail(int code)
}

if Result.fail(1) == Result.fail(2) {
  Console.write("same case")
} else {
  Console.write("different")
}
`,
		"enum_data_compare_tag_only",
		"same case",
	);

	batch.test(
		"compare enum with associated data via shorthand",
		`
enum Result {
  case ok
  case fail(int code)
}

var Result r = Result.fail(7)
if r == .fail(0) {
  Console.write("error")
} else {
  Console.write("other")
}
`,
		"enum_data_compare_shorthand",
		"error",
	);

	batch.test(
		"compare two enum with associated data variables",
		`
enum Result {
  case ok
  case fail(int code)
}

var Result a = Result.fail(1)
var Result b = Result.fail(2)
var Result c = Result.ok
if a == b {
  Console.write("ab same")
}
if a != c {
  Console.write("ac differ")
}
`,
		"enum_data_compare_variables",
		"ab sameac differ",
	);

	batch.test(
		"compare enum with associated data with case on left side",
		`
enum Result {
  case ok
  case fail(int code)
}

var Result r = Result.fail(42)
if Result.ok == r {
  Console.write("ok")
} else {
  Console.write("error")
}
`,
		"enum_data_compare_case_left",
		"error",
	);

	batch.test(
		"compare generic enum with associated data",
		`
var Option<int> found = Option.some(4)
if found == Option.none {
  Console.write("none")
} else {
  Console.write("some")
}
if found == .some(0) {
  Console.write("same case")
}
`,
		"enum_data_compare_generic",
		"somesame case",
	);
});

describe("enum declaration order", () => {
	// These exercise types declared NESTED inside main (the parse_with_imports
	// wrapping): a monomorphized generic enum hoisted to root scope must not
	// have its typedef emitted before the nested types it embeds by value.

	batch.test(
		"mono enum with nested enum payload",
		`
enum Color {
  case red
  case green
}

enum Option<T> {
  case some(T value)
  case none
}

var Option<Color> o = Option.some(Color.red)
const label = match o {
  case .some(c) -> "some"
  case .none -> "none"
}
Console.write(label)
`,
		"enum_mono_nested_enum_payload",
		"some",
	);

	batch.test(
		"mono enum with nested struct payload",
		`
struct Point {
  var int x
  var int y
}

enum Option<T> {
  case some(T value)
  case none
}

var Option<Point> o = Option.some(Point(1, 2))
const label = match o {
  case .some(p) -> "some"
  case .none -> "none"
}
Console.write(label)
`,
		"enum_mono_nested_struct_payload",
		"some",
	);

	batch.test(
		"mono enum with nested bitset payload",
		`
bitset Flags {
  case a
  case b
}

enum Option<T> {
  case some(T value)
  case none
}

var Option<Flags> o = Option.some(Flags.a)
const label = match o {
  case .some(f) -> "some"
  case .none -> "none"
}
Console.write(label)
`,
		"enum_mono_nested_bitset_payload",
		"some",
	);
});

describe("enum errors", () => {
	test("enum without braces", () => {
		const input = `
enum Direction
`;
		const expected = [test_error(input, "Expected token", 3, 0)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("unknown enum case", () => {
		const input = `
enum Direction {
  case north
  case south
}

func main = () {
  var d = Direction.west
}
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Unknown enum case");
	});

	test("shorthand without type hint", () => {
		const input = `
enum Direction {
  case north
  case south
}

func main = () {
  var d = .north
}
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Cannot resolve .north without a type hint");
	});

	test("shorthand with wrong case name", () => {
		const input = `
enum Direction {
  case north
  case south
}

func main = () {
  var Direction d = .west
}
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Unknown enum case");
	});
});
