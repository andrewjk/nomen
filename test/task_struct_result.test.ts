import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A Thread whose function returns a STRUCT: the spawn trampoline named the
// result by its bare typedef (`Pair`), which the aarch64 companion spells
// `nm_Pair` (clang: "must use 'struct' tag"), and a GENERIC result
// (`Cell<int>`) instantiated `Task<Cell>` — dropping the type arguments —
// so both backends named a `struct Cell` that doesn't exist. The result is
// now named by its mono struct tag and `Task<T>` keeps `T`'s arguments.
test("a struct-typed Task result", async () => {
	await build_and_check_output(
		`import System

struct Pair {
	var int a
	var int b
}

struct Cell<T> {
	var T v
}

func make_pair = (int n, out Pair) {
	return Pair(n, n * 2)
}

func make_cell = (int n, out Cell<int>) {
	return Cell<int>(n + 1)
}

pub func main = () {
	var t = Thread(make_pair(3)).start()
	const p = t.result()
	var u = Thread(() => make_pair(5)).start()
	const q = u.result()
	var v = Thread(make_cell(7)).start()
	const c = v.result()
	Console.write_line("\\{p.a} \\{p.b} \\{q.a} \\{q.b} \\{c.v}")
}
`,
		"task_struct_result",
		"3 6 5 10 8\n",
		true,
		{ js: true, audit: true },
	);
});

// A generic System container result: `Buffer<float>` emitted a bare
// `Buffer` (no such struct) on both backends.
test("a Buffer<float> Task result", async () => {
	await build_and_check_output(
		`import System

func make_buf = (int n, mv out Buffer<float>) {
	var b = Buffer<float>()
	b.alloc_float(n)
	if 0 < b.cap {
		b.store_float(0, 1.5)
	}
	return b
}

pub func main = () {
	var t = Thread(make_buf(4)).start()
	const b = t.result()
	if 0 < b.cap {
		Console.write_line("\\{b.load_float(0) == 1.5} \\{b.cap}")
	}
}
`,
		"task_buffer_result",
		"true 4\n",
		true,
		{ js: true, audit: true },
	);
});
