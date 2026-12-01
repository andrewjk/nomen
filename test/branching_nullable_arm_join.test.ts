import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import check_output from "./check_output";

// Assignment-position branching RHS with a NULLABLE-TYPED arm set
// (`n = match c { case .a -> maybe1 case .b -> maybe2 }` where every arm is
// `T?`): each arm writes the value into a join temp AND its own null-ness
// into the slot's `_has` flag (a `null` arm drops the flag only). Uniformly
// non-null arm sets keep the flag-as-1 join.

describe("nullable-typed arm sets joined into a nullable slot", () => {
	test("nullable locals with a null arm", async () => {
		const input = `
func main_test = (out int) {
	var int? a = 5
	var int? b = 7
	var int? n = null
	n = match 1 {
		case 0 -> a
		case 1 -> b
		case _ -> null
	}
	return n ?? -1
}

Console.write_line("\\{main_test()}")
`;
		await build_and_check_output(input, "branch_nullable_arms_null", "7\n");
	});

	test("the null arm lands null", async () => {
		const input = `
func main_test = (out int) {
	var int? a = 5
	var int? n = 9
	n = match 1 {
		case 0 -> a
		case 1 -> null
		case _ -> a
	}
	return n ?? -1
}

Console.write_line("\\{main_test()}")
`;
		await build_and_check_output(input, "branch_nullable_arms_pick_null", "-1\n");
	});

	test("a nullable struct slot joins per-arm flags", async () => {
		const input = `
struct Point {
	var int x
	var int y
}

func main_test = (out int) {
	var Point? p = Point(1, 1)
	var Point? q = Point(3, 4)
	p = match 1 {
		case 0 -> q
		case 1 -> null
		case _ -> Point(9, 9)
	}
	if p == null {
		return -1
	}
	return p.y
}

Console.write_line("\\{main_test()}")
`;
		await build_and_check_output(input, "branch_nullable_arms_struct", "-1\n");
	});

	test("a nullable struct field joins per-arm flags", async () => {
		const input = `
struct Point {
	var int x
	var int y
}

mv struct Holder {
	var Point? pt
}

func main_test = (out int) {
	var h = Holder(Point(1, 1))
	var Point? q = Point(3, 4)
	h.pt = match 1 {
		case 0 -> q
		case 1 -> q
		case _ -> null
	}
	if h.pt == null {
		return -1
	}
	return h.pt.y
}

Console.write_line("\\{main_test()}")
`;
		await build_and_check_output(input, "branch_nullable_arms_field", "4\n");
	});

	test("a scalar nullable field joins per-arm flags", async () => {
		const input = `
mv struct Cell {
	var int? ink
}

func main_test = (out int) {
	var c = Cell(1)
	var int? v = 8
	c.ink = match 1 {
		case 0 -> v
		case 1 -> null
		case _ -> v
	}
	return c.ink ?? -1
}

Console.write_line("\\{main_test()}")
`;
		await build_and_check_output(input, "branch_nullable_arms_scalar_field", "-1\n");
	});
});

describe("branch_string_field_store", () => {
	// `x.field = <borrowed param>` inside an if/else (or switch) whose OTHER
	// branch makes a call used to SIGABRT (both backends): heap_string_fields
	// records are per-path facts, but the else branch inherited the then
	// branch's records (linear build order), so its store freed the displaced
	// value as heap while it was still the freshly constructed literal —
	// "pointer being freed was not allocated". Exclusive branches now start
	// from the pre-branch records; the join keeps the union.

	describe("exclusive-branch string field stores", () => {
		test("class field store in else, call in if", async () => {
			const input = `
import System

mv struct Pair {
	mv a = ""
}

func decorated = (string v, mv out string) {
	return "[" + v + "]"
}

func commit = (ref Pair pair, string raw) {
	if raw.length > 2 {
		pair.a = decorated(raw)
	} else {
		pair.a = raw.copy()
	}
}

pub func main = (Init init) {
	var short = Pair()
	commit(ref short, "x")
	Console.write("short a=\\{short.a}\\n")
	var long = Pair()
	commit(ref long, "hello")
	Console.write("long a=\\{long.a}\\n")
}
`;
			await build_and_check_output(
				input,
				"branch_field_store_else",
				"short a=x\nlong a=[hello]\n",
				true,
			);
		});

		test("value-struct local field stores across branches", async () => {
			const input = `
import System

mv struct Pair {
	mv a = ""
}

func decorated = (string v, mv out string) {
	return "[" + v + "]"
}

func commit = (string raw, out int) {
	var p = Pair()
	if raw.length > 2 {
		p.a = raw.copy()
	} else {
		p.a = decorated(raw)
	}
	return p.a.length
}

pub func main = (Init init) {
	Console.write("short=\\{commit("x")} long=\\{commit("hello")}\\n")
}
`;
			await build_and_check_output(input, "branch_field_store_local", "short=3 long=5\n", true);
		});

		test("class field store across switch cases", async () => {
			const input = `
import System

mv struct Pair {
	mv a = ""
}

func decorated = (string v, mv out string) {
	return "[" + v + "]"
}

func pick = (ref Pair pair, int which, string raw) {
	switch {
		case which == 1 {
			pair.a = raw.copy()
		}
		case which == 2 {
			pair.a = decorated(raw)
		}
		case _ {
			pair.a = "default"
		}
	}
}

pub func main = (Init init) {
	var one = Pair()
	pick(ref one, 1, "ab")
	Console.write("one a=\\{one.a}\\n")
	var two = Pair()
	pick(ref two, 2, "ab")
	Console.write("two a=\\{two.a}\\n")
	var three = Pair()
	pick(ref three, 3, "ab")
	Console.write("three a=\\{three.a}\\n")
}
`;
			await build_and_check_output(
				input,
				"switch_field_store",
				"one a=ab\ntwo a=[ab]\nthree a=default\n",
				true,
			);
		});
	});
});

