import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// Compile-time serde in the standard library: `json_decode_into<T>` /
// `json_encode<T>` (core/System/Text/Json.nm) — reflection generates the
// per-field dispatch at compile time, so decoding goes straight into the
// typed struct with no DOM and no runtime key map. (The harness wraps these
// bodies in its own `main`, so they are plain statements.)

test("json serde -- flat struct round-trips through decode + encode", async () => {
	const input = `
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
`;
	await build_and_check_output(
		input,
		"json_serde_flat",
		"Ada\n36\n9.5\ntrue\n" + '{"name":"Ada","age":36,"score":9.500000,"active":true}\n',
	);
});

test("json serde -- nested structs recurse, @rename maps keys, @skip omits fields", async () => {
	const input = `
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
`;
	await build_and_check_output(
		input,
		"json_serde_nested",
		"Ada @ Main 12345\ncache=[]\n" +
			'{"name":"Ada","address":{"street_name":"Main","zip":12345}}\n',
	);
});

test("json serde -- missing keys keep defaults", async () => {
	const input = `
mv struct Partial {
	mv string name = "default"
	var int n = 7
}
var p = Partial()
json_decode_into("{\\"n\\":9}", ref p)
Console.write_line(p.name + " " + p.n.to_string())
`;
	await build_and_check_output(input, "json_serde_defaults", "default 9\n");
});

test("json serde -- string escapes round-trip through deserialize/serialize", async () => {
	const input = `
mv struct Msg {
	mv string text = ""
}
var m = Msg()
json_decode_into("{\\"text\\":\\"line1\\\\nline2\\"}", ref m)
Console.write_line(m.text)
Console.write_line(json_encode(ref m))
`;
	await build_and_check_output(
		input,
		"json_serde_escapes",
		"line1\nline2\n" + '{"text":"line1\\nline2"}\n',
	);
});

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

test("json serde -- StableList containers decode and encode", async () => {
	const input = `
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
`;
	await build_and_check_output(
		input,
		"json_serde_containers",
		'items=2 nums=3 labels=2\n{"lineItems":[{"n":1,"s":"a"},{"n":2,"s":"b"}],"nums":[3,4,5],"labels":["x","y"]}\n',
	);
});

test("json serde -- nested StableList containers", async () => {
	const input = `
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
`;
	await build_and_check_output(
		input,
		"json_serde_nested_containers",
		'rows=2\nrow0=2\n{"cells":[[1.500000,2.500000],[3.500000]]}\n',
	);
});

test("json serde -- repeated decode REFILLS containers in place (replaces, never appends)", async () => {
	// The pool-reuse contract: decoding into a value that already holds a
	// document truncates each array to the new length (retaining the slabs)
	// and refills the existing slots — the typed counterpart of JsonTree's
	// reset-per-parse. Before the refill, lists APPENDED, so a second decode
	// doubled them; content must now equal a fresh decode's, and the
	// displaced string fields/elements must be reclaimed (the audit harness
	// balances every allocation on both backends).
	const input = `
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
`;
	await build_and_check_output(
		input,
		"json_serde_refill",
		'first={"lineItems":[{"n":1,"s":"a"},{"n":2,"s":"b"}],"nums":[3,4,5],"labels":["x","y"]}\n' +
			"items=1 nums=1 labels=1\n" +
			'second={"lineItems":[{"n":7,"s":"q"}],"nums":[8],"labels":["z"]}\n',
	);
});

test("json serde -- repeated decode truncates nested containers (slabs retained)", async () => {
	// A shorter second document shrinks the nested rows in place: truncate
	// destroys the tail elements and retains the slabs, so the refill reuses
	// the exact chunk-0 storage (a 256-slot calloc per row is never made
	// twice).
	const input = `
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
`;
	await build_and_check_output(
		input,
		"json_serde_refill_truncate",
		'rows=2 row0=3\nrows=1 row0=1\n{"cells":[[9.000000]]}\n',
	);
});

test("json serde -- encode borrows the value (repeatable, value survives)", async () => {
	// json_encode takes `ref T`: encoding neither consumes nor copies the
	// value, so the same value encodes twice identically and stays usable —
	// the mirror of `Json.stringify(ref tree, root)`.
	const input = `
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
`;
	await build_and_check_output(
		input,
		"json_serde_encode_borrow",
		'{"name":"Ada","nums":[1,2]}\nsame=true\nafter=Ada 2\n',
	);
});

// A struct local that is the function's sole return gets built in the
// caller's return buffer (NRVO) — but only when the return is its only use.
// A `ref` use inside a match ARM was invisible to the use count (arms are
// plain records, not nodes), so the local lost its slot and aarch64 linked
// against a global of its name ("Undefined symbols: theme").
test("decoding into a returned local inside a match arm", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "json_serde_decode_in_arm", "dark #ff0000 default\n", false, {
		audit: true,
		js: true,
	});
});

// The same use-count gap in a `switch` case: a returned struct local whose
// only other uses were field stores inside the cases lost its slot, and the
// link failed with "Undefined symbols: e", blamed on an unrelated function.
test("a returned local written only inside switch cases", async () => {
	const input = `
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
`;
	await build_and_check_output(
		input,
		"nrvo_switch_case_use",
		"BadRequest NotFound [] true",
		false,
		{
			audit: true,
			js: true,
		},
	);
});

// A float is parsed where it stands and `strtod` reports where it ends (no
// scan of the number first); a number that ends the text, or that `strtod`
// would read differently (`-.5`, `+3`), takes the scan-and-copy path. Both
// consume the same token, malformed ones included.
test("json serde -- floats: in place, at the end of the text, and malformed", async () => {
	const input = `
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
`;
	await build_and_check_output(
		input,
		"json_serde_float_forms",
		[
			'{"xs":[1.500000,-2.250000,300.000000,0.050000,7.000000,0.000000,12345678.125000],"r":12.500000,"k":3}',
			'{"xs":[1.500000,2.000000,4.000000],"r":1.000000,"k":9}',
			'{"xs":[-0.500000,3.000000,0.250000],"r":12.500000,"k":1}',
			'{"xs":[0.100000,0.200000,0.300000],"r":0.100000,"k":4}',
			'{"xs":[1.000000,2.500000],"r":0.000000,"k":0}',
			'{"xs":[],"r":3.750000,"k":0}',
			"",
		].join("\n"),
	);
});

test("json serde -- keys: spaced, escaped, and cut short", async () => {
	const input = `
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
`;
	await build_and_check_output(
		input,
		"json_serde_key_forms",
		["x 5", "z 2", "none 3", "none 0", "none 0", ""].join("\n"),
	);
});

// A list element its reader can't read (`0x10` or `x` for a number, `tru`
// for a bool) consumes nothing: the list loop used to read it forever. The
// decode now keeps the elements before it and stops.
test("json serde -- an unreadable list element stops the decode instead of hanging", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "json_serde_list_no_progress", "1 1 0 2 3 ok", true, {
		audit: true,
	});
});

// Int and bool list elements are read by value from the list's own cursor
// (as floats are): fresh and refilled slots, every number form, the end of
// the text.
test("json serde -- int and bool lists: forms, refill, and cut short", async () => {
	const input = `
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
`;
	await build_and_check_output(
		input,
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
});
