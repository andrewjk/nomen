import { describe, expect, test } from "vite-plus/test";

import type CheckStatus from "../src/check/CheckStatus";
import { all_library_waits } from "../src/check/utils/library_waits";
import type RootNode from "../src/nodes/RootNode";
import { parse_program } from "./parse_with_imports";

// A call that waits lets other tasks run, and they may change a global. What was
// known of it, and any view of it, ends there (writes_meanwhile).

function errors(source: string): string[] {
	return parse_program(`import System\n\n${source}`).errors.map((e) => e.message);
}

const NAMES = `var names = List<string>()
func empty = () { names.clear() }
`;

/** A `main` that fills `names` and runs `read` beside `other`. */
function beside(other: string): string {
	return `pub func main = () {
	names.push("a".copy())
	async {
		Coroutine(read()).start()
		Coroutine(${other}()).start()
	}
}
`;
}

/** `read` holds a view of an element across `wait`. */
function holds_view(wait: string): string {
	return `func read = () {
	if names.length > 0 {
		view first = names.at(0)
		${wait}
		Console.write_line(first)
	}
}
`;
}

const IN_WAIT = /^Borrow 'first' points into the global 'names', which another task may have/;

describe("a view of a global ends at a wait", () => {
	test.each([
		["a yield", "Coroutine.yield()", ""],
		["a sleep", "Time.sleep_ms(1)", ""],
		[
			"a channel",
			'const got = signal.receive() !! 0\n\t\tConsole.write_line("\\{got}")',
			"var signal = Channel<int>()\n",
		],
		["a lock", "guard.lock()", "var guard = Mutex()\n"],
		[
			"a helper's helper",
			"rest()",
			"func pause = () { Time.sleep_ms(1) }\nfunc rest = () { pause() }\n",
		],
		[
			"an async block",
			"async { Coroutine(other()).start() }",
			"func other = () { Time.sleep_ms(1) }\n",
		],
	])("%s", (_, wait, setup) => {
		const found = errors(NAMES + setup + holds_view(wait) + beside("empty"));
		expect(found).toHaveLength(1);
		expect(found[0]).toMatch(IN_WAIT);
	});

	test("waiting for the task that changes it", () => {
		const found = errors(`${NAMES}pub func main = () {
	names.push("a".copy())
	async {
		const t = Thread(empty()).start()
		if names.length > 0 {
			view first = names.at(0)
			t.wait()
			Console.write_line(first)
		}
	}
}
`);
		expect(found).toHaveLength(1);
		expect(found[0]).toMatch(IN_WAIT);
	});
});

test("a for loop over a global can't wait while another task may change it", () => {
	const found = errors(`${NAMES}func read = () {
	for n of names {
		Coroutine.yield()
		Console.write_line(n)
	}
}
${beside("empty")}`);
	expect(found).toEqual([
		"This may wait, and another task can change 'names' meanwhile, while a for-of loop iterates it --> loop over a copy (names.copy())",
	]);
});

test("a global can't be lent to a function that waits while another task may change it", () => {
	const found = errors(`${NAMES}func show = (List<string> items) {
	if items.length > 0 {
		view first = items.at(0)
		Coroutine.yield()
		Console.write_line(first)
	}
}
func read = () { show(names) }
${beside("empty")}`);
	expect(found).toEqual([
		"'names' is passed as 'items', but 'show' may wait, and another task can change the global 'names' meanwhile --> pass a copy",
	]);
});

test("code beside a detached task counts as another task", () => {
	const found = errors(`${NAMES}func read = () {
	for n of names {
		Time.sleep_ms(1)
		Console.write_line(n)
	}
}
pub func main = () {
	names.push("a".copy())
	Coroutine(read()).detach()
	names.clear()
}
`);
	expect(found).toHaveLength(1);
	expect(found[0]).toContain("another task can change 'names' meanwhile");
});

const XS = `var xs = List<int>()
func shrink = () { xs = List() }
`;
const FILL = `	for i of 0 .. 100 { xs.push(i) }
`;

