import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

describe("struct_copy_snapshot", () => {
	// STRUCT COPY WORD-COUNT: a struct whose body carries a 2-word field (a
	// nested two-uint64 struct, a Buffer payload, a {handle, func} binding)
	// must copy FULLY on every path — assignment, field store, container
	// storage, teardown. Guards the aarch64 struct-copy word count (a copy
	// loop that counts FIELDS instead of WORDS under-copies a 2-word field,
	// leaving the tail words garbage: huge `length` reads, teardown freeing
	// garbage slots, SIGBUS through views).
	//
	// (The original repro here used `.copy()` on a flat-scalars struct — but a
	// struct with nothing to deep-copy soundly byte-copies and gets no
	// synthesized `copy` method, so that spelling never compiled. The paths
	// below cover the same contract through the copies that DO exist.)
	describe("struct copy word count", () => {
		test(
			"value copy of a struct with a 2-word nested field is independent",
			{ timeout: 300000 },
			async () => {
				const input = `
import System

struct Inner {
	var uint64 a = 0
	var uint64 b = 0
}

struct Outer {
	var Inner inner = Inner()
	var int n = 0
}

pub func main = (Init init) {
	var Outer o1 = Outer()
	o1.inner.a = 5
	var Outer o2 = o1
	o2.inner.a = 9
	Console.write_line("\\{o1.inner.a}")
	Console.write_line("\\{o2.inner.a}")
}
`;
				const parsed = parse_raw(input);
				expect(parsed.errors).toEqual([]);
				// o1 untouched → 5; the copy mutated → 9 (a shared-tail under-copy
				// reads 9 for both).
				await build_and_check_output(input, "struct_copy_independent", "5\n9", true, {
					audit: false,
				});
			},
		);

		// The on_click storage shape: a mono List whose element is a 2-word mv
		// struct { uint64 handle, func () action }, assigned in a custom #init,
		// pushed, drained, popped, and torn down under the auditor (a fields-
		// counted copy leaves the cap/count word garbage → SIGABRT in the
		// element-destroy walk).
		test(
			"mono List of 2-word mv elements survives assign/push/drain/pop/teardown",
			{ timeout: 300000 },
			async () => {
				const input = `
import System

mv struct Binding {
	var uint64 handle = 0
	var func () action = Console.write_line

	pub func #init = (ref self) {
	}
}

pub mv struct Store {
	mv List<Binding> list = List<Binding>()
	var int ran = 0

	pub func #init = (ref self) {
		self.list = List<Binding>()
	}

	pub func add = (ref self, uint64 h, func () a) {
		var Binding b = Binding()
		b.handle = h
		b.action = a
		self.list.push(mv b)
	}

	pub func run_all = (ref self) {
		var int i = 0
		while i < self.list.length {
			var Binding b = self.list.at_or_panic(i)
			b.action()
			self.ran += 1
			i += 1
		}
	}

	pub func pop_one = (ref self) {
		var Binding b = self.list.pop()
		b.action()
	}
}

pub func main = (Init init) {
	var Store s = Store()
	s.add(1, func () { Console.write_line("one") })
	s.add(2, func () { Console.write_line("two") })
	s.run_all()
	Console.write_line("\\{s.ran}")
	s.pop_one()
	Console.write_line("\\{s.list.length}")
}
`;
				const parsed = parse_raw(input);
				expect(parsed.errors).toEqual([]);
				await build_and_check_output(
					input,
					"struct_copy_binding_list",
					"one\ntwo\n2\ntwo\n1",
					true,
					{
						audit: true,
					},
				);
			},
		);
	});
});

