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
	const p = t.result() !! return
	var u = Thread(() => make_pair(5)).start()
	const q = u.result() !! return
	var v = Thread(make_cell(7)).start()
	const c = v.result() !! return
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
	const b = t.result() !! return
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

// The aarch64 companion's typedef must match the aarch64 layout, since its
// spawn trampoline copies the result struct by value. It wrote a fixed-array
// field as one element (no length header, no inline elements) and dropped a
// nullable field's `_has` flag, so the typedef was smaller than the struct
// and the copy into the result cell overran it (a bus error or segfault).
test("a Task result with fixed-array and nullable fields", async () => {
	await build_and_check_output(
		`import System

struct Band {
	var lo = 0
	var float[4] vals = [0.0, 0.0, 0.0, 0.0]
}

struct Inner {
	var int a
	var int b
}

struct Holder {
	var int? x
	var Inner? inner
	var int y
}

func make_band = (int lo, out Band) {
	var b = Band()
	b.lo = lo
	b.vals.set(3, 2.5)
	return b
}

func make_holder = (int v, out Holder) {
	return Holder(v, Inner(v, v + 1), v * 3)
}

pub func main = () {
	var tb = Thread(make_band(7)).start()
	const b = tb.result() !! return
	var th = Thread(make_holder(4)).start()
	const h = th.result() !! return
	Console.write_line("\\{b.lo} \\{b.vals.at(3) == 2.5} \\{h.x ?? -1} \\{h.inner?.b ?? -1} \\{h.y}")
}
`,
		"task_layout_result",
		"7 true 4 5 12\n",
		true,
		{ js: true, audit: true },
	);
});
