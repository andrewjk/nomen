import { describe, expect, test } from "vite-plus/test";

import { compile_main, compile_module } from "./_helpers.ts";

describe("spec: console", () => {
	test("Console write and write_line", () => {
		const input = `
Console.write("no newline")
Console.write_line("with newline")
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("Console read functions and platform", () => {
		const input = `
const line = Console.read_line()
const pw = Console.read_password("Password: ")
const c = Console.read_char()
const p = Console.platform()
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: ansi", () => {
	test("Ansi styling helpers", () => {
		const input = `
Console.write("\\{Ansi.bg_red("ERROR")}: it didn't work")
Console.write_line(Ansi.bold(Ansi.green("success")))
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: process", () => {
	test("Process.run captures the output", () => {
		const input = `
match Process.run("git", ["status", "--short"]) {
    case .ok(res) -> Console.write(res.stdout)
    case .fail(e) -> Console.write_line("could not start git")
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("a Process with arguments, cwd and environment", () => {
		const input = `
var p = Process("make", ["test"])
p.arg("--quiet")
p.cwd = "build"
p.set_env("CI", "1")
p.remove_env("DEBUG")

const res = p.output() !! ProcessOutput()
const code = p.status() !! -1
const sorted = Process("sort").output("pear\\napple\\n") !! ProcessOutput()
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("spawn a child and talk to it through pipes", () => {
		const input = `
match Process("cat").spawn() {
    case .ok(started) {
        var child = mv started
        var _ = child.write("hello\\n")
        const echoed = child.read_stdout() !! ""
        const rest = child.wait_output() !! ProcessOutput()
        Console.write(echoed + rest.stdout)
    }
    case .fail(e) -> Console.write_line("could not start cat")
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("Process.shell", () => {
		const input = `
const count = Process.shell("ls *.nm | wc -l") !! ProcessOutput()
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: json serde", () => {
	test("json_decode_into / json_encode round-trip a typed struct", () => {
		const input = `
mv struct Account {
	@rename("user")
	mv id = ""
	var active = true
	@skip
	mv cache = ""
}

func round_trip = (string text, out string) {
	var a = Account()
	json_decode_into(text, ref a)
	return json_encode(ref a)
}
`;
		expect(compile_module(input)).toEqual([]);
	});
});

describe("spec: generic construction", () => {
	test("T() constructs the bound type inside a generic body", () => {
		const input = `
mv struct Item {
    var n = 0
    mv label = ""
}

func default_of<T> = (T seed, out T) {
    var value = T()
    return value
}

func first_push<T> = (ref StableList<T> list, T seed) {
    var item = T()
    list.push(mv item)
}
`;
		expect(compile_module(input)).toEqual([]);
	});
});

describe("spec: generic methods", () => {
	test("a method binds its own type parameters per call", () => {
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

const p = Pair<int>(3, 4)
const doubled = p.map((int x, out int) => x * 2)
const total = p.fold(0, (int acc, int x, out int) => acc + x)
const same = p.map<int>((int x, out int) => x)
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("an unbound type parameter asks for type arguments", () => {
		const input = `
struct Maker {
    var n = 0

    pub func make<V> = (self, out V?) {
        return null
    }
}

const m = Maker()
m.make()
`;
		expect(
			compile_module(input).some((e) =>
				e.message.startsWith("Cannot infer 'V' for generic method Maker.make"),
			),
		).toBe(true);
	});
});
