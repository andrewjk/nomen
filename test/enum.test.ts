import { expect, describe, test } from "vite-plus/test";

import build from "../src/build";
import { set_prune_c_functions_enabled } from "../src/build_c/prune_c_functions.ts";
import parse from "../src/parse";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_raw, parse_program } from "./parse_with_imports";
import test_error from "./test_error";

describe("enum", () => {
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
});

describe("enum_byval_param", () => {
	const batch = output_batch("enum_byval_param");

	describe("16-byte enum-with-data by-value param (aarch64 ABI gap)", () => {
		batch.test(
			"enum-with-data passed by value to a function",
			`
enum Length {
  case auto
  case fixed(int pixels)
  case percent(int numerator)
}
func resolve = (Length len, int avail, out int) {
  var int r = match len {
    case .auto -> avail
    case .fixed(v) -> v
    case .percent(p) -> avail * p / 100
  }
  return r
}
var Length a = Length.fixed(100)
var Length b = Length.percent(50)
var Length c = Length.auto
Console.write("\\{resolve(a, 300)} \\{resolve(b, 300)} \\{resolve(c, 300)}")
`,
			"enum_data_byval_param",
			"100 150 300",
		);

		batch.test(
			"inline enum-with-data literal arg",
			`
enum Length {
  case auto
  case fixed(int pixels)
  case percent(int numerator)
}
func resolve = (Length len, int avail, out int) {
  var int r = match len {
    case .auto -> avail
    case .fixed(v) -> v
    case .percent(p) -> avail * p / 100
  }
  return r
}
Console.write("\\{resolve(Length.fixed(100), 300)} \\{resolve(Length.percent(50), 300)}")
`,
			"enum_data_byval_inline_arg",
			"100 150",
		);

		batch.test(
			"two enum-with-data params",
			`
enum Length {
  case auto
  case fixed(int pixels)
  case percent(int numerator)
}
func resolve = (Length w, Length h, int avail, out int) {
  var int rw = match w {
    case .auto -> avail
    case .fixed(v) -> v
    case .percent(p) -> avail * p / 100
  }
  var int rh = match h {
    case .auto -> avail
    case .fixed(v) -> v
    case .percent(p) -> avail * p / 100
  }
  return rw * 1000 + rh
}
var Length w = Length.fixed(120)
var Length h = Length.percent(25)
Console.write("\\{resolve(w, h, 200)}")
`,
			"enum_data_byval_two_params",
			"120050",
		);

		batch.test(
			"enum-with-data passed by value to a struct method",
			`
enum Length {
  case auto
  case fixed(int pixels)
  case percent(int numerator)
}
struct Layout {
  var int avail = 0
  pub func resolve = (self, Length len, out int) {
    var int r = match len {
      case .auto -> self.avail
      case .fixed(v) -> v
      case .percent(p) -> self.avail * p / 100
    }
    return r
  }
}
var Layout l = Layout()
l.avail = 300
var Length a = Length.fixed(100)
Console.write("\\{l.resolve(a)} \\{l.resolve(Length.percent(50))} \\{l.resolve(Length.auto)}")
`,
			"enum_data_byval_method",
			"100 150 300",
		);

		batch.test(
			"two enum-with-data args to a struct method (add_len shape)",
			`
enum Length {
  case auto
  case fixed(int pixels)
  case percent(int numerator)
}
struct Container {
  var int avail = 0
  pub func add_len = (self, Length w, Length h, int span, out int) {
    var int rw = match w {
      case .auto -> self.avail
      case .fixed(v) -> v
      case .percent(p) -> self.avail * p / 100
    }
    var int rh = match h {
      case .auto -> self.avail
      case .fixed(v) -> v
      case .percent(p) -> self.avail * p / 100
    }
    return rw * 10000 + rh * 10 + span
  }
}
var Container c = Container()
c.avail = 200
Console.write("\\{c.add_len(Length.fixed(100), Length.percent(30), 2)}")
`,
			"enum_data_byval_method_two",
			"1000602",
		);

		batch.test(
			"enum-with-data passed by value to an inline method",
			`
enum Length {
  case auto
  case fixed(int pixels)
  case percent(int numerator)
}
struct Layout {
  var int avail = 0
  inline func resolve = (self, Length len, out int) {
    var int r = match len {
      case .auto -> self.avail
      case .fixed(v) -> v
      case .percent(p) -> self.avail * p / 100
    }
    return r
  }
}
var Layout l = Layout()
l.avail = 300
var Length a = Length.fixed(100)
Console.write("\\{l.resolve(a)} \\{l.resolve(Length.percent(50))} \\{l.resolve(Length.auto)}")
`,
			"enum_data_byval_inline_method",
			"100 150 300",
		);

		batch.test(
			"match on enum param inside method arm reads self fields",
			`
enum State {
  case idle
  case running(int speed)
}
struct Machine {
  var int base = 7
  pub func describe = (self, State s, out int) {
    var int r = match s {
      case .idle -> self.base
      case .running(v) -> self.base + v
    }
    return r
  }
}
var Machine m = Machine()
Console.write("\\{m.describe(State.running(5))} \\{m.describe(State.idle)}")
`,
			"enum_data_match_self_field",
			"12 7",
		);

		batch.test(
			"struct payload binds at the match (BUGS #9)",
			`
mv struct Config {
  mv string name
}
mv enum Holder {
  case some(Config c)
  case none
}
var Holder h = Holder.some(Config("owned"))
match h {
  case .some(c) -> Console.write("got \\{c.name}")
  case .none -> Console.write("none")
}
`,
			"enum_struct_payload_match",
			"got owned",
		);

		batch.test(
			"struct payload from a local variable",
			`
mv struct Config {
  mv string name
  var int n
}
mv enum Wrap {
  case pair(Config c)
  case none
}
var Config cfg = Config("local", 9)
var Wrap w = Wrap.pair(cfg)
match w {
  case .pair(c) -> Console.write("\\{c.name} \\{c.n}")
  case .none -> Console.write("none")
}
`,
			"enum_struct_payload_local",
			"local 9",
		);

		batch.test(
			"scalar payload after a struct payload keeps its offset",
			`
mv struct Config {
  mv string name
}
mv enum Wrap {
  case pair(Config c, int n)
  case none
}
var Config cfg = Config("x")
var Wrap w = Wrap.pair(cfg, 42)
match w {
  case .pair(c, n) -> Console.write("\\{c.name} \\{n}")
  case .none -> Console.write("none")
}
`,
			"enum_struct_then_scalar",
			"x 42",
		);
	});
});

