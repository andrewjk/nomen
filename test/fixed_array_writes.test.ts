import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// `xs.at(i) = v` on a fixed-size array (a local or a `ref T[N]` param) is
// rewritten to `xs.set(i, v)`: aarch64 used to drop the store.
const ELEMENT_WRITES = `
import System

func bump = (ref int[3] xs, int k) {
	xs.at(0) = xs.at(0) + 100
	var i = 0
	while i < 3; i += 1 {
		xs.at(i) += k
	}
	xs.at(2) *= 2
}

pub func main = (Init init) {
	var int[3] xs = [1, 2, 3]
	bump(ref xs, 10)
	var i = 0
	var s = 0
	while i < 3; i += 1 {
		xs.at(i) = xs.at(i) + 1
		s = s + xs.at(i)
	}
	Console.write("\\{xs.at(0)} \\{xs.at(1)} \\{xs.at(2)} \\{s}")
}
`;

// A fixed-size array of structs as a field: it was sized as ONE element, so
// the fields after it (and the frame slots after a local) overlapped it.
const STRUCT_ARRAY_FIELDS = `
import System

struct Body {
	var int x
	var int vx
}

struct Holder {
	var Body[3] bodies
	var int tag
	var int[2] ns
	var int tail
}

func advance = (ref Body[3] bodies, int dt) {
	var i = 0
	while i < 3; i += 1 {
		bodies.at(i).x = bodies.at(i).x + dt * bodies.at(i).vx
	}
}

pub func main = (Init init) {
	var h = Holder([Body(0, 3), Body(0, 4), Body(0, 5)], 7, [8, 9], 10)
	advance(ref h.bodies, 1)
	advance(ref h.bodies, 2)
	const b = h.bodies.at(1)
	Console.write("\\{h.bodies.at(0).x} \\{b.x} \\{h.bodies.at(2).x} \\{h.tag} \\{h.ns.at(1)} \\{h.tail}")
}
`;

describe("fixed-size array writes", () => {
	test("element writes through a ref param and a local", async () => {
		await build_and_check_output(
			ELEMENT_WRITES,
			"fixed_array_element_writes",
			"112 13 27 152",
			true,
		);
	});

	test("struct array fields keep their neighbours", async () => {
		await build_and_check_output(
			STRUCT_ARRAY_FIELDS,
			"fixed_array_struct_fields",
			"9 12 15 7 9 10",
			true,
		);
	});
});
