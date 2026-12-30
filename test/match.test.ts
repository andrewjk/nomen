import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import { set_prune_c_functions_enabled } from "../src/build_c/prune_c_functions.ts";
import parse from "../src/parse.ts";
import { output_batch } from "./output_batch.ts";
import parse_with_imports from "./parse_with_imports.ts";
import test_error from "./test_error.ts";

const batch = output_batch("match");

// Match is exhaustive: enums must cover all cases, other types require else

// BUILD
describe("match build", () => {
	batch.test(
		"match single case",
		`
var x = 5
match x {
	case 5 {
		Console.write("five")
	}
	case _ {
		Console.write("other")
	}
}
`,
		"match_single",
		"five",
	);

	batch.test(
		"a constant case matches any integer type it fits",
		`
const FIVE = 5
func name_of = (int32 x, out string) {
	return match x {
		case -7 -> "minus seven"
		case 3, 4 -> "three or four"
		case FIVE -> "five"
		case 1 << 20 -> "big"
		case _ -> "other"
	}
}
const uint8 byte = 200
match byte {
	case 200 {
		Console.write("200 ")
	}
	case _ {
	}
}
const uint64 top = 1 << 63
match top {
	case 0x8000000000000000 {
		Console.write("top ")
	}
	case _ {
	}
}
Console.write("\\{name_of(-7)} \\{name_of(4)} \\{name_of(5)} \\{name_of(1048576)} \\{name_of(9)}")
`,
		"match_constant_width",
		"200 top minus seven three or four five big other",
	);

	batch.test(
		"match single case not matched",
		`
var x = 3
var int result = 0
match x {
	case 5 {
		result = 1
	}
	case _ {
		result = 0
	}
}
Console.write("\\{result}")
`,
		"match_not_matched",
		"0",
	);

	batch.test(
		"match multiple cases first matches",
		`
var x = 5
match x {
	case 5 {
		Console.write("five")
	}
	case 10 {
		Console.write("ten")
	}
	case 15 {
		Console.write("fifteen")
	}
	case _ {
		Console.write("other")
	}
}
`,
		"match_first",
		"five",
	);

	batch.test(
		"match multiple cases second matches",
		`
var x = 10
match x {
	case 5 {
		Console.write("five")
	}
	case 10 {
		Console.write("ten")
	}
	case 15 {
		Console.write("fifteen")
	}
	case _ {
		Console.write("other")
	}
}
`,
		"match_second",
		"ten",
	);

	batch.test(
		"match multiple cases third matches",
		`
var x = 15
match x {
	case 5 {
		Console.write("five")
	}
	case 10 {
		Console.write("ten")
	}
	case 15 {
		Console.write("fifteen")
	}
	case _ {
		Console.write("other")
	}
}
`,
		"match_third",
		"fifteen",
	);

	batch.test(
		"match with else branch",
		`
var x = 99
match x {
	case 5 {
		Console.write("five")
	}
	case _ {
		Console.write("other")
	}
}
`,
		"match_else",
		"other",
	);

	batch.test(
		"match expression",
		`
var x = 2
const y = match x {
	case 1 -> "one"
	case 2 -> "two"
	case 3 -> "three"
	case _ -> "other"
}
Console.write(y)
`,
		"match_expression",
		"two",
	);

	batch.test(
		"match expression else branch",
		`
var x = 99
const y = match x {
	case 1 -> "one"
	case 2 -> "two"
	case _ -> "other"
}
Console.write(y)
`,
		"match_expression_else",
		"other",
	);

	batch.test(
		"match with variable assignment",
		`
var int x = 10
var int result = 0
match x {
	case 5 {
		result = 1
	}
	case 10 {
		result = 2
	}
	case 15 {
		result = 3
	}
	case _ {
		result = 0
	}
}
Console.write("\\{result}")
`,
		"match_var_assign",
		"2",
	);

	batch.test(
		"match nested",
		`
var int x = 3
var int y = 7
var int result = 0
match x {
	case 3 {
		match y {
			case 7 {
				result = 1
			}
			case _ {
				result = 2
			}
		}
	}
	case _ {
		result = 0
	}
}
Console.write("\\{result}")
`,
		"match_nested",
		"1",
	);

	batch.test(
		"match inside for loop",
		`
var int result = 0
for i of 0..5 {
	match i {
		case 2 {
			result = result + 10
		}
		case 3 {
			result = result + 20
		}
		case _ {
			result = result + 1
		}
	}
}
Console.write("\\{result}")
`,
		"match_in_for",
		"33",
	);

	batch.test(
		"match expression with int result",
		`
const x = 3
const y = match x {
	case 1 -> 10
	case 2 -> 20
	case 3 -> 30
	case _ -> 0
}
Console.write("\\{y}")
`,
		"match_int_expression",
		"30",
	);

	batch.test(
		"match with 0 and 1 values",
		`
var int x = 1
var int result = 0
match x {
	case 1 {
		result = 1
	}
	case 0 {
		result = 2
	}
	case _ {
		result = 3
	}
}
Console.write("\\{result}")
`,
		"match_01",
		"1",
	);

	batch.test(
		"match with negative values",
		`
var int x = -1
var int result = 0
match x {
	case -1 {
		result = 1
	}
	case 0 {
		result = 2
	}
	case _ {
		result = 3
	}
}
Console.write("\\{result}")
`,
		"match_negative",
		"1",
	);

	batch.test(
		"match with expression case values",
		`
var int x = 5
var int result = 0
match x {
	case 2 + 3 {
		result = 1
	}
	case _ {
		result = 2
	}
}
Console.write("\\{result}")
`,
		"match_expr_case",
		"1",
	);

	batch.test(
		"match on enum",
		`
enum Direction {
  case north
  case south
  case east
  case west
}

var direction = Direction.south
match direction {
	case .north {
		Console.write("north")
	}
	case .south {
		Console.write("south")
	}
	case _ {
		Console.write("other")
	}
}
`,
		"match_enum",
		"south",
	);

	batch.test(
		"match on enum as expression",
		`
enum Direction {
  case north
  case south
}

var direction = Direction.north
const label = match direction {
	case .north -> "N"
	case .south -> "S"
	case _ -> "?"
}
Console.write(label)
`,
		"match_enum_expr",
		"N",
	);

	batch.test(
		"match on bool",
		`
var bool flag = true
match flag {
	case true {
		Console.write("yes")
	}
	case false {
		Console.write("no")
	}
}
`,
		"match_bool",
		"yes",
	);

	test("match on enum C output", () => {
		const input = `
enum Direction {
  case north
  case south
}

func main = () {
  var direction = Direction.north
  match direction {
    case .north {
      Console.write("north")
    }
    case .south {
      Console.write("south")
    }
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
		expect(result.code).toContain("switch");
		expect(result.code).toContain("Direction_north");
		expect(result.code).toContain("Direction_south");
	});

	batch.test(
		"match associated-data extraction (enum with data)",
		`
enum Len {
  case auto
  case fixed(int pixels)
}

var Len w = Len.fixed(50)
var int n = match w {
  case .fixed(x) -> x
	case _ -> 0
}
Console.write("\\{n}")
`,
		"match_associated_data_extract",
		"50",
	);

	batch.test(
		"match associated-data extraction, multiple cases",
		`
enum Shape {
  case circle(int radius)
  case rect(int width, int height)
}

var Shape s = Shape.rect(10, 20)
var int area = match s {
  case .circle(r) -> 3 * r * r
  case .rect(w, h) -> w * h
}
Console.write("\\{area}")
`,
		"match_associated_data_multi",
		"200",
	);

	// Regression: a match-as-expression whose branches return string
	// interpolations used to emit the hoisted interpolation temp AFTER the
	// assignment target (`m = char* _param_0 = ...`) — a declaration
	// mid-expression, which clang rejects with `expected expression`. The
	// temps must hoist before the branch's assignment (both backends).
	batch.test(
		"match-as-expression with interpolated string branches",
		`
mv enum Result {
  case ok(int value)
  case fail(string message)
}

var Result r = .ok(5)
const m = match r {
	case .ok(n) -> "ok \\{n}"
	case .fail(e) -> "err \\{e}"
}
Console.write(m)
Console.write("\\n")

var Result r2 = .fail("bad")
const m2 = match r2 {
	case .ok(n) -> "ok \\{n}"
	case .fail(e) -> "err \\{e}"
}
Console.write(m2)
Console.write("\\n")
`,
		"match_expr_interp",
		"ok 5\nerr bad\n",
	);

	batch.test(
		"match-as-expression with multiple interpolations per branch",
		`
mv enum Result {
  case ok(int value)
  case fail(string message)
}

var Result r = .ok(5)
const m = match r {
	case .ok(n) -> "ok \\{n} \\{n + 1}"
	case .fail(e) -> "err \\{e}"
}
Console.write(m)
Console.write("\\n")
`,
		"match_expr_multi_interp",
		"ok 5 6\n",
	);

	batch.test(
		"match-as-expression with interpolated string on a simple enum",
		`
enum Direction {
  case north
  case south
}

var Direction d = .north
const m = match d {
	case .north -> "N \\{1}"
	case .south -> "S \\{2}"
}
Console.write(m)
Console.write("\\n")
`,
		"match_expr_simple_interp",
		"N 1\n",
	);

	// `return match` with interpolation branches: the chosen branch's value
	// must survive the branch's auto-free of the hoisted interpolation temp
	// (which clobbers x0) and reach the caller without leaking the owned
	// original (per-branch join normalization, no join-point strdup).
	batch.test(
		"return match with interpolated string branches",
		`
mv enum Result {
  case ok(int value)
  case fail(string message)
}

func describe = (Result r, out string) {
    return match r {
        case .ok(n) -> "ok \\{n}"
        case .fail(e) -> "err \\{e}"
    }
}

Console.write(describe(.ok(7)))
Console.write("\\n")
Console.write(describe(.fail("nope")))
Console.write("\\n")
`,
		"match_return_interp",
		"ok 7\nerr nope\n",
	);

	// Mixed literal + interpolation branches: the literal branch dominates the
	// match type's is_static merge, so auto_free used to skip the variable and
	// the interpolation branch's heap result leaked (C: audit LEAK; aarch64:
	// the literal branch's rodata pointer was freed at exit → SIGABRT). The
	// join is now normalized per-branch: non-owned branch values are strdup'd
	// and the variable owns its result uniformly.
	batch.test(
		"match-as-expression with mixed literal and interpolated string branches",
		`
mv enum Result {
  case ok(int value)
  case fail(string message)
}

var Result r = .ok(5)
const m = match r {
	case .ok(n) -> "ok \\{n}"
	case .fail -> "err"
}
Console.write(m)
Console.write("\\n")

var Result r2 = .fail("bad")
const m2 = match r2 {
	case .ok(n) -> "ok \\{n}"
	case .fail -> "err"
}
Console.write(m2)
Console.write("\\n")
`,
		"match_expr_mixed_interp_literal",
		"ok 5\nerr\n",
	);

	// Same mixed join with the literal branch FIRST (the is_static merge is
	// last-branch-wins, so this order infers a non-static type instead — both
	// orders must produce an owned, freed-once result).
	batch.test(
		"match-as-expression with mixed literal-first string branches",
		`
mv enum Result {
  case ok(int value)
  case fail(string message)
}

var Result r = .ok(5)
const m = match r {
	case .fail -> "err"
	case .ok(n) -> "ok \\{n}"
}
Console.write(m)
Console.write("\\n")

var Result r2 = .fail("bad")
const m2 = match r2 {
	case .fail -> "err"
	case .ok(n) -> "ok \\{n}"
}
Console.write(m2)
Console.write("\\n")
`,
		"match_expr_mixed_literal_first",
		"ok 5\nerr\n",
	);

	// A mixed join (literal + interpolation branches) returned from a
	// function: the join is normalized per-branch (non-owned values strdup'd
	// into the join slot) and the owned result returned directly on both
	// backends.
	batch.test(
		"return match with mixed literal + interpolated string branches",
		`
mv enum Result {
  case ok(int value)
  case fail(string message)
}

func describe = (Result r, out string) {
    return match r {
        case .ok(n) -> "ok \\{n}"
        case .fail -> "err"
    }
}

Console.write(describe(.ok(7)))
Console.write("\\n")
Console.write(describe(.fail("nope")))
Console.write("\\n")
`,
		"match_return_mixed",
		"ok 7\nerr\n",
	);

	// Assigning a wide (multi-word) enum value to a struct field must
	// struct-copy the full value, not just store the RHS temp's address;
	// otherwise matching the field reads a garbage tag.
	batch.test(
		"match on struct field that is an enum with data",
		`
enum Len {
  case auto
  case fixed(int pixels)
}
struct LP {
  var Len width = .auto
}
var LP p = LP()
p.width = Len.fixed(50)
match p.width {
  case .auto -> Console.write("auto")
  case .fixed(n) -> Console.write("fixed \\{n}")
}
`,
		"match_field_enum_with_data",
		"fixed 50",
	);
});

// ERRORS
describe("match errors", () => {
	test("type mismatch case vs value", () => {
		const input = `
func test = (out int) {
	const x = 5
	match x {
		case "hello" {
		}
		case _ {
		}
	}
	return 0
}
`;
		const expected = [
			test_error(input, "Match case type string does not match value type int", 5, 8),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});
	test("a constant case too large for the value's type", () => {
		const errors = (type: string, value: string) =>
			parse(`
func f = (${type} x) {
	match x {
		case ${value} {
		}
		case _ {
		}
	}
}
`).errors.map((e) => e.message);
		const refused = (type: string) => [`Match case type int does not match value type ${type}`];
		expect(errors("uint8", "255")).toEqual([]);
		expect(errors("uint8", "256")).toEqual(refused("uint8"));
		expect(errors("uint8", "-1")).toEqual(refused("uint8"));
		expect(errors("int32", "1 << 31")).toEqual(refused("int32"));
	});

	test("non-exhaustive enum match", () => {
		const input = `
enum Direction {
  case north
  case south
  case east
  case west
}

func main = () {
  var direction = Direction.north
  match direction {
    case .north {
      Console.write("north")
    }
    case .south {
      Console.write("south")
    }
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Non-exhaustive match");
		expect(parsed.errors[0].message).toContain("east");
		expect(parsed.errors[0].message).toContain("west");
	});

	test("exhaustive enum match with else", () => {
		const input = `
enum Direction {
  case north
  case south
  case east
}

func main = () {
  var direction = Direction.north
  match direction {
    case .north {
      Console.write("north")
    }
  	case _ {
      Console.write("other")
    }
  }
}
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
	});

	test("non-exhaustive bool match", () => {
		const input = `
func main = () {
  var bool flag = true
  match flag {
    case true {
      Console.write("yes")
    }
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Non-exhaustive match");
		expect(parsed.errors[0].message).toContain("false");
	});

	test("exhaustive bool match", () => {
		const input = `
func main = () {
  var bool flag = true
  match flag {
    case true {
      Console.write("yes")
    }
    case false {
      Console.write("no")
    }
  }
}
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
	});

	test("int match requires else branch", () => {
		const input = `
func main = () {
  var int x = 5
  match x {
    case 1 {
      Console.write("one")
    }
    case 2 {
      Console.write("two")
    }
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Non-exhaustive match");
		expect(parsed.errors[0].message).toContain("case _");
	});

	test("enum match with full form cases", () => {
		const input = `
enum Direction {
  case north
  case south
  case east
}

func main = () {
  var direction = Direction.north
  match direction {
    case Direction.north {
      Console.write("north")
    }
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Non-exhaustive match");
		expect(parsed.errors[0].message).toContain("south");
		expect(parsed.errors[0].message).toContain("east");
	});
});

// Regression (aarch64): the match-expression branch result is stored into a
// join slot — the store must carry BOTH halves of a fat string. The join
// target is not in scoped_declarations (the arms swap the frame out), so the
// size lookup fell back to 8 and the len half was left as garbage in the
// slot; a user-function call arg reloads the pair (ptr, len) and got a
// corrupt length.
batch.test(
	"match result as user-function call arg (fat pair join)",
	`
func shout = (string msg, out string) {
	return msg + "!!"
}

var int n = 42
Console.write_line(shout(match true {
	case true -> n.to_string()
	case false -> n.to_string()
}))
`,
	"match_call_arg_pair",
	"42!!\n",
);

// Regression (C): a match on the RHS of a REASSIGNMENT lowered the C `switch`
// statement into the initializer expression position (clang: "expected
// expression"). Lower it through a join temp like the declaration path.
batch.test(
	"match as reassignment RHS (C switch statement)",
	`
var int n = 42
var string m = "x"
m = match true {
	case true -> n.to_string()
	case false -> n.to_string()
}
Console.write_line(m)
`,
	"match_reassign_join",
	"42\n",
);

// Regression (both backends): a match assigned to a SCALAR local emitted the
// C `switch` statement into expression position (invalid C), and on aarch64
// the match epilogue's scrutinee cleanup clobbered x0 so the destination
// received the taken case's tag as a byte (a stray \u0001). Both lower the
// RHS through a join temp now.
batch.test(
	"a match assigned to an int local",
	`
enum Pick {
	case one
	case two
}

func pick = (out Pick) {
	return .two
}

func main_test = (out int) {
	var n = 0
	n = match pick() {
		case .one -> 11
		case .two -> 22
	}
	return n
}

Console.write("\\{main_test()}\\n")
`,
	"match_reassign_int",
	"22\n",
);

batch.test(
	"a switch assigned to an int local",
	`
func main_test = (out int) {
	var x = 2
	var n = 0
	n = switch {
		case x > 5 -> 11
		case x > 1 -> 22
		case _ -> 0
	}
	return n
}

Console.write("\\{main_test()}\\n")
`,
	"switch_reassign_int",
	"22\n",
);

batch.test(
	"an if assigned to an int local",
	`
func main_test = (out int) {
	var n = 0
	n = if 2 > 1 -> 22 else -> 11
	return n
}

Console.write("\\{main_test()}\\n")
`,
	"if_reassign_int",
	"22\n",
);

// Regression (aarch64): a match with a CALL scrutinee assigned to a string
// local stored the scrutinee temp's address as the pair — the epilogue's
// payload cleanup clobbered x0/x1 before the store. Join the branches into a
// frame temp like the return path.
batch.test(
	"a match assigned to a string local with a call scrutinee",
	`
func load = (string path, out Result<string, string>) {
	if path == "/x" {
		return .ok("real")
	}
	return .fail("nope")
}

func main_test = (out string) {
	var label = "init"
	label = match load("/x") {
		case .ok(text) -> text
		case .fail(err) -> "missing"
	}
	return label
}

Console.write("\\{main_test()}\\n")
`,
	"match_reassign_string_call",
	"real\n",
);

batch.test(
	"a match assigned to a string field",
	`
mv struct Holder {
	mv string label
}

func main_test = (out string) {
	var h = Holder("init")
	h.label = match 1 {
		case 0 -> "zero"
		case 1 -> "one"
		case _ -> "other"
	}
	return h.label.copy()
}

Console.write("\\{main_test()}\\n")
`,
	"match_reassign_field",
	"one\n",
);

// Struct-kind destinations (value structs, mv structs, enums with data,
// nullable slots, container monos): the arms leave the value's ADDRESS (or
// handle) in x0 and the join lands through a frame temp / the join slot —
// declaration position on aarch64 used to land partial garbage (the match
// epilogue's clobbered scratch read as the copy source), and reassignment
// emitted the branch statement into expression position (C: invalid) or
// stored the clobbered x0 (aarch64).
describe("match as a struct/enum destination value", () => {
	batch.test(
		"a struct match in declaration position",
		`
struct Point {
	var int x
	var int y
}

func pick = (out Result<Point, string>) {
	return .ok(Point(3, 4))
}

func main_test = (out int) {
	var p = Point(0, 0)
	var q = match pick() {
		case .ok(pt) -> pt
		case .fail(_) -> Point(9, 9)
	}
	return q.x + q.y
}

Console.write("\\{main_test()}\\n")
`,
		"match_decl_struct",
		"7\n",
	);

	batch.test(
		"a struct match reassigned to a local",
		`
struct Point {
	var int x
	var int y
}

func pick = (out Result<Point, string>) {
	return .ok(Point(3, 4))
}

func main_test = (out int) {
	var p = Point(0, 0)
	p = match pick() {
		case .ok(pt) -> pt
		case .fail(_) -> Point(9, 9)
	}
	return p.x + p.y
}

Console.write("\\{main_test()}\\n")
`,
		"match_reassign_struct",
		"7\n",
	);

	batch.test(
		"an mv-struct match reassigned to a local",
		`
mv struct Box {
	var int value
}

func pick = (out Result<Box, string>) {
	return .ok(Box(5))
}

func main_test = (out int) {
	var b = Box(1)
	b = match pick() {
		case .ok(box) -> box
		case .fail(_) -> Box(9)
	}
	return b.value
}

Console.write("\\{main_test()}\\n")
`,
		"match_reassign_mvstruct",
		"5\n",
	);

	batch.test(
		"an enum-with-data match reassigned to a local",
		`
error LoadError {
	case timeout(int ms)
	case refused
}

func pick = (int n, out Result<int, LoadError>) {
	if n == 0 {
		return .fail(.timeout(50))
	}
	return .ok(1)
}

func main_test = (out int) {
	var e = LoadError.refused
	e = match pick(0) {
		case .ok(_) -> LoadError.refused
		case .fail(err) -> err
	}
	match e {
		case .timeout(ms) -> Console.write("timeout \\{ms}\\n")
		case .refused -> Console.write("refused\\n")
	}
	return 0
}

Console.write("\\{main_test()}\\n")
`,
		"match_reassign_enum_data",
		"timeout 50\n",
	);

	batch.test(
		"a match assigned to a scalar field",
		`
struct Holder {
	var int count
}

func main_test = (out int) {
	var h = Holder(0)
	h.count = match 1 {
		case 0 -> 10
		case 1 -> 20
		case _ -> 0
	}
	return h.count
}

Console.write("\\{main_test()}\\n")
`,
		"match_reassign_scalar_field",
		"20\n",
	);

	batch.test(
		"a match assigned to a struct field",
		`
struct Point {
	var int x
	var int y
}

struct Holder {
	var Point pt
}

func main_test = (out int) {
	var h = Holder(Point(0, 0))
	h.pt = match 1 {
		case 0 -> Point(1, 1)
		case 1 -> Point(3, 4)
		case _ -> Point(0, 0)
	}
	return h.pt.x + h.pt.y
}

Console.write("\\{main_test()}\\n")
`,
		"match_reassign_struct_field",
		"7\n",
	);

	batch.test(
		"a match assigned to a nullable scalar slot",
		`
func main_test = (out int) {
	var int? n = null
	n = match 1 {
		case 0 -> 10
		case 1 -> 20
		case _ -> 30
	}
	return n ?? -1
}

Console.write("\\{main_test()}\\n")
`,
		"match_reassign_nullable",
		"20\n",
	);

	batch.test(
		"a match assigned to a container-typed local",
		`
func main_test = (out int) {
	var l = List<int>()
	l = match 1 {
		case 0 -> List<int>()
		case 1 -> List<int>()
		case _ -> l
	}
	return l.length
}

Console.write("\\{main_test()}\\n")
`,
		"match_reassign_generic_local",
		"0\n",
	);
});

describe("match_array_literal_arms", () => {
	// A match used as a value whose arms yield arrays. The join used to take the
	// first arm's type — a literal's fixed-size stack array — so C assigned
	// brace lists (a compile error) and aarch64 read an empty array. An arm's
	// literal now yields an owned heap copy and the join is a heap `T[]`.

	batch.test(
		"try/catch arms that are array literals",
		`
import System

pub func main = () {
	const ch = Channel<int[]>(2)
	ch.send([4, 5, 6])
	ch.close()
	const a = try ch.receive() catch {
		case .closed -> [0]
		case .cancelled -> [1]
	}
	const b = try ch.receive() catch {
		case .closed -> [7, 8]
		case .cancelled -> [1]
	}
	for x of a {
		Console.write("\\{x} ")
	}
	for x of b {
		Console.write("\\{x} ")
	}
}
`,
		"match_array_literal_arms_try",
		"4 5 6 7 8 ",
		{ raw: true },
	);

	batch.test(
		"match arms of different lengths, literals and calls",
		`
import System

enum Pick {
	case one
	case two
	case three
}

func nine = (out int[]) {
	return [9]
}

func pick = (Pick p, out int[]) {
	const a = match p {
		case .one -> [1, 2, 3]
		case .two -> nine()
		case .three -> [5, 6]
	}
	return a
}

func show = (Pick p) {
	const a = match p {
		case .one -> [1, 2, 3]
		case .two -> nine()
		case .three -> [5, 6]
	}
	Console.write("\\{a.length}:")
	for x of a {
		Console.write(" \\{x}")
	}
	Console.write("; ")
}

pub func main = () {
	const p1 = Pick.one
	const p2 = Pick.two
	const p3 = Pick.three
	for x of pick(p1) {
		Console.write("\\{x} ")
	}
	for x of pick(p2) {
		Console.write("\\{x} ")
	}
	show(p1)
	show(p2)
	show(p3)
}
`,
		"match_array_literal_arms_match",
		"1 2 3 9 3: 1 2 3; 1: 9; 2: 5 6; ",
		{ raw: true },
	);
});

describe("match_call_payload_return", () => {
	// `match call() { case .ok(v) { return v } }` returns the payload of a match
	// temp. Through a `T ! E` return the Result's `.ok` takes its own copy, so the
	// temp must still free the original; through a plain `out` it moves out as-is.
	// The audit runtime flags a leak or a double free.
	const prelude = `import System

error LoadError {
	case timeout
	case offline
}

error ParseError {
	case syntax
	case corrupt
}

func single = (int n, out string ! LoadError) {
	if n == 0 {
		return .timeout
	}
	return "s".copy() + "x"
}

func composed = (int n, out string ! LoadError, ParseError) {
	if n == 0 {
		return .timeout
	}
	if n < 0 {
		return .syntax
	}
	return "c".copy() + "x"
}
`;

	const cases: Record<string, [string, string]> = {
		into_a_result: [
			`func get = (int n, out string ! LoadError) {
	match single(n) {
		case .ok(v) {
			return v
		}
		case .fail(e) {
			return e
		}
	}
}

pub func main = () {
	for n of [1, 0] {
		match get(n) {
			case .ok(v) -> Console.write_line(v)
			case .fail(e) -> Console.write_line("failed")
		}
	}
}`,
			"sx\nfailed\n",
		],
		into_a_composed_result: [
			`func get = (int n, out string ! LoadError, ParseError) {
	match composed(n) {
		case .ok(v) {
			return v
		}
		case .fail(e) {
			match e {
				case .LoadError(x) {
					return x
				}
				case .ParseError(x) {
					return x
				}
			}
		}
	}
}

pub func main = () {
	for n of [1, 0, -1] {
		match get(n) {
			case .ok(v) -> Console.write_line(v)
			case .fail(e) -> Console.write_line("failed")
		}
	}
}`,
			"cx\nfailed\nfailed\n",
		],
		into_a_plain_out: [
			`func get = (int n, out string) {
	match single(n) {
		case .ok(v) {
			return v
		}
		case .fail(e) {
			return "none"
		}
	}
}

pub func main = () {
	Console.write_line(get(1))
	Console.write_line(get(0))
}`,
			"sx\nnone\n",
		],
	};

	for (const [name, [body, out]] of Object.entries(cases)) {
		for (const arch of ["c", "aarch64"] as const) {
			batch.test(
				`${name.replaceAll("_", " ")} (${arch})`,
				`${prelude}\n${body}\n`,
				`match_call_payload_return_${name}_${arch}`,
				out,
				{ raw: true, arches: [arch] },
			);
		}
	}
});

describe("break_in_match_arm", () => {
	// C lowers a match on an int, bool or plain enum to a C `switch`, so a
	// `break` in an arm (directly, or nested in an `if` inside the arm) only
	// left the switch and the loop carried on. It now jumps past the loop.
	batch.test(
		"break in a match arm leaves the loop",
		`import System

enum Color {
	case red
	case green
	case blue
}

func direct = (out int) {
	var count = 0
	for b of 0 .. 5 {
		const v = match b {
			case 2 {
				break
			}
			case _ -> b
		}
		count += v
	}
	return count
}

func stmt_match = (out int) {
	var count = 0
	for b of 0 .. 5 {
		match b {
			case 2 {
				if count > 0 {
					break
				}
			}
			case _ {
				count += b
			}
		}
	}
	return count
}

func nested = (out int) {
	var count = 0
	for a of 0 .. 3 {
		for b of 0 .. 5 {
			const v = match b {
				case 2 {
					const w = if a == 1 {
						break
					} else {
						let 100
					}
					let w
				}
				case _ -> b
			}
			count += v
		}
	}
	return count
}

func colors = (Color[] cs, out string) {
	var seen = ""
	var i = 0
	while i < cs.length {
		match cs.at(i) {
			case .red {
				seen = seen + "r"
			}
			case .green {
				break
			}
			case .blue {
				seen = seen + "b"
			}
		}
		i += 1
	}
	return seen
}

func flag_loop = (out int) {
	var n = 0
	while true {
		match n > 3 {
			case true {
				break
			}
			case false {
				n += 1
			}
		}
	}
	return n
}

func inner_loop_in_arm = (out int) {
	var total = 0
	for a of 0 .. 3 {
		match a {
			case 1 {
				for b of 0 .. 10 {
					if b == 2 {
						break
					}
					total += 10
				}
			}
			case _ {
				total += 1
			}
		}
	}
	return total
}

func owned_in_arm = (out string) {
	var acc = ""
	for b of 0 .. 5 {
		match b {
			case 3 {
				const note = "stop at \\{b}"
				acc = acc + note
				break
			}
			case _ {
				acc = acc + "\\{b},"
			}
		}
	}
	return acc
}

pub func main = () {
	Console.write_line("\\{direct()} \\{stmt_match()} \\{nested()} \\{colors([Color.red, Color.blue, Color.green, Color.red])} \\{flag_loop()} \\{inner_loop_in_arm()} \\{owned_in_arm()}")
}
`,
		"break_in_match_arm",
		"1 1 217 rb 4 22 0,1,2,stop at 3\n",
		{ raw: true, js: true },
	);
});