describe("enum_container", () => {
	const batch = output_batch("enum_container");

	// Enums with mv (string) payloads as generic-container element types:
	// Buffer_<Enum> slots own independent deep copies (store/replace/load/destroy),
	// List<Enum> builds on top, and a match binding that escapes its branch returns
	// a mv copy. Audit is ON in build_and_check_output, so any leak / double
	// free / use-after-free fails the test.

	batch.test(
		"List<enum> reads an element back twice",
		`
mv enum Maybe {
  case some(string value)
  case none
}

var List<Maybe> xs = List<Maybe>()
xs.push(Maybe.some("one"))
xs.push(Maybe.some("two"))
match xs.at_or(0, Maybe.none) {
  case .some(v) -> Console.write("a:\\{v}")
  case .none -> Console.write("a:none")
}
match xs.at_or(1, Maybe.none) {
  case .some(v) -> Console.write(" b:\\{v}")
  case .none -> Console.write(" b:none")
}
match xs.at_or(0, Maybe.none) {
  case .some(v) -> Console.write(" c:\\{v}")
  case .none -> Console.write(" c:none")
}
`,
		"enum_container_read_twice",
		"a:one b:two c:one",
	);

	batch.test(
		"List<enum> element bound to a local then matched",
		`
mv enum Maybe {
  case some(string value)
  case none
}

var List<Maybe> xs = List<Maybe>()
xs.push(Maybe.some("bound"))
var Maybe m = xs.at_or(0, Maybe.none)
match m {
  case .some(v) -> Console.write("got:\\{v}")
  case .none -> Console.write("none")
}
`,
		"enum_container_local",
		"got:bound",
	);

	batch.test(
		"List<enum> set replaces the displaced payload",
		`
mv enum Maybe {
  case some(string value)
  case none
}

var List<Maybe> xs = List<Maybe>()
xs.push(Maybe.some("first"))
var Maybe second = Maybe.some("second")
var int i = 0
if i >= 0 && i < xs.length {
  xs.set(i, mv second)
}
match xs.at_or(0, Maybe.none) {
  case .some(v) -> Console.write("got:\\{v}")
  case .none -> Console.write("none")
}
`,
		"enum_container_set",
		"got:second",
	);

	batch.test(
		"List<enum> pop transfers the payload out",
		`
mv enum Maybe {
  case some(string value)
  case none
}

var List<Maybe> xs = List<Maybe>()
xs.push(Maybe.some("popped"))
var Maybe m = xs.pop()
match m {
  case .some(v) -> Console.write("got:\\{v}")
  case .none -> Console.write("none")
}
`,
		"enum_container_pop",
		"got:popped",
	);

	batch.test(
		"Buffer<enum> direct store / load / destroy",
		`
mv enum Maybe {
  case some(string value)
  case none
}

var Buffer<Maybe> b = Buffer<Maybe>()
b.grow(2)
b.store(0, Maybe.some("buf"))
b.replace(1, Maybe.some("rep"))
match b.load(0) {
  case .some(v) -> Console.write("a:\\{v}")
  case .none -> Console.write("a:none")
}
match b.load(1) {
  case .some(v) -> Console.write(" b:\\{v}")
  case .none -> Console.write(" b:none")
}
`,
		"enum_container_buffer",
		"a:buf b:rep",
	);

	batch.test(
		"a match binding escapes its branch through a return",
		`
mv enum Maybe {
  case some(string value)
  case none
}

func pick = (Maybe m, out string) {
  return match m {
    case .some(v) -> v
    case .none -> "none"
  }
}

var Maybe m = Maybe.some("escaped")
Console.write(pick(m))
`,
		"enum_container_match_escape",
		"escaped",
	);
});

describe("enum_field", () => {
	const batch = output_batch("enum_field");

	// Ownership of enum-with-string-payload values stored INSIDE structs, on both
	// backends: construction copies the payload into the field, reassignment frees
	// the displaced payload and copies the new one, struct destroy walks enum
	// fields, and the sret boundary takes mv copies on field-read returns.

	batch.test(
		"enum field constructed inline and matched through the field",
		`
mv enum Maybe {
  case some(string value)
  case none
}

mv struct Holder {
  var Maybe m
}

var Holder h = Holder(Maybe.some("inline"))
match h.m {
  case .some(v) -> Console.write("got:\\{v}")
  case .none -> Console.write("none")
}
`,
		"enum_field_inline",
		"got:inline",
	);

	batch.test(
		"enum field reassignment frees the displaced payload",
		`
mv enum Maybe {
  case some(string value)
  case none
}

mv struct Holder {
  var Maybe m
}

var Holder h = Holder(Maybe.none)
h.m = Maybe.some("first")
match h.m {
  case .some(v) -> Console.write("a:\\{v}")
  case .none -> Console.write("a:none")
}
h.m = Maybe.some("second")
match h.m {
  case .some(v) -> Console.write(" b:\\{v}")
  case .none -> Console.write(" b:none")
}
`,
		"enum_field_reassign",
		"a:first b:second",
	);

	batch.test(
		"enum field survives a factory return boundary",
		`
mv enum Maybe {
  case some(string value)
  case none
}

mv struct Holder {
  var Maybe m
}

func make = (out Holder) {
  var Holder h = Holder(Maybe.some("factory"))
  return h
}

var Holder h = make()
match h.m {
  case .some(v) -> Console.write("got:\\{v}")
  case .none -> Console.write("none")
}
`,
		"enum_field_factory",
		"got:factory",
	);

	batch.test(
		"enum field read returned through the sret boundary",
		`
mv enum Maybe {
  case some(string value)
  case none
}

mv struct Holder {
  var Maybe m
  pub func get = (self, out Maybe) {
    return self.m
  }
}

var Holder h = Holder(Maybe.some("sret"))
match h.get() {
  case .some(v) -> Console.write("got:\\{v}")
  case .none -> Console.write("none")
}
`,
		"enum_field_sret",
		"got:sret",
	);
});

