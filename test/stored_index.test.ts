import { describe, expect, test } from "vite-plus/test";

import { parse_program } from "./parse_with_imports";

// `var found = -1`, then `found = i` in a loop: what bounds `i` bounds `found`
// after it too, as long as nothing else is stored there and the list keeps its
// length (docs/LOOP_FACTS.md, "Stored values").

const errors = (source: string): string[] =>
	parse_program(`import System\n\n${source}\n\npub func main = () {\n}\n`).errors.map(
		(e) => e.message.split("\n")[0],
	);

const PROVED: [string, string][] = [
	[
		"left with break",
		`func find = (List<int> xs, int v, out int: out < xs.length) {
	var found = -1
	var i = 0
	while i < xs.length {
		if xs.at(i) == v {
			found = i
			break
		}
		i += 1
	}
	return found
}`,
	],
	[
		"the best so far, read inside the loop",
		`func best = (List<int> xs, out int) {
	if xs.length == 0 { return -1 }
	var b = 0
	for i of 1 .. xs.length {
		if xs.at(i) > xs.at(b) { b = i }
	}
	return xs.at(b)
}`,
	],
	[
		"a loop in a loop",
		`func f = (List<int> xs, int v, out int: out < xs.length) {
	var found = -1
	for k of 0 .. 3 {
		for i of 0 .. xs.length {
			if xs.at(i) == v + k { found = i }
		}
	}
	return found
}`,
	],
	[
		"no lower than the start",
		`func f = (List<int> xs, int v, out int: out >= -1) {
	var found = -1
	for i of 0 .. xs.length { if xs.at(i) == v { found = i } }
	return found
}`,
	],
	[
		"two places that store",
		`func f = (List<int> xs, int v, out int: out < xs.length) {
	var found = -1
	for i of 0 .. xs.length {
		if xs.at(i) == v { found = i }
		if xs.at(i) == v + 1 { found = xs.length - 1 }
	}
	return found
}`,
	],
];

const UNPROVED: [string, string][] = [
	[
		"one past the match",
		`func f = (List<int> xs, int v, out int: out < xs.length) {
	var found = -1
	for i of 0 .. xs.length { if xs.at(i) == v { found = i + 1 } }
	return found
}`,
	],
	[
		"a start that an empty list has no room for",
		`func f = (List<int> xs, int v, out int: out < xs.length) {
	var found = 0
	for i of 0 .. xs.length { if xs.at(i) == v { found = i } }
	return found
}`,
	],
	[
		"any start",
		`func f = (List<int> xs, int v, out int: out < xs.length) {
	var found = v
	for i of 0 .. xs.length { if xs.at(i) == v { found = i } }
	return found
}`,
	],
	[
		"a list that shrinks in the loop",
		`func f = (ref List<int> xs, int v, out int) {
	var found = -1
	var i = 0
	while i < xs.length; i += 1 {
		if xs.at(i) == v { found = i }
		if v == 3 { xs.clear() }
	}
	if found >= 0 { return xs.at(found) }
	return 0
}`,
	],
	[
		"a list that shrinks afterwards",
		`func f = (ref List<int> xs, int v, out int) {
	var found = -1
	for i of 0 .. xs.length { if xs.at(i) == v { found = i } }
	xs.clear()
	if found >= 0 { return xs.at(found) }
	return 0
}`,
	],
	[
		"a list cleared before break",
		`func f = (ref List<int> xs, int v, out int) {
	var found = -1
	var i = 0
	while i < xs.length; i += 1 {
		if xs.at(i) == v { found = i }
		if v == 3 {
			xs.clear()
			break
		}
	}
	if found >= 0 { return xs.at(found) }
	return 0
}`,
	],
	[
		"moved on before break",
		`func f = (List<int> xs, int v, out int) {
	var found = -1
	for i of 0 .. xs.length {
		if xs.at(i) == v { found = i }
		if v == 3 {
			found += 1
			break
		}
	}
	if found >= 0 { return xs.at(found) }
	return 0
}`,
	],
	[
		"another value stored",
		`func f = (List<int> xs, int v, out int) {
	var found = -1
	for i of 0 .. xs.length {
		if xs.at(i) == v { found = i }
		if v == 3 { found = v }
	}
	if found >= 0 { return xs.at(found) }
	return 0
}`,
	],
	[
		"changed through ref",
		`func bump = (ref int n) { n += 1 }
func f = (List<int> xs, int v, out int) {
	var found = -1
	for i of 0 .. xs.length {
		if xs.at(i) == v { found = i }
		bump(ref found)
	}
	if found >= 0 { return xs.at(found) }
	return 0
}`,
	],
	[
		"changed through ref by the condition",
		`func more = (ref int n, out bool) {
	n += 1
	return n < 3
}
func f = (List<int> xs, int v, out int) {
	var found = -1
	while more(ref found) {
		for i of 0 .. xs.length { if xs.at(i) == v { found = i } }
	}
	if found >= 0 { return xs.at(found) }
	return 0
}`,
	],
	[
		"a list cleared by the condition",
		`func drop = (ref List<int> xs, out bool) {
	xs.clear()
	return false
}
func f = (ref List<int> xs, int v, out int) {
	var found = -1
	if xs.length > 0 { found = 0 }
	while drop(ref xs) {
		if xs.length > 0 { found = 0 }
	}
	if found >= 0 { return xs.at(found) }
	return 0
}`,
	],
	[
		"an index of another list",
		`func f = (List<int> xs, List<int> ys, int v, out int) {
	var found = -1
	for i of 0 .. ys.length { if ys.at(i) == v { found = i } }
	if found >= 0 { return xs.at(found) }
	return 0
}`,
	],
	[
		"a bound that changes",
		`func f = (List<int> xs, int v, out int) {
	var found = -1
	var n = xs.length
	for i of 0 .. xs.length {
		if i < n { found = i }
		n = 100
	}
	if found >= 0 && n <= xs.length { return xs.at(found) }
	if found >= 0 { return xs.at(n - 1) }
	return 0
}`,
	],
];

describe("an index kept from a loop", () => {
	test.each(PROVED)("%s", (_, source) => {
		expect(errors(source)).toEqual([]);
	});

	test.each(UNPROVED)("rejected: %s", (_, source) => {
		const found = errors(source);
		expect(found.length).toBeGreaterThan(0);
		for (const e of found) expect(e).toMatch(/^(Parameter|Return) constraint (cannot|not)/);
	});
});
