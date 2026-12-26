import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import rename_register_labels from "../src/build_aarch64/asm_register_labels";
import {
	is_c_word,
	is_reserved_symbol,
	is_reserved_type,
} from "../src/build_common/reserved_names";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

// User names that are C keywords, macros, or libc and runtime symbols. A
// user function named like a libc one used to replace it (the runtime's
// `puts`), and other names didn't compile as C.

const batch = output_batch("reserved_names");

// Alone (each `alone` below): the names clash only as file-scope functions,
// globals and types, and the batch nests a program inside a function.
const alone = { alone: true, raw: true };

describe("functions", () => {
	batch.test(
		"named like libc functions the runtime calls",
		`
import System

func puts = (int a, out int) => a
func strlen = (int a, out int) => a * 2
func write = (int a, out int) => a * 3
func malloc = (int a, out int) => a * 4
func memcpy = (int a, out int) => a * 5
func _puts = (int a, out int) => a * 6
func strerror = (int a, out string) => "err \\{a}"
pub func main = () {
	Console.write_line("one")
	const name = "n\\{puts(1)}"
	Console.write_line("\\{name} \\{name.length} \\{strlen(1)} \\{write(1)} \\{malloc(1)} \\{memcpy(1)}")
	Console.write_line("\\{_puts(1)} \\{strerror(4)}")
}
`,
		"reserved_names_libc",
		"one\nn1 2 2 3 4 5\n6 err 4\n",
		{ ...alone, js: true },
	);

	batch.test(
		"a foreign function keeps its C symbol",
		`
import System

func puts = (int a, out int) => a
foreign func strlen = (string s, out uint64)
pub func main = () {
	const n = strlen("hello")
	Console.write_line("\\{n} \\{puts(2)}")
}
`,
		"reserved_names_foreign",
		"5 2\n",
		alone,
	);

	batch.test(
		"as values, generic and nested",
		`
import System

func div = (int a, out int) => a / 2
func root__div = (int a, out int) => a + 1
func nmu_div = (int a, out int) => a + 2
func index<T> = (T a, out T) => a
func apply = (func(int, out int) f, out int) => f(10)
pub func main = () {
	func puts = (int a, out int) => a + 1
	const read = (int a, out int) => a * 2
	Console.write_line("\\{div(8)} \\{root__div(1)} \\{nmu_div(1)} \\{index<int>(3)} \\{index<string>("s")}")
	Console.write_line("\\{apply(div)} \\{apply(puts)} \\{apply(read)} \\{puts(1)} \\{read(2)}")
}
`,
		"reserved_names_values",
		"4 2 3 3 s\n5 11 20 2 4\n",
		alone,
	);
});

describe("globals", () => {
	batch.test(
		"named like libc functions and variables",
		`
import System

var y1 = 5
var free = 2
var strlen = 7
const float gamma = 1.5
var string environ = "env"
var index = List<int>()
var int? puts = null
func bump = () {
	y1 += 1
	free += y1
	strlen = free
	index.push(strlen)
	environ = "x\\{y1}"
	puts = 4
}
func shadow = (int abs, out int) => abs * 2
pub func main = () {
	bump()
	Console.write_line("\\{y1} \\{free} \\{strlen} \\{gamma} \\{environ} \\{index.length} \\{puts ?? 0}")
	var names = List<string>()
	names.push("a\\{free}")
	Console.write_line("\\{names.length} \\{"abc".contains("c")} \\{shadow(4)}")
}
`,
		"reserved_names_globals",
		"6 8 8 1.5 x6 1 4\n1 true 8\n",
		alone,
	);
});

describe("locals and params", () => {
	batch.test(
		"named like C keywords and macros",
		`
import System

func f = (int EOF, string asm, ref int errno, int? short, out int) {
	errno = EOF + asm.length + (short ?? 0)
	return errno
}
func fill = (ref string register, ref int? volatile) {
	register = register + "!"
	volatile = 3
}
pub func main = () {
	const NULL = 6
	var errno = 1
	var typeof = 2
	var asm = "s\\{errno}"
	var extern = List<string>()
	extern.push(mv asm)
	errno += typeof
	const g = (int register, out int) => register + errno
	var int? union = null
	var string double = "d"
	fill(ref double, ref union)
	double = double + "\\{union ?? 0}"
	for long of 0..2 {
		union = (union ?? 0) + long
	}
	Console.write_line("\\{NULL} \\{errno} \\{extern.length} \\{g(1)} \\{union ?? 0} \\{double}")
	Console.write_line("\\{f(3, "abc", ref errno, union)} \\{errno}")
}
`,
		"reserved_names_locals",
		"6 3 1 4 4 d!3\n10 10\n",
		{ raw: true },
	);
});

