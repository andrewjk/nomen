import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// A container can't copy when one of its type arguments can't be copied: an
// owning class or trait instance (not a `Box`), or an owning struct with no
// deep copy. The rule reads the type arguments, not the container's name, so
// Map, Set and List are rejected alike, and such an instantiation isn't
// Copyable — an outer container can't copy it either.

function errors_of(src: string): string[] {
	return parse_with_imports(src).errors.map((e) => e.message.split("\n")[0]);
}

const ANIMAL = `
trait Animal {
	pub func speak = (self, out string)
}

mv struct Dog: Animal {
	pub func speak = (self, out string) {
		return "woof"
	}
}
`;

describe("copy blocked by a type argument", () => {
	test("a Map with class or trait values rejects copy", () => {
		expect(
			errors_of(`${ANIMAL}
pub func main = () {
	var m = Map<string, Animal>()
	m.set("d", Dog())
	var c = m.copy()
}
`)[0],
		).toBe(
			"Map<string, Animal>.copy() would share the stored Animal instances between the source and the copy — each frees them on destroy (a double free). Nomen has no auto-clone: keep one mv Map and index into it, or rebuild it with fresh instances.",
		);
	});

	test("a List of such maps rejects copy too", () => {
		const errors = errors_of(`${ANIMAL}
pub func main = () {
	var l = List<Map<string, Animal>>()
	var c = l.copy()
}
`);
		expect(errors.some((e) => e.includes("would share the stored"))).toBe(true);
	});

	test("a struct with no deep copy (a Box field) blocks a Map copy", () => {
		const errors = errors_of(`
mv struct Handle {
	mv Box<int> b
}
pub func main = () {
	var m = Map<string, Handle>()
	var c = m.copy()
}
`);
		expect(errors[0]).toContain(
			"Map<string, Handle>.copy() would share the stored Handle instances",
		);
	});
});

for (const arch of ["c", "aarch64"] as const) {
	test(`a Map of copyable values still copies (${arch})`, async () => {
		await build_and_check_output(
			`
import System
mv struct Tag {
	mv string name
}
pub func main = () {
	var m = Map<string, Tag>()
	m.set("a".copy(), Tag("x".copy()))
	var c = m.copy()
	m.set("a".copy(), Tag("y".copy()))
	Console.write(c.get_or_panic("a").name + m.get_or_panic("a").name)
}
`,
			`copy_blocking_${arch}`,
			"xy",
			true,
			{ arches: [arch], audit: true },
		);
	});
}
