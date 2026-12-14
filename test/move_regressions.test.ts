import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build, { build_needs_objc, default_platform } from "../src/build";
import { apply_ownership_spellings } from "../src/format_ownership";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import { load_system_fn_names, load_system_struct_names, system_lib_fresh } from "./system_lib";

const batch = output_batch("move_regressions");

describe("move_on_last_use", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	/** Parse + check a FULL program (import System, main, …) and build it for one
	 *  arch. Returns the code of main's section only (library code shares the
	 *  file, so whole-file counts would be meaningless). */
	function build_main(input: string, arch: "aarch64" | "c"): string {
		const parsed = parse(input, system, undefined, { arch });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch, audit: false });
		expect(result.errors ?? []).toEqual([]);
		if (arch === "c") {
			const start = result.code.indexOf("int main()");
			// The section ends at the next function comment — or at the first
			// memory-foreign adapter (core unsafe bodies emit foreign_free/malloc
			// calls and their adapters, which would otherwise pollute counts).
			let end = result.code.indexOf("// Func", start + 8);
			for (const marker of [
				"nomen_string foreign_",
				"void foreign_",
				"unsigned long long foreign_",
			]) {
				const m = result.code.indexOf(marker, start + 8);
				if (m !== -1 && (end === -1 || m < end)) end = m;
			}
			return result.code.slice(start, end === -1 ? undefined : end);
		}
		const lines = result.code.split("\n");
		const start = lines.findIndex((l) => l === "_main:");
		let end = lines.length;
		for (let i = start + 1; i < lines.length; i++) {
			if (/^[A-Za-z_][A-Za-z0-9_]*:$/.test(lines[i])) {
				end = i;
				break;
			}
		}
		return lines.slice(start, end).join("\n");
	}

	/** Compile + run a full program on BOTH backends and pin its stdout. */
	async function run_program(input: string, name: string, expected: string) {
		// Per-target parses: the `#if META.arch` fold selects raw arms at check
		// time (stage 5), so each backend's build needs its own checked tree.
		const parsed_a64 = parse(input, system, undefined, { arch: "aarch64" });
		expect(parsed_a64.errors).toEqual([]);
		const parsed_c = parse(input, system, undefined, { arch: "c" });
		expect(parsed_c.errors).toEqual([]);
		// A STALE system object (library edit the prebuild worker never rebuilt)
		// is treated like a MISSING one: single TU — pairing a stale system.o
		// with a fresh user TU is the struct-layout-crash hazard.
		const split_available = (arch: "aarch64" | "c") =>
			!build_needs_objc(parsed_a64.root, default_platform()) && system_lib_fresh(arch, true);
		for (const arch of ["aarch64", "c"] as const) {
			const options = { arch, audit: true };
			const root = arch === "aarch64" ? parsed_a64.root : parsed_c.root;
			const split = split_available(arch);
			const result = split
				? build(root, {
						...options,
						emit_mode: "user",
						system_struct_names: load_system_struct_names(),
					})
				: build(root, options);
			await check_output(name, result, expected, {
				...options,
				system_lib: split,
				system_fn_names: load_system_fn_names(),
			});
		}
	}

	function count(code: string, needle: string): number {
		return code.split(needle).length - 1;
	}

	/**
	 * Count occurrences inside MAIN's body only. Core unsafe bodies now emit
	 * `foreign_free(...)` calls (and the foreign adapter itself contains
	 * `free(`), so whole-TU free counts include legitimate library noise the
	 * mv-on-last-use pins were never about.
	 */
	function count_in_main(code: string, needle: string): number {
		const start = code.indexOf("// Func main");
		if (start === -1) return count(code, needle);
		const rest = code.slice(start);
		const end = rest.indexOf("\n}\n");
		const body = (end === -1 ? rest : rest.slice(0, end))
			.split("foreign_free(")
			.join("externFREE(");
		return body.split(needle).length - 1;
	}

	/**
	 * Explicit string mv (D3): `mv u = t` transfers the owned pair — the
	 * donor's scope-exit free is suppressed and the assignee frees once. The
	 * retired last-use inference (which silently turned a `var u = t` copy into
	 * a transfer) is gone: the mv is now spelled. The independent alternative
	 * is `var u = t.copy()`. Kill-switch tests that only exercised the retired
	 * inference are skipped below.
	 */

	test("declare mv is sound on both backends (C transfers, aarch64 copies)", async () => {
		const input = `
import System

pub func main = () {
	var t = "aaaa".to_string()
	mv u = t
	Console.write(u)
}
`;
		await run_program(input, "move_on_last_use_basic", "aaaa");

		const c = build_main(input, "c");
		expect(c).toContain("nomen_string u = t;");
		expect(c).not.toContain("nomen_str_dup(");
		expect(count_in_main(c, "free(")).toBe(1);

		const a64 = build_main(input, "aarch64");
		// t's declaration strdup's via string_to_string. The aarch64 declaration
		// path does not yet lower an explicit `mv u = t` to a pair transfer: it
		// takes the heap-alias copy path (strdup + free both), which is sound but
		// not a mv — the C backend transfers (`u = t`, one free). Both shapes
		// are audit-clean; the counts pin the real emission per backend.
		expect(count(a64, "bl string_to_string")).toBe(1);
		expect(count(a64, "// str_copy")).toBe(1);
		expect(count(a64, "bl _nomen_free")).toBe(2);
	});

	test("read-after demands an explicit copy", async () => {
		const input = `
import System

pub func main = () {
	var t = "aaaa".to_string()
	var u = t.copy()
	Console.write(u)
	Console.write(t)
}
`;
		await run_program(input, "move_on_last_use_refused_read", "aaaaaaaa");

		const c = build_main(input, "c");
		expect(c).toContain("string_copy(t)");
		expect(count_in_main(c, "free(")).toBe(2);
	});

	test("write-after demands an explicit copy (the aliasing UAF shape)", async () => {
		// A copied `b` stays valid when `a` is rebound: the copy owns its own
		// bytes instead of aliasing `a`'s storage.
		const input = `
import System

pub func main = () {
	var string a = 42.to_string()
	var string b = a.copy()
	a = "literal"
	Console.write(b)
}
`;
		await run_program(input, "move_on_last_use_refused_write", "42");

		const c = build_main(input, "c");
		expect(c).toContain("string_copy(a)");
	});
});

