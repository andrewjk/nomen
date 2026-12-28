import { describe, expect, test } from "vite-plus/test";

import { parse_program } from "./parse_with_imports";

// A string that something else owns (`const s = xs.at(0)`) can't be given away,
// and can't be read once its owner has moved or changed.

const codes = (source: string): string[] => [
	...new Set(
		parse_program(`import System\n\n${TYPES}\n${source}\npub func main = () {\n}\n`).errors.map(
			(e) => e.code,
		),
	),
];

const TYPES = `mv struct N {
	mv tag = "x"
	mv string? info = null
	mv xs = List<string>()
}

mv struct O {
	mv n = N()
}
`;

describe("a borrowed string can't be moved", () => {
	test.each([
		[
			"to a binding",
			"borrows_payload_still",
			`func f = (List<string> xs: xs.length > 0) {
	const t = xs.at(0)
	mv u = t
	Console.write_line(u)
}
`,
		],
		[
			"to a call",
			"borrows_payload_still",
			`func f = (List<string> xs: xs.length > 0, ref List<string> ys) {
	const t = xs.at(0)
	ys.push(mv t)
}
`,
		],
		[
			"to a field",
			"borrows_payload_still",
			`func f = (List<string> xs: xs.length > 0, ref N n) {
	const t = xs.at(0)
	n.tag = mv t
}
`,
		],
		[
			"to a variable",
			"borrows_payload_still",
			`func f = (List<string> xs: xs.length > 0) {
	const t = xs.at(0)
	var s = "a"
	s = mv t
	Console.write_line(s)
}
`,
		],
		[
			"into an array",
			"borrows_payload_still",
			`func g = (string[] a) { Console.write_line("\\{a.length}") }
func f = (List<string> xs: xs.length > 0) {
	const t = xs.at(0)
	g([mv t])
}
`,
		],
		[
			"into a tuple",
			"borrows_payload_still",
			`func f = (List<string> xs: xs.length > 0, out [string, int]) {
	const t = xs.at(0)
	return [mv t, 1]
}
`,
		],
		[
			"into a closure",
			"cannot_capture_closure",
			`func g = (func (out int) h) { Console.write_line("\\{h()}") }
func f = (List<string> xs: xs.length > 0) {
	const t = xs.at(0)
	g(() => t.length)
}
`,
		],
	])("%s", (_, code, source) => {
		expect(codes(source)).toEqual([code]);
	});
});

describe("a borrow ends when its owner", () => {
	test.each([
		[
			"is moved",
			"borrow_invalidated_mutation",
			`func eat = (mv List<string> n) { Console.write_line("\\{n.length}") }
func f = (mv List<string> xs: xs.length > 0) {
	const t = xs.at(0)
	eat(mv xs)
	Console.write_line(t)
}
`,
		],
		[
			"changes in a method of its own",
			"borrow_invalidated_mutation",
			`mv struct Q {
	mv names = List<string>()
	func reset = (ref self) { self.names.clear() }
	func show = (ref self: self.names.length > 0) {
		const t = self.names.at(0)
		self.reset()
		Console.write_line(t)
	}
}
`,
		],
		[
			"has a slice of it taken, and changes in its own method",
			"borrow_invalidated_mutation",
			`mv struct Q {
	mv name = "q"
	func reset = (ref self) { self.name = "r" }
	func show = (ref self) {
		view t = self.name.slice(0, 0)
		self.reset()
		Console.write_line("\\{t.length}")
	}
}
`,
		],
		[
			"grows, in its own method",
			"borrow_invalidated_mutation",
			`mv struct Q {
	mv names = List<string>()
	func show = (ref self: self.names.length > 0) {
		const t = self.names.at(0)
		self.names.push("z")
		Console.write_line(t)
	}
}
`,
		],
		[
			"grows, after a slice of a field of an element",
			"borrow_invalidated_mutation",
			`func f = (ref List<N> ns: ns.length > 0) {
	view t = ns.at(0).tag.slice(0, 0)
	ns.push(N())
	Console.write_line("\\{t.length}")
}
`,
		],
	])("%s", (_, code, source) => {
		expect(codes(source)).toEqual([code]);
	});
});

describe("accepted", () => {
	test.each([
		[
			"a string of its own, moved",
			`func f = (ref List<string> xs) {
	const t = "a" + "b".copy()
	xs.push(mv t)
	var u = xs.at_or(0, "").copy()
	xs.push(mv u)
}
`,
		],
		[
			"a variable given a string of its own, then moved",
			`func f = (ref List<string> xs) {
	var t = xs.at_or(0, "")
	t = "a" + "b".copy()
	xs.push(mv t)
}
`,
		],
		[
			"a borrowed string, returned as a copy",
			`func f = (List<string> xs: xs.length > 0, out string) {
	const t = xs.at(0)
	return t
}
`,
		],
		[
			"another field of `self` changes",
			`mv struct Q {
	mv names = List<string>()
	mv other = List<string>()
	func show = (ref self: self.names.length > 0) {
		const t = self.names.at(0)
		self.other.push("z")
		Console.write_line(t)
	}
}
`,
		],
	])("%s", (_, source) => {
		expect(codes(source)).toEqual([]);
	});
});

test("a rejected move is reported once", () => {
	const { errors } = parse_program(`import System

func f = (List<string> xs: xs.length > 0) {
	const t = xs.at(0)
	const w = mv t
	Console.write_line(w)
}
pub func main = () {
}
`);
	expect(errors.map((e) => e.code)).toEqual(["borrows_payload_still"]);
});

describe("a string that was moved into a variable is its own", () => {
	test.each([
		[
			"from a match payload",
			`mv enum Res { case ok(string text) case fail }
func f = (mv Res p, out string) {
	var res = "none"
	match mv p {
		case .ok(v) {
			var w = mv v
			res = mv w
		}
		case .fail { res = "failed" }
	}
	return res
}
`,
		],
		[
			"from a field",
			`func f = (ref N n, ref List<string> xs) {
	var w = mv n.tag swap ""
	n.tag = "z"
	xs.push(mv w)
}
`,
		],
		[
			"from a loop item",
			`func f = (mv List<string> xs, ref List<string> ys) {
	for mv x of xs {
		const w = mv x
		ys.push(mv w)
	}
}
`,
		],
	])("%s", (_, source) => {
		expect(codes(source)).toEqual([]);
	});
});

describe("an array's loop item", () => {
	test.each([
		["is copied into a call", [], "xs.push(mv p)"],
		["is copied into a variable that is set", [], 'var w = "a"\n\t\tw = mv p\n\t\txs.push(mv w)'],
		["can't be moved to a new variable", ["borrows_payload_still"], "mv u = p\n\t\txs.push(mv u)"],
	])("%s", (_, expected, body) => {
		expect(
			codes(`func f = (Array<string> ps, ref List<string> xs) {
	for p of ps {
		${body}
	}
}`),
		).toEqual(expected);
	});
});