describe("a length check on a global ends at a wait", () => {
	const main = `pub func main = () {
${FILL}	async {
		Coroutine(read()).start()
		Coroutine(shrink()).start()
	}
}
`;
	test.each([
		["after a yield", 'Coroutine.yield()\n\t\tConsole.write_line("\\{xs.at(50)}")', 1],
		[
			"on a loop's next pass",
			'for i of 0 .. 3 {\n\t\t\tConsole.write_line("\\{xs.at(50)}")\n\t\t\tCoroutine.yield()\n\t\t}',
			1,
		],
		[
			"but not one made again",
			'Coroutine.yield()\n\t\tif xs.length > 50 { Console.write_line("\\{xs.at(50)}") }',
			0,
		],
	])("%s", (_, body, count) => {
		const found = errors(
			`${XS}func read = () {\n\tif xs.length > 50 {\n\t\t${body}\n\t}\n}\n${main}`,
		);
		expect(found).toHaveLength(count);
		if (count) expect(found[0]).toContain("Not known: 50 < xs.length");
	});

	test("at the end of the async block", () => {
		const found = errors(`${XS}pub func main = () {
${FILL}	async {
		Coroutine(shrink()).start()
		if xs.length <= 50 { return }
	}
	Console.write_line("\\{xs.at(50)}")
}
`);
		expect(found).toHaveLength(1);
	});
});

describe("a global nothing changes meanwhile stays usable", () => {
	const READ = `func read = () {
	for n of names {
		Coroutine.yield()
		Console.write_line(n)
	}
}
`;
	test("filled before the tasks start, and changed after they end", () => {
		const source = `var names = List<string>()
${READ}pub func main = () {
	names.push("a".copy())
	async {
		Coroutine(read()).start()
		Coroutine(read()).start()
	}
	names.clear()
}
`;
		expect(errors(source)).toEqual([]);
	});

	test("filled before a detached task", () => {
		const source = `var names = List<string>()
${READ}pub func main = () {
	names.push("a".copy())
	Coroutine(read()).detach()
	Time.sleep_ms(1)
}
`;
		expect(errors(source)).toEqual([]);
	});

	test("a program with no tasks", () => {
		const source = `${NAMES}${READ}pub func main = () {
	empty()
	read()
}
`;
		expect(errors(source)).toEqual([]);
	});

	test("the tasks change another field", () => {
		const source = `mv struct State {
	pub mv names = List<string>()
	pub var count = 0
}
var state = State()
func bump = () { state.count += 1 }
func read = () {
	for n of state.names {
		Coroutine.yield()
		Console.write_line(n)
	}
}
pub func main = () {
	state.names.push("a".copy())
	async {
		Coroutine(read()).start()
		Coroutine(bump()).start()
	}
}
`;
		expect(errors(source)).toEqual([]);
	});

	test("a channel guards itself", () => {
		const source = `var ch = Channel<int>()
func send = () {
	ch.send(1)
	ch.close()
}
func read = () {
	for n of ch { Console.write_line("\\{n}") }
}
pub func main = () {
	async {
		Coroutine(read()).start()
		Coroutine(send()).start()
	}
}
`;
		expect(errors(source)).toEqual([]);
	});
});

// Which library functions wait is worked out from their bodies. One missing here
// would let a view of a global live across it.
test("the library functions that wait are found", () => {
	const parsed = parse_program(
		`import System
import System::Net

pub func main = () {
	var ch = Channel<int>()
	const guard = Mutex()
	const got = Tcp.connect("localhost", 1)
	Coroutine.yield()
	Time.sleep_ms(1)
	Console.write_line("x".trim())
}
`,
		{ skip_dead_library: false },
	);
	const { statements } = parsed.root as RootNode;
	const waits = all_library_waits({
		structs: statements.filter((n) => n.node_type === "struct"),
		functions: statements.filter((n) => n.node_type === "func"),
		traits: statements.filter((n) => n.node_type === "trait"),
	} as unknown as CheckStatus);
	for (const name of [
		"Channel.receive",
		"Channel.send",
		"Mutex.lock",
		"Task.wait",
		"Task.result",
	]) {
		expect(waits).toContain(name);
	}
	for (const name of ["Coroutine.yield", "Time.sleep_ms", "Tcp.connect", "Tcp.recv", "Tcp.send"]) {
		expect(waits).toContain(name);
	}
	expect(waits.filter((name) => /^(string|List|Map|Console)\./.test(name))).toEqual([]);
});