describe("moved_method_scope", () => {
	/*
	 * status.moved scoping for struct METHOD bodies (aarch64)
	 *
	 * build_function_node resets status.moved per function, but
	 * build_struct_node built every method/#init/#destroy body sharing ONE
	 * moved set: a bare `return response` of a value-struct local in an
	 * earlier method marked the bare NAME for every later method body of the
	 * same struct. A later method's unrelated same-named heap-string local
	 * then had its return-path free suppressed (the finalized loop skips any
	 * name in the set) — "LEAK: 1 allocation(s)" under audit.
	 */

	describe("status.moved is scoped per method body", () => {
		batch.test(
			"same-named local in a later method still frees on return",
			`
struct Pnt {
	var int x = 0
	var int y = 0
}

struct Holder {
	func make = (self, out Pnt) {
		var Pnt response = Pnt()
		response.x = 7
		return response
	}
	func drop_it = (self) {
		var string response = 42.to_string()
		Console.write(response)
		Console.write("\\n")
		return
	}
}

var Holder h = Holder()
var Pnt p = h.make()
Console.write(p.x.to_string())
Console.write("\\n")
h.drop_it()
`,
			"moved_method_scope",
			"7\n42\n",
		);
	});
});

describe("moved_param_string_return_pair", () => {
	// The aarch64 moved-param teardown spilled only x0 around its reclaim calls.
	// A string return rides the (x0=ptr, x1=len) fat pair, and the `bl
	// <T>_destroy` clobbers x1 — the caller received (ptr, 0): the string PRINTED
	// fine (Console.write walks to NUL / the bytes are still there) but every
	// `.length`/`==` read saw an empty string. Found by the allmark port (1980
	// failing spec tests — `transform`'s `mv ParseResult` carries an Arena
	// whose auto-destroy chain writes x1); the nomen suite missed it because the
	// Box/List destroy bodies happened never to touch x1. The teardown now
	// stp/ldp's the full pair when the return type is a plain string — which
	// also fixes the pre-existing same-shape hole for moved CLASS params.

	function src(body: string): string {
		return `
import System

${body}
`;
	}

	describe("moved-param teardown preserves a fat-string return", () => {
		test("value-struct param mv an Arena (audit clean)", async () => {
			const input = src(`
mv struct Store {
	mv Arena<string> slots
}

func keep = (mv Store store, mv out string) {
	return "done"
}

pub func main = () {
	var store = Store(Arena<string>())
	var h1 = store.slots.alloc("one")
	var h2 = store.slots.alloc("two")
	Console.write("slots=\\{store.slots.get(h1)}\\{store.slots.get(h2)}\\n")
	var s = keep(mv store)
	Console.write("s=\\{s} len=\\{s.length}\\n")
}
`);
			await build_and_check_output(
				input,
				"moved_param_pair_value",
				"slots=onetwo\ns=done len=4\n",
				true,
			);
		});

		test("class param mv an Arena (audit clean)", async () => {
			const input = src(`
mv struct Holder {
	mv Arena<string> slots
}

func keep = (mv Holder holder, mv out string) {
	return "done"
}

pub func main = () {
	var holder = Holder(Arena<string>())
	var h1 = holder.slots.alloc("one")
	var h2 = holder.slots.alloc("two")
	Console.write("slots=\\{holder.slots.get(h1)}\\{holder.slots.get(h2)}\\n")
	var s = keep(mv holder)
	Console.write("s=\\{s} len=\\{s.length}\\n")
}
`);
			await build_and_check_output(
				input,
				"moved_param_pair_class",
				"slots=onetwo\ns=done len=4\n",
				true,
			);
		});
	});
});

