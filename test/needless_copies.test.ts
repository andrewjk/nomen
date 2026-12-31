import { describe, expect, test } from "vite-plus/test";

import { parse_program } from "./parse_with_imports";

const DECLARATIONS = `import System

mv struct Person {
	mv string name
	mv scores = List<int>()

	func rename = (ref self, string to) {
		self.name = to.copy()
	}
}

func total = (List<int> xs, string label, out int) {
	return xs.length + label.length
}

func add_all = (ref List<int> to, List<int> from) {
	for x of from {
		to.push(x)
	}
}

func take = (mv List<int> xs, out int) {
	return xs.length
}

mv struct Inner {
	var m = 0
}

mv struct Tally {
	mv inner = Inner()
	var k = 0
}

func bump = (ref int k) {
	k += 1
}

func work = (List<int> xs) {
	Console.write_line("\\{xs.length}")
}
`;

/** The needless-copy warnings for a `main` body, each with the line it's on. */
function check(body: string, extra = "") {
	const source = `${DECLARATIONS}${extra}
pub func main = () {
	var xs = List<int>()
	xs.push(1)
	const s = "a".to_string()
	var people = List<Person>()
	people.push(Person("p".to_string()))
	var n = xs.length + s.length + people.length
	Console.write_line("\\{n}")
${body}
}
`;
	const parsed = parse_program(source);
	expect(parsed.errors.map((e) => e.message)).toEqual([]);
	const found = parsed.warnings.filter((w) => w.code === "needless_copy");
	return { source, found, messages: found.map((w) => w.message) };
}

const only_read = (what: string, instead: string) =>
	`This copy is only read, and '${what}' doesn't change while it's in use — ${instead}`;

describe("needless copies", () => {
	test("a copy given to a plain parameter, a reader or a loop", () => {
		const { source, found, messages } = check(`	n += total(xs.copy(), s.copy())
	n += xs.copy().length
	for x of xs.copy() {
		n += x
	}`);
		expect(messages).toEqual([
			only_read("xs", "drop the '.copy()'"),
			only_read("s", "drop the '.copy()'"),
			only_read("xs", "drop the '.copy()'"),
			only_read("xs", "drop the '.copy()'"),
		]);

		// The fixes apply, and leave a program that compiles.
		let fixed = source;
		for (const { quick_fix } of [...found].reverse()) {
			const { replace_start, replace_end } = quick_fix!;
			fixed = fixed.slice(0, replace_start) + fixed.slice(replace_end);
		}
		expect(fixed).toContain("total(xs, s)");
		expect(fixed).toContain("for x of xs {");
		expect(parse_program(fixed).errors).toEqual([]);
	});

	test("a local that's only read, on every pass of a loop", () => {
		const { messages } = check(`	for i of 0..3 {
		const ys = xs.copy()
		n += ys.length + i
	}`);
		expect(messages).toEqual([only_read("xs", "read 'xs' itself")]);
	});

	test("the source may change once the copy is finished with", () => {
		const { messages } = check(`	const ys = xs.copy()
	n += ys.length
	xs.push(2)`);
		expect(messages).toEqual([only_read("xs", "read 'xs' itself")]);
	});

	test("an element is borrowed with ref from a list, and read in place in an array", () => {
		const { messages } = check(`	if people.length > 0 {
		const p = people.at(0).copy()
		n += p.name.length
		const who = p.name.copy()
		n += who.length
	}
	const pair = [Person("q".to_string())]
	const q = pair.at(0).copy()
	n += q.name.length`);
		expect(messages).toEqual([
			only_read("people", "borrow it: 'ref p = …' without the '.copy()'"),
			only_read("p", "read it in place"),
			only_read("pair", "read it in place"),
		]);
		expect(
			check(`	if people.length > 0 {
		ref p = people.at(0)
		n += p.name.length
	}`).messages,
		).toEqual([]);
	});

	const needed: [string, string][] = [
		["the copy is changed", "	var ys = xs.copy()\n	ys.push(2)\n	n += ys.length + xs.length"],
		["the source changes first", "	const ys = xs.copy()\n	xs.push(2)\n	n += ys.length"],
		[
			"the source changes on a later pass",
			"	const ys = xs.copy()\n	for i of 0..3 {\n		n += ys.length\n		xs.push(i)\n	}",
		],
		["the loop changes what it reads", "	for x of xs.copy() {\n		xs.push(x)\n	}"],
		["the call changes the source", "	add_all(ref xs, xs.copy())"],
		[
			"the receiver is changed",
			"	if people.length > 0 {\n		ref p = people.at(0)\n		p.rename(p.name.copy())\n	}",
		],
		[
			"a number in the source is set",
			"	var t = Tally()\n	const u = t.copy()\n	t.k = 6\n	n += u.k + t.k",
		],
		[
			"a number in the source is added to",
			"	var t = Tally()\n	const u = t.copy()\n	t.k += 6\n	n += u.k + t.k",
		],
		[
			"a number deep in the source is set",
			"	var t = Tally()\n	const u = t.copy()\n	t.inner.m = 6\n	n += u.inner.m + t.k",
		],
		[
			"a number in the source is lent with ref",
			"	var t = Tally()\n	const u = t.copy()\n	bump(ref t.k)\n	n += u.k + t.k",
		],
		[
			"a number in the copy is set",
			"	const t = Tally()\n	var u = t.copy()\n	u.k = 6\n	n += u.k + t.k",
		],
		["the copy is given away", "	n += take(xs.copy()) + xs.length"],
		["the copy is moved", "	const ys = xs.copy()\n	n += take(mv ys) + xs.length"],
		["the copy is stored", "	const pair = [xs.copy(), 1]\n	n += pair._1 + xs.length"],
		["a task keeps it", "	async {\n		Coroutine(work(xs.copy())).start()\n		xs.push(4)\n	}"],
		// The build moves this one, so it costs nothing.
		["it's the source's last use", "	const ys = xs.copy()\n	n += ys.length"],
	];
	for (const [why, body] of needed) {
		test(`none when ${why}`, () => {
			expect(check(body).messages).toEqual([]);
		});
	}

	test("none when a closure captures the copy or the function returns it", () => {
		const { messages } = check(
			"	shout(s)\n	Console.write_line(same(s))",
			`
func shout = (string name) {
	const held = name.copy()
	const func (out string) show = (out string) => "\\{held}!"
	Console.write_line(show())
}

func same = (string name, out string) {
	const held = name.copy()
	return held
}
`,
		);
		expect(messages).toEqual([]);
	});

	test("the System library doesn't warn", () => {
		const parsed = parse_program(
			'import System\n\npub func main = () {\n\tConsole.write_line("a")\n}\n',
			{ skip_dead_library: false },
		);
		expect(parsed.warnings.filter((w) => w.code === "needless_copy")).toEqual([]);
	});
});
