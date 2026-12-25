import { describe, expect, test } from "vite-plus/test";

import { parse_program } from "./parse_with_imports";

// A loop body is checked once but runs many times, so a fact from before the
// loop holds in the body only if every pass keeps it (docs/LOOP_FACTS.md).

const UNPROVEN =
	/^(Parameter constraint (cannot be verified|not satisfied)|Variable 'p' may be null)/;

const messages = (body: string): string[] =>
	parse_program(`import System

mv struct Bag {
	pub mv List<int> items
	pub var int n = 0
	pub func reset = (ref self) {
		const _gone = self.items.remove_at_or_panic(0)
	}
}
struct P {
	var int v
}
func bump = (ref int x) {
	x += 5
}
func wipe = (ref List<int> x) {
	const _gone = x.remove_at_or_panic(0)
}
func f = (int m0, out int) {
	var m = m0
	var a = Array<int>.with(0, 4)
	var xs = List<int>()
	xs.push(1)
	xs.push(2)
${body}
	return 0
}
pub func main = () {
	Console.write_line("\\{f(3)}")
}
`).errors.map((e) => e.message);

/** Every error is an unproven access, and there is at least one. */
const expect_unproven = (body: string) => {
	const found = messages(body);
	expect(found.length).toBeGreaterThan(0);
	for (const message of found) expect(message).toMatch(UNPROVEN);
};