describe("nested_field_deep_copy", () => {
	// The nested-mv-user-struct half of the container-element field deep copy
	// (FOLLOWUP.md, "Owning container fields in container elements"): a value
	// struct whose member is ANOTHER mv struct that owns heap data (a `Map`/
	// `Buffer`/`string` field) stored in a `List` reads back through `at` as a
	// struct copy — and the binding's teardown reclaims owning nested-struct
	// fields, so the loaded copy must own an INDEPENDENT inner value or the
	// caller and the slot double-free. `load_T` composes the inner struct's
	// (auto-derived) `copy` for this; audit ON: the shallow load used to abort
	// at teardown (stale free).

	describe("nested mv struct field in a List element", () => {
		test("read back owns an independent Map-carrying inner struct", async () => {
			const input = `
mv struct Inner {
	mv Map<string, int> data = Map<string, int>()
}

mv struct Outer {
	mv Inner inner = Inner()
}

var list = List<Outer>()
var o = Outer()
o.inner.data.set("k", 7)
list.push(mv o)
var loaded = list.at_or_panic(0)
Console.write("n=\\{loaded.inner.data.length}\\n")
loaded.inner.data.remove("k")
var again = list.at_or_panic(0)
Console.write("still=\\{again.inner.data.get_or_panic("k")}\\n")
`;
			await build_and_check_output(input, "nested_field_map", "n=1\nstill=7\n");
		});

		test("read back owns an independent Buffer-carrying inner struct", async () => {
			// No indexed store here: a two-level field path (`o.inner.buf`) has no
			// tracked cap fact, so `store_int`'s `i < self.cap` constraint cannot
			// verify. The slab from `alloc` is ownership-relevant on its own — the
			// audit runtime catches the shallow load's double-free at teardown.
			const input = `
mv struct Inner {
	mv Buffer<int> buf = Buffer<int>()
}

mv struct Outer {
	mv Inner inner = Inner()
}

var list = List<Outer>()
var o = Outer()
var _ = o.inner.buf.alloc(4)
list.push(mv o)
var loaded = list.at_or_panic(0)
Console.write("cap=\\{loaded.inner.buf.cap}\\n")
`;
			await build_and_check_output(input, "nested_field_buffer", "cap=4\n");
		});

		test("read back owns an independent string-carrying inner struct", async () => {
			const input = `
mv struct Inner {
	mv string name = ""
}

mv struct Outer {
	mv Inner inner = Inner()
}

var list = List<Outer>()
var o = Outer()
o.inner.name = "alpha"
list.push(mv o)
var loaded = list.at_or_panic(0)
Console.write("n=\\{loaded.inner.name}\\n")
loaded.inner.name = "changed"
var again = list.at_or_panic(0)
Console.write("still=\\{again.inner.name}\\n")
`;
			await build_and_check_output(input, "nested_field_string", "n=alpha\nstill=alpha\n");
		});
	});
});

describe("rvalue_receiver", () => {
	// A method call on a struct RVALUE receiver — a constructor or a call
	// result, generic or not — needs an addressable self on C (a one-element
	// compound literal); `mv` struct results are hoisted by the checker.
	test("a method call on a struct rvalue", async () => {
		await build_and_check_output(
			`
mv struct Pair<T> {
	var T first
	var T second

	pub func larger = (self, out T) {
		if self.first > self.second {
			return self.first
		}
		return self.second
	}
}
struct Point {
	var int x
	var int y

	pub func sum = (self, out int) {
		return self.x + self.y
	}
}
Console.write_line("\\{Pair<int>(7, 3).larger()}")
struct Duo<T> {
	var T a
	var T b

	pub func first_of = (self, out T) {
		return self.a
	}
}
func mk = (out Point) {
	return Point(1, 2)
}
Console.write_line("\\{Point(2, 5).sum()}")
Console.write_line("\\{mk().sum()}")
Console.write_line("\\{Duo<int>(8, 9).first_of()}")
`,
			"rvalue_receiver",
			"7\n7\n3\n8\n",
			false,
			{ audit: true, js: true },
		);
	});
});

describe("owned_receiver", () => {
	// An OWNED class result used inline as a method receiver
	// (`Thread(fn()).start().result()`) must be anchored: the `mv out T`
	// method handed the caller a fresh instance, and an unanchored receiver
	// never reaches `#destroy` — for a `Task<T>` handle that destroy IS the
	// future release. The checker hoists the receiver into a scoped `var`
	// declaration so the scope-exit cleanup runs, exactly like the stored
	// handle form. Borrowed (shared-reference) returns must NOT be hoisted —
	// destroying one would double-free an instance someone else owns.

	describe("owned class result as receiver", () => {
		test("chained Coroutine(...).start().result() runs clean under audit", async () => {
			const input = `import System

func get_user = (uint64 id, out string) {
	Time.sleep_ms(20)
	return "ada"
}

pub func main = () {
	async {
		const user = Coroutine(get_user(1)).start().result() !! return
		Console.write_line(user)
	}
}
`;
			await build_and_check_output(input, "owned_recv_chained", "ada\n", true);
		});

		test("chained Thread(...).start().result_uint64() runs clean under audit", async () => {
			const input = `import System

func work = (uint64 n, out uint64) {
	return n * 2
}

pub func main = () {
	async {
		var uint64 r = Thread(work(21)).start().result_uint64()
		Console.write_line(r.to_string())
	}
}
`;
			await build_and_check_output(input, "owned_recv_chained_u64", "42\n", true);
		});

		test("a field receiver drives ref-self methods without hoisting", async () => {
			const input = `import System

mv struct Engine {
	pub var int hp = 0

	pub func set_hp = (ref self, int hp) {
		self.hp = hp
	}
}

mv struct Car {
	mv Engine engine

	pub func #init = (ref self, mv Engine e) {
		self.engine = mv e
	}
}

pub func main = () {
	var car = Car(Engine())
	car.engine.set_hp(200)
	Console.write_line(car.engine.hp.to_string())
}
`;
			await build_and_check_output(input, "owned_recv_shared", "200\n", true);
		});
	});
});