describe("mv_format_pass", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	/** A source whose only diagnostics are the ownership spellings. */
	function clean(source: string): boolean {
		return parse(source, system, "/tmp/probe.nomen", {
			allow_internal: true,
			allow_user_raw: true,
		}).errors.every((e) => !e.message.includes("mv"));
	}

	describe("format ownership-spelling pass", () => {
		test("one pass fixes field, store, and fresh shapes together", () => {
			const source = `import System

mv struct Holder {
	var string name
}

var h = Holder("x")
var n = "alice"
h.name = n
mv copy = "spare"
`;
			const result = apply_ownership_spellings(source, { lib: system });
			expect(result.changed).toBe(true);
			expect(result.code).toContain("mv string name");
			expect(result.code).toContain("h.name = mv n");
			expect(result.code).toContain('var copy = "spare"');
			// Converged: a second pass finds nothing.
			const again = apply_ownership_spellings(result.code, { lib: system });
			expect(again.changed).toBe(false);
			// The rewritten source compiles clean (no mv diagnostics).
			const leftover = parse(result.code, system, "/tmp/probe.nomen", {
				allow_internal: true,
				allow_user_raw: true,
			}).errors.filter((e) => e.message.includes("mv"));
			expect(leftover).toEqual([]);
			expect(clean(result.code)).toBe(true);
		});

		test("an already-conforming file is left untouched", () => {
			const source = `import System

mv struct Holder {
	mv string name
}

var h = Holder("x")
var n = "alice"
h.name = mv n
`;
			const result = apply_ownership_spellings(source, { lib: system });
			expect(result.changed).toBe(false);
			expect(result.code).toBe(source);
		});

		test("works without the System library for built-in owners", () => {
			const source = `
mv struct Holder {
	var string name
}
`;
			const result = apply_ownership_spellings(source, {});
			expect(result.changed).toBe(true);
			expect(result.code).toContain("mv string name");
		});
	});
});

