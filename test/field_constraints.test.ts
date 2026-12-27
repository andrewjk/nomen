import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

// A field's constraint is true wherever the field is read. That is only safe if
// every write is checked, the first one included.

const errors = (source: string): string[] =>
	parse_program(`import System\n\n${source}\n\npub func main = () {\n}\n`).errors.map(
		(e) => e.message.split("\n")[0],
	);

test("a generic struct's constructor checks its arguments", () => {
	const makes = (call: string) => `struct R<T> {
	var int pos: pos >= 0
	var T t
}
func f = (int n) {
	${call}
}`;
	const unproved = ["Parameter constraint cannot be verified: pos"];
	expect(errors(makes("const r = R<int>(n, 1)"))).toEqual(unproved);
	expect(errors(makes("const r = R<int>(t = 1, pos = n)"))).toEqual(unproved);
	expect(errors(makes("if n >= 0 { const r = R<int>(n, 1) }"))).toEqual([]);
});

describe("#init sets a constrained field first", () => {
	const init = (body: string, field = "pos: pos > 0", rest = "") => `struct R {
	var int other
	var int ${field}
	func show = (self, out int) => self.pos
	func setup = (ref self) {
		self.pos = 1
	}
	func #init = (ref self, int n) {
		self.other = n
		${body}
	}
}
func look = (R r, out int) => r.pos
func fill = (ref R r) {
	r.pos = 2
}${rest}`;

	test.each([
		"self.pos = 1",
		"if n > 0 { self.pos = n } else { self.pos = 1 }",
		'if n <= 0 { panic("no") }\n\t\tself.pos = n',
		"switch { case n > 5 { self.pos = n } case n < 2 { self.pos = 2 } case _ { self.pos = 3 } }",
		"match n { case 1 { self.pos = 4 } case _ { self.pos = 2 } }",
		"self.setup()\n\t\tself.other = self.pos",
		"fill(ref self)\n\t\tself.other = look(self)",
		"self.pos = if self.other > 0 -> self.other else -> 1",
	])("accepted: %s", (body) => {
		expect(errors(init(body))).toEqual([]);
	});

	const SKIPPED = expect.stringMatching(/some path through '#init' doesn't assign it/);
	test.each([
		"if n > 0 { self.pos = n }",
		"if n > 5 { return }\n\t\tself.pos = 1",
		"for i of 0..n { self.pos = 1 }",
		"switch { case n > 5 { self.pos = n } }",
		"if n > 5 { self.setup() }",
	])("skipped on some path: %s", (body) => {
		expect(errors(init(body))).toEqual([SKIPPED]);
		expect(errors(init(body, "pos: pos > 0 = 1"))).toEqual([]);
	});

	const EARLY = expect.stringMatching(/may be read before '#init' assigns it/);
	test.each([
		"self.other = self.pos\n\t\tself.pos = 1",
		"self.other = self.show()\n\t\tself.pos = 1",
		"self.other = look(self)\n\t\tself.pos = 1",
		'Console.write_line("\\{self.show()}")\n\t\tself.pos = 1',
		"const copy = self\n\t\tself.pos = 1",
		"self.pos = self.pos + 1",
	])("read too early: %s", (body) => {
		expect(errors(init(body))).toContainEqual(EARLY);
	});

	test("in a generic struct", () => {
		const source = (body: string) => `struct R<T> {
	var int pos: pos > 0
	var T t
	func #init = (ref self, T t, bool b) {
		self.t = t
		${body}
	}
}
func f = (bool b) {
	const r = R<int>(3, b)
}`;
		expect(errors(source("if b { self.pos = 4 }"))).toEqual([SKIPPED]);
		expect(errors(source("self.pos = 4"))).toEqual([]);
	});
});

test("field.accepts takes variables", () => {
	const source = (value: string) => `func put<T> = (ref T target, int n) {
	#for field of META.info(T).fields {
		if field.accepts(target, ${value}) { field.set(target, n) }
	}
}
struct R {
	var int pos: pos >= 0
}
func f = (ref R r, int n) {
	put(ref r, n)
}`;
	expect(errors(source("n"))).toEqual([]);
	expect(errors(source("n + 1"))).toContainEqual(expect.stringMatching(/takes two variables/));
});

output_batch("field_constraints").test(
	"JSON that breaks a constraint is skipped",
	`import System
import System::Text

mv struct R {
	var int pos: pos >= 0 = 1
	mv string name: name.length > 0 = "a"
	var int low = 0
	var int high: high >= low = 10
	var float share: share > 0.5 = 1.0
	var int plain = 0
}

func show = (R r) {
	Console.write_line("\\{r.pos} \\{r.name} \\{r.low} \\{r.high} \\{r.share} \\{r.plain}")
}

pub func main = () {
	var r = R()
	const bad = "{\\"pos\\":-5,\\"name\\":\\"\\",\\"low\\":3,\\"high\\":2,\\"share\\":0.1,\\"plain\\":-7}"
	json_decode_into(bad, ref r)
	show(r)
	json_decode_into("{\\"pos\\":5,\\"name\\":\\"bc\\",\\"high\\":20,\\"share\\":2.5}", ref r)
	show(r)
}
`,
	"field_constraints",
	"1 a 3 10 1.0 -7\n5 bc 3 20 2.5 -7",
	{ raw: true },
);
