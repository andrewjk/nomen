import { output_batch } from "./output_batch";

const batch = output_batch("list_of_results");

// Containers of `T ! E` results, whose errors can own memory. Run under
// --audit.
batch.test(
	"results pushed into a list",
	`
mv error Bad {
	case oops
	case why(string s)
}
mv struct Out {
	mv string name
}
func get = (int n, out Out ! Bad) {
	if n < 0 {
		return .why("neg\\{n}")
	}
	return Out("o\\{n}")
}
func num = (int n, out int ! Bad) {
	if n < 0 { return .oops }
	return n
}
var list = List<Out ! Bad>()
list.push(get(1))
list.push(get(-2))
const r = get(3)
list.push(mv r)
for x of list {
	match x {
		case .ok(v) -> Console.write_line(v.name)
		case .fail(e) -> Console.write_line("fail")
	}
}
var ns = List<int ! Bad>()
ns.push(num(4))
ns.push(num(-4))
Console.write_line("\\{list.length} \\{ns.length} \\{ns.at(0) !! 9}")
`,
	"push",
	"o1\nfail\no3\n3 2 4\n",
	{ audit: true, js: true },
);

batch.test(
	"a list of results is copied, set and popped",
	`
mv error Bad {
	case oops
	case why(string s)
}
mv struct Box2 {
	mv string tag
	mv List<string ! Bad> items
}
func get = (int n, out string ! Bad) {
	if n < 0 {
		return .why("neg\\{n}")
	}
	return "s\\{n}"
}
func all = (int n, out List<string ! Bad>) {
	var out_list = List<string ! Bad>()
	for i of 0..n {
		out_list.push(get(i - 2))
	}
	return out_list
}
func count = (List<string ! Bad> xs, out int) {
	var n = 0
	for x of xs {
		match x {
			case .ok(v) -> n += v.length
			case .fail(e) -> n += 100
		}
	}
	return n
}
var a = all(9)
Console.write_line("\\{count(a)} \\{a.length}")
const c = a.copy()
a.push(.ok("lit"))
if a.length > 1 {
	a.set(0, .fail(.oops))
}
if a.length > 0 {
	const _p = a.pop()
}
Console.write_line("\\{count(a)} \\{count(c)}")
`,
	"edit",
	"214 9\n214 214\n",
	{ audit: true, js: true },
);

batch.test(
	"a list of results in a struct",
	`
mv error Bad {
	case oops
	case why(string s)
}
mv struct Box2 {
	mv string tag
	mv List<string ! Bad> items
}
func get = (int n, out string ! Bad) {
	if n < 0 {
		return .why("neg\\{n}")
	}
	return "s\\{n}"
}
func all = (int n, out List<string ! Bad>) {
	var out_list = List<string ! Bad>()
	for i of 0..n {
		out_list.push(get(i - 2))
	}
	return out_list
}
func count = (List<string ! Bad> xs, out int) {
	var n = 0
	for x of xs {
		match x {
			case .ok(v) -> n += v.length
			case .fail(e) -> n += 100
		}
	}
	return n
}
const b = Box2("t\\{1}", all(3))
Console.write_line("\\{b.tag} \\{count(b.items)}")
`,
	"field",
	"t1 202\n",
	{ audit: true, js: true },
);

batch.test(
	"an error that owns a string is read back from the list",
	`
mv error Bad {
	case oops
	case why(string s)
}
mv struct Box2 {
	mv string tag
	mv List<string ! Bad> items
}
func get = (int n, out string ! Bad) {
	if n < 0 {
		return .why("neg\\{n}")
	}
	return "s\\{n}"
}
func all = (int n, out List<string ! Bad>) {
	var out_list = List<string ! Bad>()
	for i of 0..n {
		out_list.push(get(i - 2))
	}
	return out_list
}
func count = (List<string ! Bad> xs, out int) {
	var n = 0
	for x of xs {
		match x {
			case .ok(v) -> n += v.length
			case .fail(e) -> n += 100
		}
	}
	return n
}
const a = all(3)
for x of a {
	match x {
		case .ok(v) -> Console.write_line(v)
		case .fail(e) {
			match e {
				case .oops -> Console.write_line("oops")
				case .why(s) -> Console.write_line(s)
			}
		}
	}
}
`,
	"read",
	"neg-2\nneg-1\ns0\n",
	{ audit: true, js: true },
);

batch.test(
	"a map of results",
	`
mv error Bad {
	case oops
	case why(string s)
}
mv struct Box2 {
	mv string tag
	mv List<string ! Bad> items
}
func get = (int n, out string ! Bad) {
	if n < 0 {
		return .why("neg\\{n}")
	}
	return "s\\{n}"
}
func all = (int n, out List<string ! Bad>) {
	var out_list = List<string ! Bad>()
	for i of 0..n {
		out_list.push(get(i - 2))
	}
	return out_list
}
func count = (List<string ! Bad> xs, out int) {
	var n = 0
	for x of xs {
		match x {
			case .ok(v) -> n += v.length
			case .fail(e) -> n += 100
		}
	}
	return n
}
var m = Map<string, int ! Bad>()
m.set("k", .fail(.why("m\\{3}")))
m.set("j", .ok(4))
Console.write_line("\\{m.length}")
`,
	"map",
	"2\n",
	{ audit: true, js: true },
);

