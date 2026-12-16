import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("local_traits");

// Function-local traits whose name another function's local trait shares.
// Each is relabelled apart (`a_Speaker`, `b_Speaker`) like a local struct, so
// the C typedefs, vtables and trait default members of the two never collide,
// and each conformer binds to its own scope's trait.

describe("same-named local traits", () => {
	batch.test(
		"two functions declare their own trait with a default member",
		`
import System

func a = () {
	trait Speaker {
		func speak = (self, out string)
		func tag = (self, out string) { return "A" }
	}
	mv struct Dog : Speaker {
		mv string name
		func speak = (self, out string) { return self.name.copy() }
	}
	const Speaker s = Dog("rex")
	Console.write_line(s.speak())
	Console.write_line(s.tag())
}

func b = () {
	trait Speaker {
		func speak = (self, out int)
		func tag = (self, out string) { return "B" }
	}
	struct Cat : Speaker {
		func speak = (self, out int) { return 5 }
	}
	const Speaker s = Cat()
	Console.write_line("\\{s.speak()}")
	Console.write_line(s.tag())
}

pub func main = () {
	a()
	b()
}
`,
		"local_traits_default_members",
		"rex\nA\n5\nB\n",
		{ raw: true },
	);

	batch.test(
		"trait fields, trait parameters and bounds bind to their own scope",
		`
import System

func a = () {
	trait Counter {
		var int count
		func value = (self, out int) { return self.count }
	}
	struct MyCounter: Counter {
		var int count = 42
	}
	func show = (Counter c, out string) { return "a\\{c.value()}" }
	struct Holder<T: Counter> {
		pub var T item
		func get = (self, out int) { return self.item.value() }
	}
	const c = MyCounter()
	Console.write_line(show(c))
	const h = Holder<MyCounter>(MyCounter())
	Console.write_line("\\{h.get()}")
}

func b = () {
	trait Counter {
		mv string count
		func value = (self, out string) { return self.count.copy() }
	}
	mv struct MyCounter: Counter {
		mv string count = "seven"
	}
	func show = (Counter c, out string) { return "b" + c.value() }
	const c = MyCounter()
	Console.write_line(show(c))
}

pub func main = () {
	a()
	b()
}
`,
		"local_traits_fields_bounds",
		"a42\n42\nbseven\n",
		{ raw: true },
	);
});
