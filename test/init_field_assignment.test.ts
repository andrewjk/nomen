import { describe, expect, test } from "vite-plus/test";

import parse from "../src/parse.ts";
import build_and_check_output from "./build_and_check_output.ts";
import { parse_raw } from "./parse_with_imports.ts";
import test_error from "./test_error.ts";

describe("#init field completeness", () => {
	test("class field with no default and no assignment errors", () => {
		const input = `
mv struct Person {
  mv string name
  var int age
  pub func #init = (ref self) {
    self.age = 42
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(input, "Field 'name' is not assigned by '#init' and has no default", 3, 3),
		]);
	});

	test("all fields assigned is fine", () => {
		const input = `
mv struct Person {
  mv string name
  var int age
  pub func #init = (ref self, string n, int a) {
    self.name = n
    self.age = a
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("defaulted field need not be assigned", () => {
		const input = `
mv struct Counter {
  var int count = 0
  mv string label
  pub func #init = (ref self, string l) {
    self.label = l
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("struct field with no default and no assignment errors", () => {
		const input = `
struct Pair {
  var int x
  var int y
  func #init = (ref self, int a) {
    self.x = a
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(input, "Field 'y' is not assigned by '#init' and has no default", 4, 3),
		]);
	});

	test("assignment inside a conditional branch counts", () => {
		const input = `
mv struct Person {
  mv string name
  pub func #init = (ref self, int v) {
    if v > 0 {
      self.name = "pos"
    } else {
      self.name = "neg"
    }
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("every overload must assign the field", () => {
		const input = `
mv struct Person {
  mv string name
  pub func #init = (ref self) {
    self.name = "anon"
  }
  pub func #init = (ref self, int v) {
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(input, "Field 'name' is not assigned by '#init' and has no default", 3, 3),
		]);
	});

	test("a method dispatched on self is followed", () => {
		const input = `
mv struct Person {
  mv string name
  pub func #init = (ref self) {
    self.setup()
  }
  func setup = (ref self) {
    self.name = "x"
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("a method dispatched on self that skips the field is diagnosed", () => {
		const input = `
mv struct Person {
  mv string name
  pub func #init = (ref self) {
    self.setup()
  }
  func setup = (ref self) {
    var int unused = 1
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(input, "Field 'name' is not assigned by '#init' and has no default", 3, 3),
		]);
	});

	test("passing self to a ref helper is followed", () => {
		const input = `
struct Pair {
  var int x
  func #init = (ref self) {
    fill(ref self)
  }
}
func fill = (ref Pair p) {
  p.x = 1
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("a helper that does not assign the field is diagnosed", () => {
		const input = `
struct Pair {
  var int x
  func #init = (ref self) {
    fill(ref self)
  }
}
func fill = (ref Pair p) {
  var int unused = p.x
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(input, "Field 'x' is not assigned by '#init' and has no default", 3, 3),
		]);
	});

	test("a by-value helper takes a copy, so it cannot initialize", () => {
		const input = `
struct Pair {
  var int x
  func #init = (ref self) {
    look(self)
  }
}
func look = (Pair p) {
  var int seen = p.x
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(input, "Field 'x' is not assigned by '#init' and has no default", 3, 3),
		]);
	});

	test("a mutable borrow of a mv struct drives ref-self methods", () => {
		const input = `
mv struct Person {
  mv string name
  func set_name = (ref self) {
    self.name = "x"
  }
  pub func #init = (ref self) {
    fill(ref self)
  }
}
func fill = (ref Person p) {
  p.set_name()
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("a value-struct re-bind inside a helper is a copy, not an alias", () => {
		const input = `
struct Pair {
  var int x
  func set = (ref self) {
    self.x = 1
  }
  func #init = (ref self) {
    fill(ref self)
  }
}
func fill = (ref Pair p) {
  var Pair t = p
  t.set()
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(input, "Field 'x' is not assigned by '#init' and has no default", 3, 3),
		]);
	});

	test("raw in a followed callee keeps the init exempt", () => {
		const input = `
mv struct Handle {
  var uint64 id
  func touch = (ref self) {
  #if META.arch == "c" {
  	#raw {
  	  self->id = 3;
  	}
  }
  }
  pub func #init = (ref self) {
    self.touch()
  }
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors).toEqual([]);
	});

	test("mutually recursive helpers terminate and are diagnosed", () => {
		const input = `
mv struct Person {
  mv string name
  func a = (ref self) {
    self.b()
  }
  func b = (ref self) {
    self.a()
  }
  pub func #init = (ref self) {
    self.a()
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(input, "Field 'name' is not assigned by '#init' and has no default", 3, 3),
		]);
	});

	test("dispatch through a func-typed field is rejected", () => {
		const input = `
mv struct Handler {
  var func () cb
  mv string tag
  pub func #init = (ref self) {
    self.cb()
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"Cannot verify that '#init' assigns every field: the call to 'self.cb' cannot be resolved. Assign fields directly or call resolvable helpers, or declare field defaults.",
				5,
				3,
			),
		]);
	});

	test("an unverifiable init with every field defaulted is fine", () => {
		const input = `
mv struct Handler {
  var func () cb = () => 0
  pub func #init = (ref self) {
    self.cb()
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("trusted (allow_internal) raw constructors stay exempt", () => {
		const input = `
mv struct Handle {
  var uint64 id
  pub func #init = (ref self) {
  #if META.arch == "c" {
  	#raw {
  	  self->id = 7;
  	}
  }
  }
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors).toEqual([]);
	});

	test("compound assignment does not count as initialization", () => {
		const input = `
mv struct Counter {
  var int count
  pub func #init = (ref self) {
    self.count += 1
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(input, "Field 'count' is not assigned by '#init' and has no default", 3, 3),
		]);
	});

	test("generic struct custom init is checked at monomorphization", () => {
		const input = `
struct Box<T> {
  var T item
  var int stamp
  pub func #init = (ref self, T item) {
    self.item = item
  }
}
func main = () {
  var Box<int> b = Box(1)
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(input, "Field 'stamp' is not assigned by '#init' and has no default", 4, 3),
		]);
	});
});

// The C backend's #init body is its own statement loop: it now surfaces a
// statement's nested call-argument temps first, as a block does
// (`self.b = Pair.twice(self.a)` declared `_param_N` mid-assignment).
describe("#init call arguments", () => {
	test("a static call on a field read inside #init", async () => {
		const input = `
import System

struct Pair {
	var uint64 a = 0
	var b = 0

	pub func #init = (ref self {}, int seed) {
		self.a = seed as uint64
		self.b = Pair.twice(self.a)
	}

	func twice = (uint64 x, out int) {
		return (x * 2) as int
	}
}

pub func main = () {
	const p = Pair(4)
	Console.write_line("\\{p.b}")
}
`;
		await build_and_check_output(input, "init_call_arg_temp", "8\n", true, {
			audit: true,
			js: true,
		});
	});
});

describe("init_string_field", () => {
	describe("#init string fields", () => {
		test("an interpolation of a string parameter assigns into a field", async () => {
			const input = `import System

mv struct Label {
	mv string text = ""

	#init = (ref self, string prefix, int n = 1) {
		self.text = "\\{prefix}\\{n}"
	}
}

pub func main = () {
	const a = Label("p", 4)
	const b = Label("q")
	Console.write_line("\\{a.text} \\{b.text}")
}
`;
			await build_and_check_output(input, "init_string_field_interp", "p4 q1\n", true, {
				js: true,
			});
		});
	});
});