describe("mv_struct_literal_moves", () => {
	// An array literal of `mv` struct constructors whose args are temporaries
	// (`[S(m.copy())]`): the hoisted `m.copy()` temp moves into the element.
	// aarch64 still destroyed the temp at scope exit, so the element's Map was
	// freed twice (AUDIT-STALE-FREE); C already skipped it.

	test("mv struct literal elements own their moved args", async () => {
		await build_and_check_output(
			`import System

mv struct S {
	mv Map<string, int> m
}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	const a = [S(m.copy()), S(m.copy())]
	var b = [S(Map<string, int>())]
	b.set(0, S(m.copy()))
	Console.write_line("\\{a.length} \\{b.length} \\{m.get_or("a", 0)}")
}
`,
			"mv_struct_literal_moves",
			"2 1 1\n",
			true,
			{ js: true, audit: true },
		);
	});
});

describe("conditional_move_continue", () => {
	// A loop-local owning copy (`const D prev = delims.at_or_panic(i)`) that is
	// conditionally MOVED out in a branch (`start_delimiter = mv prev`) while a
	// sibling path `continue`s: the continue path's cleanup skipped the local's
	// destroy because the mv site's static record (the C frame splice / the
	// aarch64 moved-set entry) says "moved out" — but at runtime the continue
	// path never executed the move, so the copy's heap field leaked (LEAK: 1 per
	// skipped iteration, the `at_or_panic` deep-copy).
	//
	// Both backends carry a runtime "owns" flag for exactly this shape on the
	// scope-exit destroy (c_mv_owns_flags / mv_owns_flag, set at the mv site,
	// guarding the destroy with `if (!flag)`). The fix routes the break/continue
	// cleanup through the same flag instead of the static record:
	// - aarch64: emit_cleanup_to_loop_depth emits the flag-guarded destroy for a
	//   moved entry that owns a flag (mirroring emit_destroy_for_scope's
	//   emit_moved_local_cleanup) instead of skipping it;
	// - C: the value-struct `b = mv a` assignment keeps the donor's declaration
	//   in its scope frame and sets the flag (mirroring the `f(mv x)` call-arg
	//   path) instead of splicing it out, so reclaim_to_loop_body's free is
	//   flag-guarded.

	describe("loop-local owning copy conditionally moved in a branch", () => {
		const SRC = `
import System

pub mv struct D {
	pub mv markup = ""
}

func probe = (ref List<D> delims, string pchar, out bool) {
	var start_delimiter = D()
	var i = delims.length
	while i > 0 {
		i -= 1
		const D prev = delims.at_or_panic(i)
		if prev.markup == pchar {
			start_delimiter = mv prev
			break
		}
		continue
	}
	return start_delimiter.markup == pchar
}

pub func main = (Init init) {
	var delims = List<D>()
	var d = D()
	d.markup = "[".to_string()
	delims.push(mv d)
	var r = probe(ref delims, "*")
	Console.write_line("r=\\{r}")
}
`;

		test("continue path frees the not-moved copy", async () => {
			await build_and_check_output(SRC, "cond_move_continue", "r=false\n", true);
		});
	});
});

