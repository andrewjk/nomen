import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_raw } from "./parse_with_imports";

describe("ref_param_field_transfer", () => {
	const batch = output_batch("ref_param_field_transfer");

	// A store to a string field through a `ref` struct param writes CALLER-owned
	// storage, but heap_string_fields records are scope-local — the callee's
	// record died at return, so the stored copy leaked (every call: LEAK: 1).
	// Worse, the shared record set leaked records ACROSS function builds: a
	// callee writing its ref param `p.a` left a record that a LATER function's
	// same-named local of an UNRELATED struct matched — its scope exit freed a
	// rodata literal (invalid free, SIGABRT).
	//
	// Two halves fix it, on both backends:
	// 1. heap_string_fields is isolated per function build (the callee's records
	//    never cross the boundary by name);
	// 2. call sites transfer the callee's definitely-executed ref-param field
	//    stores onto the caller's records (transfer_ref_param_field_records,
	//    scanning scan_ref_param_string_field_writes) — the argument's owner
	//    frees the stored copies at its scope exit.

	describe("string field store through a ref struct param", () => {
		const SET_SRC = `
import System

mv struct Pair {
	mv string a = "default"
	mv string b = "bee"
}

func set = (ref Pair p, string raw) {
	p.a = raw.copy()
}
`;

		batch.test(
			"borrow-RHS store is recorded for the caller",
			`${SET_SRC}
pub func main = (Init init) {
	var Pair p = Pair()
	set(ref p, "hello")
	Console.write("a=\\{p.a}\\n")
}
`,
			"ref_transfer_basic",
			"a=hello\n",
			{ raw: true },
		);

		batch.test(
			"heap-RHS store is recorded for the caller",
			`
import System

mv struct Pair {
	mv string a = "default"
	mv string b = "bee"
}

func set = (ref Pair p, string raw) {
	p.a = raw + "!"
}

pub func main = (Init init) {
	var Pair p = Pair()
	set(ref p, "hello")
	Console.write("a=\\{p.a}\\n")
}
`,
			"ref_transfer_heap_rhs",
			"a=hello!\n",
			{ raw: true },
		);

		// The callee records its param's fields; the caller's local `p` is a
		// DIFFERENT struct holding a RODATA literal. Without per-function
		// isolation the record crossed the build boundary by name and the
		// caller's scope exit freed the literal (SIGABRT).
		batch.test(
			"callee param name colliding with an unrelated caller struct",
			`
import System

mv struct Pair {
	mv string a = "default"
	mv string b = "bee"
}

mv struct Other {
	mv string a = "lit"
}

func set = (ref Pair p, string raw) {
	p.a = raw.copy()
}

pub func main = (Init init) {
	var Other p = Other()
	var Pair q = Pair()
	set(ref q, "hello")
	Console.write("o=\\{p.a}\\n")
	Console.write("q=\\{q.a}\\n")
}
`,
			"ref_transfer_collision",
			"o=lit\nq=hello\n",
			{ raw: true },
		);

		batch.test(
			"callee param name not matching the caller variable",
			`
import System

mv struct Pair {
	mv string a = "default"
	mv string b = "bee"
}

func set = (ref Pair dst, string raw) {
	dst.a = raw.copy()
}

pub func main = (Init init) {
	var Pair p = Pair()
	set(ref p, "hello")
	Console.write("a=\\{p.a}\\n")
}
`,
			"ref_transfer_rename",
			"a=hello\n",
			{ raw: true },
		);

		batch.test(
			"method with an extra ref struct param",
			`
import System

mv struct Pair {
	mv string a = "default"
	mv string b = "bee"

	func fill = (ref self, ref Pair other) {
		other.a = "filled"
	}
}

pub func main = (Init init) {
	var Pair p = Pair()
	var Pair q = Pair()
	p.fill(ref q)
	Console.write("a=\\{q.a}\\n")
}
`,
			"ref_transfer_method",
			"a=filled\n",
			{ raw: true },
		);

		// main → fill(ref p) → set(ref p): the inner call transfers onto
		// fill's records (dying there), so the scan must follow the
		// forwarding call to attribute the store to main's variable.
		batch.test(
			"forwarded store through a helper is transferred transitively",
			`
import System

mv struct Pair {
	mv string a = "default"
	mv string b = "bee"
}

func set = (ref Pair p, string raw) {
	p.a = raw.copy()
}

func fill = (ref Pair p) {
	set(ref p, "via-fill")
}

pub func main = (Init init) {
	var Pair p = Pair()
	fill(ref p)
	Console.write("a=\\{p.a}\\n")
}
`,
			"ref_transfer_forwarded",
			"a=via-fill\n",
			{ raw: true },
		);

		// The FINAL stored copy is freed (transferred record). The displaced
		// copy of an EARLIER call ("one") stays a bounded leak: the callee's
		// store cannot know the displaced value's ownership (that knowledge
		// lives in the caller's records), and pre-freeing at the call site
		// would be a use-after-free when the callee reads the field first.
		// Runs with audit off for that accepted remainder.
		batch.test(
			"repeated calls keep the final stored copy freed",
			`${SET_SRC}
pub func main = (Init init) {
	var Pair p = Pair()
	set(ref p, "one")
	set(ref p, "two")
	Console.write("a=\\{p.a}\\n")
}
`,
			"ref_transfer_repeat",
			"a=two\n",
			{ raw: true, audit: false },
		);

		// The store sits inside an if/else — a CONDITIONAL store, which the
		// plain transfer correctly ignored (a record over the not-taken
		// path's pre-call value would be unsound). The callee now ENTRY
		// DUPS such fields (field = strdup(field) at entry, recorded), so
		// the field is heap-owned on every path out of the call and the
		// call-site record is sound: the taken store frees the displaced
		// dup, the not-taken path keeps it, and the caller frees the final
		// copy. Audit ON — this used to report LEAK: 1 per call.
		batch.test(
			"branch store transfers too (allmark repro D)",
			`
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
	Console.write("D short a=\\{short.a} (expected x)\\n")
	var long = Pair()
	commit(ref long, "hello")
	Console.write("D long a=\\{long.a} (expected [hello])\\n")
}
`,
			"ref_transfer_branch_store",
			"D short a=x (expected x)\nD long a=[hello] (expected [hello])\n",
			{ raw: true },
		);

		batch.test(
			"switch-case store transfers",
			`
import System

mv struct Pair {
	mv a = ""
}

func decorated = (string v, mv out string) {
	return v + "!"
}

func commit = (ref Pair pair, string raw, int mode) {
	switch {
		case mode == 0 {
			pair.a = decorated(raw)
		}
		case _ {
			pair.a = raw.copy()
		}
	}
}

pub func main = (Init init) {
	var p = Pair()
	commit(ref p, "zero", 0)
	Console.write("[0]\\{p.a}\\n")
	var q = Pair()
	commit(ref q, "one", 1)
	Console.write("[1]\\{q.a}\\n")
}
`,
			"ref_transfer_switch_store",
			"[0]zero!\n[1]one\n",
			{ raw: true },
		);

		// Each iteration's store frees the previous copy (the dup'd record
		// makes the field tracked from entry), and the caller frees the
		// final one — balanced under audit.
		batch.test(
			"loop store transfers",
			`
import System

mv struct Pair {
	mv a = ""
}

func decorated = (string v, int n, mv out string) {
	var acc = ""
	var i = 0
	while i < n; i += 1 {
		acc = acc + v
	}
	return acc
}

func repeat_into = (ref Pair pair, string raw, int n) {
	var i = 0
	while i < n; i += 1 {
		pair.a = decorated(raw, i)
		i += 1
	}
}

pub func main = (Init init) {
	var p = Pair()
	repeat_into(ref p, "ab", 3)
	Console.write("a=\\{p.a}\\n")
}
`,
			"ref_transfer_loop_store",
			"a=abab\n",
			{ raw: true },
		);

		// fill's nested helper(ref p) call is conditional; the callee's
		// must-store is a may-store from fill's caller's perspective — but a
		// FORWARDED one, so fill does NOT entry-dup the field: the helper
		// builds with its own fresh record set and could not reclaim the
		// displaced dup. The stored copy therefore stays a bounded leak
		// (audit off; sound — never an invalid free).
		batch.test(
			"forwarded call nested in a branch keeps the bounded-leak posture",
			`
import System

mv struct Pair {
	mv string a = "default"
}

func set = (ref Pair p, string raw) {
	p.a = raw + "-set"
}

func fill = (ref Pair p, bool do_fill) {
	if do_fill {
		set(ref p, "x")
	}
}

pub func main = (Init init) {
	var p = Pair()
	fill(ref p, true)
	Console.write("a=\\{p.a}\\n")
	var q = Pair()
	fill(ref q, false)
	Console.write("b=\\{q.a}\\n")
}
`,
			"ref_transfer_nested_forward",
			"a=x-set\nb=default\n",
			{ raw: true, audit: false },
		);
	});
});

