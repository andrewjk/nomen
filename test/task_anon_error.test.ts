import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A task whose function has an anonymous error set (`! [.a, .b]`) can't join
// its errors with `Cancelled` (anonymous sets don't compose), so `result()`
// returns the function's whole Result as its value: `t.result()!` is an
// `int ! [.missing, .slow]`. On aarch64 a declaration from that `!` stored the
// inner Result's ADDRESS instead of copying it (garbage tag and payload).
describe("unwrapping a Result whose value is an enum with data", () => {
	test("a task with an anonymous error set hands back its Result", async () => {
		const input = `
import System

func fetch = (int id, out int ! [.missing, .slow]) {
	if id == 0 {
		return .missing
	}
	return id * 10
}

func load = (int id, out int ! Cancelled) {
	var t = Coroutine(fetch(id)).start()
	const r = t.result()!
	return r !! -1
}

func reload = (int id, out int ! Cancelled) {
	var t = Coroutine(fetch(id)).start()
	var r = t.result()!
	var u = Coroutine(fetch(id + 1)).start()
	r = u.result()!
	return r !! -1
}

pub func main = () {
	Console.write_line("\\{load(4) !! 0} \\{load(0) !! 0} \\{reload(4) !! 0}")
}
`;
		await build_and_check_output(input, "task_anon_error", "40 -1 50\n", true, {
			audit: true,
			js: true,
		});
	});

	test("const x = f()! keeps an enum-with-data value", async () => {
		const input = `
import System

enum Shape {
	case dot
	case circle(int radius)
}

error ShapeError {
	case bad
}

func make = (int r, out Shape ! ShapeError) {
	if r < 0 {
		return ShapeError.bad
	}
	return Shape.circle(r)
}

func area = (int r, out int ! ShapeError) {
	const s = make(r)!
	match s {
		case .dot {
			return 0
		}
		case .circle(radius) {
			return radius * radius * 3
		}
	}
}

pub func main = () {
	Console.write_line("\\{area(2) !! -1} \\{area(-1) !! -1}")
}
`;
		await build_and_check_output(input, "result_unwrap_enum_value", "12 -1\n", true, {
			audit: true,
			js: true,
		});
	});
});