describe("loop bodies are checked for every pass", () => {
	const rejected: [string, string][] = [
		[
			"a while counter",
			`	var i = 0
	while m > 0 {
		a.set(i, 1)
		i += 1
		m -= 1
	}`,
		],
		[
			"a counter in a range loop",
			`	var i = 0
	for j of 0..m {
		a.set(i, j)
		i += 1
	}`,
		],
		[
			"a counter in a loop over a list",
			`	var i = 0
	for v of xs {
		a.set(i, v)
		i += 1
	}`,
		],
		[
			"a counter passed by ref",
			`	var i = 0
	while m > 0 {
		a.set(i, 1)
		bump(ref i)
		m -= 1
	}`,
		],
		[
			"a counter only a nested loop changes",
			`	var i = 0
	while m > 0 {
		a.set(i, 1)
		for k of 0..3 {
			i += k
		}
		m -= 1
	}`,
		],
		[
			"a counter in the update clause",
			`	var i = 0
	while m > 0; i += 1 {
		a.set(i, 1)
		m -= 1
	}`,
		],
		[
			"a step that may be negative",
			`	var i = 0
	while i < 4; i += m0 {
		a.set(i, 1)
	}`,
		],
		[
			"a bound clamped to a constant that is too big",
			`	var q = m0
	if q > 5 {
		q = 5
	}
	var i = 0
	while i < q; i += 1 {
		a.set(i, 1)
	}`,
		],
		[
			"a buffer replaced by a smaller one",
			`	var buf = Buffer<int>()
	buf.alloc_int(8)
	for i of 0..m {
		if i == 2 {
			buf = Buffer<int>()
			buf.alloc_int(4)
		}
	}
	m += buf.load_int(7)`,
		],
		[
			"a buffer a break leaves empty",
			`	var buf = Buffer<int>()
	buf.alloc_int(8)
	for i of 0..m {
		buf = Buffer<int>()
		if i == 2 {
			break
		}
		buf.alloc_int(8)
	}
	m += buf.load_int(7)`,
		],
		[
			"a list the body shrinks",
			`	if xs.length >= 2 {
		while m > 0 {
			m -= 1
			m += xs.at(1)
			const _gone = xs.remove_at_or_panic(0)
		}
	}`,
		],
		[
			"a list a callee shrinks",
			`	if xs.length >= 2 {
		while m > 0 {
			m -= 1
			m += xs.at(1)
			wipe(ref xs)
		}
	}`,
		],
		[
			"a list the body replaces",
			`	if xs.length >= 2 {
		while m > 0 {
			m -= 1
			m += xs.at(1)
			xs = List<int>()
		}
	}`,
		],
		[
			"a field's list a method shrinks",
			`	var b = Bag(xs.copy())
	if b.items.length >= 2 {
		while m > 0 {
			m -= 1
			m += b.items.at(1)
			b.reset()
		}
	}`,
		],
		[
			"a field the body assigns",
			`	var b = Bag(xs.copy())
	if b.n >= 0 && b.n < a.length {
		while m > 0 {
			m -= 1
			a.set(b.n, 1)
			b.n += 3
		}
	}`,
		],
		[
			"a divisor that reaches zero",
			`	var d = 1
	while m > 0 {
		m = m / d
		d -= 1
	}`,
		],
		[
			"a null check before the loop",
			`	var P? p = P(3)
	if p != null {
		while m > 0 {
			m -= p.v
			p = null
		}
	}`,
		],
		[
			"an index in the loop condition",
			`	var i = 0
	while a.at(i) == 0 {
		i += 1
	}`,
		],
		[
			"a length read before the list shrinks",
			`	const n = xs.length
	var i = 0
	while i < n {
		m += xs.at(i)
		const _gone = xs.remove_at_or_panic(0)
		i += 1
	}`,
		],
		[
			"a bound whose variable changes",
			`	var n = 4
	var i = m
	if i >= 0 && i < n && n <= a.length {
		while m > 0 {
			a.set(i, 1)
			n += 9
			i = n - 1
			m -= 1
		}
	}`,
		],
		[
			"a buffer the body replaces",
			`	var buf = Buffer<int>()
	buf.grow_int(8)
	while m > 0 {
		buf.store_int(5, 1)
		buf = Buffer<int>()
		m -= 1
	}`,
		],
		[
			"a string the body replaces",
			`	var string s = "abc"
	while m > 0 {
		if s.at(2) == 'c' {
			m -= 1
		}
		s = ""
	}`,
		],
		[
			"a counter reset on one path only",
			`	var i = 0
	while m > 0 {
		a.set(i, 1)
		i += 1
		if m > 2 {
			i = 0
		}
		m -= 1
	}`,
		],
		[
			"a fact a continue breaks",
			`	var d = 3
	while m > 0 {
		m -= 1
		a.set(d, 1)
		if m == 1 {
			d = 9
			continue
		}
		d = 3
	}`,
		],
		[
			"a fact a continue in a match breaks",
			`	var d = 3
	while m > 0 {
		m -= 1
		a.set(d, 1)
		match m {
			case 1 {
				d = 9
				continue
			}
			case _ {
				m -= 1
			}
		}
		d = 3
	}`,
		],
		[
			"a fact the update clause breaks",
			`	var d = 3
	while m > 0; d += 1 {
		m -= 1
		a.set(d, 1)
		d = 3
	}`,
		],
		[
			"a fact only an assumed fact proves",
			`	var i = 0
	var k = 0
	while m > 0 {
		a.set(i, 1)
		i = k
		k = k + 1
		m -= 1
	}`,
		],
		[
			"an array the body replaces",
			`	while m > 0 {
		a.set(3, 1)
		a = Array<int>.with(0, 2)
		m -= 1
	}`,
		],
		[
			"a swap with an array of another length",
			`	var b = Array<int>.with(0, 2)
	while m > 0 {
		a.set(3, 1)
		const t = mv a
		a = mv b
		b = mv t
		m -= 1
	}`,
		],
	];
	test.each(rejected)("rejects: %s", (_name, body) => expect_unproven(body));

	const accepted: [string, string][] = [
		[
			"a shifted read under a shifted bound",
			`	var i = 0
	while i < a.length - 1; i += 1 {
		a.set(i, a.at(i + 1))
	}`,
		],
		[
			"a bound clamped to a constant",
			`	var q = m0
	if q > 4 {
		q = 4
	}
	var i = 0
	while i < q; i += 1 {
		a.set(i, 1)
	}`,
		],
		[
			"a step known to be positive",
			`	var i = 0
	if m0 > 0 && m0 < 100 {
		while i < 4; i += m0 {
			a.set(i, 1)
		}
	}`,
		],
		[
			"a buffer replaced by one of the same size",
			`	var buf = Buffer<int>()
	buf.alloc_int(8)
	for i of 0..m {
		m += buf.load_int(7)
		if i == 2 {
			buf = Buffer<int>()
			buf.alloc_int(8)
		}
	}
	m += buf.load_int(7)`,
		],
		[
			"a list loop's own index",
			`	for i of 0..xs.length {
		m += xs.at(i)
	}`,
		],
		[
			"a counter the condition bounds",
			`	var i = 0
	while m > 0 && i < a.length {
		a.set(i, 1)
		i += 1
		m -= 1
	}`,
		],
		[
			"a counter the body guards",
			`	var i = 0
	while m > 0 {
		if i < a.length {
			a.set(i, 1)
		}
		i += 1
		m -= 1
	}`,
		],
		[
			"a list the loop only grows",
			`	if xs.length >= 2 {
		while m > 0 {
			m -= 1
			m += xs.at(1)
			xs.push(0)
		}
	}`,
		],
		[
			"a list the loop only reads",
			`	if xs.length >= 2 {
		while m > 0 {
			m -= 1
			m += xs.at(1) - 9
		}
	}`,
		],
		[
			"a value put back at the end of each pass",
			`	var d = 3
	while m > 0 {
		m -= 1
		a.set(d, 1)
		d = 9
		if m > 1 {
			d = 1
			continue
		}
		d = 3
	}`,
		],
		[
			"a counter lowered only while positive",
			`	var d = 3
	while m > 0 {
		a.set(d, 1)
		if d > 0 {
			d -= 1
		}
		m -= 1
	}`,
		],
		[
			"two arrays of one length swapped",
			`	var b = Array<int>.with(0, 4)
	while m > 0 {
		a.set(3, 1)
		b.set(3, 1)
		const t = mv a
		a = mv b
		b = mv t
		m -= 1
	}`,
		],
		[
			"a kept fact inside a nested loop",
			`	var d = 3
	while m > 0 {
		for i of 0..2 {
			a.set(d, i)
		}
		if d > 0 {
			d -= 1
		}
		m -= 1
	}`,
		],
	];
	test.each(accepted)("accepts: %s", (_name, body) => expect(messages(body)).toEqual([]));

	test("the error names the variable the loop changes", () => {
		const [message] = messages(`	var i = 0
	while m > 0 {
		a.set(i, 1)
		i += 1
		m -= 1
	}`);
		expect(message).toContain("'i' changes in this loop");
	});

	test("an access that never held before the loop gets no note", () => {
		const [message] = messages(`	var i = m0
	while m > 0 {
		a.set(i, 1)
		i += 1
		m -= 1
	}`);
		expect(message).toMatch(UNPROVEN);
		expect(message).not.toContain("changes in this loop");
	});
});

describe("facts after a branch or a ref call", () => {
	const rejected: [string, string][] = [
		[
			"a switch arm's value",
			`	var i = 0
	switch {
		case m > 1 {
			i = 100
		}
	}
	a.set(i, 1)`,
		],
		[
			"the value before a switch that may match nothing",
			`	var i = 100
	switch {
		case m > 1 {
			i = 1
		}
	}
	a.set(i, 1)`,
		],
		[
			"a match arm's value",
			`	var i = 0
	match m {
		case 1 {
			i = 100
		}
		case _ {
			m -= 1
		}
	}
	a.set(i, 1)`,
		],
		[
			"a variable passed by ref",
			`	var i = 0
	bump(ref i)
	a.set(i, 1)`,
		],
		[
			"a field passed by ref",
			`	var b = Bag(xs.copy())
	if b.n >= 0 && b.n < a.length {
		bump(ref b.n)
		a.set(b.n, 1)
	}`,
		],
		[
			"a counter after a loop that passes it by ref",
			`	var i = 0
	while m > 0 {
		bump(ref i)
		m -= 1
	}
	a.set(i, 1)`,
		],
	];
	test.each(rejected)("rejects: %s", (_name, body) => expect_unproven(body));
});