describe("ref_param_string_assign", () => {
	const batch = output_batch("ref_param_string_assign");

	// Assigning an owned string through a `ref` parameter LEAKED the displaced
	// pair: the callee sees only `nomen_string *` and neither freed the old
	// value nor transferred it (the FOLLOWUP repro — the serde decoder assigning
	// `target = Json.deserialize(...)` through `ref p.name` leaked one
	// allocation per call). The fix is at the CALL SITE: the caller knows the
	// slot's ownership, so a vouched slot captures the old pair before the call
	// and frees it after (a C statement-expression / aarch64 frame temp), and
	// slots that hold borrowed or rodata bytes adopt the new value instead
	// (recorded heap-owned so scope exit releases it). Both backends run these
	// binaries under the audit harness — every displaced pair must balance.

	batch.test(
		"ref param -- owned string assigned through a field ref (the serde shape)",
		`
mv struct Person {
	mv string name = ""
}

func assign_it<T> = (ref T target) {
	target = Json.deserialize("\\"Ada\\"")
}

var p = Person()

json_decode_into("{\\"x\\":1}", ref p)
assign_it(ref p.name)
Console.write_line(p.name)
assign_it(ref p.name)
Console.write_line(p.name)
`,
		"ref_param_field_assign",
		"Ada\nAda\n",
	);

	batch.test(
		"ref param -- owned string assigned through a local ref",
		`
func assign_owned<T> = (ref T target) {
	target = "owned-value".copy()
}

var name = ""
assign_owned(ref name)
Console.write_line(name)
assign_owned(ref name)
Console.write_line(name)
`,
		"ref_param_local_assign",
		"owned-value\nowned-value\n",
	);

	// Audit on: the literal-initialized slot holds RODATA on iteration 1
	// (its displaced pair must not be freed) and the callee's stored heap
	// pair from iteration 2 on (must be freed). A static record can't see
	// iterations, so the slot carries a runtime owns-flag (set by the first
	// definite store through the ref param); every displaced free and the
	// scope-exit free guard on it — the loop-displaced-rodata leak.
	batch.test(
		"ref param -- repeated assignment through a ref in a loop stays balanced",
		`
func replace<T> = (ref T target) {
	target = "x".copy()
}

var s = "seed"
var int i = 0
while i < 5; i += 1 {
	replace(ref s)
}
Console.write_line(s)
`,
		"ref_param_loop_assign",
		"x\n",
	);

	// `target = target + "x"`: the left operand is a `ref string` deref.
	// aarch64 loaded only the ptr half, leaving the len register holding the
	// right operand's length — "seed" became "s", so every bump produced
	// "sx" instead of appending to the full value.
	batch.test(
		"ref param -- concat read through a ref param keeps both halves",
		`
func bump<T> = (ref T target) {
	target = target + "x"
}

var s = "seed"
bump(ref s)
bump(ref s)
Console.write_line(s)
`,
		"ref_param_concat",
		"seedxx\n",
	);

	// The conditional store is a MAY-write: the callee may leave the slot's
	// original pair in place. The call-site capture must not treat the slot
	// as heap-owned afterwards (aarch64's adopts-record / C's re-registered
	// scope-exit free used to reclaim the still-live value — audit
	// stale-free). Only a definite wholesale store vouches ownership.
	batch.test(
		"ref param -- a may-store callee that never stores leaves the slot intact",
		`
func maybe_set<T> = (ref T target, bool doit) {
	if doit {
		target = "w".copy()
	}
}

var s = "seed"
maybe_set(ref s, false)
Console.write_line(s)
`,
		"ref_param_may_store",
		"seed\n",
	);

	// The store path of the pair above. The slot cannot be vouched heap-owned
	// (the store is conditional), so the callee's stored copy has no owner to
	// reclaim it: one allocation per such call leaks. That is the deliberate
	// posture — the alternative (vouching the slot heap) frees the rodata
	// pair when the store is skipped, i.e. an invalid free. Audit off for the
	// documented bounded leak; the output is correct on both backends.
	batch.test(
		"ref param -- a may-store callee that stores leaks the new value (bounded)",
		`
func maybe_set<T> = (ref T target, bool doit) {
	if doit {
		target = "w".copy()
	}
}

var s = "seed"
maybe_set(ref s, true)
Console.write_line(s)
`,
		"ref_param_may_store_yes",
		"w\n",
		{ audit: false },
	);

	test("ref param -- ref string plumbing checks clean", () => {
		const input = `
mv struct Person {
	mv string name = ""
}

func assign_it<T> = (ref T target) {
	target = Json.deserialize("\\"Ada\\"")
}

var p = Person()
assign_it(ref p.name)
var local = ""
assign_it(ref local)
Console.write_line(p.name + " " + local)
`;
		expect(parse_with_imports(input).errors).toEqual([]);
	});

	// `ref string` arrives as one &slot pointer, not a fat (ptr, len) pair.
	// The callee's param walk used to count it as a pair, so every trailing
	// param read one register too high (garbage) — the shape the by-ref
	// json_encode walk exposed (its `ref T value` first param, `ref
	// StringBuilder sb` second). Both trailing shapes are pinned: scalars
	// and a callee-saved struct param.
	batch.test(
		"ref param -- ref string takes ONE ABI slot (trailing params read their own)",
		`
func add_into = (ref string r, int n, int m, ref int got) {
	got = r.length + n * m
}

func stitch = (ref string r, ref StringBuilder sb {}, ref string dst) {
	sb.append_string(r)
	sb.append_string("!")
	dst = sb.to_string()
}

var r = "abcd"
var int got = 0
add_into(ref r, 3, 5, ref got)
Console.write_line(got.to_string())
var sb = StringBuilder()
var result = ""
stitch(ref r, ref sb, ref result)
Console.write_line(result)
`,
		"ref_string_trailing_params",
		"19\nabcd!\n",
	);

	// The C backend wraps such a call in a GNU statement expression (the
	// displaced-pair reclaim), and used to close it right after the final
	// expression — no semicolon — so clang rejected every value-position
	// use ("expected ';' after expression"): a declaration initializer, an
	// interpolation argument, an operation operand. Statement-position
	// calls were unaffected (a plain call, no wrapper). Pin the value
	// shapes; the audit harness proves the capture stays balanced.
	batch.test(
		"ref param -- a ref-string call in VALUE position builds and stays balanced",
		`
func f = (ref string r, int n, out int) {
	return r.length + n
}

var s = "abcd"
Console.write_line(f(ref s, 3).to_string())
var x = f(ref s, 3)
Console.write_line(x.to_string())
Console.write_line(s)
`,
		"ref_string_value_position",
		"7\n7\nabcd\n",
	);
});