describe("spawn_mv_move", () => {
	// Two bugs the HTTP server demo (demos/http_server) hit when it moved each
	// accepted socket into its own fiber:
	//
	// 1. `Coroutine(work(mv h))` packed a copy of `h` into the task env but left the
	//    donor's scope-exit destroy in place, so the handle was destroyed twice —
	//    once by the spawning scope (closing the socket before the task read it)
	//    and once by the env destructor.
	// 2. On aarch64, an INLINED method's `return` inside an `async { }` block
	//    was routed through the block's nursery join, so every call to a small
	//    inlined method (`conn.is_open()`) waited on, released, and freed the
	//    futures spawned so far — a stall, then a use-after-free.

	describe("mv arguments into spawned tasks", () => {
		test("a moved mv struct is destroyed exactly once, by the task", async () => {
			const input = `import System

mv struct Handle {
	pub var int id = 0

	pub func #destroy = (self) {
		Console.write_line("destroy \\{self.id}")
	}
}

func work = (mv Handle h) {
	Console.write_line("work \\{h.id}")
}

pub func main = () {
	async {
		var h = Handle()
		h.id = 7
		Coroutine(work(mv h)).start()
	}
	Console.write_line("joined")
}
`;
			// One destroy, after the task body and before the join completes.
			await build_and_check_output(
				input,
				"spawn_mv_struct_once",
				"work 7\ndestroy 7\njoined\n",
				true,
			);
		});

		test("an inlined method call inside an async block does not join the nursery", async () => {
			// The spawned fiber parks until main sends; if `h.is_ok()` joined the
			// nursery, main would wait on the fiber before ever sending.
			const input = `import System

mv struct Handle {
	pub var int id = 0

	pub func is_ok = (self, out bool) => self.id >= 0
}

func wait_for = (Channel<int> go) {
	var _ = go.receive()
	Console.write_line("released")
}

pub func main = () {
	var go = Channel<int>()
	async {
		Coroutine(wait_for(go)).start()
		var h = Handle()
		if h.is_ok() {
			Console.write_line("checked")
		}
		go.send(1)
	}
	Console.write_line("joined")
}
`;
			await build_and_check_output(
				input,
				"inline_return_in_async_no_join",
				"checked\nreleased\njoined\n",
				true,
			);
		});
	});
});

describe("struct_method_mv_owns_scope", () => {
	// C backend: the mv-owns flag map (`c_mv_owns_flags`) is keyed by bare
	// variable NAME. `build_function_node` resets it per free function, but
	// `build_struct_functions` — the separate struct-method emission path — did
	// not, so a method's flag entry leaked into a LATER method's build (surfaced
	// by BigInt.mul_toom3's `var sb = BigInt()` vs Format.float_grouped's
	// StringBuilder `sb`). Note: a destructor requires the single-owner
	// (`mv struct`) form, so a destroy-bearing local is always owning and
	// registers its own flag — the original "destroy without owning" shape can no
	// longer be written. This test keeps the per-body flag discipline pinned with
	// same-named owning locals in two methods. It must compile and run.

	const SRC = `
import System

// Owning (string field): declaring a local of this type registers a
// _mv_owns_<name> flag in the method's frame.
mv struct Bag {
	mv label = ""
}

// Destroy-bearing (hence single-owner — declared mv struct).
mv struct Counter {
	var n = 0

	func bump = (ref self {}) {
		self.n += 1
	}

	func #destroy = (ref self) {
		self.n = 0
	}
}

pub struct Holder {
	pub func early = (ref self {}) {
		var sb = Bag()
		Console.write_line("bag=\\{sb.label.length}")
	}

	pub func late = (ref self {}) {
		var sb = Counter()
		sb.bump()
		Console.write_line("n=\\{sb.n}")
	}
}

pub func main = (Init init) {
	var h = Holder()
	h.early()
	h.late()
}
`;

	describe("struct methods: mv-owns flags are per-body", () => {
		test("a later method's same-named local reuses no earlier method's flag", async () => {
			await build_and_check_output(SRC, "struct_method_mv_owns_scope", "bag=0\nn=1\n", true);
		});
	});
});

describe("destroy_requires_mv", () => {
	// A struct declaring `#destroy` must be single-owner (`mv struct`): a Copyable
	// destructor would run once per copy (the review probe printed `destroy 3`
	// twice) and every copy would release the same resource. The declaration is
	// rejected unless spelled `mv struct`, and the destructor then runs exactly
	// once per owning binding at scope exit. Verified on both native backends.
	const SRC = `
import System

mv struct Transaction {
	var int handle

	func #init = (ref self, int handle) {
		self.handle = handle
	}

	func #destroy = (ref self) {
		Console.write_line("destroy \\{self.handle}")
	}
}

pub func main = () {
	var t = Transaction(3)
	mv t2 = t
	Console.write_line("scope end")
}
`;

	describe("destroy requires mv", () => {
		test("the destructor runs exactly once at scope exit", async () => {
			await build_and_check_output(SRC, "destroy_requires_mv_once", "scope end\ndestroy 3\n", true);
		});
	});
});
