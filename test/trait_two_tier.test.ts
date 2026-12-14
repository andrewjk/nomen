import { expect, describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("trait_two_tier");

const PRELUDE = `
trait Rule {
	func test = (self, string line, out bool)
}
struct HeadingV : Rule {
	pub func test = (self, string line, out bool) {
		return line.at_or(0, ' ') == '#'
	}
}
struct QuoteV : Rule {
	pub func test = (self, string line, out bool) {
		return line.at_or(0, ' ') == '>'
	}
}
mv struct HeadingC : Rule {
	pub func test = (self, string line, out bool) {
		return line.at_or(0, ' ') == '#'
	}
}
`;

function expect_error(source: string, fragment: string) {
	const parsed = parse_with_imports(source);
	expect(parsed.errors.some((e) => e.message.includes(fragment))).toBe(true);
}

describe("boxed trait conformers — accepted (STRUCT_PLAN_3 B4)", () => {
	batch.test(
		"trait local initialized from a value-struct conformer runs",
		PRELUDE +
			`
func test = () {
	var Rule r = HeadingV()
	if r.test("# h") {
		Console.write_line("heading")
	} else {
		Console.write_line("other")
	}
}
test()
`,
		"two_tier_local_init",
		"heading",
	);

	batch.test(
		"same-conformer reassignment stays legal",
		PRELUDE +
			`
func test = () {
	var Rule r = HeadingV()
	r = HeadingV()
	if r.test("# h") {
		Console.write_line("heading")
	}
}
test()
`,
		"two_tier_same_conformer",
		"heading",
	);

	batch.test(
		"cross-conformer reassignment re-boxes",
		PRELUDE +
			`
func test = () {
	var Rule r = HeadingV()
	if r.test("# h") {
		Console.write_line("heading")
	}
	r = QuoteV()
	if r.test("> q") {
		Console.write_line("quote")
	}
}
test()
`,
		"b4_cross_conformer",
		"heading\nquote",
	);

	batch.test(
		"reassignment from an unknown-conformer value stores the handle",
		PRELUDE +
			`
func pick = (out Rule) {
	return HeadingC()
}
func test = () {
	var Rule r = HeadingV()
	r = pick()
	if r.test("# h") {
		Console.write_line("heading")
	}
}
test()
`,
		"b4_unknown_conformer",
		"heading",
	);

	batch.test(
		"a class instance stores into a formerly value-struct slot",
		PRELUDE +
			`
func test = () {
	var Rule r = HeadingV()
	r = HeadingC()
	if r.test("# h") {
		Console.write_line("heading")
	}
}
test()
`,
		"b4_class_into_box_slot",
		"heading",
	);

	batch.test(
		"a value-struct conformer crosses a call boundary as a bare parameter",
		PRELUDE +
			`
func try_rule = (Rule rule, string line, out bool) => rule.test(line)
func test = () {
	var Rule r = HeadingV()
	const bool b = try_rule(r, "# h")
	if b {
		Console.write_line("heading")
	}
	const bool c = try_rule(HeadingV(), "# h")
	if c {
		Console.write_line("direct")
	}
}
test()
`,
		"b4_bare_param",
		"heading\ndirect",
	);

	batch.test(
		"a moved value-struct local boxes into a trait-typed List",
		PRELUDE +
			`
func test = () {
	var List<Rule> rules = List<Rule>()
	var HeadingV h = HeadingV()
	rules.push(mv h)
	rules.push(QuoteV())
	var int i = 0
	while i < rules.length {
		if rules.at(i).test("# h") {
			Console.write_line("heading")
		}
		if rules.at(i).test("> q") {
			Console.write_line("quote")
		}
		i = i + 1
	}
}
test()
`,
		"b4_list_push",
		"heading\nquote",
	);

	batch.test(
		"a moved value-struct local boxes into a `mv Trait` parameter",
		PRELUDE +
			`
func take = (mv Rule rule) {
	if rule.test("# h") {
		Console.write_line("heading")
	}
}
func test = () {
	var HeadingV h = HeadingV()
	take(mv h)
}
test()
`,
		"b4_move_param",
		"heading",
	);

	batch.test(
		"a value-struct conformer returned from a trait-typed function boxes",
		PRELUDE +
			`
func pick = (out Rule) {
	return HeadingV()
}
func test = () {
	var Rule r = pick()
	if r.test("# h") {
		Console.write_line("heading")
	}
}
test()
`,
		"b4_trait_return",
		"heading",
	);
});

describe("boxed trait conformers — ownership rules (B4/T2)", () => {
	test("boxing a bare local is an implicit mv — the donor is invalid after", () => {
		expect_error(
			PRELUDE +
				`
func test = () {
	var HeadingV h = HeadingV()
	var Rule r = h
	if h.test("# h") {
		Console.write_line("heading")
	}
}
test()
`,
			"used after mv",
		);
	});

	test("boxing a field read is rejected — the box would share its owned state", () => {
		expect_error(
			PRELUDE +
				`
struct Holder {
	var HeadingV rule
}
func test = () {
	var Holder h = Holder(HeadingV())
	var Rule r = h.rule
}
test()
`,
			"boxing owns its instance",
		);
	});

	test("a trait handle cannot be copied — spell the mv", () => {
		expect_error(
			PRELUDE +
				`
func test = () {
	var Rule a = HeadingV()
	var Rule b = a
}
test()
`,
			"cannot copy a trait handle",
		);
	});

	test("a moved handle is invalid in the donor afterwards", () => {
		expect_error(
			PRELUDE +
				`
func test = () {
	var Rule a = HeadingV()
	var Rule b = mv a
	if a.test("# h") {
		Console.write_line("heading")
	}
}
test()
`,
			"used after mv",
		);
	});

	test("a value-struct field cannot box into a `mv Trait` parameter", () => {
		expect_error(
			PRELUDE +
				`
struct Holder {
	var HeadingV rule
}
func take = (mv Rule rule) { }
func test = () {
	var Holder h = Holder(HeadingV())
	take(mv h.rule)
}
test()
`,
			"boxing owns its instance",
		);
	});
});

describe("string-field conformers box without leaking", () => {
	const STR_PRELUDE = `
trait Speaker {
	func speak = (self, out string)
}
mv struct Named : Speaker {
	pub mv string name
	pub func speak = (self, out string) {
		return "spoke"
	}
}
`;

	batch.test(
		"trait local declaration (the box owns the transferred string)",
		STR_PRELUDE +
			`
func test = () {
	var Named n = Named("hi")
	var Speaker s = mv n
	if s.speak() == "spoke" {
		Console.write_line("ok")
	}
}
test()
`,
		"two_tier_box_str_local",
		"ok",
	);

	batch.test(
		"`mv Trait` parameter",
		STR_PRELUDE +
			`
func take = (mv Speaker s) {
	if s.speak() == "spoke" {
		Console.write_line("ok")
	}
}
func test = () {
	var Named n = Named("hi")
	take(mv n)
}
test()
`,
		"two_tier_box_str_param",
		"ok",
	);

	batch.test(
		"trait-typed List push",
		STR_PRELUDE +
			`
func test = () {
	var List<Speaker> l = List<Speaker>()
	var Named n = Named("hi")
	l.push(mv n)
	Console.write_line("ok")
}
test()
`,
		"two_tier_box_str_list",
		"ok",
	);

	batch.test(
		"trait-typed return",
		STR_PRELUDE +
			`
func pick = (out Speaker) {
	return Named("hi")
}
func test = () {
	var Speaker s = pick()
	if s.speak() == "spoke" {
		Console.write_line("ok")
	}
}
test()
`,
		"two_tier_box_str_return",
		"ok",
	);
});
