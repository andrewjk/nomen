import { output_batch } from "./output_batch";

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
