// SPEC.md examples: functions, errors, constraints, unsafe code and embedding.

import { describe, expect, test } from "vite-plus/test";

import parse from "../../src/parse.ts";
import { output_batch } from "../output_batch.ts";
import { compile_main, compile_module, core } from "./_helpers.ts";

const batch = output_batch("spec_functions_and_errors");

describe("functions", () => {
	describe("spec: functions", () => {
		test("basic function and arrow", () => {
			const input = `
pub func greet = (string name) {
    Console.write("Hello, \\{name}.\\n")
}
pub func add = (int a, int b, out int) {
    return a + b
}
pub func double = (int x, out int) => x * 2
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("self auto-typed in struct method", () => {
			const input = `
pub struct Point {
    var int x
    pub func get_x = (self, out int) {
        return self.x
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("default parameter values", () => {
			const input = `
func greet = (string name = "world") {
    Console.write("Hello, \\{name}!")
}
greet()
greet("Alice")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("named arguments", () => {
			const input = `
func describe = (string name, int count = 1, string unit = "item", out string) {
    return "\\{name}: \\{count} \\{unit}"
}

const a = describe("pens")
const b = describe("pens", unit = "box")
const c = describe(unit = "crate", name = "pens")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("variadic parameters", () => {
			const input = `
func sum = (...int numbers, out int) {
    var total = 0
    var i = 0
    while i < numbers.length {
        total = total + numbers.at(i)
        i = i + 1
    }
    return total
}
sum(1, 2, 3)
sum(42)
sum()
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("variadic with leading regular parameter", () => {
			const input = `
func add_to = (int base, ...int numbers, out int) {
    var total = base
    var i = 0
    while i < numbers.length {
        total = total + numbers.at(i)
        i = i + 1
    }
    return total
}
add_to(10, 1, 2, 3)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("variadic with string type", () => {
			const input = `
func count = (...string items, out int) => items.length
count("a", "b", "c")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("ref parameters and local var copies", () => {
			const input = `
func increment = (int x, out int) {
    var y = x        // mutable local copy — the caller never sees it
    y = y + 1
    return y
}
func make_five = (ref int x) {
    x = 5
}
var num = 1
make_five(ref num)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("a plain parameter is read-only through its fields", () => {
			const program = (change: string) => `
mv struct Hero {
    var health = 10
    mv items = List<string>()
}
func rest = (Hero hero) {
    Console.write("\\{hero.items.length}")
    ${change}
}
rest(Hero())
`;
			expect(compile_main(program(""))).toEqual([]);
			expect(compile_main(program(`hero.items.push("tent")`)).map((e) => e.message)).toEqual([
				"Update to const: hero — declare the parameter 'ref' to change the caller's value",
			]);
		});

		test("function-typed parameters", () => {
			const input = `
func apply = (func (int, out int) mapper, int value, out int) {
    return mapper(value)
}
func inc = (int x, out int) => x + 1
apply(inc, 5)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("nested func types and closure factories", () => {
			// SPEC.md, "Function-Typed Parameters (Higher-Order Functions)": a
			// `func` type may itself appear inside another signature — as a
			// parameter type or in the return slot (`out func (...)`, a closure
			// factory whose result the caller owns) — nesting to arbitrary
			// depth.
			const input = `
func twice = (func (out int) f, out int) { return f() + f() }

func make_adder = (int n, out func (out int)) {
    return () => n
}

func run = (func (func (out int), out int) g, func (out int) v, out int) {
    return g(v)
}

func apply = (func (out int) f, out int) { return f() }

pub func main = () {
    var func (out int) add7 = make_adder(7)
    Console.write_line("\\{add7()} \\{twice(add7)} \\{run(apply, () => 3)}")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("func type spelling in every position", () => {
			// SPEC.md, "Function-Typed Parameters (Higher-Order Functions)":
			// `func (T1, ..., out Tn)` spells a signature in every type
			// position, nesting at any depth. (`void` results omit the `out`
			// slot; the `Func<..., R>` alias spelling has been retired.)
			const input = `
func apply = (func (int, out int) mapper, int value, out int) {
    return mapper(value)
}

func run = (func (func (out int), out int) g, func (out int) v, out int) {
    return g(v)
}

func run_alias = (func (func (int, out int), out int) h, func (int, out int) f, out int) {
    return h(f)
}

func make_three = (out func (out int)) {
    return () => 3
}

func id = (func (int, out int) f, out int) { return f(0) }

pub func main = () {
    var func (int, out int) doubler = (x) => x * 2
    var func (out int) three = make_three()
    var func (int) log = func (int x) { Console.write("\\{x}") }
    var int a = apply(doubler, 5)
    var int b = run_alias(id, doubler)
    var int c = three()
    log(7)
    Console.write_line("\\{a} \\{b} \\{c}")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("mv and nullable parameters are part of a function type", () => {
			const pre = `
mv struct Job {
    mv string name
}

func finish = (mv Job job, out string) => "done " + job.name

func run_job = (mv Job job, func (mv Job, out string) f, out string) {
    return f(mv job)
}
`;
			expect(
				compile_module(`${pre}
Console.write(run_job(Job("build"), finish))
`),
			).toEqual([]);
			expect(
				compile_module(`${pre}
func peek = (Job job, out string) => job.name.copy()
Console.write(run_job(Job("build"), peek))
`).length,
			).toBeGreaterThan(0);
		});

		test("the Func<...> alias spelling is retired", () => {
			// SPEC.md, "Function-Typed Parameters": the `Func<T1, ..., Tn>`
			// alias has been removed — a parse error points at the `func (...)`
			// spelling.
			const input = `
func apply = (Func<int, int> mapper, int value, out int) {
    return mapper(value)
}
`;
			const errors = compile_module(input);
			expect(errors.some((e: any) => e.message.includes("Func<...> has been removed"))).toBe(true);
		});

		test("function overloading", () => {
			const input = `
struct Vec2 {
    var int x
    var int y
    pub func scale = (ref self, int s) {
        self.x = self.x * s
        self.y = self.y * s
    }
    pub func scale = (ref self, Vec2 other) {
        self.x = self.x * other.x
        self.y = self.y * other.y
    }
}
var v = Vec2(2, 3)
v.scale(4)
v.scale(v)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("constructor overloading", () => {
			const input = `
struct Point {
    var int x
    var int y
    pub func #init = (ref self, int x, int y) {
        self.x = x
        self.y = y
    }
    pub func #init = (ref self, int x) {
        self.x = x
        self.y = 0
    }
}
var a = Point(2, 3)
var b = Point(5)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("operator overloading", () => {
			const input = `
struct Vec2 {
    var int x
    var int y
    pub func #op_add = (self, Vec2 other, out Vec2) {
        return Vec2(self.x + other.x, self.y + other.y)
    }
    pub func #op_add = (self, int scalar, out Vec2) {
        return Vec2(self.x + scalar, self.y + scalar)
    }
}
const a = Vec2(4, 6)
const b = Vec2(1, 2)
const sum = a + b
const scaled = a + 3
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("function-typed variable (lambda)", () => {
			const input = `
var func (int, int, out int) adder = (a, b, out int) => a + b
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("anonymous function shapes: arrow expression and keyword block", () => {
			// SPEC.md, "Anonymous Functions (Lambdas)": two shapes — the arrow
			// expression form and the keyword block form — also work as inline
			// call arguments. `=>` takes a single expression; a self-typed
			// keyword block must declare its return.
			const input = `
var func (int, out int) quadrupler = func (x, out int) {
	return x * 4
}

func apply = (func (out int) f, out int) { return f() }

pub func main = () {
	var a = 1
	var b = 2
	var int r1 = apply(() => a + b)
	var int r2 = apply(func (out int) { return a + b })
	Console.write_line("\\{quadrupler(1)} \\{r1} \\{r2}")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("an arrow must be followed by an expression (no `=> { ... }`)", () => {
			const input = `
func apply = (func (out int) f, out int) { return f() }

pub func main = () {
	var a = 1
	var int r = apply(() => { return a + 1 })
}
`;
			const errors = compile_module(input);
			expect(errors.some((e) => e.message.includes("'=>' must be followed by an expression"))).toBe(
				true,
			);
		});

		test("lambda captures an enclosing local", () => {
			const input = `
const base = 10
var func (int, out int) add_base = (x, out int) => x + base
Console.write("\\{add_base(1)} \\{add_base(2)}")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("lambda moves a mv struct capture", () => {
			const input = `
mv struct Owned {
	mv List<int> data
}
var o = Owned(List<int>())
var func (out int) first = (out int) => o.data.at_or(0, -1)
Console.write("\\{first()}")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("foreign function declaration", () => {
			const input = `
foreign func getenv = (string name, out string)
foreign func abs = (int x, out int)

pub func main = () {
    Console.write_line("\\{getenv("HOME")} \\{abs(-4)}")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("function-typed variable with named types", () => {
			const input = `
var func (int a, int b, out int) adder = (a, b, out int) => a + b
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("function-typed variable called with arguments", () => {
			const input = `
var func (int, int, out int) adder = (a, b, out int) => a + b
const int sum = adder(2, 3)
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("function-typed variable passed as parameter", () => {
			const input = `
func apply = (int num, func (int, out int) f, out int) => f(num)
var func (int, out int) doubler = (n, out int) => n * 2
const int result = apply(5, doubler)
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("function-typed variable block body", () => {
			const input = `
var func (int, out int) square = func (n, out int) {
	return n * n
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("a declaration block body with a declared return must return", () => {
			const input = `
var func (int, out int) square {
	var a = 1
}
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("Missing return"))).toBe(true);
		});

		test("function-typed variable declared then assigned later", () => {
			const input = `
var func (int a, int b, out int) adder
adder = (a, b, out int) => a + b
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("function-typed variable declared then assigned and called", () => {
			const input = `
var func (int, int, out int) adder
adder = (a, b, out int) => a + b
const int sum = adder(2, 3)
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("function-typed variable reassigned to a different lambda", () => {
			const input = `
var func (int a, int b, out int) adder
adder = (a, b, out int) => a + b
adder = (x, y, out int) => x - y
const int sum = adder(5, 2)
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("nullable func parameter with a guarded call", () => {
			const input = `
func run = (func? (out int) callback) {
    if callback != null {
        callback()
    } else {
        Console.write("skipped")
    }
}

func five = (out int) {
    return 5
}

run(five)
run(null)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("nullable func call requires a null check", () => {
			const input = `
var func? (out int) f = null
f()
if f != null {
    f()
}
`;
			const errors = compile_main(input);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("may be null");
		});

		test("nested functions and structs", () => {
			const input = `
func process = (int value, out int) {
    struct Wrapper {
        var int inner
    }
    func double = (int x, out int) {
        return x * 2
    }
    const w = Wrapper(value)
    return double(w.inner)
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: returned ownership", () => {
		const SHELF = `
mv struct Shelf {
    mv titles = List<string>()

    func first = (self, ref out string) {
        return self.titles.at_or(0, "none")   // lends the element: no copy
    }

    func label = (self, out string) {
        return self.titles.at_or(0, "none")   // a copy (warns: see below)
    }
}
`;

		test("ref out lends, plain out copies", () => {
			expect(compile_module(SHELF)).toEqual([]);
		});

		test("a ref out result is invalidated by a mutation of its owner", () => {
			const input = `${SHELF}
func first_then_add = (ref Shelf s, out string) {
    const first = s.first()
    s.titles.push("more")
    return first        // Error: Borrow 'first' was invalidated by a mutation of its owner of 's'
}
`;
			expect(compile_module(input).map((e) => e.message)).toEqual([
				"Borrow 'first' was invalidated by a mutation of its owner of 's'; re-fetch it after the mutation",
			]);
		});

		test("a ref out body that returns a new value is an error", () => {
			const input = `
mv struct Shelf {
    mv titles = List<string>()

    func joined = (self, ref out string) {
        return self.titles.at_or(0, "") + "!"   // Error: 'joined' is declared 'ref out' but returns a new value here
    }
}
`;
			const errors = compile_module(input);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain(
				"'joined' is declared 'ref out' but returns a new value here",
			);
		});
	});
});

describe("errors", () => {
	// Mirrors SPEC.md "Errors" — one test per fenced block. Valid examples must
	// compile with no errors; error examples are negative tests asserting the
	// documented message.

	describe("spec: errors", () => {
		test("an error enum declares and is deliberately discarded", () => {
			const body = `
error FetchError {
	case notfound
}

func fetch = (string url, out Result<int, FetchError>) {
	return .fail(.notfound)
}

var _ = fetch("u")
`;
			expect(compile_module(body)).toEqual([]);
		});

		test("a heap-payload error enum takes the mv spelling", () => {
			const body = `
mv error ParseError {
	case syntax(string message)
}
`;
			expect(compile_module(body)).toEqual([]);
		});

		test("an error enum declares methods and traits like an enum", () => {
			const body = `
error ParseError: Stringable, Equatable {
	case syntax(int line)
	case eof

	pub func describe = (self, out string) {
		return match self {
			case .syntax(line) -> "syntax error on line \\{line}"
			case .eof -> "unexpected end of input"
		}
	}
}

func report = (ParseError e, out string) {
	return "\\{e.describe()} (\\{e.to_string()})"
}
`;
			expect(compile_module(body)).toEqual([]);
		});

		test("the T ! E form lifts bare returns", () => {
			const body = `
error FetchError {
	case notfound
}

func fetch = (string url, out int ! FetchError) {
	if url == "" {
		return .notfound
	}
	return 7
}
`;
			expect(compile_module(body)).toEqual([]);
		});

		test("callers handle the result with the enum machinery", () => {
			const body = `
error FetchError {
	case notfound
}

func fetch = (string url, out int ! FetchError) {
	if url == "" {
		return .notfound
	}
	return 7
}

var result = fetch("u")
match result {
	case .ok(value) -> Console.write("\\{value}")
	case .fail(err) {
		match err {
			case .notfound -> Console.write("missing")
		}
	}
}
`;
			expect(compile_module(body)).toEqual([]);
		});

		test("the !! coalesce yields T", () => {
			const body = `
error FetchError {
	case notfound
}

func fetch = (string url, out int ! FetchError) {
	if url == "" {
		return .notfound
	}
	return 7
}

var body = fetch("example.com") !! 0
Console.write("\\{body}")
`;
			expect(compile_module(body)).toEqual([]);
		});

		test("taking an owned value out of a named result takes the result", () => {
			const pre = `
error LoadError {
    case missing
}

mv struct Doc {
    mv string text
}

func load = (int id, out Doc ! LoadError) {
    if id < 0 {
        return .missing
    }
    return Doc("doc \\{id}")
}

const r = load(1)
`;
			expect(
				compile_module(`${pre}
const doc = mv r !! Doc("")             // takes r

const text = match mv load(2) {
    case .ok(d) -> d.text.copy()
    case .fail(_) -> "none"
}
Console.write("\\{doc.text} \\{text}")
`),
			).toEqual([]);
			expect(
				compile_module(`${pre}
const doc = r !! Doc("")
Console.write(doc.text)
`).map((e) => e.code),
			).toEqual(["unwrap_borrows_payload"]);
		});

		test("postfix ! propagates through statements and returns", () => {
			const body = `
error FetchError {
	case notfound
}

func load = (string path, out int ! FetchError) {
	if path == "" {
		return .notfound
	}
	return 7
}

func load_and_double = (string path, out int ! FetchError) {
	var value = load(path)!
	return value * 2
}

func outer = (string path, out int ! FetchError) {
	return load(path)!
}

var doubled = load_and_double("config.txt") !! 0
Console.write("\\{doubled}")
`;
			expect(compile_module(body)).toEqual([]);
		});

		test("a composed error set declares and lifts by origin", () => {
			const body = `
error LoadError {
	case timeout
	case offline
}

error ParseError {
	case syntax
}

func load = (string path, out int ! LoadError, ParseError) {
	if path == "/slow" {
		return .timeout
	}
	if path == "/bad" {
		return .syntax
	}
	return 7
}
`;
			expect(compile_module(body)).toEqual([]);
		});

		test("postfix ! widens a member error into the enclosing set", () => {
			const body = `
error LoadError {
	case timeout
	case offline
}

error ParseError {
	case syntax
	case corrupt
}

func load = (string path, out int ! LoadError, ParseError) {
	if path == "/slow" {
		return .timeout
	}
	if path == "/bad" {
		return .syntax
	}
	return 7
}

func load_all = (string path, out int ! LoadError, ParseError) {
	var value = load(path)!
	return value
}

var result = load_all("/slow")
match result {
	case .ok(value) -> Console.write("\\{value}")
	case .fail(err) {
		match err {
			case .LoadError(e) {
				match e {
					case .timeout -> Console.write("timeout")
					case .offline -> Console.write("offline")
				}
			}
			case .ParseError(e) {
				match e {
					case .syntax -> Console.write("syntax")
					case .corrupt -> Console.write("corrupt")
				}
			}
		}
	}
}
`;
			expect(compile_module(body)).toEqual([]);
		});

		test("try/catch handles the error side, success flows through", () => {
			const body = `
error FetchError {
	case notfound
	case offline
}

func fetch = (string url, out string ! FetchError) {
	if url == "" {
		return .notfound
	}
	return "content:" + url
}

var label = try fetch("u") catch {
	case .notfound -> "missing"
	case .offline -> "offline"
}
`;
			expect(compile_module(body)).toEqual([]);
		});

		test("a statement try handles a unit result, arms are blocks or returns", () => {
			const body = `
error CloseError {
	case notfound
	case denied
}

func close = (string path, out ! CloseError) {
	if path == "" {
		return .notfound
	}
	if path == "/private" {
		return .denied
	}
}

func finish = () {
	try close("scratch/a") catch {
		case .notfound { Console.write("gone") }
		case .denied { Console.write("denied") }
	}
	Console.write("closed")
}
`;
			expect(compile_module(body)).toEqual([]);
		});

		test("composed catch arms may name the origin", () => {
			const body = `
error LoadError {
	case timeout
	case offline
}

error ParseError {
	case syntax
	case corrupt
}

func load = (string path, out int ! LoadError, ParseError) {
	if path == "/slow" {
		return .timeout
	}
	if path == "/bad" {
		return .syntax
	}
	return 7
}

func describe = (string path, out int) {
	return try load(path) catch {
		case LoadError.timeout -> -1
		case LoadError.offline -> -2
		case ParseError.syntax -> -3
		case ParseError.corrupt -> -4
	}
}
`;
			expect(compile_module(body)).toEqual([]);
		});

		test("an anonymous error set declares and lifts", () => {
			const body = `
func fetch = (string url, out int ! [.notfound, .offline]) {
	if url == "" {
		return .notfound
	}
	if url == "/offline" {
		return .offline
	}
	return 7
}

var result = fetch("")
match result {
	case .ok(value) -> Console.write("\\{value}")
	case .fail(err) {
		match err {
			case .notfound -> Console.write("missing")
			case .offline -> Console.write("offline")
		}
	}
}
`;
			expect(compile_module(body)).toEqual([]);
		});

		test("the unit result form declares, falls through, and handles with try/catch", () => {
			const body = `
error FetchError {
	case notfound
}

func close = (string path, out ! FetchError) {
	if path == "" {
		return .notfound
	}
	// falls through: success
}

func describe = (string path, out string) {
	try close(path) catch {
		case .notfound { return "missing" }
	}
	return "closed"
}
`;
			expect(compile_module(body)).toEqual([]);
		});

		test("a unit-result function propagates with postfix !", () => {
			const body = `
error FetchError {
	case notfound
}

func close = (string path, out ! FetchError) {
	if path == "" {
		return .notfound
	}
}

func cleanup = (string path, out ! FetchError) {
	close(path)!        // propagate; success yields nothing
	var _ = close(path)
}
`;
			expect(compile_module(body)).toEqual([]);
		});

		test("a unit result's ! works in a value-returning fallible function", () => {
			const body = `
error FetchError {
	case notfound
}

func close = (string path, out ! FetchError) {
	if path == "" {
		return .notfound
	}
}

func read_all = (string path, out string ! FetchError) {
	close(path)!
	return "contents"
}
`;
			expect(compile_module(body)).toEqual([]);
		});
	});

	describe("spec: errors - early-exit coalesce", () => {
		test("?? and !! take return / continue in place of the fallback", () => {
			const input = `
error FetchError {
    case notfound
}

func fetch = (string url, out string ! FetchError) {
    if url == "" {
        return .notfound
    }
    return "content:" + url
}

func find = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}

func total = (string url, int id, out int) {
    const body = fetch(url) !! return -1    // the ok value, or return -1
    const n = find(id) ?? return -2         // non-null from here on
    return body.length + n
}

func sum = (out int) {
    var s = 0
    for i of 0..4 {
        const n = find(i) ?? continue       // skip the empty slots
        s += n
    }
    return s
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("an exit inside a statement hoists ahead of it", () => {
			const input = `
func label = (int id, out string?) {
    if id == 1 {
        return "one"
    }
    return null
}

func describe = (int id, out string) {
    var name = "?"
    name = label(id) ?? return "none"              // an assignment
    return (label(id) ?? return "none") + "!"       // an operand
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a binding may end a ?? chain in an exit", () => {
			const input = `
func label = (int id, out string?) {
    if id == 1 {
        return "one"
    }
    return null
}

func pick = (int a, int b, out string) {
    const name = label(a) ?? label(b) ?? return "none"
    return name + "!"
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a panic or todo exit stops the program", () => {
			const input = `
func lookup = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}

func required = (int id, out int) {
    const n = lookup(id) ?? panic("missing id")
    return n * 2
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});
});

describe("constraints", () => {
	describe("spec: constraints - parameters", () => {
		test("literal satisfies constraint", () => {
			const input = `
func restricted = (int x: x > 5) {
    Console.write("\\{x}")
}
restricted(10)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("literal violates constraint is an error", () => {
			const input = `
func restricted = (int x: x > 5) {
    Console.write("\\{x}")
}
restricted(2)
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("not satisfied"))).toBe(true);
		});

		test("constraint referencing array length", () => {
			const input = `
func safe_index = (string[] source, int i: i >= 0 && i < source.length, out string) {
    return source.at(i)
}
const items = ["a", "b", "c"]
safe_index(items, 1)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("constraint referencing array length violation", () => {
			const input = `
func safe_index = (string[] source, int i: i >= 0 && i < source.length, out string) {
    return source.at(i)
}
const items = ["a", "b", "c"]
safe_index(items, 5)
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("not satisfied"))).toBe(true);
		});

		test("const passed to constrained param", () => {
			const input = `
func above_zero = (int x: x > 0) {}
const threshold = 10
above_zero(threshold)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("an unproven runtime argument cannot be verified", () => {
			const input = `
func above_zero = (int x: x > 0) {
    Console.write("\\{x}")
}

func run = (int n) {
    above_zero(n)
}

run(4)
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("cannot be verified"))).toBe(true);
		});

		test("a guard proves the constraint", () => {
			const input = `
func above_zero = (int x: x > 0) {
    Console.write("\\{x}")
}

func run = (int n) {
    above_zero(n)        // Error: Parameter constraint cannot be verified

    if n > 0 {
        above_zero(n)    // OK — the guard proves it
    }
}

run(4)
`;
			const errors = compile_main(input);
			expect(errors.length).toBe(1);
		});

		test("a counter's starting value proves only the first pass", () => {
			const input = `
func fill = (int times) {
    var slots = Array<int>.with(0, 4)
    var i = 0
    var left = times
    while left > 0 {
        slots.set(i, left)       // Error: Parameter constraint cannot be verified
        i += 1
        left -= 1
    }

    i = 0
    left = times
    while left > 0 && i < slots.length {
        slots.set(i, left)       // OK — true on every pass
        i += 1
        left -= 1
    }
}

fill(3)
`;
			const errors = compile_main(input);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("cannot be verified");
			expect(errors[0].message).toContain("'i' changes in this loop");
		});
	});

	describe("spec: constraints - fields", () => {
		test("field constraints propagated to init", () => {
			const input = `
struct Bounded {
    var int x: x > 0
    var int y: y < 100
}
const b = Bounded(5, 50)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("field constraint violation is an error", () => {
			const input = `
struct Bounded {
    var int x: x > 0
    var int y: y < 100
}
const b2 = Bounded(-1, 50)
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("not satisfied"))).toBe(true);
		});

		test("default value checked at definition", () => {
			const input = `
struct Config {
    var int retries: retries >= 0 = 3
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("default value violating constraint is an error", () => {
			const input = `
struct Config {
    var int timeout: timeout > 0 = 0
}
`;
			const errors = compile_module(input);
			expect(errors.some((e) => e.message.includes("not satisfied"))).toBe(true);
		});
	});

	describe("spec: constraints - field writes", () => {
		test("a bad default is an error next to a good one", () => {
			const input = `
struct Config {
    var int retries: retries >= 0 = 3     // OK, 3 >= 0
    var int timeout: timeout > 0 = 0      // Error: Constraint not satisfied: timeout
}
`;
			const errors = compile_module(input);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("Constraint not satisfied: timeout");
		});

		test("a field write is checked against its own value's fields", () => {
			const input = `
struct Range {
    var int low
    var int high: high >= low
}

func widen = (ref Range r, int n) {
    r.high = n             // Error: Constraint cannot be verified: high

    if n >= r.low {
        r.high = n         // OK — the guard proves it
    }
}
`;
			const errors = compile_module(input);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("Constraint cannot be verified: high");
		});
	});

	describe("spec: constraints - ref", () => {
		test("a ref argument needs a parameter with its constraint", () => {
			const input = `
func reset = (ref int n) {
    n = 0
}

func raise = (ref int n: n > 5) {
    n = 10
}

func run = () {
    var int x: x > 5 = 6
    raise(ref x)      // OK
    reset(ref x)      // Error: Constraint cannot be verified: x
}
`;
			const errors = compile_module(input);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("Constraint cannot be verified: x");
		});
	});

	describe("spec: constraints - expressions", () => {
		test("what the compiler can't check is an error", () => {
			const input = `
func half = (int x: x % 2 == 0, out int) {   // Error: Constraint can't be checked
    return x / 2
}
`;
			const errors = compile_module(input);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("Constraint can't be checked");
		});
	});

	describe("spec: constraints - flow facts", () => {
		test("an early-return zero guard proves != 0 for a user constraint", () => {
			const input = `
func divide = (int a, int b: b != 0, out int) => a / b

func f = (int a, int n, out int) {
    if n == 0 {
        return 0
    }
    return divide(a, n)
}

f(10, 2)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("an early-return zero guard discharges the divisor contract", () => {
			const input = `
func f = (int a, int n, out int) {
    if n == 0 {
        return 0
    }
    return a / n
}

f(10, 2)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("an early-return != guard pins the fall-through to zero", () => {
			const input = `
func need_zero = (int m: m == 0, out int) => m

func f = (int n, out int) {
    if n != 0 {
        return 99
    }
    return need_zero(n)
}

f(0)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("a non-exiting zero guard proves nothing", () => {
			const input = `
func f = (int a, int n, out int) {
    if n == 0 {
        Console.write("zero")
    }
    return a / n
}

f(10, 2)
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("cannot be verified"))).toBe(true);
		});

		test("reassignment between guard and use drops the fact", () => {
			const input = `
func f = (int a, int n, out int) {
    var m = n
    if m == 0 {
        return 0
    }
    m = a
    return a / m
}

f(10, 2)
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("cannot be verified"))).toBe(true);
		});

		test("a length snapshot carries its >= 0 fact through a guard", () => {
			const input = `
func last = (string[] a, string[] b, out string) {
    var n = a.length
    if n < b.length {
        return b.at(n)   // OK — n >= 0 (length fact), n < b.length (guard)
    }
    return ""
}

last(["a", "b"], ["c", "d", "e"])
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("compound && guards record every conjunct", () => {
			const input = `
func get = (string[] b, int i, out string) {
    if i >= 0 && i < b.length {
        return b.at(i)
    }
    return ""
}

get(["a"], 0)
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: constraints - residual flow facts", () => {
		test("guards narrow both arms, loops and the code after", () => {
			const input = `
func above_zero = (int x: x > 0) {
    Console.write("\\{x}")
}

func find = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}

func run = (int n) {
    const a = find(n)
    const b = find(n + 1)
    if a == null || b == null || n <= 0 {
        return
    }
    // a, b non-null and n > 0 — every disjunct is false here
    above_zero(n)
    Console.write("\\{a + b}")

    if n > 10 {
        Console.write("big")
    } else {
        Console.write("small")   // n <= 10 here
    }

    var i = n
    while !(i <= 0) {
        above_zero(i)            // i > 0 in the loop body
        i = i - 1
    }
}

pub func main = () {
    run(1)
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: constraints - variables", () => {
		test("variable constraint checked on init and reassign", () => {
			const input = `
func process = () {
    var int x: x > 5 = 10
    x = 20
    x += 1
}
process()
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("variable constraint violation on reassign is an error", () => {
			const input = `
func process = () {
    var int x: x > 5 = 10
    x = 2
}
process()
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("not satisfied"))).toBe(true);
		});
	});

	describe("spec: constraints - variable arms", () => {
		test("each arm proves the constraint", () => {
			const input = `
func process = (int n) {
    var int x: x > 5 = 10
    x = n                         // Error: Constraint cannot be verified: x
    x = if n > 5 -> n else -> 6   // OK — each arm proves it
}
`;
			const errors = compile_module(input);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("Constraint cannot be verified: x");
		});
	});

	describe("spec: constraints - results", () => {
		test("every return proves the result constraint", () => {
			const input = `
func clamp = (int[] xs: xs.length > 0, int n, out int: out >= 0 && out < xs.length) {
    if n >= 0 && n < xs.length {
        return n       // OK — the guard proves it
    }
    return 0           // OK — xs isn't empty
}

func pick = (int[] xs: xs.length > 0, int n, out int) {
    return xs.at(clamp(xs, n))   // OK — clamp promises an index
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a return that can't prove it is an error", () => {
			const input = `
func clamp = (int[] xs, int n, out int: out >= 0 && out < xs.length) {
    return n           // Error: Return constraint cannot be verified: out
}
`;
			const errors = compile_module(input);
			expect(errors).toHaveLength(1);
			expect(errors[0].message).toContain("Return constraint cannot be verified: out");
		});

		test("an inclusive bound isn't an index", () => {
			const input = `
func half = (int[] xs, out int: out >= 0 && out <= xs.length) {
    return xs.length / 2
}

func middle = (int[] xs, out int) {
    const m = half(xs)
    return xs.at(m)    // Error: Parameter constraint not satisfied: index
}
`;
			const errors = compile_module(input);
			expect(errors).toHaveLength(1);
			expect(errors[0].message).toContain("Parameter constraint not satisfied: index");
		});
	});

	describe("spec: constraints - sums", () => {
		test("a sum that may overflow proves nothing", () => {
			const input = `
func at_sum = (int[] xs, int i, int j, out int) {
    if i >= 0 && j >= 0 && i + j < xs.length {
        return xs.at(i + j)    // Error: Parameter constraint cannot be verified
    }
    return 0
}
`;
			const errors = compile_module(input);
			expect(errors).toHaveLength(1);
			expect(errors[0].message).toContain("Parameter constraint cannot be verified");
		});

		test("leaving room for the other part, or checking the sum itself", () => {
			const input = `
func at_sum = (int[] xs, int i, int j, out int) {
    if i >= 0 && j >= 0 && i < xs.length - j {
        return xs.at(i + j)    // OK — i leaves room for j
    }
    const k = i + j
    if k >= 0 && k < xs.length {
        return xs.at(k)        // OK — the sum itself is checked
    }
    return 0
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: constraints - length effects", () => {
		test("a declared growth shifts the caller's length guard", () => {
			const input = `
mv struct Bag {
    mv items = List<int>()

    pub func add_two = (ref self, int a, int b, out: self.items.length += 2) {
        self.items.push(a)
        self.items.push(b)
    }
}

func run = () {
    var bag = Bag()
    if bag.items.length > 0 {
        bag.add_two(1, 2)
        Console.write("\\{bag.items.at(2)}")   // OK — the length is > 2 now
    }
}

pub func main = () {
    run()
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a body that misses its declared effect is an error", () => {
			const input = `
mv struct Bag {
    mv items = List<int>()

    pub func add = (ref self, int a, out: self.items.length += 2) {
        self.items.push(a)
        if a > 0 {
            self.items.push(a)
        }
    }   // Error: Length effect not met — only grows by 1 on some path
}

pub func main = () {
    var bag = Bag()
    bag.add(1)
}
`;
			const errors = compile_module(input);
			expect(errors.some((e) => e.message.includes("Length effect not met"))).toBe(true);
		});

		test("a returned-field contract lets a guard on the call prove the field", () => {
			const input = `
mv struct Shelf {
    mv items = List<int>()

    pub func size = (self, out int: out == self.items.length) {
        return self.items.length
    }

    pub func get = (self, int i: i >= 0 && i < self.items.length, out int) {
        return self.items.at(i)
    }
}

func show = (Shelf s) {
    if s.size() > 0 {
        Console.write("\\{s.get(0)}")   // OK — size() is items.length
    }
}

pub func main = () {
    show(Shelf())
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a readonly field keeps its facts across a method that declares no change to it", () => {
			const input = `
mv struct Pool {
    readonly size = 0

    pub func touch = (ref self) {
    }

    pub func reset = (ref self, out: self.size = 0) {
        self.size = 0
    }

    pub func get = (self, int i: i >= 0 && i < self.size, out int) {
        return i
    }
}

func run = () {
    var p = Pool()
    if p.size > 0 {
        p.touch()
        Console.write("\\{p.get(0)}")   // OK — touch declares no change to size
        p.reset()
        Console.write("\\{p.get(0)}")   // Error: Parameter constraint not satisfied
    }
}

pub func main = () {
    run()
}
`;
			const errors = compile_module(input);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("not satisfied");
			expect(errors[0].line).toBe(24);
		});
	});
});

describe("unsafe", () => {
	// SPEC.md "Unsafe Code" — every fenced example in the section.

	describe("spec: unsafe code", () => {
		test("user unsafe block is rejected (lockdown)", () => {
			const errors = compile_main(`
unsafe {
	var p = 0
}
`);
			expect(
				errors.some((e) => e.message.includes("'unsafe' is reserved for the System library")),
			).toBe(true);
		});

		test("library unsafe body with ptr indexing compiles clean", () => {
			// The spec's ptr-indexing example is shaped like the core String.at
			// primitive (a `func` with an `unsafe { ... }` body); parse+check a
			// program that pulls the library and proves no errors.
			const source = `import System

pub func main = () {
	var string s = "abc"
	Console.write("{s.at(1)}")
}
`;
			const parsed = parse(source, core);
			expect(parsed.errors).toEqual([]);
		});
	});
});

describe("embedding", () => {
	// SPEC.md, "Compile-time Embedding": every fenced example in the section
	// must compile with no errors.
	describe("spec: compile-time embedding", () => {
		test("#embed_file is a string literal of the file's contents", () => {
			const input = `
const banner = #embed_file("assets/banner.txt")
Console.write(banner)
`;
			expect(compile_main(input)).toEqual([]);
		});

		// embed_bytes.bin holds every byte value 0..255 in order — NULs, high
		// bytes, quotes, backslashes — so the escape encoding must decode
		// byte-identically (the GUI's embedded app icon relies on this).
		batch.test(
			"binary files round-trip byte-exactly",
			`
const data = #embed_file("test/fixtures/embed_bytes.bin")
Console.write_line("\\{data.length}")
Console.write_line("\\{data.at(0) as int} \\{data.at(1) as int} \\{data.at(127) as int} \\{data.at(128) as int} \\{data.at(255) as int}")
`,
			"embed_binary_roundtrip",
			"256\n0 1 127 128 255",
		);
	});
});

describe("programs", () => {
	// SPEC.md, "Programs" and "Testing" — one test per fenced code block.

	describe("spec: programs", () => {
		test("main takes no parameters or a single Init", () => {
			const input = `
pub func main = (Init init) {
    Console.write_line("\\\\{init.argc} arguments")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("argv holds every argument, and args the first 16", () => {
			const input = `
pub func main = (Init init) {
    for i of 1..init.argv.length {
        Console.write_line(init.argv.at(i))
    }
    Console.write_line("first: \\\\{init.args.at(1)}")
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: testing", () => {
		test("a test is a pub func taking a ref Tester", () => {
			const input = `
import System::Test

func add = (int a, int b, out int) => a + b

pub func test_add = (ref Tester t) {
    t.expect(add(1, 1) == 2, "1 + 1 should be 2")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a function that only looks like a test is an error", () => {
			const input = `
import System
import System::Test

pub func test_sum = (ref Tester t, int n) {   // Error: it takes other parameters
    t.expect(n > 0, "positive")
}
`;
			const { errors } = parse(input, core, "sum.test.nm");
			expect(errors.map((e) => e.code)).toEqual(["test_function_signature"]);
		});
	});
});

describe("rules that follow a value past one function or pass", () => {
	const codes = (errors: ReturnType<typeof compile_main>) => errors.map((e) => e.code);

	test("a slice beside a ref to its list", () => {
		expect(
			codes(
				compile_module(`
func grow = (ref List<int> list, view int part) {
    list.push(part.length)
}

pub func main = () {
    var xs = List<int>()
    var ys = List<int>()
    grow(ref xs, ys.slice(0, 0))
    grow(ref xs, xs.slice(0, 0))
    // Error: Aliasing: 'part' points into 'xs', which 'list' may change or free
}
`),
			),
		).toEqual(["mutable_parameter_aliasing"]);
	});

	test("a destructor reading a view field", () => {
		expect(
			codes(
				compile_module(`
mv struct Logger {
    view string name

    func #destroy = (self) {
        Console.write_line("closing \\{self.name}")
        // Error: '#destroy' reads the view field 'name'
    }
}
`),
			),
		).toEqual(["view_field_in_destroy"]);
	});

	test("a global after a call that writes it", () => {
		expect(
			codes(
				compile_module(`
var names = List<string>()

func clear_names = () {
    names.clear()
}

func first = (out string) {
    if names.length > 0 {
        const name = names.at(0).copy()
        clear_names()
        return name
    }
    return ""
}

func first_again = (out string) {
    if names.length > 0 {
        clear_names()
        return names.at(0).copy()   // Error: constraint cannot be verified: i
    }
    return ""
}
`),
			),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("a constrained function as a value", () => {
		expect(
			codes(
				compile_module(`
func third = (int i: i >= 0 && i < 3, out int) => i * 10

func third_or_zero = (int i, out int) {
    if i >= 0 && i < 3 {
        return third(i)
    }
    return 0
}

pub func main = () {
    const func (int, out int) f = third_or_zero
    const func (int, out int) g = third
    // Error: 'third' constrains 'i', but a function type can't carry that
}
`),
			),
		).toEqual(["constraint_lost_in_conversion"]);
	});

	test("a method stricter than its trait", () => {
		expect(
			codes(
				compile_module(`
trait Picker {
    func pick = (self, int i: i >= 0, out int)
}

struct Any : Picker {
    func pick = (self, int i, out int) => i
}

struct Three : Picker {
    func pick = (self, int i: i >= 0 && i < 3, out int) => i
    // Error: 'pick' constrains 'i' (i >= 0 && i < 3), but the trait 'Picker' doesn't
}
`),
			),
		).toEqual(["stricter_than_trait"]);
	});

	test("a view read again on the next pass", () => {
		expect(
			codes(
				compile_main(`
var s = "one".copy()
var view w = s.slice(0, 0)
for i of 0..3 {
    Console.write("\\{w.length}")  // OK: w is taken again below
    s = "pass \\{i}"
    w = s.slice(0, 0)
}
view v = s.slice(0, 0)
for i of 0..3 {
    Console.write("\\{v.length}")  // Error: invalidated later in this loop
    s = "pass \\{i}"
}
`),
			),
		).toEqual(["borrow_invalidated_mutation"]);
	});
});