describe("branch_value_struct_field_store", () => {
	// The C backend's if/else and switch builders saved the pre-branch
	// `heap_string_fields` set BY REFERENCE, but value-struct field stores
	// record via in-place `.add()` — so the then branch's record bled into the
	// "pre" set, and the else branch's store emitted `free(field.ptr)` on the
	// struct's still-unassigned zero-initialized `""` default (free of a
	// non-heap pointer → SIGABRT, exit 134, no output). Both builders now hand
	// each branch a copy (mirroring the aarch64 backend), and the join keeps
	// the union. The class form was already covered (branch_string_field_store)
	// — class targets never record, so only this value-struct shape regressed.
	// This is also the allmark port's `sanitize_commit_attribute` shape: a
	// local struct field stored in both arms (one a call result, one a borrowed
	// param) and the struct then pushed into a List.

	const Defs = `
mv struct Attr {
	mv name = ""
	mv value = ""
}

mv struct Node {
	mv attributes = List<Attr>()
}

func owned_of = (string text, mv out string) {
	return text.to_string()
}

func has_attribute = (Node node, string name, out bool) {
	var i = 0
	while i < node.attributes.length; i += 1 {
		var a = node.attributes.at_or_panic(i)
		if a.name == name {
			return true
		}
	}
	return false
}

func commit = (ref Node holder, string attr_name, string raw_value, bool needs_decode) {
	if !has_attribute(holder, attr_name) {
		var attr = Attr()
		attr.name = attr_name.copy()
		if needs_decode {
			attr.value = owned_of(raw_value)
		} else {
			attr.value = raw_value.copy()
		}
		holder.attributes.push(mv attr)
	}
}
`;

	test("if/else: direct store into a local value-struct field in both arms", async () => {
		const input = `
import System

${Defs}

pub func main = (Init init) {
	var n = Node()
	commit(ref n, "href", "https://x", false)
	Console.write("[0]\\{n.attributes.at_or_panic(0).value}\\n")
	commit(ref n, "alt", "a&b", true)
	Console.write("[1]\\{n.attributes.at_or_panic(1).value}\\n")
}
`;
		await build_and_check_output(
			input,
			"branch_value_struct_field_store",
			"[0]https://x\n[1]a&b\n",
			true,
		);
	});

	test("switch: direct store into a local value-struct field across cases", async () => {
		const input = `
import System

mv struct Pair {
	mv a = ""
}

func owned_of = (string text, mv out string) {
	return text.to_string()
}

func commit = (ref List<Pair> sink, string raw, int mode) {
	var p = Pair()
	switch {
		case mode == 0 {
			p.a = owned_of(raw)
		}
		case mode == 1 {
			p.a = raw.copy()
		}
		case _ {
			p.a = "other"
		}
	}
	sink.push(mv p)
}

pub func main = (Init init) {
	var pairs = List<Pair>()
	commit(ref pairs, "zero", 0)
	Console.write("[0]\\{pairs.at_or_panic(0).a}\\n")
	commit(ref pairs, "one", 1)
	Console.write("[1]\\{pairs.at_or_panic(1).a}\\n")
	commit(ref pairs, "x", 2)
	Console.write("[2]\\{pairs.at_or_panic(2).a}\\n")
}
`;
		await build_and_check_output(
			input,
			"branch_value_struct_field_store_switch",
			"[0]zero\n[1]one\n[2]other\n",
			true,
		);
	});
});

describe("index_target_branch_join", () => {
	// Assignment-position branching RHS with an INDEX target (`p[i] = match …`).
	// The lowering joins the branch value into a temp and stores it through the
	// captured element address (the C lvalue-capture arm; the aarch64
	// `build_index_store` join). Raw pointer indexing is `unsafe`-gated, so the
	// shape lives in a library fixture (test/fixtures/index_join_lib) — this is
	// the only place the join can be RUN; user code can never spell it.

	const index_join_lib = get_library(path.resolve(import.meta.dirname, "fixtures/index_join_lib"));

	function compile(input: string, arch: "aarch64" | "c") {
		const parsed = parse(input, index_join_lib, undefined, { arch });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch });
		expect(result.errors ?? []).toEqual([]);
		return result;
	}

	test("an index-target match store runs on both backends", async () => {
		const input = `import System
pub func main = () {
	print_int(write_and_read(0, 0))
	print_space()
	print_int(write_and_read(0, 1))
	print_space()
	print_int(write_and_read(0, 9))
}
`;
		for (const arch of ["c", "aarch64"] as const) {
			await check_output("index_join_match_" + arch, compile(input, arch), "10 20 30", {
				arch,
				audit: true,
			});
		}
	});

	test("an index-target switch/if store runs on both backends", async () => {
		const input = `import System
pub func main = () {
	print_int(write_two(0))
	print_space()
	print_int(write_two(1))
	print_space()
	print_int(write_two(9))
}
`;
		for (const arch of ["c", "aarch64"] as const) {
			await check_output("index_join_switch_" + arch, compile(input, arch), "6 6 7", {
				arch,
				audit: true,
			});
		}
	});
});
