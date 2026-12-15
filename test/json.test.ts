import { expect, describe, test } from "vite-plus/test";

import build from "../src/build";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("json");

describe("Json serialize/deserialize", () => {
	batch.test(
		"serialize quotes a plain string",
		`
const string s = Json.serialize("hello")
Console.write(s)
`,
		"json_serialize_plain",
		'"hello"',
	);

	batch.test(
		"serialize escapes special characters",
		`
const string s = Json.serialize("a\\"b\\nc")
Console.write(s)
`,
		"json_serialize_escape",
		'"a\\"b\\nc"',
	);

	batch.test(
		"deserialize a JSON string literal",
		`
const string s = Json.deserialize("\\"world\\"")
Console.write(s)
`,
		"json_deserialize_plain",
		"world",
	);

	batch.test(
		"deserialize unescapes sequences",
		`
const string s = Json.deserialize("\\"tab\\there\\"")
Console.write(s)
`,
		"json_deserialize_unescape",
		"tab\there",
	);

	batch.test(
		"round-trip serialize then deserialize",
		`
const string j = Json.serialize("nomen")
const string r = Json.deserialize(j)
Console.write(r)
`,
		"json_roundtrip",
		"nomen",
	);

	batch.test(
		"int.to_string and int.parse round-trip",
		`
var int n = 42
const string j = n.to_string()
const int v = int.parse(j)
Console.write(j)
Console.write("|")
Console.write(v.to_string())
`,
		"json_int_roundtrip",
		"42|42",
	);

	batch.test(
		"int.parse parses a number literal",
		`
const int v = int.parse("123")
Console.write(v.to_string())
`,
		"json_deserialize_int",
		"123",
	);
});

describe("Json parse/stringify", () => {
	// The tree pool owns its node texts end to end (StableList<JsonNode>:
	// set_text's interior write frees the displaced text, the list's destroy
	// reclaims every node), so audit mode's leak check passes.
	const opts = { arch: "aarch64", audit: true } as const;

	test("parse and stringify an array", async () => {
		const input = `
var string src = "[1, true, \\"hi\\", null]"
var JsonTree tree = JsonTree()
var int n = Json.parse(src, ref tree)
Console.write(Json.stringify(ref tree, n))
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		await check_output("json_parse_array", result, '[1,true,"hi",null]', opts);
	});

	test("parse and stringify an object", async () => {
		const input = `
var string src = "{\\"type\\": \\"Feature\\", \\"count\\": 42}"
var JsonTree tree = JsonTree()
var int n = Json.parse(src, ref tree)
Console.write(Json.stringify(ref tree, n))
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		await check_output("json_parse_object", result, '{"type":"Feature","count":42}', opts);
	});

	test("parse nested GeoJSON-like structure", async () => {
		const input = `
var string src = "{\\"name\\": \\"a\\", \\"coords\\": [[1, 2], [3, 4]]}"
var JsonTree tree = JsonTree()
var int n = Json.parse(src, ref tree)
Console.write(Json.stringify(ref tree, n))
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		await check_output("json_parse_nested", result, '{"name":"a","coords":[[1,2],[3,4]]}', opts);
	});

	test("re-parsing the same tree with a new document replaces its content", async () => {
		const input = `
var string first = "{\\"a\\": 1}"
var string second = "[9, \\"eight\\"]"
var JsonTree tree = JsonTree()
var int r1 = Json.parse(first, ref tree)
var string s1 = Json.stringify(ref tree, r1)
var int r2 = Json.parse(second, ref tree)
var string s2 = Json.stringify(ref tree, r2)
Console.write("\\{s1}|\\{s2}")
`;
		// Json.parse resets the pool per document: the displaced StableList's
		// destroy frees every node (texts included), and the fresh pool parses
		// the next document clean. Audit mode verifies nothing leaks across
		// the reset.
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		await check_output("json_tree_reset_reparse", result, '{"a":1}|[9,"eight"]', opts);
	});
});

describe("JsonTree ownership paths", () => {
	// take_text installs the builder's heap buffer (the take-shaped zero-copy
	// store the parse hot path uses), and get_text_view reads a node's text
	// as a (ptr, len) borrow — the zero-copy read the serializer's
	// append_string_view sites use. The pool owns its node texts end to end,
	// so audit mode verifies both shapes stay inside the pool's ownership
	// rules (the taken buffer is freed exactly once, by the list's destroy).
	const opts = { arch: "aarch64", audit: true } as const;

	test("take_text stores the builder's buffer; the builder resets after", async () => {
		const input = `
var JsonTree tree = JsonTree()
var int n = tree.alloc_node()
tree.set_kind(n, 3)
var sb = StringBuilder()
sb.append_string("hello")
tree.take_text(n, ref sb)
Console.write(tree.get_text(n))
Console.write("|")
sb.append_string("more")
Console.write(sb.to_string())
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		await check_output("json_take_text", result, "hello|more", opts);
	});

	test("get_text_view reads the node's text without an owning copy", async () => {
		const input = `
var JsonTree tree = JsonTree()
var int n = tree.alloc_node()
tree.set_kind(n, 3)
var sb = StringBuilder()
sb.append_string("payload")
tree.take_text(n, ref sb)
view v = tree.get_text_view(n)
var sb2 = StringBuilder()
sb2.append_string_view(v)
Console.write(sb2.to_string())
Console.write("|")
Console.write(v.length.to_string())
Console.write("|")
Console.write(tree.get_text(n))
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		await check_output("json_get_text_view", result, "payload|7|payload", opts);
	});

	test("a node without installed text reads as the empty string (the null seed)", async () => {
		// JsonNode.text seeds null (the in-band zero pair — the auto ctor
		// allocates nothing), so a node whose kind never carries text (or
		// whose text was never installed) reads as "" through both accessors
		// instead of paying a strdup-of-"" seed at construction and its
		// displaced/destroy free. Audit on: the null seed's teardown frees
		// nothing and the pool stays exactly-once balanced.
		const input = `
var JsonTree tree = JsonTree()
var int n = tree.alloc_node()
tree.set_kind(n, 2)
Console.write("["+tree.get_text(n)+"]")
var view v = tree.get_text_view(n)
Console.write("[")
Console.write(v.length.to_string())
Console.write("]")
var int s = Json.parse("[7]", ref tree)
tree.set_kind(s, 3)
Console.write("["+tree.get_text(s)+"]")
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		await check_output("json_null_text_seed", result, "[][0][]", opts);
	});
});

