import { describe, expect, test } from "vite-plus/test";

import { parse_program } from "./parse_with_imports";

// What one arm of a branch, or one pass of a loop, does to a variable must
// still be known after it: it may be null, or shorter than it was.

const messages = (body: string): string[] =>
	parse_program(`import System

mv struct Q {
	pub var P? p = null
	pub var int k = 0
}
struct P {
	var int v
}
func maybe = (int n, out P?) {
	if n > 2 {
		return P(1)
	}
	return null
}
func f = (int m0, out int) {
	var m = m0
	var a = Array<int>.with(0, 4)
${body}
	return m
}
pub func main = () {
	Console.write_line("\\{f(3)}")
}
`).errors.map((e) => e.message.split("\n")[0]);

describe("null state after a branch or a loop pass", () => {
	const rejected: [string, string][] = [
		[
			"a nullable call assigned",
			`	var P? p = P(3)
	p = maybe(m)
	m -= p.v`,
		],
		[
			"null in one arm of an if",
			`	var P? p = P(3)
	if m > 1 {
		p = null
	}
	m -= p.v`,
		],
		[
			"a nullable call in one arm",
			`	var P? p = P(3)
	if m > 1 {
		p = maybe(m)
	}
	m -= p.v`,
		],
		[
			"a null replaced by a nullable call",
			`	var P? p = maybe(m)
	if p == null {
		p = maybe(m)
	}
	m -= p.v`,
		],
		[
			"null in a switch arm",
			`	var P? p = P(3)
	switch {
		case m > 1 {
			p = null
		}
	}
	m -= p.v`,
		],
		[
			"null in a match arm",
			`	var P? p = P(3)
	match m {
		case 1 {
			p = null
		}
		case _ {
			m -= 1
		}
	}
	m -= p.v`,
		],
		[
			"a field set to null in an if",
			`	var q = Q()
	q.p = P(1)
	if m > 1 {
		q.p = null
	}
	m -= q.p.v`,
		],
		[
			"a field set to null in a switch",
			`	var q = Q()
	q.p = P(1)
	switch {
		case m > 1 {
			q.p = null
		}
	}
	m -= q.p.v`,
		],
		[
			"a field set to null in a match",
			`	var q = Q()
	q.p = P(1)
	match m {
		case 1 {
			q.p = null
		}
		case _ {
			m -= 1
		}
	}
	m -= q.p.v`,
		],
		[
			"a field set from a nullable call",
			`	var q = Q()
	q.p = P(1)
	q.p = maybe(m)
	m -= q.p.v`,
		],
		[
			"a copy of a null variable",
			`	var P? n = null
	var P? p = P(3)
	p = n
	m -= p.v`,
		],
		[
			"null at the end of a pass",
			`	var P? p = P(3)
	while m > 0 {
		m -= p.v
		p = null
	}`,
		],
		[
			"null before a continue",
			`	var P? p = P(3)
	while m > 0 {
		m -= p.v
		if m == 1 {
			p = null
			continue
		}
		p = P(1)
	}`,
		],
		[
			"null that takes two passes to arrive",
			`	var P? p = P(3)
	var P? n = P(3)
	while m > 0 {
		m -= p.v
		p = n
		n = null
	}`,
		],
		[
			"a field null at the end of a pass",
			`	var q = Q()
	q.p = P(1)
	for i of 0..m {
		m -= q.p.v
		q.p = null
	}`,
		],
		[
			"a nullable call at the end of a pass",
			`	var P? p = P(3)
	while m > 0 {
		m -= p.v
		p = maybe(m)
	}`,
		],
		[
			"a loop body with a lambda",
			`	var P? p = P(3)
	while m > 0 {
		m -= p.v
		const g = (int z, out int) => z + 5
		m -= g(1)
		p = maybe(m)
	}`,
		],
		[
			"a nullable call, read after the loop",
			`	var P? p = P(3)
	while m > 0 {
		m -= 1
		p = maybe(m)
	}
	m -= p.v`,
		],
		[
			"null before a break",
			`	var P? p = P(3)
	while m > 0 {
		m -= 1
		if m == 2 {
			p = null
			break
		}
	}
	m -= p.v`,
		],
	];
	test.each(rejected)("rejects: %s", (_name, body) => {
		const found = messages(body);
		expect(found).toHaveLength(1);
		expect(found[0]).toMatch(/^Variable '(p|q\.p)' may be null$/);
	});
});

describe("lengths after a branch", () => {
	const rejected: [string, string][] = [
		[
			"a string made longer in an if",
			`	var s = "abc"
	if m > 1 {
		s = "abcdef"
	}
	if s.at(5) == 'c' {
		m -= 1
	}`,
		],
		[
			"a string made shorter in a switch",
			`	var s = "abcdef"
	switch {
		case m > 1 {
			s = "ab"
		}
	}
	if s.at(5) == 'c' {
		m -= 1
	}`,
		],
		[
			"a string made shorter in a match",
			`	var s = "abcdef"
	match m {
		case 1 {
			s = "ab"
		}
		case _ {
			m -= 1
		}
	}
	if s.at(5) == 'c' {
		m -= 1
	}`,
		],
		[
			"an array made shorter in an if",
			`	if m > 1 {
		a = Array<int>.with(0, 2)
	}
	a.set(3, 1)`,
		],
	];
	test.each(rejected)("rejects: %s", (_name, body) => {
		const found = messages(body);
		expect(found).toHaveLength(1);
		expect(found[0]).toMatch(/^Parameter constraint (cannot be verified|not satisfied)/);
	});
});

