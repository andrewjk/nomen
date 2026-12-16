import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("local_enums");

// Enums, bitsets and compile-time reflection/generation declared inside a
// function body. Same-named types in sibling bodies are relabelled apart
// (`f_Tag`), and a body-scope `#for` of declarations generates them like a
// file-scope one: the tests below repeat type names on purpose.

describe("body-scope declaration generation", () => {
	batch.test(
		"a #for over an enum's cases generates one function per case",
		`
enum Shape {
	case circle
	case square
}

#for c of META.info(Shape).cases {
	func describe_#{c.name} = (out string) {
		return "shape: " + c.name
	}
}

Console.write(describe_circle() + " " + describe_square())
`,
		"local_enum_case_functions",
		"shape: circle shape: square",
	);

	batch.test(
		"a #for over a table generates an enum per entry",
		`
#for w of ["x", "y"] {
	enum E_#{w} {
		case on(int v)
		case off
	}
}

func read_x = (E_x e, out string) {
	match e {
		case .on(v) { return "x:" + v.to_string() }
		case .off { return "x:off" }
	}
}

Console.write(read_x(E_x.on(7)) + " " + read_x(E_x.off))
`,
		"local_enum_generated",
		"x:7 x:off",
	);

	batch.test(
		"a second body generates the same enum names",
		`
#for w of ["x", "y"] {
	enum E_#{w} {
		case a
		case b
	}
}

Console.write("\\{E_x.a == E_x.b} \\{E_y.b == E_y.b}")
`,
		"local_enum_generated_again",
		"false true",
	);

	batch.test(
		"a #for over tagged types generates an extend per type",
		`
@entity
struct User {
	var int count
}

@entity
struct Order {
	var int count
}

#for t of META.types_with("entity") {
	extend struct #{t.name} {
		func label = (self, out string) {
			return t.name + "=" + self.count.to_string()
		}
	}
}

Console.write(User(1).label() + " " + Order(2).label())
`,
		"local_enum_generated_extend",
		"User=1 Order=2",
	);
});

describe("body-declared enums", () => {
	batch.test(
		"a Hashable enum keys a Map",
		`
mv enum Tag: Hashable, Equatable {
	case name(string s)
	case none
}

var t = Map<Tag, int>()
t.set(Tag.name("a"), 5)
t.set(Tag.none, 6)
Console.write("\\{t.length} \\{t.get_or(Tag.name("a"), 0)} \\{t.get_or(Tag.none, 0)}")
`,
		"local_enum_hash_map",
		"2 5 6",
	);

	batch.test(
		"another body's Hashable enum of the same name keys a Set",
		`
enum Tag: Hashable, Equatable {
	case red
	case green(int n)
}

var s = Set<Tag>()
s.add(Tag.red)
s.add(Tag.green(2))
s.add(Tag.red)
Console.write("\\{s.length} \\{s.has(Tag.green(2))} \\{s.has(Tag.green(3))}")
`,
		"local_enum_hash_set",
		"2 true false",
	);

	batch.test(
		"a payload names this body's struct",
		`
mv struct Rec {
	mv string name
	var int id
}

mv enum RecRes {
	case found(Rec rec)
	case miss
}

var r = RecRes.found(Rec("x", 1))
match r {
	case .found(rec) -> Console.write("\\{rec.name}\\{rec.id}")
	case .miss -> Console.write("miss")
}
`,
		"local_enum_struct_payload",
		"x1",
	);

	batch.test(
		"a payload names another body's same-named struct",
		`
struct Rec {
	var int a
	var int b
}

enum RecRes {
	case found(Rec rec)
	case miss
}

const r = RecRes.found(Rec(3, 4))
match r {
	case .found(rec) -> Console.write("\\{rec.a + rec.b}")
	case .miss -> Console.write("miss")
}
`,
		"local_enum_struct_payload_again",
		"7",
	);

	batch.test(
		"Array.with takes its element type from an enum case",
		`
enum Tag {
	case a
	case b
}

var arr = Array.with(Tag.a, 2)
arr.set(0, Tag.b)
Console.write("\\{arr.at(0) == Tag.b} \\{arr.at(1) == Tag.a}")
`,
		"local_enum_array_with",
		"true true",
	);

	batch.test(
		"a local function returns an array of nullable enums",
		`
enum Color {
	case red
	case green
}

func make = (out Array<Color?>) {
	return [Color.green, null]
}

const cs = make()
Console.write("\\{cs.at_or(0, null) == Color.green} \\{cs.at_or(1, Color.red) == null}")
`,
		"local_enum_nullable_array_return",
		"true true",
	);

	batch.test(
		"a second body's same-named enum in a List",
		`
enum Color {
	case red
	case green
}

var lc = List<Color?>()
lc.push(Color.green)
lc.push(null)
const carr = lc.to_array()
Console.write("\\{carr.at_or(0, null) == Color.green} \\{carr.at_or(1, Color.red) == null}")
`,
		"local_enum_nullable_list",
		"true true",
	);
});

describe("body-declared reflection", () => {
	batch.test(
		"derived to_string names the struct as written",
		`
struct Point: Stringable, Equatable, Hashable {
	var int x
	var int y
}

const p = Point(1, 2)
Console.write("\\{p.to_string()} \\{p == Point(1, 2)} \\{p.hash() == Point(1, 2).hash()}")
`,
		"local_reflect_to_string",
		"Point(x=1, y=2) true true",
	);

	batch.test(
		"another body's same-named struct derives its own to_string",
		`
mv struct Point: Stringable {
	mv string name
}

const p = Point("a")
Console.write(p.to_string())
`,
		"local_reflect_to_string_again",
		"Point(name=a)",
	);

	batch.test(
		"a library generic reflects over a body struct",
		`
import System::Text

pub func main = () {
	mv struct Person {
		mv string name = ""
		var int age = 0
	}
	var p = Person()
	json_decode_into("{\\"name\\":\\"Ada\\",\\"age\\":36}", ref p)
	Console.write(json_encode(ref p))
}
`,
		"local_reflect_json",
		`{"name":"Ada","age":36}`,
		{ raw: true },
	);

	batch.test(
		"another body's same-named struct reflects too",
		`
import System::Text

pub func main = () {
	mv struct Person {
		var int id = 0
	}
	var p = Person()
	json_decode_into("{\\"id\\":7}", ref p)
	Console.write(json_encode(ref p))
}
`,
		"local_reflect_json_again",
		`{"id":7}`,
		{ raw: true },
	);
});
