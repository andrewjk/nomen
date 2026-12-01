import { expect, test } from "vite-plus/test";

import { parse_program } from "./parse_with_imports";

// A for-of over a List borrows each element and re-reads the length every
// iteration, so the body may read the container but not change it.

const message = (shown: string) =>
	`cannot change '${shown}' while a for-of loop iterates it — loop over its indices instead (for i of 0..${shown}.length)`;

const errors = (body: string): string[] =>
	parse_program(`import System

mv struct Holder {
	mv List<int> items = List<int>()
	var int count
}

func grow = (ref List<int> l) {
	l.push(1)
}

pub func main = () {
	var l = List<int>()
	l.push(2)
	var h = Holder(0)
	h.items.push(3)
	${body}
}
`).errors.map((e) => e.message);

test("changing the iterated List in a for-of body is an error", () => {
	expect(errors("for v of l {\n\t\tl.push(v)\n\t}")).toEqual([message("l")]);
	expect(errors("for v of l {\n\t\tgrow(ref l)\n\t}")).toEqual([message("l")]);
	expect(errors("for v of l {\n\t\tl = List<int>()\n\t}")).toEqual([message("l")]);
	expect(errors("for v of h.items {\n\t\th.items.push(v)\n\t}")).toEqual([message("h.items")]);
});

test("reading the List, or changing something else, is allowed", () => {
	expect(errors("var n = 0\n\tfor v of l {\n\t\tn += v + l.length\n\t}")).toEqual([]);
	expect(errors("for v of h.items {\n\t\th.count += v\n\t}")).toEqual([]);
	expect(errors("for i of 0..l.length {\n\t\tl.push(i)\n\t}")).toEqual([]);
	expect(errors("const items = l.copy()\n\tfor v of items {\n\t\tl.push(v)\n\t}")).toEqual([]);
});
