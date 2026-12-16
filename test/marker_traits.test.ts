import fs from "node:fs";
import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { COMPILER_MARKER_TRAITS } from "../src/check/utils/marker_traits";
import { parse_program } from "./parse_with_imports";

// The System traits the compiler reads by name (src/check/utils/
// marker_traits.ts) can't be declared by user code: a same-named user trait
// would trigger the compiler's contract (a user `trait BoxReferable<T>` made
// its conformers boxes).

function errors(input: string): string[] {
	return parse_program(input, { allow_internal: false }).errors.map((e) => e.message);
}

function reserved(name: string): string {
	return `'${name}' is reserved for System's '${name}' trait, which the compiler gives a meaning — choose another name`;
}

describe("reserved marker trait names", () => {
	test("a user trait can't take a marker's name", () => {
		const input = `import System

trait BoxReferable<T> {
	mv T __value
}

struct P {
	var int v
}

mv struct Cell<T> : BoxReferable<T> {
	mv T __value
}

pub func main = () {
	const c = Cell<P>(P(4))
	Console.write_line("\\{c.__value.v}")
}
`;
		expect(errors(input)).toContain(reserved("BoxReferable"));
	});

	test("nor a struct or an enum", () => {
		const input = `import System

struct Copyable {
	var int n
}

enum Spawnable {
	case one
}

pub func main = () {
}
`;
		expect(errors(input)).toEqual([reserved("Copyable"), reserved("Spawnable")]);
	});

	test("nor a type declared inside a function", () => {
		const input = `import System

pub func main = () {
	trait Enumerable {
	}
}
`;
		expect(errors(input)).toEqual([reserved("Enumerable")]);
	});

	test("every reserved name is a System trait", () => {
		const dir = path.join(__dirname, "../core/System");
		const declared = new Set<string>();
		for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".nm"))) {
			const text = fs.readFileSync(path.join(dir, file), "utf8");
			for (const m of text.matchAll(/^(?:pub |internal )?trait (\w+)/gm)) declared.add(m[1]);
		}
		for (const name of COMPILER_MARKER_TRAITS) expect(declared).toContain(name);
	});

	test("App stays free for user code", () => {
		const input = `import System

mv struct App {
	var int n = 0
}

pub func main = () {
	const a = App()
	Console.write_line("\\{a.n}")
}
`;
		expect(errors(input)).toEqual([]);
	});
});

// `Channel<T: ChannelElement>`: the bound is derived (src/check/utils/
// derived_bounds.ts) — the compiler decides what a channel can carry.
describe("derived bounds", () => {
	test("a channel element satisfies the bound without conforming", () => {
		const input = `import System

struct P {
	var int v
}

mv struct Pipe<T> {
	mv Channel<T> ch
}

pub func main = () {
	const a = Channel<int>()
	const b = Channel<string>()
	const c = Channel<P>()
	const d = Pipe<int>(Channel<int>())
}
`;
		expect(parse_program(input).errors.map((e) => e.message)).toEqual([]);
	});

	test("the bound holds through a generic wrapper", () => {
		const input = `import System

trait Speaker {
	func say = (self, out string)
}

mv struct Pipe<T> {
	mv Channel<T> ch
}

pub func main = () {
	const p = Pipe<Speaker>(Channel<Speaker>())
}
`;
		const errors = parse_program(input).errors.map((e) => e.message);
		expect(errors.some((m) => m.startsWith("Channel<Speaker> is not supported"))).toBe(true);
	});

	test("user code can't name the derived bound", () => {
		const input = `import System

struct Pipe<T: ChannelElement> {
	var int n
}

pub func main = () {
}
`;
		expect(errors(input)).toEqual(["Can't access internal type: ChannelElement"]);
	});
});