batch.test(
	"!! on a result read from a list",
	`
mv error Bad {
	case oops
	case why(string s)
}
mv struct Pt {
	mv string x
}
func get = (int n, out string ! Bad) {
	if n < 0 {
		return .why("w\\{n}")
	}
	return "s\\{n}"
}
func gp = (int n, out Pt ! Bad) {
	if n < 0 {
		return .why("w\\{n}")
	}
	return Pt("p\\{n}")
}
func run = (out ! Bad) {
	var a = List<string ! Bad>()
	a.push(get(1))
	a.push(get(-2))
	var b = List<Pt ! Bad>()
	b.push(gp(1))
	b.push(gp(-2))
	const s = a.at_or(0, .ok("z")) !! "none"
	const t = a.at_or(1, .ok("z")) !! "none"
	const u = a.at_or(9, .ok("z")) !! "none"
	Console.write_line("\\{s} \\{t} \\{u}")
}
match run() {
	case .ok -> Console.write_line("ok")
	case .fail(_) -> Console.write_line("f")
}
`,
	"or",
	"s1 none z\nok\n",
	{ audit: true, js: true },
);

batch.test(
	"!! on a list read, as an argument",
	`
mv error Bad {
	case oops
	case why(string s)
}
mv struct Pt {
	mv string x
}
func get = (int n, out string ! Bad) {
	if n < 0 {
		return .why("w\\{n}")
	}
	return "s\\{n}"
}
func gp = (int n, out Pt ! Bad) {
	if n < 0 {
		return .why("w\\{n}")
	}
	return Pt("p\\{n}")
}
func run = (out ! Bad) {
	var a = List<string ! Bad>()
	a.push(get(1))
	a.push(get(-2))
	var b = List<Pt ! Bad>()
	b.push(gp(1))
	b.push(gp(-2))
	Console.write_line(a.at_or(0, .ok("z")) !! "none")
	Console.write_line(a.at_or(1, .ok("z")) !! "none")
}
match run() {
	case .ok -> Console.write_line("ok")
	case .fail(_) -> Console.write_line("f")
}
`,
	"or_arg",
	"s1\nnone\nok\n",
	{ audit: true, js: true },
);

batch.test(
	"! on a result read from a list",
	`
mv error Bad {
	case oops
	case why(string s)
}
mv struct Pt {
	mv string x
}
func get = (int n, out string ! Bad) {
	if n < 0 {
		return .why("w\\{n}")
	}
	return "s\\{n}"
}
func gp = (int n, out Pt ! Bad) {
	if n < 0 {
		return .why("w\\{n}")
	}
	return Pt("p\\{n}")
}
func run = (out ! Bad) {
	var a = List<string ! Bad>()
	a.push(get(1))
	a.push(get(-2))
	var b = List<Pt ! Bad>()
	b.push(gp(1))
	b.push(gp(-2))
	const s = a.at_or(0, .ok("z"))!
	Console.write_line(s)
	const t = a.at_or(1, .ok("z"))!
	Console.write_line(t)
}
match run() {
	case .ok -> Console.write_line("ok")
	case .fail(_) -> Console.write_line("f")
}
`,
	"bang",
	"s1\nf\n",
	{ audit: true, js: true },
);

batch.test(
	"!! on a list read of owning structs",
	`
mv error Bad {
	case oops
	case why(string s)
}
mv struct Pt {
	mv string x
}
func get = (int n, out string ! Bad) {
	if n < 0 {
		return .why("w\\{n}")
	}
	return "s\\{n}"
}
func gp = (int n, out Pt ! Bad) {
	if n < 0 {
		return .why("w\\{n}")
	}
	return Pt("p\\{n}")
}
func run = (out ! Bad) {
	var a = List<string ! Bad>()
	a.push(get(1))
	a.push(get(-2))
	var b = List<Pt ! Bad>()
	b.push(gp(1))
	b.push(gp(-2))
	const p = b.at_or(0, .ok(Pt("z"))) !! Pt("d")
	const q = b.at_or(1, .ok(Pt("z"))) !! Pt("d")
	Console.write_line("\\{p.x} \\{q.x}")
}
match run() {
	case .ok -> Console.write_line("ok")
	case .fail(_) -> Console.write_line("f")
}
`,
	"or_struct",
	"p1 d\nok\n",
	{ audit: true, js: true },
);

batch.test(
	"! on a list read of owning structs",
	`
mv error Bad {
	case oops
	case why(string s)
}
mv struct Pt {
	mv string x
}
func get = (int n, out string ! Bad) {
	if n < 0 {
		return .why("w\\{n}")
	}
	return "s\\{n}"
}
func gp = (int n, out Pt ! Bad) {
	if n < 0 {
		return .why("w\\{n}")
	}
	return Pt("p\\{n}")
}
func run = (out ! Bad) {
	var a = List<string ! Bad>()
	a.push(get(1))
	a.push(get(-2))
	var b = List<Pt ! Bad>()
	b.push(gp(1))
	b.push(gp(-2))
	const p = b.at_or(0, .ok(Pt("z")))!
	Console.write_line(p.x)
	const q = b.at_or(1, .ok(Pt("z")))!
	Console.write_line(q.x)
}
match run() {
	case .ok -> Console.write_line("ok")
	case .fail(_) -> Console.write_line("f")
}
`,
	"bang_struct",
	"p1\nf\n",
	{ audit: true, js: true },
);