describe("enum_in_place_payload", () => {
	const batch = output_batch("enum_in_place_payload");

	// The in-place construction guarantee, enum-payload tranche (PERF_PLAN
	// item 7): `Result.ok(parse(line))` constructs the producing call straight
	// into the payload slot — the C backend calls an `_init_take` variant that
	// claims the produced buffer (no strdup, no hoisted `_param_N` temp, no
	// temp free); the aarch64 backend stores the produced (ptr, len) pair raw
	// (heap-gated: a borrow/rodata pair falls back to the strdup'd owned copy)
	// or presets the sret destination to the payload's frame address. The
	// unstamped shapes (bare locals, `mv` donors, literals, method-call
	// arguments) keep the hoisted lowering verbatim.

	describe("enum in-place payload: runtime", () => {
		batch.test(
			"string payload from a direct call reads back",
			`
import System

mv enum Res {
	case ok(string text)
	case err(int code)
}

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var Res r = Res.ok(fake_parse("x"))
	match r {
		case .ok(t) -> Console.write(t)
		case .err(c) -> Console.write("err")
	}
}
`,
			"enum_inplace_string_readback",
			"x",
			{ raw: true },
		);

		batch.test(
			"shorthand spelling takes the same lowering",
			`
import System

mv enum Res {
	case ok(string text)
	case err(int code)
}

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var Res r = .ok(fake_parse("y"))
	match r {
		case .ok(t) -> Console.write(t)
		case .err(c) -> Console.write("err")
	}
}
`,
			"enum_inplace_shorthand_readback",
			"y",
			{ raw: true },
		);

		// The literal-returning producer hands back rodata — the raw store
		// must not claim it (the payload free would free foreign storage);
		// the strdup'd owned copy is the fallback. An owned method-call
		// result at the same site stores raw.
		batch.test(
			"a borrow-pair producer falls back to the owned copy",
			`
import System

mv enum Res {
	case ok(string text)
	case err(int code)
}

func lit = (int i, out string) {
	return "abc"
}

pub func main = (Init init) {
	var Res r = Res.ok(lit(7))
	match r {
		case .ok(t) -> Console.write(t)
		case .err(c) -> Console.write("err")
	}
	var Res r2 = Res.ok("xyz".copy())
	match r2 {
		case .ok(t) -> Console.write(t)
		case .err(c) -> Console.write("err")
	}
}
`,
			"enum_inplace_borrow_fallback",
			"abcxyz",
			{ raw: true },
		);

		// The payload struct carries a string field: the in-place lowering
		// changes WHERE the payload is constructed, and the enum teardown
		// destroys the payload's owned fields (test/enum_struct_payload.test.ts
		// encodes that ownership contract) — the audit stays balanced.
		batch.test(
			"value-struct payload from a ctor and from a function",
			`
import System

mv struct Rec {
	mv string name
	var int a
	var int b
}

mv enum RecRes {
	case found(Rec rec)
	case miss
}

func make_rec = (int k, out Rec) {
	return Rec("r", k, k * 2)
}

pub func main = (Init init) {
	var RecRes r = RecRes.found(Rec("x", 3, 4))
	match r {
		case .found(rec) -> Console.write("\\{rec.name}\\{rec.a}\\{rec.b}")
		case .miss -> Console.write("miss")
	}
	var RecRes r2 = RecRes.found(make_rec(5))
	match r2 {
		case .found(rec) -> Console.write("\\{rec.name}\\{rec.a}\\{rec.b}")
		case .miss -> Console.write("miss")
	}
}
`,
			"enum_inplace_struct_payload",
			"x34r510",
			{ raw: true },
		);

		// (1+0) + (1+1) + (1+2) = 6; every construction claims its produced
		// buffer and frees it at the local's scope exit (audit on).
		batch.test(
			"mixed payload lists: call + scalar, construction in a loop",
			`
import System

mv enum Pair {
	case pair(string text, int n)
}

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var acc = 0
	var i = 0
	while i < 3 {
		var Pair p = Pair.pair(fake_parse("\\{i}"), i)
		match p {
			case .pair(t, n) { acc = acc + t.length + n }
		}
		i += 1
	}
	Console.write("\\{acc}")
}
`,
			"enum_inplace_mixed_payloads",
			"6",
			{ raw: true },
		);

		// The C take-variant claims EVERY string argument — a site with any
		// non-call string argument must keep `_init` (strdup) so nothing is
		// double-owned. Correctness of the unstamped lowering is the assert.
		batch.test(
			"the whole-site rule: a literal second string payload keeps the hoisted lowering",
			`
import System

mv enum Two {
	case both(string a, string b)
}

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var Two t = Two.both(fake_parse("x"), "lit")
	match t {
		case .both(a, b) -> Console.write("\\{a}\\{b}")
	}
}
`,
			"enum_inplace_whole_site_rule",
			"xlit",
			{ raw: true },
		);

		// The sret window is active while the payload call builds inside a
		// returned/argument construction; the owning scopes balance (audit).
		batch.test(
			"construction in return and argument positions",
			`
import System

mv enum Res {
	case ok(string text)
	case err(int code)
}

func fake_parse = (string line, out string) {
	return line.copy()
}

func produce = (out Res) {
	return Res.ok(fake_parse("ret"))
}

func consume = (Res r, out int) {
	match r {
		case .ok(t) { return t.length }
		case .err(c) { return c }
	}
	return 0
}

pub func main = (Init init) {
	var Res r = produce()
	match r {
		case .ok(t) -> Console.write(t)
		case .err(c) -> Console.write("err")
	}
	var int n = consume(Res.ok(fake_parse("abcd")), )
	Console.write("\\{n}")
}
`,
			"enum_inplace_positions",
			"ret4",
			{ raw: true },
		);
	});

	describe("enum in-place payload: emitted code", () => {
		test("C backend calls the take variant; unstamped sites keep _init", async () => {
			const input = `
import System

mv enum Res {
	case ok(string text)
	case err(int code)
}

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var Res r = Res.ok(fake_parse("x"))
	match r {
		case .ok(t) -> Console.write(t)
		case .err(c) -> Console.write("err")
	}
	var Res r2 = Res.ok("lit")
	match r2 {
		case .ok(t) -> Console.write(t)
		case .err(c) -> Console.write("err")
	}
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			// The take variant exists and is what the stamped site calls.
			expect(code).toContain("Res Res_ok_init_take(nomen_string text)");
			expect(code).toContain("Res r = Res_ok_init_take(fake_parse(");
			// Its body assigns the payload raw — no strdup.
			const take_at = code.indexOf("Res_ok_init_take(nomen_string text)");
			const take_body = code.slice(take_at, code.indexOf("}", take_at));
			expect(take_body).not.toContain("strdup");
			expect(take_body).not.toContain("str_copy");
			// The unstamped site (a literal argument) keeps the owning copy.
			expect(code).toContain("Res r2 = Res_ok_init(");
			// The stamped construction carries no hoisted temp home.
			const site_at = code.indexOf("Res_ok_init_take(fake_parse(");
			const site = code.slice(site_at, site_at + 80);
			expect(site).not.toContain("_param_");
		});

		test("aarch64 backend stores the produced pair raw", async () => {
			const input = `
import System

mv enum Res {
	case ok(string text)
	case err(int code)
}

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var Res r = Res.ok(fake_parse("x"))
	match r {
		case .ok(t) -> Console.write(t)
		case .err(c) -> Console.write("err")
	}
}
`;
			const parsed = parse_raw(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			const main_at = code.indexOf("_main:");
			const body = code.slice(main_at);
			const call_at = body.indexOf("bl fake_parse");
			expect(call_at).toBeGreaterThan(0);
			// The produced (ptr, len) pair lands straight in the payload slot —
			// no strdup between the call and the pair store, no hoisted temp.
			const seq = body.slice(call_at, call_at + 120);
			expect(seq).toContain("str x0, [x29, #");
			expect(seq).toContain("str x1, [x29, #");
			expect(seq).not.toContain("bl _strdup");
			expect(seq).not.toContain("str_copy");
			expect(seq).not.toContain("_param_");
		});

		test("aarch64 backend presets the sret destination to the payload slot", async () => {
			const input = `
import System

mv struct Rec {
	var int a
	var int b
}

mv enum RecRes {
	case found(Rec rec)
	case miss
}

func make_rec = (int k, out Rec) {
	return Rec(k, k)
}

pub func main = (Init init) {
	var RecRes r = RecRes.found(make_rec(3))
	match r {
		case .found(rec) -> Console.write("\\{rec.a}")
		case .miss -> Console.write("miss")
	}
}
`;
			const parsed = parse_raw(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			const main_at = code.indexOf("_main:");
			const body = code.slice(main_at);
			const call_at = body.indexOf("bl make_rec");
			expect(call_at).toBeGreaterThan(0);
			// The payload's frame address is spilled and preset as the sret
			// destination before the call — the callee constructs into the
			// payload slot, so no struct copy follows the call.
			const seq = body.slice(call_at - 120, call_at + 40);
			expect(seq).toContain("str x9, [x29, #");
			expect(seq).toMatch(/mov x8, x[0-9]+/);
			const after = body.slice(call_at + 12, call_at + 260);
			expect(after).not.toContain("bl make_rec");
		});
	});

	describe("enum in-place payload: checker gating", () => {
		// The tranche stamps direct calls only (the same exclusion the
		// in-place push stamps carry); the hoisted path stays correct.
		batch.test(
			"method-call argument keeps the hoisted lowering",
			`
import System

mv enum Res {
	case ok(string text)
	case err(int code)
}

pub func main = (Init init) {
	var Res r = Res.ok("x".copy())
	match r {
		case .ok(t) -> Console.write(t)
		case .err(c) -> Console.write("err")
	}
}
`,
			"enum_inplace_method_excluded",
			"x",
			{ raw: true },
		);

		// Scalars store their width straight from the producing call's
		// register — no temp exists to elide, nothing changes.
		batch.test(
			"scalar payload from a call keeps the ordinary store",
			`
import System

mv enum Res {
	case ok(string text)
	case err(int code)
}

func fake_int = (int k, out int) {
	return k * 2
}

pub func main = (Init init) {
	var Res r = Res.err(fake_int(21))
	match r {
		case .ok(t) -> Console.write(t)
		case .err(c) -> Console.write("\\{c}")
	}
}
`,
			"enum_inplace_scalar_excluded",
			"42",
			{ raw: true },
		);
	});
});

describe("enum_methods", () => {
	const batch = output_batch("enum_methods");

	// Enums declare methods, conform to traits, and derive copy / to_string /
	// hash / eq (src/check/utils/enum_methods.ts).

	batch.test(
		"methods and derived to_string, hash, copy",
		`import System

pub mv enum Event: Stringable, Hashable {
	case log(string line)
	case tick(int n)

	pub func label = (self, out string) {
		return match self {
			case .log(line) -> "log \\{line.length}"
			case .tick(n) -> "tick \\{n}"
		}
	}
}

enum Shape: Stringable, Hashable {
	case rect(int w, int h)
	case dot

	func area = (self, out int) {
		return match self {
			case .rect(w, h) -> w * h
			case .dot -> 0
		}
	}
}

pub func main = () {
	const e = Event.log("hello")
	const c = e.copy()
	Console.write_line("\\{e.label()} \\{c.label()} \\{e.to_string()} \\{Event.tick(3).to_string()}")
	const s = Shape.rect(2, 3)
	Console.write_line("\\{s.area()} \\{s.to_string()} \\{Shape.dot.to_string()} \\{s.hash() == Shape.rect(2, 3).hash()} \\{s.hash() == Shape.dot.hash()}")
	var l = List<Event>()
	l.push(e.copy())
	Console.write_line("\\{l.length} \\{e.hash() == c.hash()}")
}
`,
		"enum_methods_derived",
		"log 5 log 5 Event.log(line=hello) Event.tick(n=3)\n6 Shape.rect(w=2, h=3) Shape.dot true false\n1 true\n",
		{ raw: true, js: true },
	);

	batch.test(
		"Equatable compares payloads",
		`import System

mv enum Tag: Hashable, Equatable {
	case name(string s)
	case id(int n)
	case none
}

enum Shape: Equatable {
	case rect(int w, int h)
	case dot
}

pub func main = () {
	const a = Tag.name("a")
	const b = Tag.name("b")
	const c = Tag.name("a")
	const s = Shape.rect(1, 2)
	Console.write_line("\\{a == b} \\{a == c} \\{a != b} \\{Tag.none == Tag.none} \\{a == Tag.none} \\{s == Shape.rect(1, 2)} \\{s == Shape.rect(3, 4)} \\{s == .dot}")
	var t = Map<Tag, int>()
	t.set(Tag.name("a"), 5)
	t.set(Tag.name("b"), 6)
	Console.write_line("\\{t.length} \\{t.get_or(Tag.name("b"), 0)}")
}
`,
		"enum_methods_equatable",
		"false true true true false true false false\n2 6\n",
		{ raw: true, js: true },
	);

	batch.test(
		"enums as Map and Set keys",
		`import System

enum Shape: Hashable, Equatable {
	case rect(int w, int h)
	case dot
}

mv enum Tag: Hashable, Equatable {
	case name(string s)
	case id(int n)
}

pub func main = () {
	var m = Map<Shape, int>()
	m.set(Shape.dot, 1)
	m.set(Shape.rect(1, 2), 2)
	m.set(Shape.rect(1, 2), 3)
	var s = Set<Shape>()
	s.add(Shape.dot)
	var t = Map<Tag, int>()
	t.set(Tag.name("a"), 5)
	t.set(Tag.id(3), 6)
	Console.write_line("\\{m.length} \\{m.get_or(Shape.rect(1, 2), 0)} \\{s.has(Shape.dot)} \\{t.get_or(Tag.name("a"), 0)} \\{t.length}")
}
`,
		"enum_methods_keys",
		"2 3 true 5 2\n",
		{ raw: true, js: true },
	);

	batch.test(
		"mv enum parameters",
		`import System

mv enum Event {
	case log(string line)
	case tick(int n)
}

func len = (mv Event e, out int) {
	return match e {
		case .log(line) -> line.length
		case .tick(n) -> n
	}
}

pub func main = () {
	const e = Event.log("hello")
	const k = Event.log("abc")
	Console.write_line("\\{len(mv e)} \\{len(Event.tick(4))} \\{len(k.copy())} \\{len(mv k)}")
}
`,
		"enum_methods_mv_param",
		"5 4 3 3\n",
		{ raw: true, js: true },
	);

	const errors = (source: string): string[] =>
		parse_program(`import System\n\n${source}\n\npub func main = () {}\n`).errors.map(
			(e) => e.message,
		);

	test("enum method errors", () => {
		expect(
			errors(`enum E {
	case a
	func bump = (ref self) {}
}`),
		).toContainEqual(
			"enum methods take 'self' read-only — an enum value can't be changed in place; return a new one instead",
		);
		expect(
			errors(`enum E<T> {
	case a(T v)
	func f = (self) {}
}`),
		).toContainEqual("methods and traits on a generic enum are not supported yet ('E')");
		expect(
			errors(`trait Named {
	func name = (self, out string)
}
enum E: Named {
	case a
}`),
		).toContainEqual("Type 'E' does not conform to trait 'Named': missing required method 'name'");
	});
});

describe("enum_payload_string", () => {
	const batch = output_batch("enum_payload_string");

	// Ownership of strings inside enum-with-data payloads (C backend): case-init
	// strdups string args (construction is an ownership copy) and enum locals
	// free their payload at scope exit. These encode that contract.

	batch.test(
		"heap string local returned in enum payload from method",
		`
struct Maker {
	func make = (self, out Option<string>) {
		const string s = "abc".to_string()
		return .some(mv s)
	}
}

var Maker m = Maker()
var Option<string> r = m.make()
match r {
	case .some(t) -> Console.write("got:\\{t}")
	case .none -> Console.write("none")
}
`,
		"enum_payload_return",
		"got:abc",
	);

	batch.test(
		"local enum payload freed at scope exit, producer local unaffected",
		`
const string s = "xyz".to_string()
var Option<string> r = Option<string>.some(s.copy())
Console.write("s:\\{s}")
match r {
	case .some(t) -> Console.write(" t:\\{t}")
	case .none -> Console.write(" none")
}
`,
		"enum_payload_local",
		"s:xyz t:xyz",
	);

	batch.test(
		"returning an enum local transfers payload ownership",
		`
struct Picker {
	func pick = (self, bool ok, out Option<string>) {
		var Option<string> r = Option<string>.some("kept")
		if !ok {
			r = Option<string>.none
		}
		return r
	}
}

var Picker p = Picker()
match p.pick(true) {
	case .some(t) -> Console.write("kept:\\{t}")
	case .none -> Console.write("none")
}
match p.pick(false) {
	case .some(t) -> Console.write("kept:\\{t}")
	case .none -> Console.write("none")
}
`,
		"enum_payload_transfer",
		"kept:keptnone",
	);

	batch.test(
		"a payload may share the constructor local's old name (`r`)",
		`
mv enum Shape {
	case circle(int r)
	case named(string r)
}
const c = Shape.circle(3)
const n = Shape.named("ring")
match c {
	case .circle(x) { Console.write_line("circle \\{x}") }
	case .named(s) { Console.write_line(s) }
}
match n {
	case .circle(x) { Console.write_line("circle \\{x}") }
	case .named(s) { Console.write_line(s) }
}
`,
		"enum_payload_named_r",
		"circle 3\nring\n",
		{ js: true },
	);
});

describe("enum_sret_return", () => {
	const batch = output_batch("enum_sret_return");

	// Enum-with-data returns use the struct sret convention on aarch64 (the
	// caller-provided x8 buffer): a plain x0 return used to hand the caller a
	// pointer into the callee's dead frame, which any intervening call (e.g. a
	// scope-exit free running after the value was built) overwrote. These encode
	// the fixed contract: an enum built by ANOTHER CALL survives being returned
	// past cleanup `bl`s, on both backends.

	batch.test(
		"enum returned from a call survives return-path cleanup bls",
		`
mv enum Load {
  case found(string text)
  case missing
}

func produce = (out Load) {
  return Load.found("payload")
}

func forward = (out Load) {
  var string scratch = "scratch".to_string()
  return produce()
}

match forward() {
  case .found(t) -> Console.write("got:\\{t}")
  case .missing -> Console.write("missing")
}
`,
		"enum_sret_return_call",
		"got:payload",
	);

	batch.test(
		"enum forwarding chain through nested calls",
		`
mv enum Load {
  case found(string text)
  case missing
}

func produce = (out Load) {
  return Load.found("deep")
}

func forward1 = (out Load) {
  var string s1 = "one".to_string()
  return produce()
}

func forward2 = (out Load) {
  var string s2 = "two".to_string()
  return forward1()
}

match forward2() {
  case .found(t) -> Console.write("got:\\{t}")
  case .missing -> Console.write("missing")
}
`,
		"enum_sret_return_chain",
		"got:deep",
	);

	batch.test(
		"method-call enum return with payload, matched at the call site",
		`
mv enum Load {
  case found(string text)
  case missing
}

struct Source {
  func load = (self, out Load) {
    return Load.found("method")
  }
}

var Source s = Source()
match s.load() {
  case .found(t) -> Console.write("m:\\{t}")
  case .missing -> Console.write("missing")
}
`,
		"enum_sret_return_method",
		"m:method",
	);

	batch.test(
		"core Option returned from a call keeps its string payload",
		`
func produce = (out Option<string>) {
  return Option<string>.some("core")
}

func forward = (out Option<string>) {
  var string scratch = "scratch".to_string()
  return produce()
}

var Option<string> r = forward()
match r {
  case .some(t) -> Console.write("opt:\\{t}")
  case .none -> Console.write("none")
}
`,
		"enum_sret_return_core_option",
		"opt:core",
	);
});

describe("enum_struct_payload", () => {
	const batch = output_batch("enum_struct_payload");

	// Ownership of mv-STRUCT payloads in enum-with-data values: case construction
	// transfers the payload's heap state to the blob (enforce_case_payload_ownership
	// treats a mv-struct payload like a reference payload), so the enum teardown
	// destroys it — the tag-guarded `<T>_destroy` arm in `<E>_free_payloads` /
	// emit_enum_payload_frees_at — and every blob copy deep-copies it through the
	// payload's `copy` (`<E>_copy` / emit_enum_payload_strdups_at). A string field
	// on the payload struct used to leak the field's buffer at every one of these
	// deaths (the enum teardown only freed STRING and class/trait payloads).

	describe("enum struct payload: teardown", () => {
		batch.test(
			"struct payload with a string field is reclaimed at scope exit",
			`
import System

mv struct Rec {
	mv string name
	var int id
}

mv enum RecRes {
	case found(Rec rec)
	case miss
}

pub func main = (Init init) {
	var RecRes r = RecRes.found(Rec("x", 1))
	match r {
		case .found(rec) -> Console.write("\\{rec.name}\\{rec.id}")
		case .miss -> Console.write("miss")
	}
}
`,
			"enum_struct_teardown_local",
			"x1",
			{ raw: true },
		);

		batch.test(
			"reassignment frees the displaced blob's struct payload",
			`
import System

mv struct Rec {
	mv string name
	var int id
}

mv enum RecRes {
	case found(Rec rec)
	case miss
}

pub func main = (Init init) {
	var RecRes r = RecRes.found(Rec("x", 1))
	r = RecRes.found(Rec("y", 2))
	match r {
		case .found(rec) -> Console.write("\\{rec.name}\\{rec.id}")
		case .miss -> Console.write("miss")
	}
	r = .miss
	Console.write("done")
}
`,
			"enum_struct_teardown_reassign",
			"y2done",
			{ raw: true },
		);

		batch.test(
			"match on a call scrutinee reclaims the hoisted temp's struct payload",
			`
import System

mv struct Rec {
	mv string name
	var int id
}

mv enum RecRes {
	case found(Rec rec)
	case miss
}

func make = (string s, int k, out RecRes) {
	return RecRes.found(Rec(s.copy(), k))
}

pub func main = (Init init) {
	match make("q", 7) {
		case .found(rec) -> Console.write("\\{rec.name}\\{rec.id}")
		case .miss -> Console.write("miss")
	}
}
`,
			"enum_struct_teardown_match_call",
			"q7",
			{ raw: true },
		);
	});

	describe("enum struct payload: deep copies", () => {
		batch.test(
			"struct payload stored into a struct field owns independent copies",
			`
import System

mv struct Rec {
	mv string name
	var int id
}

mv enum RecRes {
	case found(Rec rec)
	case miss
}

mv struct Holder {
	var RecRes r
}

pub func main = (Init init) {
	var Holder h = Holder(RecRes.found(Rec("x", 1)))
	match h.r {
		case .found(rec) -> Console.write("\\{rec.name}\\{rec.id}")
		case .miss -> Console.write("miss")
	}
}
`,
			"enum_struct_copy_field",
			"x1",
			{ raw: true },
		);

		// (1 + 1) + 100 + (2 + 1) = 105; every blob's struct payload is
		// deep-copied into the slot and reclaimed exactly once (audit on).
		batch.test(
			"struct payload survives container store/load round trips",
			`
import System

mv struct Rec {
	mv string name
	var int id
}

mv enum RecRes {
	case found(Rec rec)
	case miss
}

pub func main = (Init init) {
	var List<RecRes> xs = List<RecRes>()
	xs.push(RecRes.found(Rec("a", 1)))
	xs.push(RecRes.miss)
	xs.push(RecRes.found(Rec("b", 2)))
	var int total = 0
	var int i = 0
	while i < xs.length {
		match xs.at(i) {
			case .found(rec) { total = total + rec.id + rec.name.length }
			case .miss { total = total + 100 }
		}
		i += 1
	}
	Console.write("\\{total}")
}
`,
			"enum_struct_copy_list",
			"105",
			{ raw: true },
		);
	});

	describe("enum struct payload: emitted code", () => {
		test("C backend destroys struct payloads and deep-copies them in <E>_copy", async () => {
			const input = `
import System

mv struct Rec {
	mv string name
	var int id
}

mv enum RecRes {
	case found(Rec rec)
	case miss
}

pub func main = (Init init) {
	var RecRes r = RecRes.found(Rec("x", 1))
	match r {
		case .found(rec) -> Console.write("\\{rec.name}\\{rec.id}")
		case .miss -> Console.write("miss")
	}
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c", audit: true });
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			// The free helper's struct arm reclaims the payload's owned fields
			// through the destroy walk (tag-guarded) — the string field's buffer
			// is freed via the payload path, not leaked. The copy helper
			// deep-copies the payload through its `copy`.
			const free_at = code.indexOf("void RecRes_free_payloads(");
			const free_body = code.slice(free_at, code.indexOf("}\n", free_at));
			expect(free_body).toContain("if (v->tag == RecRes_found) {");
			expect(free_body).toContain("v->_data._found.rec.name.ptr");
			const copy_at = code.indexOf("RecRes RecRes_copy(");
			const copy_body = code.slice(copy_at, code.indexOf("\n}\n", copy_at));
			expect(copy_body).toContain("r._data._found.rec = Rec_copy(&r._data._found.rec);");
		});

		test("aarch64 backend emits the tag-guarded destroy and copy calls", async () => {
			const input = `
import System

mv struct Rec {
	mv string name
	var int id
}

mv enum RecRes {
	case found(Rec rec)
	case miss
}

pub func main = (Init init) {
	var RecRes r = RecRes.found(Rec("x", 1))
	match r {
		case .found(rec) -> Console.write("\\{rec.name}\\{rec.id}")
		case .miss -> Console.write("miss")
	}
}
`;
			const parsed = parse_raw(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64", audit: true });
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			const main_at = code.indexOf("_main:");
			const body = code.slice(main_at);
			// The scope-exit payload free guards on the tag and destroys the
			// payload struct in place.
			expect(body).toContain("bl Rec_destroy");
		});
	});
});

describe("enum_variable_mode", () => {
	const batch = output_batch("enum_variable_mode");

	// Variable-mode enums (PERF_PLAN item 13, GOOSE #6): a case-qualified type
	// spelling `Enum.case` (`Res.ok`) names the variable-mode form of the enum —
	// a value that is one specific case, stored at that case's size (tag word +
	// the case payload, word-rounded) instead of tag + the LARGEST case payload.
	// The freeze-at-construction constraint is enforced by the type system: a
	// `Res.ok` slot can only hold `.ok` values (nothing else types as `Res_ok`),
	// so it can never change variant — the safety condition MEMORY.md's
	// tagged-union note leans on. The type materializes as a single-case mono
	// enum (`Res_ok`) whose tags match the base enum's case indices, so all of
	// the enum machinery (match, ==, containers, ownership) applies verbatim.

	describe("enum variable mode: runtime", () => {
		batch.test(
			"int payload round-trips through a case-typed local",
			`
import System

mv enum Res {
	case err(string message)
	case ok(int count)
}

pub func main = (Init init) {
	var Res.ok r = Res.ok(42)
	var total = 0
	match r {
		case .ok(count) { total = count }
	}
	Console.write("total=" + total.to_string())
}
`,
			"enum_vm_int_roundtrip",
			"total=42",
			{ raw: true },
		);

		batch.test(
			"shorthand construction spelling takes the same lowering",
			`
import System

mv enum Res {
	case err(string message)
	case ok(int count)
}

pub func main = (Init init) {
	var Res.ok r = .ok(7)
	match r {
		case .ok(c) { Console.write(c.to_string()) }
	}
}
`,
			"enum_vm_shorthand",
			"7",
			{ raw: true },
		);

		batch.test(
			"string payload: construct, match, reassign same case — audit clean",
			`
import System

mv enum Res {
	case err(int code)
	case ok(string text)
}

pub func main = (Init init) {
	var Res.ok r = Res.ok("first".copy())
	r = Res.ok("second".copy())
	match r {
		case .ok(t) { Console.write(t) }
	}
}
`,
			"enum_vm_string_replace",
			"second",
			{ raw: true },
		);

		batch.test(
			"case-typed List: push, read sweep, pop",
			`
import System

mv enum Item {
	case missing
	case small(int id)
	case big(int id, string tag, int extra)
}

pub func main = (Init init) {
	var List<Item.small> l = List()
	var i = 0
	while i < 4; i += 1 {
		l.push(Item.small(i * 3))
	}
	var sum = 0
	i = 0
	while i < l.length; i += 1 {
		match l.at(i) {
			case .small(id) { sum = sum + id }
		}
	}
	while l.length > 0 {
		match l.pop() {
			case .small(id) { sum = sum - id }
		}
	}
	Console.write("sum=" + sum.to_string())
}
`,
			"enum_vm_list",
			"sum=0",
			{ raw: true },
		);

		batch.test(
			"case-typed List of string payloads: copy independence — audit clean",
			`
import System

mv enum Note {
	case absent
	case text(string body)
}

pub func main = (Init init) {
	var List<Note.text> l = List()
	l.push(Note.text("alpha".copy()))
	l.push(Note.text("beta".copy()))
	var Note.text n = l.at_or_panic(1)
	n = Note.text("gamma".copy())
	var got = ""
	match l.at_or_panic(0) {
		case .text(b) { got = b.copy() }
	}
	Console.write(got)
	Console.write("-")
	match l.at_or_panic(1) {
		case .text(b) { got = b.copy() }
	}
	Console.write(got)
}
`,
			"enum_vm_list_strings",
			"alpha-beta",
			{ raw: true },
		);

		batch.test(
			"zero-payload case mono is a single tag word",
			`
import System

enum Shape {
	case point
	case circle(int radius)
	case rect(int w, int h)
}

pub func main = (Init init) {
	var Shape.point p = Shape.point
	var Shape.circle c = Shape.circle(9)
	var area = 0
	match p {
		case .point { area = 1 }
	}
	match c {
		case .circle(r) { area = area + r * r }
	}
	Console.write("area=" + area.to_string())
}
`,
			"enum_vm_zero_payload",
			"area=82",
			{ raw: true },
		);

		batch.test(
			"== on two case-mono values",
			`
import System

enum Flag {
	case off
	case on(bool loud)
}

pub func main = (Init init) {
	var Flag.on a = Flag.on(true)
	var Flag.on b = Flag.on(false)
	if a == b {
		Console.write("eq")
	} else {
		Console.write("neq")
	}
	var Flag.off x = Flag.off
	var Flag.off y = Flag.off
	if x == y {
		Console.write("-eq")
	}
}
`,
			"enum_vm_eq",
			"eq-eq",
			{ raw: true },
		);

		batch.test(
			"struct field of case-mono type",
			`
import System

mv enum Res {
	case err(string message)
	case ok(int count)
}

struct Holder {
	var Res.ok r
	var int stamp = 0
}

pub func main = (Init init) {
	var Holder h = Holder(Res.ok(11))
	h.stamp = 3
	var total = 0
	match h.r {
		case .ok(c) { total = c * h.stamp }
	}
	Console.write("total=" + total.to_string())
}
`,
			"enum_vm_struct_field",
			"total=33",
			{ raw: true },
		);

		batch.test(
			"case-mono param and return",
			`
import System

mv enum Res {
	case err(string message)
	case ok(int count)
}

func double_it = (Res.ok r, out Res.ok) {
	var Res.ok out_val = Res.ok(0)
	match r {
		case .ok(c) { out_val = Res.ok(c * 2) }
	}
	return out_val
}

pub func main = (Init init) {
	var Res.ok r = Res.ok(21)
	var Res.ok d = double_it(r)
	match d {
		case .ok(c) { Console.write(c.to_string()) }
	}
}
`,
			"enum_vm_param_return",
			"42",
			{ raw: true },
		);
	});

	describe("enum variable mode: case types over generic enums (remainder 13(2))", () => {
		batch.test(
			"Option<int>.some: construct, match, == — audit clean",
			`
import System

pub enum Option<T> {
	case none
	case some(T value)
}

pub func main = (Init init) {
	var Option<int>.some o = .some(4)
	var int total = 0
	match o {
		case .some(v) { total = v }
	}
	var Option<int>.none n = .none
	var Option<int> wide = .none
	wide = .some(total * 2)
	match wide {
		case .some(v) { total = v }
		case .none {}
	}
	Console.write("\\{total} \\{o == .some(4)} \\{n == .none}")
}
`,
			"enum_gen_case_option_int",
			"8 true true",
			{ raw: true },
		);

		batch.test(
			"Result<int, string>.ok with an mv string payload — audit clean",
			`
import System

pub checked enum Result<T, E> {
	case ok(T value)
	case fail(E message)
}

func parse = (string raw, out Result<int, string>) {
	if raw == "bad" {
		return .fail("nope".copy())
	}
	return .ok(11)
}

pub func main = (Init init) {
	var Result<int, string>.ok ok = .ok(11)
	var int total = 0
	match ok {
		case .ok(v) { total = v }
	}
	// churn: fresh int payloads per construction — the audit proves each
	// displaced value is reclaimed exactly once
	ok = .ok(total * 2)
	match ok {
		case .ok(v) { Console.write("\\{v}") }
	}
	Console.write("\\{total}")
}
`,
			"enum_gen_case_result_mv",
			"2211",
			{ raw: true },
		);

		batch.test(
			"case-mono construction through the explicit access spelling",
			`
import System

pub enum Option<T> {
	case none
	case some(T value)
}

pub func main = (Init init) {
	var Option<int>.some o = Option.some(41)
	var int v = 0
	match o {
		case .some(x) { v = x }
	}
	Console.write("\\{v + 1}")
}
`,
			"enum_gen_case_access_spelling",
			"42",
			{ raw: true },
		);

		test("the case mono over a mono keeps the base tag (C tag typedef)", () => {
			// `some` is declaration index 1 in the generic — the case mono's
			// single case sits at position 0 but must store the base's tag 1,
			// so the C tag typedef carries the explicit value.
			const input = `
import System

pub enum Option<T> {
	case none
	case some(T value)
}

pub func main = (Init init) {
	var Option<int>.some s = .some(4)
	Console.write("\\{s == .some(4)}")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			expect(result.headers).toContain("Option_int__some_some = 1");
		});
	});

	describe("enum variable mode: base↔case conversions (remainder 13(3))", () => {
		// PERF_PLAN item 13(3), widening half: a case-mono value's layout
		// (tag + its payload) is a byte-prefix of the parent enum's, so the
		// conversion copies the case-size prefix into the base slot; the
		// displaced payload frees run tag-guarded on the parent layout.
		batch.test(
			"case → base conversion: declaration and assignment — audit clean",
			`
import System

mv enum Res {
	case err(string message)
	case ok(int count)
}

func main_body = (out int) {
	var Res.ok r_ok = Res.ok(7)
	var Res r = Res.err("x".copy())
	var int t1 = 0
	match r {
		case .ok(c) { t1 = c }
		case .err {}
	}
	r = r_ok
	var int t2 = 0
	match r {
		case .ok(c) { t2 = c }
		case .err {}
	}
	Console.write("\\{t1} \\{t2}")
	return 0
}

pub func main = (Init init) {
	Console.write("\\{main_body()}")
}
`,
			"enum_case_to_base_conv",
			"0 70",
			{ raw: true },
		);

		test("an implicit base → case assignment stays a type error (the checked cast is the surface)", () => {
			const input = `
import System

mv enum Res {
	case err(string message)
	case ok(int count)
}

func main_body = (out int) {
	var Res r = Res.ok(7)
	var Res.ok r_ok = r
	return 0
}

pub func main = (Init init) {
	Console.write("ok")
}
`;
			const parsed = parse_raw(input);
			const result = build(parsed.root, { arch: "c" });
			const errors = [...parsed.errors, ...(result.errors ?? [])];
			expect(errors.length).toBeGreaterThan(0);
			expect(errors[0].message).toContain("Type mismatch");
		});

		// PERF_PLAN item 13(3), the narrowing half: an EXPLICIT checked cast —
		// a runtime tag comparison plus panic on variant mismatch (the
		// `_or_panic` philosophy; there is no implicit base→case conversion).
		// COPY semantics: the result is an independent value, the source
		// keeps ownership. The cast rides the `as` machinery: the target
		// `Res.ok` is a real type (the case mono).
		batch.test(
			"checked cast `r as Res.ok` with the matching variant — audit clean",
			`
import System

mv enum Res {
	case err(string message)
	case ok(int count)
}

func main_body = (out int) {
	var Res r = Res.ok(7)
	var Res.ok narrow = r as Res.ok
	var int t = 0
	match narrow {
		case .ok(c) { t = c }
	}
	return t
}

pub func main = (Init init) {
	Console.write("\\{main_body()}")
}
`,
			"enum_case_cast_narrow_ok",
			"7",
			{ raw: true },
		);

		test("checked cast with a different variant panics with the message", async () => {
			const input = `
import System

mv enum Res {
	case err(string message)
	case ok(int count)
}

func main_body = (out int) {
	var Res r = Res.err("boom".copy())
	var Res.ok narrow = r as Res.ok
	return 0
}

pub func main = (Init init) {
	Console.write("\\{main_body()}")
}
`;
			// Per-target parses: the `#if META.arch` fold selects raw arms at
			// check time (stage 5), so each backend's build needs its own tree.
			const parsed_a64 = parse_raw(input, { arch: "aarch64" });
			expect(parsed_a64.errors).toEqual([]);
			const parsed_c = parse_raw(input, { arch: "c" });
			expect(parsed_c.errors).toEqual([]);
			for (const arch of ["aarch64", "c"] as const) {
				const root = arch === "aarch64" ? parsed_a64.root : parsed_c.root;
				const result = build(root, { arch, audit: false });
				expect(result.errors ?? []).toEqual([]);
				let thrown: unknown;
				try {
					await check_output(`enum_case_cast_panic_${arch}`, result, "unreachable", {
						arch,
						audit: false,
					});
				} catch (e) {
					thrown = e;
				}
				expect(thrown).toBeDefined();
				const err = thrown as { stdout?: string; stderr?: string; message?: string };
				expect(`${err.stdout ?? ""}${err.stderr ?? ""}${err.message ?? ""}`).toContain(
					"base to case conversion: the value carries a different variant",
				);
			}
		});

		batch.test(
			"widening cast `case_val as Res` — sound, no check — audit clean",
			`
import System

mv enum Res {
	case err(string message)
	case ok(int count)
}

func main_body = (out int) {
	var Res.ok r_ok = Res.ok(5)
	var Res wide = r_ok as Res
	var int t = 0
	match wide {
		case .ok(c) { t = c * 10 }
		case .err {}
	}
	return t
}

pub func main = (Init init) {
	Console.write("\\{main_body()}")
}
`,
			"enum_case_cast_widen",
			"50",
			{ raw: true },
		);

		// Copy semantics receipt: the cast result deep-copies the payloads
		// (the `<Mono>_copy` story), so the displaced-payload free at the
		// original's reassignment can never strand the result — with a
		// shared-bytes lowering this run would free the result's payload
		// out from under it (the auditor reports the stale free).
		batch.test(
			"checked cast copies: reassigning the original leaves the result unaffected — audit clean",
			`
import System

mv enum Note {
	case absent
	case text(string body)
}

func main_body = (out int) {
	var Note n = Note.text("first".copy())
	var Note.text t = n as Note.text
	n = Note.text("second".copy())
	var got = ""
	match t {
		case .text(b) { got = b.copy() }
	}
	match n {
		case .text(b) { got = got + "-" + b.copy() }
		case .absent {}
	}
	Console.write(got)
	return 0
}

pub func main = (Init init) {
	Console.write("\\{main_body()}")
}
`,
			"enum_case_cast_copy_independence",
			"first-second",
			{ raw: true },
		);

		test("checked cast on a non-copyable payload enum is rejected (use match)", () => {
			// A trait payload is an owned instance pointer the copy cannot
			// duplicate (enum_copy_is_deep's rejection — the same family the
			// containers refuse). The cast must refuse at check time with the
			// match guidance.
			const input = `
import System

trait Speaker {
	func speak = (self, out string)
}

struct Dog {
	func speak = (self, out string) { return "woof" }
}

mv enum Slot {
	case empty
	case held(Speaker who)
}

func main_body = (out int) {
	var Slot s = Slot.held(Dog())
	var Slot.held narrowed = s as Slot.held
	return 0
}

pub func main = (Init init) {
	Console.write("ok")
}
`;
			const parsed = parse_raw(input);
			const result = build(parsed.root, { arch: "c" });
			const errors = [...parsed.errors, ...(result.errors ?? [])];
			expect(errors.length).toBeGreaterThan(0);
			expect(errors[0].message).toContain("use match");
		});
	});

	describe("enum variable mode: sizes", () => {
		test("the mono's slot is variant-sized (aarch64 frame allocation)", () => {
			const body = (annotation: string) => `
import System

mv enum Res {
	case err(string message)
	case ok(int count)
}

pub func main = (Init init) {
	var ${annotation} r = Res.ok(2)
	var t = 0
	if r == Res.ok(2) { t = 1 }
	Console.write(t.to_string())
}
`;
			// Same program, base vs case annotation: the case local's frame slot
			// is tag + int (16) where the base local is tag + max payload (24) —
			// the enum frame shrinks by 16 (local + construction temp) and the
			// value copy shrinks from three words to two.
			const base_parsed = parse_raw(body("Res"), { arch: "aarch64" });
			expect(base_parsed.errors).toEqual([]);
			const base_code = build(base_parsed.root, { arch: "aarch64" }).code;
			const mono_parsed = parse_raw(body("Res.ok"), { arch: "aarch64" });
			expect(mono_parsed.errors).toEqual([]);
			const mono_code = build(mono_parsed.root, { arch: "aarch64" }).code;
			// Frame sizes are read from main alone: the library's own functions
			// have frames of every size.
			const main_of = (code: string) => {
				const start = code.indexOf("\n_main:\n");
				const end = code.indexOf(".p2align", start);
				return code.slice(start, end < 0 ? undefined : end);
			};
			expect(main_of(base_code)).toContain("sub sp, sp, #112\n");
			expect(main_of(mono_code)).toContain("sub sp, sp, #96\n");
			expect(main_of(mono_code)).not.toContain("sub sp, sp, #112\n");
			// The base copies tag + 2 payload words; the mono copies tag + 1.
			expect(main_of(base_code)).toContain(
				"ldr x3, [x0, #8]\nstr x3, [x1, #8]\nldr x3, [x0, #16]\n",
			);
			expect(main_of(mono_code)).toContain("ldr x3, [x0, #8]\nstr x3, [x1, #8]\nmov x0, #0\n");
			expect(main_of(mono_code)).not.toContain("ldr x3, [x0, #16]\n");
		});

		test("container stride follows the case size (C sizeof)", () => {
			const input = `
import System

mv enum Item {
	case missing
	case small(int id)
	case big(int id, string tag, int extra)
}

pub func main = (Init init) {
	var List<Item.small> l = List()
	l.push(Item.small(1))
	Console.write(l.length.to_string())
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			// The List<Item.small> mono strides at 16 (tag + int), not the base
			// enum's 32 (tag + {int, string, int} max payload). The mono's tag
			// constant carries the ORIGINAL case index (1).
			expect(result.headers).toContain("typedef enum { Item__small_small = 1 } Item__small_tag;");
			expect(result.headers).toContain("} Item__small;");
			expect(result.code).toContain("sizeof(Item__small)");
			expect(result.code).not.toContain("sizeof(Item)");
		});
	});

	describe("enum variable mode: errors", () => {
		test("a different case cannot construct into a case-typed slot", () => {
			const input = `
import System

mv enum Res {
	case err(string message)
	case ok(int count)
}

func main_body = (out int) {
	var Res.ok r = Res.err("boom")
	return 0
}

pub func main = (Init init) {
	Console.write("ok")
}
`;
			const parsed = parse_raw(input, { arch: "aarch64" });
			const result = build(parsed.root, { arch: "aarch64" });
			const errors = [...parsed.errors, ...(result.errors ?? [])];
			expect(errors.length).toBeGreaterThan(0);
			expect(errors[0].message).toContain("Type mismatch");
		});

		test("an unknown case is rejected", () => {
			const input = `
import System

mv enum Res {
	case ok(int count)
}

func main_body = (out int) {
	var Res.nope r = Res.ok(1)
	return 0
}

pub func main = (Init init) {
	Console.write("ok")
}
`;
			const parsed = parse_raw(input, { arch: "aarch64" });
			const result = build(parsed.root, { arch: "aarch64" });
			const errors = [...parsed.errors, ...(result.errors ?? [])];
			expect(errors.length).toBeGreaterThan(0);
			expect(errors[0].message).toContain("has no case 'nope'");
		});

		test("a base-typed value cannot flow into a case-typed slot", () => {
			const input = `
import System

mv enum Res {
	case err(string message)
	case ok(int count)
}

func make = (out Res) {
	return Res.ok(5)
}

func main_body = (out int) {
	var Res base = make()
	var Res.ok r = base
	return 0
}

pub func main = (Init init) {
	Console.write("ok")
}
`;
			const parsed = parse_raw(input, { arch: "aarch64" });
			const result = build(parsed.root, { arch: "aarch64" });
			const errors = [...parsed.errors, ...(result.errors ?? [])];
			expect(errors.length).toBeGreaterThan(0);
			expect(errors[0].message).toContain("Type mismatch");
		});

		test("case type on a generic enum resolves through its mono", () => {
			// PERF_PLAN remainder 13(2): `Option<int>.some` — the generic mono
			// (`Option_int`) materializes first, then the case mono over it
			// (`Option_int__some`), whose single case carries the ORIGINAL
			// declaration index as its tag.
			const input = `
import System

pub enum Option<T> {
	case none
	case some(T value)
}

pub func main = (Init init) {
	var Option<int>.some o = Option.some(1)
	Console.write("\\{o == .some(1)}")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
		});

		test("a case-mono name collision with a declared type is rejected", () => {
			const input = `
import System

mv enum Res {
	case err(string message)
	case ok(int count)
}

struct Res__ok {
	var int x = 0
}

func main_body = (out int) {
	var Res.ok r = Res.ok(1)
	return 0
}

pub func main = (Init init) {
	Console.write("ok")
}
`;
			const parsed = parse_raw(input, { arch: "aarch64" });
			const result = build(parsed.root, { arch: "aarch64" });
			const errors = [...parsed.errors, ...(result.errors ?? [])];
			expect(errors.length).toBeGreaterThan(0);
			expect(errors[0].message).toContain("collides");
		});
	});
});
