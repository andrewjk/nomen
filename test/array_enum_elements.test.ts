import { output_batch } from "./output_batch";

const batch = output_batch("array_enum_elements");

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

function run(title: string, name: string, body: string, expected: string): void {
	batch.test(
		title,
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
		{ raw: true, js: true, audit: true },
	);
}

run(
	"Array.with copies the seed into every slot",
	"array_enum_with",
	`	var a = Array.with(Tag.name("a" + "b"), 2)
	show(a)`,
	"ab ab \n",
);

run(
	"element reads borrow the slot",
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

run(
	"set frees the displaced element and copies the new one",
	"array_enum_set",
	`	var a = Array.with(Tag.none, 2)
	a.set(0, Tag.name("a" + "b"))
	a.set(0, Tag.name("x" + "y"))
	show(a)`,
	"xy - \n",
);

run(
	"copy is deep",
	"array_enum_copy",
	`	var a = Array.with(Tag.none, 2)
	a.set(0, Tag.name("a" + "b"))
	const b = a.copy()
	a.set(0, Tag.name("c" + "d"))
	show(b)
	show(a)`,
	"ab - cd - \n",
);

run(
	"+ and * copy the elements",
	"array_enum_ops",
	`	var a = Array.with(Tag.name("a" + "b"), 1)
	const b = a + a
	const c = a * 2
	show(b)
	show(c)`,
	"ab ab ab ab \n",
);

run(
	"an Array<E> struct field owns its elements",
	"array_enum_field",
	`	var h = Holder(Array.with(Tag.name("a" + "b"), 2))
	h.tags.set(1, Tag.none)
	show(h.tags)
	h.tags = Array.with(Tag.name("q" + "r"), 1)
	show(h.tags)`,
	"ab - qr \n",
);

run(
	"an mv Array<E> param takes the buffer",
	"array_enum_mv_param",
	`	const a = Array.with(Tag.name("a" + "b"), 2)
	eat(mv a)`,
	"ab ab \n",
);
