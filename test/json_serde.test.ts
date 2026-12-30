import { expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports, { parse_program } from "./parse_with_imports";

const batch = output_batch("json_serde");

// Compile-time serde in the standard library: `json_decode_into<T>` /
// `json_encode<T>` (core/System/Text/Json.nm) — reflection generates the
// per-field dispatch at compile time, so decoding goes straight into the
// typed struct with no DOM and no runtime key map. (The harness wraps these
// bodies in its own `main`, so they are plain statements.)

batch.test(
	"json serde -- flat struct round-trips through decode + encode",
	`
mv struct Person {
	mv string name = ""
	var int age = 0
	var float score = 0.0
	var bool active = false
}
var p = Person()
json_decode_into("{\\"name\\":\\"Ada\\",\\"age\\":36,\\"score\\":9.5,\\"active\\":true,\\"unknown\\":[1,2,{\\"x\\":3}]}", ref p)
Console.write_line(p.name)
Console.write_line(p.age.to_string())
Console.write_line(p.score.to_string())
Console.write_line(p.active.to_string())
Console.write_line(json_encode(ref p))
`,
	"json_serde_flat",
	"Ada\n36\n9.5\ntrue\n" + '{"name":"Ada","age":36,"score":9.5,"active":true}\n',
);

batch.test(
	"json serde -- nested structs recurse, @rename maps keys, @skip omits fields",
	`
mv struct Address {
	@rename("street_name")
	mv string street = ""
	var int zip = 0
	@skip
	mv string cache = ""
}
mv struct Person {
	mv string name = ""
	mv Address address = Address()
}
var p = Person()
json_decode_into("{\\"name\\":\\"Ada\\",\\"address\\":{\\"street_name\\":\\"Main\\",\\"zip\\":12345,\\"cache\\":\\"ignored\\"}}", ref p)
Console.write_line(p.name + " @ " + p.address.street + " " + p.address.zip.to_string())
Console.write_line("cache=[" + p.address.cache + "]")
Console.write_line(json_encode(ref p))
`,
	"json_serde_nested",
	"Ada @ Main 12345\ncache=[]\n" + '{"name":"Ada","address":{"street_name":"Main","zip":12345}}\n',
);

batch.test(
	"json serde -- missing keys keep defaults",
	`
mv struct Partial {
	mv string name = "default"
	var int n = 7
}
var p = Partial()
json_decode_into("{\\"n\\":9}", ref p)
Console.write_line(p.name + " " + p.n.to_string())
`,
	"json_serde_defaults",
	"default 9\n",
);

batch.test(
	"json serde -- string escapes round-trip through deserialize/serialize",
	`
mv struct Msg {
	mv string text = ""
}
var m = Msg()
json_decode_into("{\\"text\\":\\"line1\\\\nline2\\"}", ref m)
Console.write_line(m.text)
Console.write_line(json_encode(ref m))
`,
	"json_serde_escapes",
	"line1\nline2\n" + '{"text":"line1\\nline2"}\n',
);

test("json serde -- checks clean for a nested struct program", () => {
	const parsed = parse_with_imports(`
mv struct Inner2 {
	var int n = 0
}
mv struct Outer2 {
	mv Inner2 inner = Inner2()
	mv string name = ""
}
var o = Outer2()
json_decode_into("{}", ref o)
Console.write_line(json_encode(ref o))
`);
	expect(parsed.errors).toEqual([]);
});

batch.test(
	"json serde -- StableList containers decode and encode",
	`
mv struct Item {
	var n = 0
	mv s = ""
}
mv struct Cart {
	@rename("lineItems")
	mv items = StableList<Item>()
	mv nums = StableList<int>()
	mv labels = StableList<string>()
}
var c = Cart()
json_decode_into("{\\"lineItems\\":[{\\"n\\":1,\\"s\\":\\"a\\"},{\\"n\\":2,\\"s\\":\\"b\\"}],\\"nums\\":[3,4,5],\\"labels\\":[\\"x\\",\\"y\\"]}", ref c)
Console.write_line("items=" + c.items.length.to_string() + " nums=" + c.nums.length.to_string() + " labels=" + c.labels.length.to_string())
Console.write_line(json_encode(ref c))
`,
	"json_serde_containers",
	'items=2 nums=3 labels=2\n{"lineItems":[{"n":1,"s":"a"},{"n":2,"s":"b"}],"nums":[3,4,5],"labels":["x","y"]}\n',
);

batch.test(
	"json serde -- nested StableList containers",
	`
mv struct Grid {
	mv cells = StableList<StableList<float>>()
}
var g = Grid()
json_decode_into("{\\"cells\\":[[1.5,2.5],[3.5]]}", ref g)
Console.write_line("rows=" + g.cells.length.to_string())
if g.cells.length > 0 {
	Console.write_line("row0=" + g.cells.at(0).length.to_string())
}
Console.write_line(json_encode(ref g))
`,
	"json_serde_nested_containers",
	'rows=2\nrow0=2\n{"cells":[[1.5,2.5],[3.5]]}\n',
);

// The pool-reuse contract: decoding into a value that already holds a
// document truncates each array to the new length (retaining the slabs)
// and refills the existing slots — the typed counterpart of JsonTree's
// reset-per-parse. Before the refill, lists APPENDED, so a second decode
// doubled them; content must now equal a fresh decode's, and the
// displaced string fields/elements must be reclaimed (the audit harness
// balances every allocation on both backends).
batch.test(
	"json serde -- repeated decode REFILLS containers in place (replaces, never appends)",
	`
mv struct Item {
	var n = 0
	mv s = ""
}
mv struct Cart {
	@rename("lineItems")
	mv items = StableList<Item>()
	mv nums = StableList<int>()
	mv labels = StableList<string>()
}
var c = Cart()
json_decode_into("{\\"lineItems\\":[{\\"n\\":1,\\"s\\":\\"a\\"},{\\"n\\":2,\\"s\\":\\"b\\"}],\\"nums\\":[3,4,5],\\"labels\\":[\\"x\\",\\"y\\"]}", ref c)
Console.write_line("first=" + json_encode(ref c))
json_decode_into("{\\"lineItems\\":[{\\"n\\":7,\\"s\\":\\"q\\"}],\\"nums\\":[8],\\"labels\\":[\\"z\\"]}", ref c)
Console.write_line("items=" + c.items.length.to_string() + " nums=" + c.nums.length.to_string() + " labels=" + c.labels.length.to_string())
Console.write_line("second=" + json_encode(ref c))
`,
	"json_serde_refill",
	'first={"lineItems":[{"n":1,"s":"a"},{"n":2,"s":"b"}],"nums":[3,4,5],"labels":["x","y"]}\n' +
		"items=1 nums=1 labels=1\n" +
		'second={"lineItems":[{"n":7,"s":"q"}],"nums":[8],"labels":["z"]}\n',
);

// A shorter second document shrinks the nested rows in place: truncate
// destroys the tail elements and retains the slabs, so the refill reuses
// the exact chunk-0 storage (a 256-slot calloc per row is never made
// twice).
batch.test(
	"json serde -- repeated decode truncates nested containers (slabs retained)",
	`
mv struct Grid {
	mv cells = StableList<StableList<float>>()
}
var g = Grid()
json_decode_into("{\\"cells\\":[[1.5,2.5,3.5],[4.5]]}", ref g)
if g.cells.length > 0 {
	Console.write_line("rows=" + g.cells.length.to_string() + " row0=" + g.cells.at(0).length.to_string())
}
json_decode_into("{\\"cells\\":[[9.0]]}", ref g)
if g.cells.length > 0 {
	Console.write_line("rows=" + g.cells.length.to_string() + " row0=" + g.cells.at(0).length.to_string())
}
Console.write_line(json_encode(ref g))
`,
	"json_serde_refill_truncate",
	'rows=2 row0=3\nrows=1 row0=1\n{"cells":[[9.0]]}\n',
);

// json_encode takes `ref T`: encoding neither consumes nor copies the
// value, so the same value encodes twice identically and stays usable —
// the mirror of `Json.stringify(ref tree, root)`.
batch.test(
	"json serde -- encode borrows the value (repeatable, value survives)",
	`
mv struct Pair2 {
	mv name = ""
	mv nums = StableList<int>()
}
var p = Pair2()
json_decode_into("{\\"name\\":\\"Ada\\",\\"nums\\":[1,2]}", ref p)
var a = json_encode(ref p)
var b = json_encode(ref p)
Console.write_line(a)
Console.write_line("same=" + (a == b).to_string())
Console.write_line("after=" + p.name + " " + p.nums.length.to_string())
`,
	"json_serde_encode_borrow",
	'{"name":"Ada","nums":[1,2]}\nsame=true\nafter=Ada 2\n',
);

// A struct local that is the function's sole return gets built in the
// caller's return buffer (NRVO) — but only when the return is its only use.
// A `ref` use inside a match ARM was invisible to the use count (arms are
// plain records, not nodes), so the local lost its slot and aarch64 linked
// against a global of its name ("Undefined symbols: theme").
batch.test(
	"decoding into a returned local inside a match arm",
	`
mv struct Theme {
	mv name = "default"
	@rename("error")
	mv failure = "#f7768e"
}

error LoadError {
	case missing
}

func source = (int n, out string ! LoadError) {
	if n == 0 {
		return .missing
	}
	return "{\\"name\\":\\"dark\\",\\"error\\":\\"#ff0000\\"}"
}

func theme_for = (int n, out Theme) {
	var theme = Theme()
	match source(n) {
		case .ok(text) {
			json_decode_into(text, ref theme)
		}
		case .fail(_) {}
	}
	return theme
}

const a = theme_for(1)
const b = theme_for(0)
Console.write_line(a.name + " " + a.failure + " " + b.name)
`,
	"json_serde_decode_in_arm",
	"dark #ff0000 default\n",
	{ js: true },
);

// The same use-count gap in a `switch` case: a returned struct local whose
// only other uses were field stores inside the cases lost its slot, and the
// link failed with "Undefined symbols: e", blamed on an unrelated function.
batch.test(
	"a returned local written only inside switch cases",
	`
mv struct Headers {
	mv names = List<string>()
}

mv struct ApiError {
	mv tag = ""
	var retryable = false
	mv headers = Headers()
}

func status_error = (int status, out ApiError) {
	var e = ApiError()
	switch {
		case status == 400 {
			e.tag = "BadRequest"
		}
		case status == 404 {
			e.tag = "NotFound"
			e.retryable = true
		}
	}
	return e
}

const a = status_error(400)
const b = status_error(404)
const c = status_error(500)
Console.write(a.tag + " " + b.tag + " [" + c.tag + "] \\{b.retryable}")
`,
	"nrvo_switch_case_use",
	"BadRequest NotFound [] true",
	{ js: true },
);

// A float is parsed where it stands by `float.parse_at`, which reports where
// it ends (no scan of the number first), at the end of the text too, and
// `-.5` / `+3` as `strtod` reads them; malformed tokens (`1.5.7`, `2e`) are
// consumed whole. The encoder writes the shortest round-trip text (`-0.0`,
// `0.30000000000000004`).
batch.test(
	"json serde -- floats: in place, at the end of the text, and malformed",
	`
mv struct P {
	mv xs = StableList<float>()
	var r = 0.0
	var k = 0
}
func show = (string text) {
	var p = P()
	json_decode_into(text, ref p)
	Console.write_line(json_encode(ref p))
}
show("{\\"xs\\":[1.5, -2.25,3e2 ,0.5e-1,7 , -0,\\t12345678.125\\n],\\"r\\":12.5,\\"k\\":3}")
show("{\\"xs\\":[1.5.7,2e,4],\\"r\\":1e,\\"k\\":9}")
show("{\\"xs\\":[-.5,+3,.25],\\"r\\":00012.50,\\"k\\":1}")
show("{\\"k\\":4,\\"r\\":0.1,\\"xs\\":[0.1,0.2,0.30000000000000004]}")
show("{\\"xs\\":[1,2.5")
show("{\\"r\\":3.75")
`,
	"json_serde_float_forms",
	[
		'{"xs":[1.5,-2.25,300.0,0.05,7.0,-0.0,12345678.125],"r":12.5,"k":3}',
		'{"xs":[1.5,2.0,4.0],"r":1.0,"k":9}',
		'{"xs":[-0.5,3.0,0.25],"r":12.5,"k":1}',
		'{"xs":[0.1,0.2,0.30000000000000004],"r":0.1,"k":4}',
		'{"xs":[1.0,2.5],"r":0.0,"k":0}',
		'{"xs":[],"r":3.75,"k":0}',
		"",
	].join("\n"),
);

batch.test(
	"json serde -- keys: spaced, escaped, and cut short",
	`
mv struct K {
	mv string name = "none"
	var n = 0
}
func show = (string text) {
	var k = K()
	json_decode_into(text, ref k)
	Console.write_line(k.name + " " + k.n.to_string())
}
show("{ \\"n\\" : 5 ,\\n\\t\\"name\\" : \\"x\\" }")
show("{\\"a\\\\\\"n\\":1,\\"n\\":2,\\"nam\\":\\"y\\",\\"name\\":\\"z\\"}")
show("{\\"n\\":3,\\"na")
show("{\\"n")
show("{\\"n\\\\")
`,
	"json_serde_key_forms",
	["x 5", "z 2", "none 3", "none 0", "none 0", ""].join("\n"),
);

// A list element its reader can't read (`0x10` or `x` for a number, `tru`
// for a bool) consumes nothing: the list loop used to read it forever. The
// decode now keeps the elements before it and stops.
batch.test(
	"json serde -- an unreadable list element stops the decode instead of hanging",
	`
import System
import System::Text

mv struct P {
	mv xs = StableList<float>()
	mv ns = StableList<int>()
	mv bs = StableList<bool>()
	mv name = ""
}

pub func main = () {
	var p = P()
	json_decode_into("{\\"xs\\":[0x10,5],\\"name\\":\\"a\\"}", ref p)
	Console.write("\\{p.xs.length} ")
	var q = P()
	json_decode_into("{\\"ns\\":[1 x],\\"bs\\":[tru]}", ref q)
	Console.write("\\{q.ns.length} \\{q.bs.length} ")
	var r = P()
	json_decode_into("{\\"bs\\":[true, false],\\"ns\\":[1,2,3],\\"name\\":\\"ok\\"}", ref r)
	Console.write("\\{r.bs.length} \\{r.ns.length} \\{r.name}")
}
`,
	"json_serde_list_no_progress",
	"1 1 0 2 3 ok",
	{ raw: true },
);

// Int and bool list elements are read by value from the list's own cursor
// (as floats are): fresh and refilled slots, every number form, the end of
// the text.
batch.test(
	"json serde -- int and bool lists: forms, refill, and cut short",
	`
mv struct Q {
	mv ns = StableList<int>()
	mv bs = StableList<bool>()
	var k = 0
}
func show = (ref Q q, string text) {
	json_decode_into(text, ref q)
	Console.write_line(json_encode(ref q))
}
var q = Q()
show(ref q, "{\\"ns\\":[1, -22,333 ,\\t4\\n,9223372036854775807,99999999999999999999,-99999999999999999999],\\"bs\\":[true,false , true],\\"k\\":1}")
show(ref q, "{\\"ns\\":[2.5,7,1e2,-0],\\"bs\\":[false],\\"k\\":2}")
show(ref q, "{\\"ns\\":[5,6,7,8,9,10,11,12],\\"bs\\":[true,true,false,true],\\"k\\":3}")
show(ref q, "{\\"bs\\":[false,true")
show(ref q, "{\\"ns\\":[4")
`,
	"json_serde_int_bool_lists",
	[
		'{"ns":[1,-22,333,4,9223372036854775807,9223372036854775807,-9223372036854775808],"bs":[true,false,true],"k":1}',
		'{"ns":[2,7,100,0],"bs":[false],"k":2}',
		'{"ns":[5,6,7,8,9,10,11,12],"bs":[true,true,false,true],"k":3}',
		'{"ns":[5,6,7,8,9,10,11,12],"bs":[false,true],"k":3}',
		'{"ns":[4],"bs":[false,true],"k":3}',
		"",
	].join("\n"),
);

batch.test(
	"json serde -- a value of another kind than its field keeps the default",
	`
mv struct Inner {
	var n = 7
}
mv struct Theme {
	mv name = "default"
	var size = 3
	var on = true
	var ratio = 1.5
	mv inner = Inner()
	mv names = StableList<string>()
	var last = 0
}
func show = (string text) {
	var t = Theme()
	json_decode_into(text, ref t)
	Console.write_line(json_encode(ref t))
}
show("{\\"name\\": 5, \\"last\\": 1}")
show("{\\"name\\": null, \\"last\\": 2}")
show("{\\"name\\": {\\"a\\": [1, \\"}\\"]}, \\"last\\": 3}")
show("{\\"size\\": \\"9\\", \\"on\\": 4, \\"ratio\\": [2.5], \\"inner\\": 5, \\"names\\": \\"x\\", \\"last\\": 4}")
show("{\\"names\\": [\\"a\\", 5, null, \\"b\\"], \\"last\\": 5}")
`,
	"json_serde_wrong_kind",
	[
		'"names":[],"last":1}',
		'"names":[],"last":2}',
		'"names":[],"last":3}',
		'"names":[],"last":4}',
		'"names":["a","","","b"],"last":5}',
	]
		.map((end) => `{"name":"default","size":3,"on":true,"ratio":1.5,"inner":{"n":7},${end}\n`)
		.join(""),
);

batch.test(
	"json serde -- List and Array fields decode, refill and shrink",
	`
mv struct Item {
	var n = 0
	mv s = ""
}

mv struct Email {
	pub var mv string from
	pub mv Array<string> to
	pub mv List<int> ns
	pub mv items = List<Item>()
	pub mv names = List<string>()
	pub mv grid = List<List<float>>()
	pub mv mixed = List<StableList<bool>>()
	pub mv other = StableList<List<string>>()
	pub var Array<int> nums = [1, 2]
	pub var bool[] flags = [true]
}

var ns = List<int>()
ns.push(4)
var e = Email(from = "a", to = ["x", "y"], ns = mv ns)
Console.write_line(json_encode(ref e))
json_decode_into("{\\"to\\":[\\"p\\",\\"q\\\\n\\",\\"r\\"],\\"ns\\":[1,2],\\"items\\":[{\\"n\\":1,\\"s\\":\\"a\\"},{\\"n\\":2}],\\"names\\":[\\"u\\"],\\"grid\\":[[1.5],[],[2,3]],\\"mixed\\":[[true],[false,true]],\\"other\\":[[\\"k\\",\\"l\\"]],\\"nums\\":[],\\"flags\\":[false,true]}", ref e)
Console.write_line(json_encode(ref e))
json_decode_into("{\\"to\\":3,\\"ns\\":[9,8,7],\\"items\\":[{\\"s\\":\\"z\\"}],\\"names\\":[\\"v\\",\\"w\\"],\\"grid\\":[[7]],\\"nums\\":[5]}", ref e)
Console.write_line(json_encode(ref e))
`,
	"json_serde_lists",
	[
		'{"from":"a","to":["x","y"],"ns":[4],"items":[],"names":[],"grid":[],"mixed":[],"other":[],"nums":[1,2],"flags":[true]}',
		'{"from":"a","to":["p","q\\n","r"],"ns":[1,2],"items":[{"n":1,"s":"a"},{"n":2,"s":""}],"names":["u"],"grid":[[1.5],[],[2.0,3.0]],"mixed":[[true],[false,true]],"other":[["k","l"]],"nums":[],"flags":[false,true]}',
		'{"from":"a","to":["p","q\\n","r"],"ns":[9,8,7],"items":[{"n":1,"s":"z"}],"names":["v","w"],"grid":[[7.0]],"mixed":[[true],[false,true]],"other":[["k","l"]],"nums":[5],"flags":[false,true]}',
	].join("\n") + "\n",
	{ js: true },
);

batch.test(
	"json serde -- arrays of structs, lists of lists and named-type elements",
	`
import System
import System::Text

type Month = uint8: self >= 1 && self <= 12
type Port = int: self > 0

mv struct Item {
	var n = 0
	mv s = ""
	mv List<string> tags = List<string>()
}
mv struct D {
	pub var Array<Item> items = []
	pub var Array<List<int>> lists = []
	pub mv ports = List<Port>()
	pub var Array<string> few: few.length < 3 = []
	pub var Array<float> fs = [0.5]
}

pub func main = () {
	var d = D()
	Console.write_line(json_encode(ref d))
	const text = "{\\"items\\":[{\\"n\\":1,\\"s\\":\\"x\\",\\"tags\\":[\\"t\\"]},{\\"n\\":2}],\\"lists\\":[[1],[2,3]],\\"ports\\":[80,-1,443],\\"few\\":[\\"a\\",\\"b\\"],\\"fs\\":[1.5,2]}"
	json_decode_into(text, ref d)
	Console.write_line(json_encode(ref d))
	json_decode_into(text, ref d)
	Console.write_line(json_encode(ref d))
	json_decode_into("{\\"few\\":[\\"a\\",\\"b\\",\\"c\\"],\\"fs\\":[1", ref d)
	Console.write_line(json_encode(ref d))
}
`,
	"json_serde_array_structs",
	[
		'{"items":[],"lists":[],"ports":[],"few":[],"fs":[0.5]}',
		'{"items":[{"n":1,"s":"x","tags":["t"]},{"n":2,"s":"","tags":[]}],"lists":[[1],[2,3]],"ports":[80,443],"few":["a","b"],"fs":[1.5,2.0]}',
		'{"items":[{"n":1,"s":"x","tags":["t"]},{"n":2,"s":"","tags":[]}],"lists":[[1],[2,3]],"ports":[80,443],"few":["a","b"],"fs":[1.5,2.0]}',
		'{"items":[{"n":1,"s":"x","tags":["t"]},{"n":2,"s":"","tags":[]}],"lists":[[1],[2,3]],"ports":[80,443],"few":["a","b"],"fs":[1.0]}',
	].join("\n") + "\n",
	// Alone: a named type can only be declared at the top level of a file.
	{ raw: true, alone: true },
);

batch.test(
	"json serde -- arrays in lists and arrays decode, refill and skip other kinds",
	`
import System
import System::Text
mv struct Item {
	var n = 0
	mv tags = List<string>()
}
mv struct D {
	pub mv rows = List<Array<int>>()
	pub mv names = StableList<Array<string>>()
	pub mv flags = List<Array<bool>>()
	pub mv items = List<Array<Item>>()
	pub mv lists = List<List<Array<float>>>()
	pub var Array<Array<int>> grid = []
	pub var Array<Array<string>> words = []
	pub var Array<Array<Item>> boxes = []
	pub var Array<List<Array<int>>> deep = []
	pub var last = 0
}
func show = (ref D d, string text) {
	json_decode_into(text, ref d)
	Console.write_line(json_encode(ref d))
}
pub func main = () {
	var d = D()
	show(ref d, "{\\"rows\\":[[1,2],[],[3]],\\"names\\":[[\\"a\\",\\"b\\"]],\\"flags\\":[[true,false]],\\"items\\":[[{\\"n\\":1,\\"tags\\":[\\"x\\"]},{\\"n\\":2}]],\\"lists\\":[[[1.5],[2]],[]],\\"grid\\":[[1,2],[],[3]],\\"words\\":[[\\"p\\"],[\\"q\\",\\"r\\"]],\\"boxes\\":[[{\\"n\\":7,\\"tags\\":[\\"y\\"]}],[]],\\"deep\\":[[[1],[2,3]]],\\"last\\":1}")
	show(ref d, "{\\"rows\\":[[9]],\\"names\\":[[],[\\"z\\"]],\\"flags\\":[],\\"items\\":[[{\\"n\\":4}],[]],\\"lists\\":[[[3]]],\\"grid\\":[[5]],\\"words\\":[],\\"boxes\\":[[]],\\"deep\\":[],\\"last\\":2}")
	show(ref d, "{\\"rows\\":[5,null,[6]],\\"names\\":\\"no\\",\\"grid\\":[[1],\\"x\\",{\\"a\\":[2]},[3]],\\"last\\":3}")
}
`,
	"json_serde_arrays_in_lists",
	[
		'{"rows":[[1,2],[],[3]],"names":[["a","b"]],"flags":[[true,false]],"items":[[{"n":1,"tags":["x"]},{"n":2,"tags":[]}]],"lists":[[[1.5],[2.0]],[]],"grid":[[1,2],[],[3]],"words":[["p"],["q","r"]],"boxes":[[{"n":7,"tags":["y"]}],[]],"deep":[[[1],[2,3]]],"last":1}',
		'{"rows":[[9]],"names":[[],["z"]],"flags":[],"items":[[{"n":4,"tags":[]}],[]],"lists":[[[3.0]]],"grid":[[5]],"words":[],"boxes":[[]],"deep":[],"last":2}',
		'{"rows":[[],[],[6]],"names":[[],["z"]],"flags":[],"items":[[{"n":4,"tags":[]}],[]],"lists":[[[3.0]]],"grid":[[1],[],[],[3]],"words":[],"boxes":[[]],"deep":[],"last":3}',
	].join("\n") + "\n",
	{ js: true, raw: true },
);

batch.test(
	"json serde -- structs declared in two functions with the same names",
	`
import System
import System::Text

func one = () {
	struct Item {
		var n = 0
	}
	mv struct D {
		pub mv xs = StableList<Item>()
		pub var Array<Item> ys = []
	}
	var d = D()
	json_decode_into("{\\"xs\\":[{\\"n\\":3}],\\"ys\\":[{\\"n\\":4}]}", ref d)
	Console.write_line(json_encode(ref d))
}
func two = () {
	mv struct Item {
		mv s = "-"
		pub func shout = (self, out string) {
			return self.s + "!"
		}
	}
	mv struct D {
		pub mv xs = List<Item>()
		pub var Array<Item> ys = []
	}
	var d = D()
	json_decode_into("{\\"xs\\":[{\\"s\\":\\"a\\"}],\\"ys\\":[{},{\\"s\\":\\"b\\"}]}", ref d)
	Console.write_line(json_encode(ref d))
	for y of d.ys {
		Console.write_line(y.shout())
	}
}
pub func main = () {
	one()
	two()
	one()
}
`,
	"json_serde_local_structs",
	[
		'{"xs":[{"n":3}],"ys":[{"n":4}]}',
		'{"xs":[{"s":"a"}],"ys":[{"s":"-"},{"s":"b"}]}',
		"-!",
		"b!",
		'{"xs":[{"n":3}],"ys":[{"n":4}]}',
	].join("\n") + "\n",
	{ js: true, raw: true },
);

test("json serde -- a fixed-size array field is an error", () => {
	const parsed = parse_program(`
import System
import System::Text
mv struct D {
	pub var int[3] xs = [1, 2, 3]
}
pub func main = () {
	var d = D()
	json_decode_into("{}", ref d)
}
`);
	expect(parsed.errors.map((e) => e.code)).toEqual(["type_mismatch"]);
});
