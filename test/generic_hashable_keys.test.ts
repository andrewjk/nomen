import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Nullable type arguments and nullable fields as hashed keys (`Set<int?>`,
// `Map<string?, V>`, `struct K: Hashable, Equatable { var int? v }`), and
// nullable/array payloads on non-generic enums: every backend, leak- and
// double-free-clean under the audit runtime.
const run = (name: string, src: string, out: string) =>
	test(name.replaceAll("_", " "), async () => {
		await build_and_check_output(src, "hash_key_" + name, out, false, {
			audit: true,
			js: true,
		});
	});

run(
	"struct_key_nullable_int",
	`
struct K: Hashable, Equatable {
	var int? v
}
var s = Set<K>()
s.add(K(1))
s.add(K(null))
s.add(K(1))
s.add(K(null))
Console.write_line("\\{s.length} \\{s.has(K(null))} \\{s.has(K(2))}")
`,
	"2 true false\n",
);

run(
	"struct_key_nullable_string",
	`
mv struct K: Hashable, Equatable {
	mv string? v
}
var s = Set<K>()
s.add(K("a"))
s.add(K(null))
s.add(K("a"))
Console.write_line("\\{s.length} \\{s.has(K(null))} \\{s.has(K("b"))}")
`,
	"2 true false\n",
);

run(
	"null_vs_zero",
	`
struct K: Hashable, Equatable {
	var int? v
}
var s = Set<K>()
s.add(K(0))
s.add(K(null))
Console.write_line("\\{s.length} \\{K(0) == K(null)} \\{K(null) == K(null)}")
`,
	"2 false true\n",
);

run(
	"nullable_scalar_equality",
	`
struct H {
	var int? v
}
var int? a = 0
var int? b = null
const h = H(0)
const g = H(null)
Console.write_line("\\{a == b} \\{h.v == g.v} \\{h.v == b} \\{g.v == b}")
`,
	"false false false true\n",
);

run(
	"duplicate_nullable_string_key",
	`
mv struct K: Hashable, Equatable {
	mv string? v
}
var s = Set<K>()
s.add(K("a"))
s.add(K("a"))
Console.write_line("\\{s.length}")
`,
	"1\n",
);

run(
	"temporary_operand",
	`
mv struct K: Hashable, Equatable {
	mv string v
}
const h = K("a").hash()
Console.write_line("\\{h > 0}")
`,
	"true\n",
);

run(
	"map_duplicate_mv_key",
	`
mv struct K: Hashable, Equatable {
	mv string v
}
var m = Map<K, int>()
m.set(K("a"), 1)
m.set(K("a"), 2)
Console.write_line("\\{m.length} \\{m.get_or(K("a"), 0)}")
`,
	"1 2\n",
);

run(
	"coalesce_in_arithmetic",
	`
mv struct K {
	mv string? v
}
const a = K("ab")
var uint acc = 5
acc = acc + (a.v?.hash() ?? 0) + 1
const uint want = ("ab".hash() + 6)
var uint b2 = 5
b2 = b2 + (a.v?.hash() ?? 0)
const uint w2 = ("ab".hash() + 5)
var int? n = 3
var int c = 10
c = c + (n ?? 0) + 1
Console.write_line("\\{acc == want} \\{b2 == w2} \\{c}")
`,
	"true true 14\n",
);

run(
	"set_int_opt",
	`
var s = Set<int?>()
s.add(1)
s.add(null)
s.add(0)
s.add(1)
s.add(null)
Console.write_line("\\{s.length} \\{s.has(null)} \\{s.has(0)} \\{s.has(2)}")
`,
	"3 true true false\n",
);

run(
	"map_opt_key",
	`
var m = Map<string?, int>()
m.set("a", 1)
m.set(null, 2)
m.set("a", 3)
Console.write_line("\\{m.length} \\{m.get_or("a", 0)} \\{m.get_or(null, 0)} \\{m.get_or("b", 0)} \\{m.has(null)}")
`,
	"2 3 2 0 true\n",
);

run(
	"set_string_opt",
	`
var s = Set<string?>()
s.add("x")
s.add(null)
s.add("x")
Console.write_line("\\{s.length} \\{s.has("x")} \\{s.has(null)} \\{s.has("y")}")
`,
	"2 true true false\n",
);

run(
	"set_struct_opt",
	`
struct P: Hashable, Equatable {
	var int x
	var int y
}
var s = Set<P?>()
s.add(P(1, 2))
s.add(null)
s.add(P(1, 2))
s.add(P(2, 1))
Console.write_line("\\{s.length} \\{s.has(P(2, 1))} \\{s.has(null)} \\{s.has(P(3, 3))}")
`,
	"3 true true false\n",
);

run(
	"map_int_opt_key",
	`
var m = Map<int?, string>()
m.set(0, "zero")
m.set(null, "none")
m.set(0, "nil")
const a = m.get_or(0, "?")
const b = m.get_or(null, "?")
Console.write_line("\\{m.length} \\{a} \\{b}")
`,
	"2 nil none\n",
);

run(
	"enum_opt_payload",
	`
enum E {
	case some(int? value)
	case none
}
const a = E.some(null)
const b = E.some(4)
match a {
	case .some(v) -> Console.write_line("a \\{v ?? -1}")
	case .none -> Console.write_line("a none")
}
match b {
	case .some(v) -> Console.write_line("b \\{v ?? -1}")
	case .none -> Console.write_line("b none")
}
`,
	"a -1\nb 4\n",
);

run(
	"enum_arr_payload",
	`
mv enum Msg {
	case lines(string[] items)
	case tick(int n)
}
const m = Msg.lines(["a", "b", "c"])
match m {
	case .lines(xs) -> Console.write_line("lines \\{xs.length}")
	case .tick(n) -> Console.write_line("tick \\{n}")
}
`,
	"lines 3\n",
);