// A parsed number carries its value, and stringify writes that value back
// (as Go, serde and Zig do): whole numbers as ints, the rest in shortest
// round-trip form, and whole numbers too long for an int as their text.
describe("JsonTree numbers", () => {
	batch.test(
		"stringify writes parsed number values",
		`
var tree = JsonTree()
const r = Json.parse("[1, -2, 3.50, -12.5e+3, 1e3, 12345678901234567890, -0]", ref tree)
Console.write(Json.stringify(ref tree, r))
Console.write("\\n")
const first = tree.get_child(r)
const second = tree.get_next(first)
const third = tree.get_next(second)
Console.write("\\{tree.is_integer(first)} \\{tree.get_int(second)} \\{tree.get_number(third)} \\{tree.get_text(third)}\\n")
var built = JsonTree()
const n = built.alloc_node()
built.set_kind(n, 2)
built.set_text(n, "42")
Console.write(Json.stringify(ref built, n))
built.set_number(n, 0.25)
Console.write(" \\{Json.stringify(ref built, n)}\\n")
`,
		"json_tree_numbers",
		"[1,-2,3.5,-12500.0,1000.0,12345678901234567890,0]\ntrue -2 3.5 3.50\n42 0.25\n",
	);
});

describe("JsonTree member lookup", () => {
	batch.test(
		"get_member finds an object's value by key",
		`
var tree = JsonTree()
const r = Json.parse("{\\"id\\": 7, \\"name\\": \\"x\\", \\"i\\": [1], \\"id\\": 8}", ref tree)
const id = tree.get_member(r, "id")
const arr = tree.get_member(r, "i")
Console.write("\\{tree.get_int(id)} \\{tree.get_text(tree.get_member(r, "name"))} \\{tree.get_kind(arr)}")
Console.write(" \\{tree.get_member(r, "nope")} \\{tree.get_member(r, "na")} \\{tree.get_member(arr, "id")}\\n")
`,
		"json_tree_get_member",
		"7 x 4 -1 -1 -1\n",
	);
});
