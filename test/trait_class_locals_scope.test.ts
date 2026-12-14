import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("trait_class_locals_scope");

// trait_class_locals is name-keyed per-function state in both backends. A
// trait-typed local named `v` inside the monomorphized List<Trait>.copy used
// to leak into EVERY later function body sharing a local name, so their
// auto-free emitted `Trait_destroy(v)` for string/int elements — invalid C
// (`passing 'nomen_string' to parameter of incompatible type 'void *'`).
describe("trait_class_locals scoping", () => {
	batch.test(
		"List<Trait> and List<string> fields coexist (C auto-free)",
		`
import System

trait Rule {
	pub func name = (self, out string)
}

mv struct TextRule : Rule {
	pub func name = (self, out string) {
		return "text"
	}
}

mv struct Holder {
	pub mv List<Rule> rules = List<Rule>()
	pub mv List<string> names = List<string>()

	pub func #init = (ref self) {
	}
}

pub func main = (Init init) {
	var h = Holder()
	h.rules.push(TextRule())
	h.names.push("x")
	Console.write("\\{h.names.at_or_panic(0)}\\n")
	Console.write("done\\n")
}
`,
		"trait_locals_scope_holder",
		"x\ndone\n",
		{ raw: true },
	);

	batch.test(
		"by-value List<string> param after a trait list compiles",
		`
import System

trait Rule {
	pub func name = (self, out string)
}

mv struct TextRule : Rule {
	pub func name = (self, out string) {
		return "text"
	}
}

func count = (List<string> items, out int) {
	return items.length
}

pub func main = (Init init) {
	var rules = List<Rule>()
	rules.push(TextRule())
	var items = List<string>()
	items.push("a")
	items.push("b")
	Console.write("\\{count(items)}\\n")
	Console.write("done\\n")
}
`,
		"trait_locals_scope_param",
		"2\ndone\n",
		{ raw: true },
	);

	// The trait record must be tied to the DECLARATION, not a body-global
	// name map: a trait-typed local's binding used to outlive its scope, so
	// a same-named string local in a SIBLING scope was reclaimed with
	// `Rule_destroy(v)` — invalid C (`passing 'nomen_string' to parameter of
	// incompatible type 'void *'`).
	batch.test(
		"same-named string local in a sibling scope is not poisoned",
		`
import System

trait Rule {
	pub func name = (self, out string)
}

mv struct TextRule : Rule {
	pub func name = (self, out string) {
		return "text"
	}
}

pub func main = (Init init) {
	if true {
		var Rule v = TextRule()
		Console.write("\\{v.name()}\\n")
	}
	if true {
		var string v = "str"
		Console.write("\\{v}\\n")
	}
	Console.write("done\\n")
}
`,
		"trait_locals_sibling_scope",
		"text\nstr\ndone\n",
		{ raw: true },
	);

	// Shadowing: an OUTER trait-typed local live across an inner same-named
	// non-trait declaration. The inner scope's reclaim must not free the
	// outer instance, and the outer local must still be reclaimed (and
	// re-destroyed on reassignment) through its own trait shim.
	batch.test(
		"inner same-named local shadows an outer trait local",
		`
import System

trait Rule {
	pub func name = (self, out string)
}

mv struct TextRule : Rule {
	pub func name = (self, out string) {
		return "text"
	}
}

mv struct BoldRule : Rule {
	pub func name = (self, out string) {
		return "bold"
	}
}

pub func main = (Init init) {
	var Rule v = TextRule()
	if true {
		var string v = "inner"
		Console.write("\\{v}\\n")
	}
	v = BoldRule()
	Console.write("\\{v.name()}\\n")
	Console.write("done\\n")
}
`,
		"trait_locals_shadowing",
		"inner\nbold\ndone\n",
		{ raw: true },
	);

	// A class-backed trait local used to leave name-keyed state behind when
	// its scope ended (C: class_vars, aarch64: trait_class_locals), and a
	// same-named value-struct-backed trait local in a sibling scope then
	// inherited it. C passed the struct by value where the instance pointer
	// was expected (clang type error); aarch64 dereferenced the inline
	// struct's first field as a vtable pointer (SIGSEGV). Both backends now
	// scope their bindings (class_vars_frames / trait_class_frames), so
	// each block dispatches through its own storage form: pointer + deref
	// for the class, &local for the inline struct.
	batch.test(
		"value-struct trait local after a same-named class-backed sibling",
		`
import System

trait Speak {
	pub func speak = (self, out string)
}

mv struct Dog : Speak {
	pub func speak = (self, out string) {
		return "woof"
	}
}

struct Robot : Speak {
	pub var int id = 0
	pub func speak = (self, out string) {
		return "beep"
	}
	pub func #init = (ref self) {
	}
}

pub func main = (Init init) {
	if true {
		var Speak s = Dog()
		Console.write("\\{s.speak()}\\n")
	}
	if true {
		var Speak s = Robot()
		Console.write("\\{s.speak()}\\n")
	}
	Console.write("done\\n")
}
`,
		"trait_locals_value_struct_sibling",
		"woof\nbeep\ndone\n",
		{ raw: true },
	);
});

// The Map rehash body declares locals `k`/`v`; before the per-function
// scoping those names could be poisoned by a trait-typed local in
// another monomorphized body, emitting `Trait_destroy(v)` for the
// rehashed strings (invalid C).
batch.test(
	"Map<string,string> rehash next to a trait list",
	`
import System

trait Rule {
	pub func name = (self, out string)
}

mv struct TextRule : Rule {
	pub func name = (self, out string) {
		return "text"
	}
}

pub func main = (Init init) {
	var rules = List<Rule>()
	rules.push(TextRule())

	var m = Map<string, string>()
	m.set("a", "1")
	m.set("b", "2")
	m.set("c", "3")
	m.set("d", "4")
	m.set("e", "5")
	m.set("f", "6")
	m.set("g", "7")
	var first = m.get_or("g", "")
	Console.write("\\{first}\\n")
}
`,
	"trait_locals_scope_map_rehash",
	"7\n",
	{ raw: true },
);

describe("Map with struct values", () => {
	batch.test(
		"Map<string, Struct> stores and loads value structs",
		`
import System

pub mv struct LinkReference {
	pub mv string url = ""
	pub mv string title = ""
}

pub func main = (Init init) {
	var refs = Map<string, LinkReference>()
	var LinkReference r = LinkReference()
	r.url = "http://example"
	r.title = "Example"
	// B1 cutover: LinkReference is mv — Map.set takes a mv TV; the
	// donor transfers (and is not read again).
	refs.set("l1", mv r)
	if refs.has("l1") {
		var LinkReference got = refs.get_or("l1", LinkReference())
		Console.write("\\{got.url} \\{got.title}\\n")
	}
	Console.write("done\\n")
}
`,
		"map_struct_values_roundtrip",
		"http://example Example\ndone\n",
		{ raw: true },
	);
});
