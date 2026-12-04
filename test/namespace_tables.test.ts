import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";
import build_and_check_output from "./build_and_check_output";

/**
 * Per-namespace declaration tables: the same type or free-function name may
 * be declared in different namespaces. A reference picks the nearest
 * declaration (own namespace, then parents, then imports), a qualified one
 * (`Neon::Pair`) the declaration in that namespace, and System code always
 * resolves System's own names.
 */
const core = path.resolve(import.meta.dirname, "../core");
const dir = "/virtual/proj";

const COLLISIONS = `// file://${dir}/main.nm
import System
import Neon
import Neon::Sub

struct Pair {
	var a = 100
	var b = 200
}

func helper = (out int) {
	return 1000
}

pub func main = () {
	const p = Pair()
	Console.write_line("\\{p.a} \\{helper()} \\{Neon::report()} \\{Neon::Sub::report()}")
}
// file://${dir}/Neon/a.nm
import System

pub struct Pair {
	var int a
	var int b

	pub func make = (int x, out Pair) {
		return Pair(x, x)
	}

	pub func sum = (self, out int) {
		return self.a + self.b
	}
}

pub enum Color {
	case red
	case green
}

func helper = (out int) {
	return 10
}

func shade = (Color c, out string) {
	return match c {
		case .red -> "r"
		case .green -> "g"
	}
}

pub func report = (out string) {
	const p = Pair.make(3)
	var list = List<Pair>()
	list.push(Pair(4, 5))
	const c = Color.green
	return "\\{p.sum()}/\\{list.at_or_panic(0).sum()}/\\{helper()}/\\{shade(c)}"
}
// file://${dir}/Neon/Sub/b.nm
import System

struct Pair {
	var a = 7
	var b = 8

	pub func sum = (self, out int) {
		return self.a * self.b
	}
}

enum Color {
	case blue
	case red
}

func helper = (out int) {
	return 20
}

pub func report = (out string) {
	const p = Pair()
	const q = Neon::Pair.make(2)
	const c = Color.blue
	const label = match c {
		case .blue -> "b"
		case .red -> "r"
	}
	return "\\{p.sum()}/\\{q.sum()}/\\{helper()}/\\{label}"
}
`;

const SHADOWS_SYSTEM = `import System

struct Buffer {
	var size = 3
}

pub func main = () {
	const b = Buffer()
	var list = List<int>()
	list.push(5)
	list.push(6)
	Console.write_line("\\{b.size} \\{list.length} \\{list.at_or_panic(1)}")
}
`;

describe("per-namespace tables", () => {
	test("same names in three namespaces check clean", () => {
		const errors = parse(COLLISIONS, get_library(core), `${dir}/main.nm`).errors;
		expect(errors.map((e) => e.message)).toEqual([]);
	});

	test("same names in three namespaces resolve nearest-first", async () => {
		await build_and_check_output(
			COLLISIONS,
			"namespace_table_collisions",
			"100 1000 6/9/10/g 56/4/20/b\n",
			true,
			{ audit: true, js: true, file_path: `${dir}/main.nm` },
		);
	});

	test("a program type named like a System internal leaves System's alone", async () => {
		// List's `Buffer<T>` storage resolves to System's Buffer, the
		// program's `Buffer` to its own.
		await build_and_check_output(SHADOWS_SYSTEM, "namespace_table_shadow_system", "3 2 6\n", true, {
			audit: true,
			js: true,
		});
	});

	test("a name imported from two namespaces is ambiguous", () => {
		const source = `// file://${dir}/main.nm
import System
import Neon
import Other

pub func main = () {
	const p = Pair()
	const q = Neon::Pair()
	const r = Other::Pair()
	Console.write_line("\\{p.a} \\{q.a} \\{r.a} \\{helper()} \\{Neon::helper()}")
}
// file://${dir}/Neon/a.nm
pub struct Pair {
	var a = 1
}

pub func helper = (out int) {
	return 1
}
// file://${dir}/Other/b.nm
pub struct Pair {
	var a = 2
}

pub func helper = (out int) {
	return 2
}
`;
		const errors = parse(source, get_library(core), `${dir}/main.nm`).errors.map((e) => e.message);
		expect(errors).toEqual([
			"'Pair' is ambiguous: it is a type in both Neon and Other — qualify it (`Neon::Pair`)",
			"'helper' is ambiguous: it is a function in both Neon and Other — qualify it (`Neon::helper`)",
		]);
	});

	test("a call before its callee sees the callee's relabelled param type", () => {
		// The program's `HttpRequest` is labelled apart from System's; the
		// callee's signature used to resolve only when it was checked, so
		// the earlier call compared against the bare name.
		const source = `// file://${dir}/main.nm
import System
import Neon

pub func main = () {
	Console.write_line(Neon::run())
}
// file://${dir}/Neon/a.nm
import System
import System::Stream

pub func run = (out string) {
	var r = HttpRequest()
	r.url = "x".copy()
	var t = Transport()
	return head(ref r) + t.send(ref r)
}

func head = (ref HttpRequest req, out string) {
	return req.url.copy()
}
// file://${dir}/Neon/b.nm
import System

pub mv struct HttpRequest {
	pub mv url = ""
}

pub struct Transport {
	pub var n = 0

	pub func send = (self, ref HttpRequest req, out string) {
		return req.url.copy()
	}
}
`;
		const errors = parse(source, get_library(core), `${dir}/main.nm`).errors.map((e) => e.message);
		expect(errors).toEqual([]);
	});
});
