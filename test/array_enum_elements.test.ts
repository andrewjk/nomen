import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// `Array<E>` of a data `mv enum`, on aarch64, C (audit leak-checked) and JS:
// the buffer owns each element's active-case payloads. `Array.with`, `set`,
// `copy`, `+` and `*` deep-copy them; element reads (`for … of`, `at`, a
// `match` on `at`) borrow the slot; the buffer frees every element.

const prelude = `import System

mv enum Tag {
	case name(string s)
	case none
}

mv struct Holder {
	var Array<Tag> tags
}

func show = (Array<Tag> xs) {
	for t of xs {
		match t {
			case .name(s) -> Console.write("\\{s} ")
			case .none -> Console.write("- ")
		}
	}
}

func eat = (mv Array<Tag> xs) {
	show(xs)
}
`;

async function run(name: string, body: string, expected: string): Promise<void> {
	await build_and_check_output(
		`${prelude}
func run = () {
${body}
}

pub func main = () {
	run()
	Console.write_line("")
}
`,
		name,
		expected,
		true,
		{ js: true, audit: true },
	);
}

test("Array.with copies the seed into every slot", async () => {
	await run(
		"array_enum_with",
		`	var a = Array.with(Tag.name("a" + "b"), 2)
	show(a)`,
		"ab ab \n",
	);
});

test("element reads borrow the slot", async () => {
	await run(
		"array_enum_reads",
		`	var a = Array.with(Tag.name("a" + "b"), 2)
	const t = a.at(1)
	match t {
		case .name(s) -> Console.write("\\{s} ")
		case .none -> Console.write("- ")
	}
	match a.at(0) {
		case .name(s) -> Console.write("\\{s} ")
		case .none -> Console.write("- ")
	}
	Console.write("\\{a.length} ")`,
		"ab ab 2 \n",
	);
});

test("set frees the displaced element and copies the new one", async () => {
	await run(
		"array_enum_set",
		`	var a = Array.with(Tag.none, 2)
	a.set(0, Tag.name("a" + "b"))
	a.set(0, Tag.name("x" + "y"))
	show(a)`,
		"xy - \n",
	);
});

test("copy is deep", async () => {
	await run(
		"array_enum_copy",
		`	var a = Array.with(Tag.none, 2)
	a.set(0, Tag.name("a" + "b"))
	const b = a.copy()
	a.set(0, Tag.name("c" + "d"))
	show(b)
	show(a)`,
		"ab - cd - \n",
	);
});

test("+ and * copy the elements", async () => {
	await run(
		"array_enum_ops",
		`	var a = Array.with(Tag.name("a" + "b"), 1)
	const b = a + a
	const c = a * 2
	show(b)
	show(c)`,
		"ab ab ab ab \n",
	);
});

test("an Array<E> struct field owns its elements", async () => {
	await run(
		"array_enum_field",
		`	var h = Holder(Array.with(Tag.name("a" + "b"), 2))
	h.tags.set(1, Tag.none)
	show(h.tags)
	h.tags = Array.with(Tag.name("q" + "r"), 1)
	show(h.tags)`,
		"ab - qr \n",
	);
});

test("an mv Array<E> param takes the buffer", async () => {
	await run(
		"array_enum_mv_param",
		`	const a = Array.with(Tag.name("a" + "b"), 2)
	eat(mv a)`,
		"ab ab \n",
	);
});