describe("facts every path keeps", () => {
	const accepted: [string, string][] = [
		[
			"a null replaced by a value",
			`	var P? p = maybe(m)
	if p == null {
		p = P(1)
	}
	m -= p.v`,
		],
		[
			"a value in both arms",
			`	var P? p = null
	if m > 1 {
		p = P(1)
	} else {
		p = P(2)
	}
	m -= p.v`,
		],
		[
			"a guard that returns",
			`	var P? p = maybe(m)
	if p == null {
		return 1
	}
	m -= p.v`,
		],
		[
			"a value put back each pass",
			`	var P? p = P(3)
	while m > 0 {
		m -= p.v
		p = null
		p = P(1)
	}`,
		],
		[
			"a loop condition that checks",
			`	var P? p = P(3)
	while m > 0 && p != null {
		m -= p.v
		p = maybe(m)
	}`,
		],
		[
			"a null replaced inside the loop",
			`	var P? p = P(3)
	while m > 0 {
		m -= p.v
		p = maybe(m)
		if p == null {
			p = P(2)
		}
	}`,
		],
		[
			"another field of a struct with a null one",
			`	var q = Q()
	q.p = null
	q.k = 4
	m -= q.k`,
		],
		[
			"a string replaced by one as long",
			`	var s = "abc"
	if m > 1 {
		s = "xyz"
	}
	if s.at(2) == 'c' {
		m -= 1
	}`,
		],
		[
			"a string made shorter on a path that returns",
			`	var s = "abc"
	if m > 1 {
		s = "z"
		return 1
	}
	if s.at(2) == 'c' {
		m -= 1
	}`,
		],
	];
	test.each(accepted)("accepts: %s", (_name, body) => expect(messages(body)).toEqual([]));
});

describe("index facts after a branch", () => {
	const errors = (body: string): string[] =>
		parse_program(`import System

func f = (ref List<int> xs, int b, int e, bool c, out int) {
	const three = [1, 2, 3]
${body}
	return 0
}
pub func main = () {
	var xs = List<int>()
	Console.write_line("\\{f(ref xs, 0, 0, true)}")
}
`).errors.map((e) => e.message.split("\n")[0]);

	const rejected: [string, string][] = [
		[
			"a list cleared in one arm",
			`	if b >= 0 && b < xs.length {
		if c { xs.clear() }
		return xs.at(b)
	}`,
		],
		[
			"a list popped in a switch arm",
			`	if b >= 0 && b < xs.length {
		switch {
			case e == 1 { const _ = xs.pop() }
			case e == 2 { return 1 }
		}
		return xs.at(b)
	}`,
		],
		[
			"a list cleared in one arm, before a loop's next read",
			`	for i of 0..xs.length {
		if c { xs.clear() }
		if xs.at(i) == e { return i }
	}`,
		],
		[
			"a const that named the length",
			`	const n = xs.length
	if n > 0 {
		if c { xs.clear() }
		return xs.at(n - 1)
	}`,
		],
		[
			"a remainder of a number that may be negative",
			`	const w = b % 3
	if w < xs.length { return xs.at(w) }`,
		],
		["a remainder used directly", `	if b % 3 < xs.length { return xs.at(b % 3) }`],
		["a literal minus the guarded index", `	if b >= 5 && b < xs.length { return xs.at(5 - b) }`],
		[
			"a literal minus the guarded index, named",
			`	if b >= 5 && b < xs.length {
		const j = 5 - b
		return xs.at(j)
	}`,
		],
		[
			"a guard on a literal minus the index",
			`	if b >= 0 && 5 - b < xs.length { return xs.at(b) }`,
		],
		[
			"below a number that may be more than the length",
			`	if e >= 3 && e < 10 && b >= 0 && b < e { return three.at(b) }`,
		],
	];
	for (const [name, body] of rejected) {
		test(`${name} is rejected`, () => {
			expect(errors(body)[0]).toMatch(/^Parameter constraint/);
		});
	}

	const accepted: [string, string][] = [
		[
			"a branch that leaves the list alone",
			`	if b >= 0 && b < xs.length {
		if c { Console.write_line("same") }
		return xs.at(b)
	}`,
		],
		[
			"a branch that narrows the index",
			`	if b >= 0 && b < xs.length {
		if b < 3 { Console.write_line("small") }
		return xs.at(b)
	}`,
		],
		[
			"a list cleared in an arm that returns",
			`	if b >= 0 && b < xs.length {
		if c {
			xs.clear()
			return 1
		}
		return xs.at(b)
	}`,
		],
		[
			"a remainder of a number that isn't negative",
			`	if b >= 0 {
		const w = b % 3
		return three.at(w)
	}`,
		],
		["a literal minus an index in range", `	if b >= 0 && b < 3 { return three.at(2 - b) }`],
		[
			"a literal minus an index in range, named",
			`	if b >= 0 && b < 3 {
		const j = 2 - b
		return three.at(j)
	}`,
		],
		[
			"below a number that is at most the length",
			`	if e < 4 && b >= 0 && b < e { return three.at(b) }`,
		],
		// These sent the overflow check round for ever.
		["a sum compared with a guarded number", `	if 4 <= b { if b - 2 == e { return 1 } }`],
		[
			"a number compared with itself moved",
			`	if b >= 0 && b < xs.length && b - 2 == b { return 1 }`,
		],
	];
	for (const [name, body] of accepted) {
		test(`${name} is accepted`, () => {
			expect(errors(body)).toEqual([]);
		});
	}
});
