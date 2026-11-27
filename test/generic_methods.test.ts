import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { compile_module } from "./spec/_helpers.ts";

// Generic methods (`func map<U> = (self, ...)`): each call binds the
// method's own type parameters and specializes a clone onto the struct
// (check_function_call_node's specialize_method).

function messages(source: string): string[] {
	return compile_module(source).map((e) => e.message);
}

describe("generic methods", () => {
	test("methods bind their own type parameters on every backend", async () => {
		const input = `
mv struct Pair<T> {
    var T first
    var T second

    pub func map<U> = (self, func (T, out U) f, out Pair<U>) {
        return Pair<U>(f(self.first), f(self.second))
    }

    pub func fold<A> = (self, A start, func (A, T, out A) f, out A) {
        return f(f(start, self.first), self.second)
    }
}

struct Labeler {
    var prefix = 7

    pub func label<V> = (self, V value, func (V, out string) show, out string) {
        return "#\\{self.prefix}" + show(value)
    }

    pub func pick<V> = (self, bool first, V a, V b, out V) {
        if first {
            return a
        }
        return b
    }
}

const p = Pair<int>(3, 4)
const squared = p.map((int x, out int) => x * x)
Console.write_line("\\{squared.first} \\{squared.second}")
const doubled = p.map((int x, out int) => x * 2)
Console.write_line("\\{doubled.first} \\{doubled.second}")
Console.write_line("\\{p.fold(10, (int acc, int x, out int) => acc + x)}")
const words = Pair<string>("n3", "n4")
const joined = words.fold("", (string acc, string w, out string) => acc + w)
Console.write_line(joined)

const l = Labeler()
Console.write_line(l.label(42, (int n, out string) => "\\{n}"))
Console.write_line(l.label(true, (bool b, out string) => "\\{b}"))
Console.write_line("\\{l.pick(true, 1, 2)} \\{l.pick(false, 5, 6)}")
Console.write_line(l.pick<string>(false, "a", "b"))
`;
		await build_and_check_output(
			input,
			"generic_methods",
			"9 16\n6 8\n17\nn3n4\n#742\n#7true\n1 6\nb\n",
			false,
			{ js: true },
		);
	});

	test("an uninferable type parameter is an error", () => {
		expect(
			messages(`
struct Maker {
    var n = 0

    pub func make<V> = (self, out V?) {
        return null
    }
}

const m = Maker()
m.make()
`).some((m) => m.startsWith("Cannot infer 'V' for generic method")),
		).toBe(true);
	});

	test("a written type argument count must match", () => {
		expect(
			messages(`
struct Box2 {
    var n = 0

    pub func same<V> = (self, V v, out V) {
        return v
    }
}

const b = Box2()
const x = b.same<int, int>(1)
`),
		).toContain("'same' takes 1 type argument(s), got 2");
	});
});

describe("generic methods in generic bodies", () => {
	test("a generic method may call another", async () => {
		const input = `
mv struct Pair<T> {
    var T first
    var T second

    pub func map<U> = (self, func (T, out U) f, out Pair<U>) {
        return Pair<U>(f(self.first), f(self.second))
    }

    pub func map_twice<U> = (self, func (T, out U) f, out Pair<U>) {
        const once = self.map(f)
        return Pair<U>(once.first, once.second)
    }
}

const p = Pair<int>(5, 6)
const q = p.map_twice((int x, out int) => x + 1)
Console.write_line("\\{q.first} \\{q.second}")
`;
		await build_and_check_output(input, "generic_methods_nested", "6 7\n", false, { js: true });
	});
});
