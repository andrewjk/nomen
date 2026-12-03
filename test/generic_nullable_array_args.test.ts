import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { compile_module } from "./spec/_helpers.ts";

// Nullable and array type arguments (`List<int?>`, `Channel<string[]>`,
// `Option<int?>`): every generic keeps the `?`/`[]` (generic_arg_wrap.ts),
// on every backend, leak- and double-free-clean under the audit runtime.
const run = (name: string, src: string, out: string) =>
	test(name.replaceAll("_", " "), async () => {
		await build_and_check_output(src, "generic_wrap_" + name, out, false, {
			audit: true,
			js: true,
		});
	});

run(
	"option_opt",
	`
const Option<int?> a = .some(null)
const Option<int?> b = .some(5)
match a {
	case .some(v) -> Console.write_line("a \\{v ?? -1}")
	case .none -> Console.write_line("a none")
}
match b {
	case .some(v) -> Console.write_line("b \\{v ?? -1}")
	case .none -> Console.write_line("b none")
}
`,
	"a -1\nb 5\n",
);

run(
	"result_arr",
	`
func mk = (bool ok, out Result<int[], string>) {
	if ok {
		return .ok([1, 2, 3])
	}
	return .fail("bad")
}
const r = mk(true)
match r {
	case .ok(xs) -> Console.write_line("ok \\{xs.length}")
	case .fail(m) -> Console.write_line("fail \\{m}")
}
`,
	"ok 3\n",
);

run(
	"pair_opt_fields",
	`
mv struct Pair<A, B> {
	var A first
	var B second
}
var p = Pair<int?, string>(null, "s")
p.first = 3
const f = p.first
Console.write_line("\\{f ?? -1} \\{p.second}")
`,
	"3 s\n",
);

run(
	"list_int_opt",
	`
var l = List<int?>()
l.push(1)
l.push(null)
const a = l.at_or_panic(0)
const b = l.at_or_panic(1)
Console.write_line("\\{a ?? -1} \\{b ?? -1} \\{l.length}")
`,
	"1 -1 2\n",
);

run(
	"channel_int_opt",
	`
var ch = Channel<int?>()
ch.send(7)
ch.send(null)
const a = ch.receive() !! null
const b = ch.receive() !! null
Console.write_line("\\{a ?? -1} \\{b ?? -1}")
`,
	"7 -1\n",
);

run(
	"list_string_opt",
	`
var l = List<string?>()
l.push("hi")
l.push(null)
const a = l.at_or_panic(0)
const b = l.at_or_panic(1)
Console.write_line("\\{a ?? "n"} \\{b ?? "n"}")
`,
	"hi n\n",
);

run(
	"at_or_null",
	`
var l = List<int?>()
l.push(3)
l.push(null)
const a = l.at_or_null(0)
const b = l.at_or_null(1)
const c = l.at_or_null(9)
Console.write_line("\\{a ?? -1} \\{b ?? -1} \\{c ?? -1}")
`,
	"3 -1 -1\n",
);

run(
	"free_func",
	`
func pick<T> = (T a, T b, bool first, out T) {
	if first {
		return a
	}
	return b
}
var int? x = 4
var int? y = null
const p = pick<int?>(x, y, true)
const q = pick<int?>(x, y, false)
Console.write_line("\\{p ?? -1} \\{q ?? -1}")
`,
	"4 -1\n",
);

run(
	"user_struct_arr",
	`
mv struct Slot<T> {
	var T value
}
var s = Slot<int[]>([1, 2])
const n = s.value.length
Console.write_line("\\{n}")
`,
	"2\n",
);

run(
	"map_get_or_null",
	`
var m = Map<string, string?>()
m.set("a", "x")
m.set("b", null)
const a = m.get_or("a", "d")
const b = m.get_or("b", "d")
Console.write_line("\\{a ?? "n"} \\{b ?? "n"}")
`,
	"x n\n",
);

run(
	"list_struct_opt",
	`
struct P {
	var int x
}
var l = List<P?>()
l.push(P(4))
l.push(null)
const a = l.at_or_panic(0)
const b = l.at_or_panic(1)
Console.write_line("\\{a?.x ?? -1} \\{b?.x ?? -1}")
`,
	"4 -1\n",
);

