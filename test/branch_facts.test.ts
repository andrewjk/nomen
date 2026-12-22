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
