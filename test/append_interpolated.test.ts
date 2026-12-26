import { describe, expect, test } from "vite-plus/test";

import type AccessFunctionCallNode from "../src/nodes/AccessFunctionCallNode";
import type AccessNode from "../src/nodes/AccessNode";
import type BaseNode from "../src/nodes/BaseNode";
import type FunctionNode from "../src/nodes/FunctionNode";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("append_interpolated");

/** The functions main's statements call, in order, once checked. */
function calls(statements: string): string[] {
	const parsed = parse_with_imports(`
var sb = StringBuilder()
const n = 5
const name = "x"
const ratio = 1.5
${statements}`);
	expect(parsed.errors).toEqual([]);
	const main = parsed.root.statements.find(
		(s: BaseNode) => s.node_type === "func" && (s as FunctionNode).name === "main",
	) as FunctionNode;
	return main.statements
		.filter((s) => s.node_type === "access")
		.map((s) => ((s as AccessNode).access as AccessFunctionCallNode).name);
}

describe("an interpolated string appended to a StringBuilder", () => {
	batch.test(
		"writes what building the string first would",
		`import System

enum Colour {
	case red
	case green
}

struct Point {
	var x = 1
	var y = 2
}

mv struct Holder {
	mv StringBuilder sb = StringBuilder()
	var count = 3
	func fill = (ref self { sb }) {
		self.sb.append("held \\{self.count} \\{self.count:>4}|")
	}
}

func into = (ref StringBuilder out_sb {}, view string v, int n) {
	out_sb.append("[\\{v}] \\{v:>6}|\\{v:<6}| \\{n:<5}| 100% \\{n}% \\{n:x}\\n")
}

func early = (ref StringBuilder sb {}, out bool) {
	sb.append("len \\{sb.length()} ")
	return true
}

func show<T> = (ref StringBuilder sb {}, T value) {
	sb.append("<\\{value}>")
}

pub func main = () {
	var sb = StringBuilder()
	const int8 a = -7
	const uint8 b = 250
	const uint64 c = 18446744073709551615
	const float f = 1.5
	const float32 g = 0.25
	const flag = true
	const ch = 'Z'
	const name = "Go\\"jo"
	const p = Point()
	const low = -9223372036854775807
	sb.append("\\{a} \\{b} \\{c} \\{f} \\{g} \\{flag} \\{ch} \\{name} \\{low:>25}\\n")
	sb.append("\\{a:>5}|\\{b:<5}|\\{c:>22}|\\{f:>6}|\\{g:<6}|\\{flag:>6}|\\{ch:>3}|\\{name:>8}|\\n")
	sb.append("\\{f:.3} \\{f:08.2} \\{f:<8.1}| \\{f:e} \\{c:n} \\{b:03} \\{a:x} \\{f:#,##0.00}\\n")
	sb.append("\\{p.x + p.y * 2} \\{(p.x + 1) * 3:>4} \\{p.x as float / 4.0:.2} \\{name + "!"}\\n")
	sb.append("\\{Colour.red} \\{p.x}\\\\ \\t'\\{ch}' {braces} é\\n")
	into(ref sb, name.slice(0, 2), 42)
	const _ = early(ref sb)
	show(ref sb, 5)
	show(ref sb, "five")
	show(ref sb, 5.5)
	sb.append("\\n")
	var h = Holder()
	h.fill()
	h.sb.append("\\{h.count}\\{h.count}")
	sb.append(h.sb.to_string())
	if sb.length() > 0 { sb.append("\\{a}") }
	for i of 0..3 { sb.append("\\{i},") }
	Console.write(sb.to_string())
}
`,
		"append_pieces",
		'-7 250 18446744073709551615 1.5 0.25 true Z Go"jo      -9223372036854775807\n   -7|250  |  18446744073709551615|   1.5|0.25  |  true|  Z|   Go"jo|\n1.500 00001.50 1.5     | 1.500000e+00 18,446,744,073,709,551,615 250 -7 1.50\n5    6 0.25 Go"jo!\n0 1\\ \t\'Z\' {braces} é\n[Go]     Go|Go    | 42   | 100% 42% 2a\nlen 303 <5><five><5.5>\nheld 3    3|33-70,1,2,',
		{ raw: true },
	);

	test("goes in piece by piece", () => {
		expect(calls('sb.append("\\{n}: \\{name:>8} \\{ratio:.2}\\n")')).toEqual([
			"append_int",
			"append_string_view",
			"append_padded",
			"append_char",
			"append_fixed",
			"append_char",
		]);
	});

	test("is built first when an argument calls something or names the builder", () => {
		expect(calls('sb.append("\\{n} \\{name.to_uppercase()}")')).toEqual(["append"]);
		expect(calls('sb.append("\\{n} \\{sb.length()}")')).toEqual(["append"]);
	});

	test("reports a bad argument once", () => {
		const parsed = parse_with_imports(`
var sb = StringBuilder()
const n = 5
sb.append("\\{n:.2} \\{n}")
sb.append("\\{n} \\{missing}")`);
		expect(parsed.errors.map((e) => e.code)).toEqual(["format_spec_precision", "unknown_value"]);
	});
});