run(
	"for_of",
	`
var l = List<int?>()
l.push(1)
l.push(null)
l.push(5)
var sum = 0
var nulls = 0
for v of l {
	if v == null {
		nulls += 1
	} else {
		sum += v
	}
}
Console.write_line("\\{sum} \\{nulls}")
`,
	"6 1\n",
);

run(
	"map_value_opt",
	`
var m = Map<string, int?>()
m.set("a", 1)
m.set("b", null)
const a = m.get_or("a", 0)
const b = m.get_or("b", 0)
Console.write_line("\\{a ?? -1} \\{b ?? -1} \\{m.length}")
`,
	"1 -1 2\n",
);

run(
	"list_array",
	`
var l = List<int[]>()
var xs = [1, 2, 3]
l.push(mv xs)
l.push([4, 5])
const a = l.at_or_panic(0)
const b = l.at_or_panic(1)
const a2 = a.at_or_panic(2)
Console.write_line("\\{a.length} \\{a2} \\{b.length} \\{l.length}")
`,
	"3 3 2 2\n",
);

// A match, not `!! [""]`: an unused heap-array fallback leaks on aarch64
// (FOLLOWUP.md, "An unused '!!' array-literal fallback").
run(
	"channel_array",
	`
var ch = Channel<string[]>()
ch.send(["a", "b"])
ch.send(["c"])
ch.send(["never"])
match ch.receive() {
	case .ok(a) -> Console.write_line("\\{a.length} \\{a.at_or_panic(1)}")
	case .fail(_) -> Console.write_line("closed")
}
match ch.receive() {
	case .ok(b) -> Console.write_line(b.at_or_panic(0))
	case .fail(_) -> Console.write_line("closed")
}
`,
	"2 b\nc\n",
);

// The plain shapes the wrappers lower through: a borrowed `Array<T>` field
// read and a `T?` struct field read.
run(
	"array_field_borrow",
	`
mv struct W {
	var Array<int> value
}
var l = List<W>()
l.push(W([1, 2, 3]))
const w = l.at(0)
const a = w.value
const a2 = a.at_or_panic(2)
Console.write_line("\\{a.length} \\{a2}")
`,
	"3 3\n",
);

run(
	"nullable_struct_field_read",
	`
struct P {
	var int x
}
struct H {
	var P? value
}
const h = H(null)
const g = H(P(7))
const b = h.value
const c = g.value
Console.write_line("\\{b?.x ?? -1} \\{c?.x ?? -1}")
`,
	"-1 7\n",
);

// A string element read is an owned copy, not a borrow: it outlives the
// element's removal (the audit runtime would flag a shared buffer as a
// double free), so it needs no invalidation.
run(
	"string_read_outlives_removal",
	`
func run = () {
	var names = List<string>()
	names.push("x".copy())
	const a = names.at_or_panic(0)
	names.remove_at_or_panic(0)
	var tags = List<string?>()
	tags.push("y".copy())
	const b = tags.at_or_panic(0)
	tags.remove_at_or_panic(0)
	var m = Map<int, string>()
	m.set(1, "z".copy())
	const c = m.get_or_panic(1)
	m.remove(1)
	Console.write_line("\\{a} \\{b ?? ""} \\{c}")
}
run()
`,
	"x y z\n",
);

// An element read out of a wrapped list is a borrow of the list exactly as
// it is for a plain `List<W>` whose `W` holds an array: holding it past a
// mutation of the list is rejected, re-fetching after is fine.
describe("borrows of wrapped elements", () => {
	const borrow_errors = (body: string) =>
		compile_module(`
pub func main = () {
	var l = List<int[]>()
	l.push([1, 2])
${body}
}
`).filter((e) => e.message.includes("invalidated"));

	test("held across a push is rejected", () => {
		const errs = borrow_errors(`
	const a = l.at_or_panic(0)
	l.push([4])
	Console.write_line("\\{a.length}")`);
		expect(errs.map((e) => e.message)).toEqual([
			"Borrow 'a' was invalidated by a mutation of its owner of 'l'; re-fetch it after the mutation",
		]);
	});

	test("re-fetched after the push is fine", () => {
		const errs = borrow_errors(`
	l.push([4])
	const a = l.at_or_panic(0)
	Console.write_line("\\{a.length}")`);
		expect(errs).toEqual([]);
	});
});
