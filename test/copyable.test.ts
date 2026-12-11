import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// `Copyable` names the deep-copy method the compiler calls when it copies a
// struct's values (`Array.copy()` copying each element, container loads,
// payload copies). An eligible `mv struct` gets a synthesized `copy()` and
// counts without declaring it; one that writes its own declares
// `: Copyable` (docs/HARDCODED_NAMES.md §6).

function errors_of(src: string): string[] {
	return parse_with_imports(src).errors.map((e) => e.message.split("\n")[0]);
}

describe("Copyable", () => {
	test("an mv struct that writes its own copy must declare Copyable", () => {
		expect(
			errors_of(`
mv struct Tag {
	mv string name
	func copy = (self, out Tag) {
		return Tag(self.name.copy())
	}
}
`),
		).toEqual([
			"'Tag' writes its own copy() but doesn't declare 'Copyable', so copies the compiler makes (like Array.copy()) wouldn't call it --> declare it 'mv struct Tag: Copyable'",
		]);
	});

	test("a synthesized copy satisfies a declared Copyable", () => {
		expect(
			errors_of(`
mv struct Name: Copyable {
	mv string text
}
pub func main = () {
	const a = Name("x".copy())
	const b = a.copy()
	Console.write(b.text)
}
`),
		).toEqual([]);
	});

	test("a copy with the wrong signature doesn't conform", () => {
		expect(
			errors_of(`
mv struct Tag: Copyable {
	mv string name
	func copy = (self, int times, out Tag) {
		return Tag(self.name.copy())
	}
}
`),
		).toContain(
			"Type 'Tag' does not conform to trait 'Copyable': method 'copy' does not match the trait signature",
		);
	});

	test("a plain struct's copy method is an ordinary method", () => {
		expect(
			errors_of(`
struct Point {
	var int x
	func copy = (self, out Point) {
		return Point(self.x + 1)
	}
}
pub func main = () {
	const p = Point(1).copy()
	Console.write("\\{p.x}")
}
`),
		).toEqual([]);
	});
});

for (const arch of ["c", "aarch64"] as const) {
	test(`Array.copy() calls a Copyable element's own copy (${arch})`, async () => {
		await build_and_check_output(
			`
import System
mv struct Tag: Copyable {
	mv string name
	func copy = (self, out Tag) {
		Console.write("copy ")
		return Tag(self.name.copy())
	}
}
pub func main = () {
	var a = [Tag("x".copy()), Tag("y".copy())]
	var b = a.copy()
	a.set(0, Tag("z".copy()))
	Console.write(b.at(0).name + b.at(1).name + a.at(0).name)
}
`,
			`copyable_${arch}`,
			"copy copy xyz",
			true,
			{ arches: [arch], audit: true },
		);
	});
}