describe("types", () => {
	batch.test(
		"structs named like C types and keywords, and joined method labels",
		`
import System

struct div_t {
	pub var int quot = 1
}
mv struct FILE {
	pub mv string name = ""
	pub func show = (self, out string) => "F" + self.name
}
mv struct stat {
	pub mv List<FILE> files = List<FILE>()
}
struct double {
	pub var int v
}
struct pthread {
	pub var int a = 1
	pub func create = (self, out int) => 4
}
struct nomen {
	pub var int a = 1
	pub func free = (self, out int) => 1
	pub func str_dup = (self, out int) => 2
}
pub func main = () {
	const d = div_t()
	var s = stat()
	var f = FILE()
	f.name = "a\\{d.quot}"
	s.files.push(mv f)
	for g of s.files {
		Console.write_line(g.show())
	}
	const x = double(8)
	const p = pthread()
	const n = nomen()
	var l = List<double>()
	l.push(x)
	Console.write_line("\\{x.v} \\{p.create()} \\{n.free()} \\{n.str_dup()} \\{l.length}")
}
`,
		"reserved_names_structs",
		"Fa1\n8 4 1 2 1\n",
		alone,
	);

	batch.test(
		"enums, payloads and traits",
		`
import System

enum F {
	case OK
	case BAD
}
enum M {
	case PI
	case E
}
mv enum signal {
	case stop
	case go(int double, string register)
}
trait DIR {
	func open = (self, out int)
}
struct D : DIR {
	pub var int a = 1
	pub func open = (self, out int) => 9
}
func walk = (DIR d, out int) => d.open()
pub func main = () {
	const F f = .OK
	const m = M.E
	Console.write_line("\\{f == .OK} \\{m == .PI} \\{walk(D())}")
	const signal s = .go(3, "e\\{1}")
	match s {
		case .stop {}
		case .go(long, short) { Console.write_line("\\{long} \\{short}") }
	}
}
`,
		"reserved_names_enums",
		"true false 9\n3 e1\n",
		alone,
	);

	batch.test(
		"declared in a function",
		`
import System

pub func main = () {
	struct stat {
		pub var int a = 3
	}
	mv enum FILE {
		case Open
		case Shut(string why)
	}
	const s = stat()
	const FILE f = .Shut("w\\{s.a}")
	match f {
		case .Open { Console.write_line("open") }
		case .Shut(why) { Console.write_line(why) }
	}
}
`,
		"reserved_names_nested",
		"w3\n",
		alone,
	);

	test("errors show the source name", () => {
		const parsed = parse_raw(`
import System
struct stat {
	pub var int a = 1
}
pub func main = () {
	const stat s = 5
}
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"Type mismatch in declaration: int (expected stat)",
		]);
	});
});

describe("fields", () => {
	batch.test(
		"named like C keywords and macros",
		`
import System

mv struct P {
	pub var int double
	pub mv string register
	pub var int? EOF
	pub mv List<string> asm = List<string>()
	pub func sum = (self, out int) => self.double + (self.EOF ?? 0)
}
mv struct Q {
	pub mv P short
	pub var float signed = 1.5
}
pub func main = () {
	var p = P(1, "r\\{1}", null)
	p.double += 2
	p.EOF = 4
	p.register = p.register + "->double"
	p.asm.push("x\\{p.double}")
	Console.write_line("\\{p.sum()} \\{p.register} \\{p.asm.length}")
	var q = Q(mv p)
	q.short.double = 11
	Console.write_line("\\{q.short.double} \\{q.signed} \\{q.short.asm.length}")
}
`,
		"reserved_names_fields",
		"7 r1->double 1\n11 1.5 1\n",
		{ raw: true },
	);
});

describe("which names are escaped", () => {
	const source = `
import System
var strlen = 1
var plain = 1
func div = (int a, out int) => a
func half = (int a, out int) => a
func unused_div = (int a, out int) => a
pub func main = () {
	strlen += div(1) + half(plain)
	Console.write_line("\\{strlen}")
}
`;
	const code = (arch: "c" | "aarch64" | "js", platform?: string): string => {
		const parsed = parse_raw(source, { arch });
		expect(parsed.errors).toEqual([]);
		return build(parsed.root, { arch, platform } as never).code;
	};

	test("only the clashing ones, on the native backends", () => {
		for (const arch of ["c", "aarch64"] as const) {
			const out = code(arch);
			expect(out).toMatch(/\bnmu_div\b|_nmu_div\b/);
			expect(out).not.toMatch(/nmu_half|nmg_plain|__nm_plain/);
		}
		expect(code("c")).toContain("nmg_strlen");
	});

	test("the JS backend keeps source names", () => {
		expect(code("js")).not.toMatch(/nmu_|nmg_|nmt_/);
	});

	test("an ELF global keeps clear of the libc symbol", () => {
		const out = rename_register_labels(
			"	bl strlen\n	adrp x0, strlen@PAGE\nstrlen:\n	.quad 1\n",
			["strlen"],
		);
		expect(out).toContain("bl strlen\n");
		expect(out).toContain("__nm_strlen:");
		expect(out).not.toMatch(/adrp x0, strlen/);
	});

	test("ordinary names are left alone", () => {
		for (const name of ["log_all", "point", "x", "id", "self", "stdin"]) {
			expect(is_c_word(name), name).toBe(false);
		}
		// Macros in GNU C on Linux.
		for (const name of ["unix", "linux"]) expect(is_c_word(name), name).toBe(true);
		expect(is_reserved_symbol("plain")).toBe(false);
		expect(is_reserved_symbol("div")).toBe(true);
		expect(is_reserved_type("Point", [])).toBe(false);
		expect(is_reserved_type("F", ["ok"])).toBe(false);
		expect(is_reserved_type("F", ["OK"])).toBe(true);
	});
});

batch.test(
	"ref parameters and bindings named like C functions",
	`
import System

struct Pt {
	var int x
}
mv struct Node {
	var int v = 1
}
struct Clock {
	var int ticks = 3
	pub func into = (self, ref int time) {
		time = self.ticks
		time += 0
	}
}
func reset = (ref int log) {
	log = 0
}
func stop = (ref bool time) {
	time = false
}
func both = (ref int log, ref int exp) {
	log = exp
	exp += 1
}
func reg = (ref int register, string s) {
	register = s.length
}
func text = (ref string remove) {
	remove = remove + "!"
}
func point = (ref Pt remove) {
	remove.x = 9
	remove = Pt(remove.x + 1)
}
func node = (ref Node index) {
	index.v = 7
}
func nul = (ref int? log) {
	log = null
}
func fill = (ref int[2] time) {
	time.set(0, 8)
}
pub func main = () {
	var n = 5
	reset(ref n)
	var b = true
	stop(ref b)
	var a = 1
	var c = 2
	both(ref a, ref c)
	var r = 0
	reg(ref r, "four")
	var s = "s\\{r}"
	text(ref s)
	var p = Pt(1)
	point(ref p)
	var o = Node()
	node(ref o)
	var int? q = 3
	nul(ref q)
	var int[2] f = [1, 2]
	fill(ref f)
	var t = 0
	Clock().into(ref t)
	Console.write_line("\\{n} \\{b} \\{a} \\{c} \\{r} \\{s} \\{p.x} \\{o.v} \\{q == null} \\{f.at(0)} \\{t}")
	var m = Locked(4)
	with(m) (ref log) {
		log = 0
	}
	with(m) (ref log) {
		Console.write_line("\\{log}")
	}
	var ys = List<int>()
	ys.push(6)
	if ys.length > 0 {
		ref time = ys.at(0)
		time += 1
		Console.write_line("\\{time}")
	}
	for ref exp of ys {
		exp = 0
	}
	if ys.length > 0 {
		Console.write_line("\\{ys.at(0)}")
	}
}
`,
	"reserved_names_refs",
	"0 false 2 3 4 s4! 10 7 true 8 3\n0\n7\n0\n",
	{ audit: true, raw: true },
);

// Alone: file-scope names, and a `main` that reads its `Init`.
batch.test(
	"names that start with _nomen_",
	`
import System
struct P {
	var int double
	var int _nomen_double
}
func _nomen_abs = (int _nomen_x, out int) { return _nomen_x + 1 }
func abs = (int x, out int) { return x + 2 }
var _nomen_pool_mu = 3
pub func main = (Init _nomen_init_data) {
	var _nomen_double = 1
	var double = 2
	_nomen_double += 10
	double += 20
	const _nomen_argv = _nomen_init_data.argc
	const p = P(5, 6)
	Console.write("\\{_nomen_double} \\{double} \\{p.double} \\{p._nomen_double} \\{_nomen_abs(1)} \\{abs(1)} \\{_nomen_argv} \\{_nomen_pool_mu}")
}
`,
	"nomen_prefixed_names",
	"11 22 5 6 2 3 1 3",
	{ alone: true, js: true, raw: true },
);

// Alone: only file-scope names reach the assembly.
batch.test(
	"globals named like aarch64 instructions",
	`
import System
enum Color {
	case red
	case green
}
func pick = (int n, out Color) { return if n > 1 -> Color.green else -> Color.red }
func text = (int n, mv out string) { return "t\\{n}" }
func one = (int n, out int) { return n }
var b = 3
var eq = 4
var lsl = one(5)
var ret = "r"
var add = text(2)
var int? mov = null
var ldr = pick(2)
const cmp = one(6)
const sub = 7
func bump = () {
	b += 1
	eq += b
	lsl = lsl << 1
	ret = ret + "x"
	mov = (mov ?? 0) + 1
}
pub func main = () {
	for i of 0..3 { bump() }
	if b > eq { Console.write("no") }
	Console.write("\\{b} \\{eq} \\{lsl} \\{ret} \\{add} \\{mov ?? -1} \\{ldr == Color.green} \\{cmp} \\{sub}")
}
`,
	"instruction_named_globals",
	"6 19 40 rxxx t2 3 true 6 7",
	{ alone: true, js: true, raw: true },
);
