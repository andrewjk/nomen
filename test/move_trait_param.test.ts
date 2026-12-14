import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("move_trait_param");

// A trait-typed value is a reference to a heap instance (a pointer with a
// vtable), so `mv Trait` transfers ownership exactly like `mv Class` — the
// callee reclaims it through the trait's `<Trait>_destroy` shim. This unblocks
// the allmark port's `RendererSet.add(mv Renderer r)` shape (the old
// workaround repeated push + map.set at every call site because `mv Trait`
// was rejected by the checker).

const PRELUDE = `import System

trait Animal {
	pub func speak = (self, out string)
}

mv struct Dog : Animal {
	pub func speak = (self, out string) {
		return "woof"
	}
}

mv struct Cat : Animal {
	pub func speak = (self, out string) {
		return "meow"
	}
}
`;

function run(title: string, name: string, expected: string, body: string): void {
	const input = PRELUDE + "\n" + body;
	batch.test(title, input, name, expected, { raw: true });
}

describe("mv trait parameters", () => {
	run(
		"mv Trait param is accepted and freed by the callee (audit)",
		"mv_trait_param_empty",
		"done\n",
		`
pub func take = (mv Animal a) {
}

pub func main = (Init init) {
	take(Dog())
	Console.write("done\\n")
}
`,
	);

	run(
		"mv Trait param stored into a List<Trait> (the RendererSet.add shape)",
		"mv_trait_add_list",
		"woof meow\ndone\n",
		`
pub mv struct Registry {
	pub mv List<Animal> items = List<Animal>()

	pub func add = (ref self, mv Animal r) {
		self.items.push(mv r)
	}
}

pub func main = (Init init) {
	var Registry reg = Registry()
	reg.add(Dog())
	reg.add(Cat())
	Console.write("\\{reg.items.at_or_panic(0).speak()} \\{reg.items.at_or_panic(1).speak()}\\n")
	Console.write("done\\n")
}
`,
	);

	run(
		"mv Trait param stored into a Map<string, Trait>",
		"mv_trait_add_map",
		"meow\ndone\n",
		`
pub mv struct Registry {
	pub mv Map<string, Animal> by_name = Map<string, Animal>()

	pub func add = (ref self, string name, mv Animal r) {
		self.by_name.set(mv name, mv r)
	}
}

pub func main = (Init init) {
	var Registry reg = Registry()
	reg.add("c", Cat())
	Console.write("\\{reg.by_name.get_or("c", Dog()).speak()}\\n")
	Console.write("done\\n")
}
`,
	);

	run(
		"read-only (non-mv) trait params still work unchanged",
		"mv_trait_readonly",
		"woof\ndone\n",
		`
pub func show = (Animal a) {
	Console.write("\\{a.speak()}\\n")
}

pub func main = (Init init) {
	show(Dog())
	Console.write("done\\n")
}
`,
	);
});
