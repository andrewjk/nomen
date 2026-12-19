import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

// One object passed to two parameters of a call: rejected, in either
// argument order, when the callee could free what it borrows
// (check/utils/param_aliasing.ts).

const DECLS = `import System

mv struct Item {
	mv name = ""
}

mv struct Bag {
	mv items = List<Item>()
	mv other = List<Item>()
	var n = 0

	pub func fill = (ref self { items }, List<Item> src) {
		self.items.push(mv Item())
		self.n += src.length
	}

	pub func absorb = (ref self { items }, Bag src) {
		self.items.push(mv Item())
		self.n += src.items.length
	}

	pub func give = (self, ref Bag dst { items }) {
		dst.items.push(mv Item())
		dst.n += self.n
	}

	pub func bump = (ref self {}, Bag src) {
		self.n += src.n
	}
}

func list_into = (ref List<Item> dst { items }, List<Item> src) {
	if src.length > 0 {
		dst.push(mv Item())
	}
}

func list_from = (List<Item> src, ref List<Item> dst { items }) {
	if src.length > 0 {
		dst.push(mv Item())
	}
}

func bag_into = (ref Bag dst { items }, List<Item> src) {
	dst.items.push(mv Item())
	dst.n += src.length
}

func part_into = (Bag src, ref List<Item> dst { items }) {
	dst.push(mv Item())
	Console.write("\\{src.n}")
}

func both = (ref Bag x { items }, ref Bag y { items }) {
	x.items.push(mv Item())
	y.items.push(mv Item())
}

func apart = (ref Bag x { items }, ref Bag y {}) {
	x.items.push(mv Item())
	y.n += 1
}

func swap_first = (ref string[] dst, string[] src) {
	if dst.length > 0 && src.length > 0 {
		dst.set(0, "new".copy())
	}
}

func swap_text = (ref Buffer<string> dst {}, Buffer<string> src) {
	if dst.cap > 0 && src.cap > 0 {
		dst.set(0, "new".copy())
	}
}
`;

function errors(body: string): string[] {
	return parse_program(`${DECLS}
pub func main = () {
	var b = Bag()
	var q = Buffer<string>()
	q.alloc(1)
	var s = ["old".copy()]
	${body}
}
`).errors.map((e) => e.message.split(" — ")[0]);
}

describe("parameter aliasing", () => {
	for (const [call, message] of [
		["list_into(ref b.items, b.items)", "'b.items' passed as both 'dst' and 'src'"],
		["list_from(b.items, ref b.items)", "'b.items' passed as both 'src' and 'dst'"],
		["bag_into(ref b, b.items)", "'b' passed as 'dst' and 'b.items' as 'src' overlap"],
		["part_into(b, ref b.items)", "'b' passed as 'src' and 'b.items' as 'dst' overlap"],
		["b.fill(b.items)", "'b' passed as 'self' and 'b.items' as 'src' overlap"],
		["b.absorb(b)", "'b' passed as both 'self' and 'src'"],
		["b.give(ref b)", "'b' passed as both 'self' and 'dst'"],
		["both(ref b, ref b)", "'b' passed as both 'x' and 'y'"],
		// A Buffer's elements aren't a field, so `{}` doesn't cover them.
		["swap_text(ref q, q)", "'q' passed as both 'dst' and 'src'"],
		["swap_first(ref s, s)", "'s' passed as both 'dst' and 'src'"],
	]) {
		test(`${call} is rejected`, () => {
			expect(errors(call)).toEqual([`Aliasing: ${message}`]);
		});
	}

	for (const call of [
		"list_into(ref b.items, b.other)",
		"bag_into(ref b, b.other)",
		"b.fill(b.other)",
		"b.bump(b)",
		"apart(ref b, ref b)",
	]) {
		test(`${call} is allowed`, () => {
			expect(errors(call)).toEqual([]);
		});
	}
});

const batch = output_batch("param_aliasing");

batch.test(
	"a System method's receiver can be its operand",
	`import System

pub func main = () {
	var x = BigInt(7)
	var scratch = BigInt()
	const y = BigInt(3)
	x.mul_to(x, y, ref scratch)
	x.add_to(x, x)
	Console.write_line("\\{x.to_string()}")
}
`,
	"bigint_receiver_operand",
	"42\n",
	{ raw: true },
);
