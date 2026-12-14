import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import { parse_program } from "./parse_with_imports.ts";

// A plain `out string` body may return a field: the return copies it, and the
// field keeps its own buffer (SPEC, "Returned Ownership"). The audit runtime
// flags a double free or a leak.
const prelude = `import System

mv struct Tag {
	mv text = "t".copy()
}

mv struct Pet {
	mv label = "x".copy()
	mv tag = Tag()

	func name = (self, out string) {
		return self.label
	}

	func tag_text = (self, out string) {
		return self.tag.text
	}

	func label_ref = (self, ref out string) {
		return self.label
	}

	func tag_ref = (self, ref out Tag) {
		return self.tag
	}
}

func pet_name = (Pet p, out string) {
	return p.label
}

func fresh_name = (out string) {
	var p = Pet()
	p.label = "local".copy()
	return p.label
}
`;

const cases: [string, string, string][] = [
	[
		"method",
		`var p = Pet()\n\tp.label = "rex".copy()\n\tconst n = p.name()\n\tp.label = "max".copy()\n\tConsole.write_line(n + " " + p.label)`,
		"rex max",
	],
	["param", `var p = Pet()\n\tp.label = "rex".copy()\n\tConsole.write_line(pet_name(p))`, "rex"],
	[
		"nested",
		`var p = Pet()\n\tp.tag.text = "nested".copy()\n\tConsole.write_line(p.tag_text())`,
		"nested",
	],
	["local", `Console.write_line(fresh_name())`, "local"],
	[
		"ref_out",
		`var p = Pet()\n\tp.label = "rex".copy()\n\tconst n = p.label_ref()\n\tconst t = p.tag_ref()\n\tConsole.write_line(n + " " + t.text)`,
		"rex t",
	],
	[
		"loop",
		`var p = Pet()\n\tvar i = 0\n\twhile i < 3; i += 1 {\n\t\tConsole.write(p.name())\n\t}\n\tConsole.write_line("")`,
		"xxx",
	],
];

for (const [label, body, out] of cases) {
	for (const arch of ["c", "aarch64"] as const) {
		test(`${label} (${arch})`, async () => {
			await build_and_check_output(
				`${prelude}\npub func main = () {\n\t${body}\n}\n`,
				`string_return_field_${label}_${arch}`,
				out,
				true,
				{ arches: [arch] },
			);
		});
	}
}

test("an owning return slot still can't take a field", () => {
	const input = `import System

mv struct Pet {
	mv label = "x".copy()

	func take = (self, mv out string) {
		return self.label
	}
}
`;
	const messages = parse_program(input).errors.map((e) => e.message);
	expect(messages.some((m) => m.includes("cannot copy 'string' out of field 'label'"))).toBe(true);
});

// An owning struct is never copied implicitly — not into a local, not out of
// a parameter, and not out of a plain `out` either: `.copy()` is spelled.
test("a plain out struct field return needs .copy()", () => {
	const input = `import System

mv struct Tag {
	mv text = "t".copy()
}

mv struct Pet {
	mv tag = Tag()

	func tag_of = (self, out Tag) {
		return self.tag
	}
}
`;
	const messages = parse_program(input).errors.map((e) => e.message);
	expect(
		messages.some(
			(m) => m.includes("cannot copy 'Tag' out of field 'tag'") && m.includes(".copy()"),
		),
	).toBe(true);
	expect(parse_program(input.replace("return self.tag", "return self.tag.copy()")).errors).toEqual(
		[],
	);
});

test("a ref out return lends the field", () => {
	const input = `import System

mv struct Pet {
	mv label = "x".copy()

	func name = (self, ref out string) {
		return self.label
	}
}
`;
	expect(parse_program(input).errors).toEqual([]);
});

describe("string_return_literal", () => {
	// A literal returned through a plain `out` is owned by the caller but not
	// copied: its bytes live in the returned-literal section, which every free
	// skips (build.ts C_STATIC_LIT_RUNTIME). The audit runtime flags a free of
	// those bytes (a stale free) and a leak alike.
	describe("a returned string literal", () => {
		const prelude = `import System

func name = (out string) {
	return "rex"
}

func empty = (out string) {
	return ""
}

mv struct Pet {
	mv label = "x".copy()
}
`;

		const cases: [string, string, string][] = [
			["bound and freed", `const n = name()\n\tConsole.write_line(n)`, "rex"],
			[
				"called in a loop",
				`var i = 0\n\twhile i < 3; i += 1 {\n\t\tConsole.write(name())\n\t}\n\tConsole.write_line("")`,
				"rexrexrex",
			],
			["concatenated", `const n = name() + "!"\n\tConsole.write_line(n)`, "rex!"],
			[
				"written with set",
				`var n = name()\n\tif n.length > 0 {\n\t\tn.set(0, 'R')\n\t}\n\tConsole.write_line(n + " " + name())`,
				"Rex rex",
			],
			[
				"stored in a field",
				`var p = Pet()\n\tp.label = name()\n\tConsole.write_line(p.label)`,
				"rex",
			],
			["reassigned", `var n = name()\n\tn = "other".copy()\n\tConsole.write_line(n)`, "other"],
			["empty", `const e = empty()\n\tConsole.write_line("[\\{e}]")`, "[]"],
			[
				"pushed to a list",
				`var xs = List<string>()\n\txs.push(name())\n\txs.push(name())\n\tconst second = xs.at_or(1, "-")\n\tConsole.write_line("\\{xs.length} " + second)`,
				"2 rex",
			],
		];

		for (const [label, body, out] of cases) {
			const slug = label.replaceAll(" ", "_");
			for (const arch of ["c", "aarch64"] as const) {
				test(`${label} (${arch})`, async () => {
					await build_and_check_output(
						`${prelude}\npub func main = () {\n\t${body}\n}\n`,
						`string_return_literal_${slug}_${arch}`,
						out,
						true,
						{ arches: [arch] },
					);
				});
			}
		}
	});
});