describe("ref_param_string_field", () => {
	// A store to a string field through a `ref` struct param writes caller-owned
	// storage, but heap_string_fields records are scope-local — the callee's
	// record used to die at return, so the stored copy leaked (FOLLOWUP.md,
	// "Cross-scope string field stores"). The call-site record transfer
	// (transfer_ref_param_field_records) now attributes the callee's direct
	// stores to the caller's variable, so every shape here is audit-balanced.

	function run(input: string, name: string, expected: string, audit = true) {
		return async () => {
			const parsed = parse_raw(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64", audit });
			await check_output(name, result, expected, { arch: "aarch64", audit });
		};
	}

	describe("string field store through a ref struct param", () => {
		test(
			"field survives the callee; the local keeps its own copy",
			run(
				`
import System

mv struct Box {
	mv string s = ""
}

func fill = (ref Box dst) {
	var string s = "abc123".substring(0, 3)
	dst.s = s.copy()
	Console.write("callee sees [" + s + "]\\n")
}

pub func main = (Init init) {
	var Box b = Box()
	fill(ref b)
	Console.write("caller sees [" + b.s + "]\\n")
}
`,
				"ref_param_field_local_string",
				"callee sees [abc]\ncaller sees [abc]\n",
			),
		);

		test(
			"reassignment displaces the previous heap value",
			run(
				`
import System

mv struct Box {
	mv string s = ""
}

func fill_two = (ref Box dst) {
	var string first = "first".to_string()
	var string second = "second".to_string()
	dst.s = mv first
	dst.s = mv second
}

pub func main = (Init init) {
	var Box b = Box()
	fill_two(ref b)
	Console.write("[" + b.s + "]\\n")
}
`,
				"ref_param_field_reassign",
				"[second]\n",
			),
		);

		test(
			"a fresh call-result store through the ref param",
			run(
				`
import System

mv struct Box {
	mv string s = ""
}

func fill = (ref Box dst, string raw) {
	dst.s = raw.substring(0, 2)
}

pub func main = (Init init) {
	var Box b = Box()
	fill(ref b, "hello")
	Console.write("[" + b.s + "]\\n")
}
`,
				"ref_param_field_call_result",
				"[he]\n",
			),
		);

		test(
			"same-scope store is audit-balanced end to end",
			run(
				`
import System

mv struct Box {
	mv string s = ""
}

pub func main = (Init init) {
	var Box b = Box()
	var string s = "abc123".substring(0, 3)
	b.s = mv s
	Console.write("[" + b.s + "]\\n")
}
`,
				"ref_param_field_same_scope",
				"[abc]\n",
				true,
			),
		);

		test(
			"class targets keep working alongside the fix",
			run(
				`
import System

mv struct Box2 {
	mv string s

	func #init = (ref self, string v) {
		self.s = v.copy()
	}
}

func fill_class = (ref Box2 dst) {
	var string s = "hey".to_string()
	dst.s = mv s
}

pub func main = (Init init) {
	var Box2 b = Box2("init")
	fill_class(ref b)
	Console.write("[" + b.s + "]\\n")
}
`,
				"ref_param_field_class_target",
				"[hey]\n",
				true,
			),
		);
	});
});

describe("ref_trait_param", () => {
	const batch = output_batch("ref_trait_param");

	// A `ref` TRAIT param is passed the ADDRESS of the caller's boxed-handle slot
	// (`void **` on C; a saved &slot on aarch64 — a trait local stores a heap
	// handle whose first word is the conformer's vtable). The callee's
	// reassignment boxes the new conformer, reclaims the displaced handle through
	// the trait's `<Trait>_destroy` shim, and swaps the handle through the slot;
	// reads through the param deref to the instance. These tests pin the
	// write-back, the reads on both sides of it, and the displaced-instance
	// reclaim (audit on catches a double-free or a leak).
	describe("ref trait param reassignment", () => {
		batch.test(
			"reassign across conformers, caller sees the new conformer",
			`
trait Speaker {
	func speak = (self, out string)
}

mv struct Dog: Speaker {
	mv string name
	func speak = (self, out string) {
		return "woof"
	}
}

mv struct Cat: Speaker {
	func speak = (self, out string) {
		return "meow"
	}
}

func retype = (ref Speaker sp) {
	sp = Cat()
}

var Speaker s = Dog("Rex")
Console.write(s.speak())
retype(ref s)
Console.write(s.speak())`,
			"ref_trait_retype",
			"woofmeow",
		);

		batch.test(
			"reads through the ref param on both sides of the reassignment",
			`
trait Speaker {
	func speak = (self, out string)
}

mv struct Dog: Speaker {
	mv string name
	func speak = (self, out string) {
		return "woof"
	}
}

mv struct Cat: Speaker {
	func speak = (self, out string) {
		return "meow"
	}
}

func probe = (ref Speaker sp, out string) {
	var string before = sp.speak()
	sp = Cat()
	var string after = sp.speak()
	return before + "/" + after
}

var Speaker s = Dog("Rex")
Console.write(probe(ref s))
Console.write("|")
Console.write(s.speak())`,
			"ref_trait_probe",
			"woof/meow|meow",
		);

		batch.test(
			"boxed value-struct conformers retype through the ref param",
			`
trait Rule {
	func test = (self, string line, out bool)
}

struct HeadingV: Rule {
	pub func test = (self, string line, out bool) {
		return line.at_or(0, ' ') == '#'
	}
}

struct QuoteV: Rule {
	pub func test = (self, string line, out bool) {
		return line.at_or(0, ' ') == '>'
	}
}

func retype = (ref Rule r) {
	r = QuoteV()
}

var Rule r = HeadingV()
if r.test("# h") {
	Console.write("heading")
} else {
	Console.write("other")
}
retype(ref r)
if r.test("# h") {
	Console.write("heading")
} else {
	Console.write("other")
}`,
			"ref_trait_value_struct",
			"headingother",
		);

		batch.test(
			"reassign twice — the displaced handle is reclaimed each time",
			`
trait Speaker {
	func speak = (self, out string)
}

mv struct Dog: Speaker {
	func speak = (self, out string) {
		return "woof"
	}
}

mv struct Cat: Speaker {
	func speak = (self, out string) {
		return "meow"
	}
}

func retype = (ref Speaker sp, bool to_cat) {
	if to_cat {
		sp = Cat()
	} else {
		sp = Dog()
	}
}

var Speaker s = Dog()
retype(ref s, true)
Console.write(s.speak())
retype(ref s, false)
Console.write(s.speak())
retype(ref s, true)
Console.write(s.speak())`,
			"ref_trait_retype_twice",
			"meowwoofmeow",
		);

		batch.test(
			"ref mv-struct param reassignment reclaims the displaced instance",
			`
mv struct Dog {
	mv string name = "rex"
	func speak = (self, out string) {
		return "woof"
	}
}

func replace = (ref Dog d) {
	d = Dog()
}

var Dog s = Dog()
Console.write(s.speak())
replace(ref s)
Console.write(s.speak())`,
			"ref_mv_struct_retype",
			"woofwoof",
		);
	});
});
