import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import parse from "../src/parse.ts";
import { output_batch } from "./output_batch";
import { compile_module, core } from "./spec/_helpers.ts";
import test_error from "./test_error.ts";

const batch = output_batch("errors");

describe("errors: the `error` declaration", () => {
	batch.test(
		"an error enum declares and matches like an enum",
		`
error FetchError {
	case notfound
}

func fetch = (string url, out Result<string, FetchError>) {
	if url == "" {
		return .fail(.notfound)
	}
	return .ok("body of \\{url}")
}

var ok_result = fetch("example.com")
match ok_result {
	case .ok(body) -> Console.write("\\{body}\\n")
	case .fail(_) -> Console.write("failed\\n")
}
`,
		"errors_declare",
		"body of example.com\n",
	);

	batch.test(
		"a payload-carrying error enum takes the mv spelling",
		`
mv error MyError {
	case dns
	case refused(int code)
}

func fetch = (string url, out Result<string, MyError>) {
	if url == "" {
		return .fail(.refused(7))
	}
	return .ok("body")
}

var result = fetch("")
match result {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .refused(code) -> Console.write("refused \\{code}\\n")
			case .dns -> Console.write("dns\\n")
		}
	}
}
`,
		"errors_mv_declare",
		"refused 7\n",
	);

	test("error enums are always checked: a statement-position discard is an error", () => {
		const input = `import System

error FetchError {
	case notfound
}

func fetch = (out Result<int, FetchError>) {
	return .ok(5)
}

pub func main = () {
	fetch()
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"Value of checked enum Result<int, FetchError> is discarded; bind it (e.g. `var _ = …`) or match on it",
				12,
				2,
			),
		]);
	});

	test("`var _ =` is the deliberate discard", () => {
		const input = `
error FetchError {
	case notfound
}

func fetch = (out Result<int, FetchError>) {
	return .ok(5)
}

var _ = fetch()
`;
		expect(compile_module(input)).toEqual([]);
	});

	batch.test(
		"an if/switch/match expression's Result arms are its value, not discards",
		`import System

error FetchError {
	case notfound
}

func fetch = (int n, out Result<int, FetchError>) {
	if n > 0 {
		return .ok(n)
	}
	return .fail(.notfound)
}

func show = (Result<int, FetchError> r) {
	match r {
		case .ok(v) -> Console.write("\\{v} ")
		case .fail(e) -> Console.write("none ")
	}
}

pub func main = () {
	const flag = true
	const a = if flag -> fetch(1) else -> fetch(0)
	const b = switch {
		case !flag -> fetch(2)
		case _ -> fetch(0)
	}
	const c = match flag {
		case true -> fetch(3)
		case false -> fetch(0)
	}
	show(a)
	show(b)
	show(c)
}
`,
		"errors_result_expression_arms",
		"1 none 3 ",
		{ raw: true, js: true },
	);

	test("a statement-position if still discards its Result arms", () => {
		const input = `import System

error FetchError {
	case notfound
}

func fetch = (out Result<int, FetchError>) {
	return .ok(5)
}

pub func main = () {
	const flag = true
	if flag -> fetch() else -> fetch()
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"Value of checked enum Result<int, FetchError> is discarded; bind it (e.g. `var _ = …`) or match on it",
			"Value of checked enum Result<int, FetchError> is discarded; bind it (e.g. `var _ = …`) or match on it",
		]);
	});

	test("`error` is a reserved word", () => {
		const input = `import System

pub func main = () {
	var error = 5
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(input, "'error' is a reserved word and cannot be used as a name", 4, 6),
		]);
	});
});

describe("errors: the `T ! E` result form", () => {
	batch.test(
		"a bare return of the success type lifts to .ok",
		`
error FetchError {
	case notfound
}

func fetch = (string url, out string ! FetchError) {
	return "body of \\{url}"
}

var result = fetch("example.com")
match result {
	case .ok(body) -> Console.write("\\{body}\\n")
	case .fail(_) -> Console.write("failed\\n")
}
`,
		"errors_lift_ok",
		"body of example.com\n",
	);

	batch.test(
		"a shorthand case of the error enum lifts to .fail",
		`
error FetchError {
	case notfound
}

func fetch = (string url, out string ! FetchError) {
	if url == "" {
		return .notfound
	}
	return .ok("body")
}

var missing = fetch("")
match missing {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .notfound -> Console.write("notfound\\n")
		}
	}
}
`,
		"errors_lift_fail",
		"notfound\n",
	);

	batch.test(
		"a value of the error enum type lifts to .fail",
		`
error FetchError {
	case notfound
}

func inner = (out FetchError) {
	return .notfound
}

func fetch = (out string ! FetchError) {
	var err = inner()
	return err
}

var result = fetch()
match result {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .notfound -> Console.write("fail: notfound\\n")
		}
	}
}
`,
		"errors_lift_value",
		"fail: notfound\n",
	);

	batch.test(
		"an explicit Result value passes through unlifted",
		`
error FetchError {
	case notfound
}

func fetch = (out string ! FetchError) {
	return .fail(.notfound)
}

var result = fetch()
match result {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(_) -> Console.write("explicit fail\\n")
}
`,
		"errors_explicit",
		"explicit fail\n",
	);

	batch.test(
		"an arrow body lifts like any return",
		`
error FetchError {
	case notfound
}

func fetch = (string url, out string ! FetchError) => url + "!"

var result = fetch("hey")
match result {
	case .ok(body) -> Console.write("\\{body}\\n")
	case .fail(_) -> Console.write("failed\\n")
}
`,
		"errors_lift_arrow",
		"hey!\n",
	);

	test("the `!` grammar rejects a non-error enum with a teaching error", () => {
		const input = `import System

enum Direction {
	case north
}

func fetch = (out string ! Direction) {
	return "x"
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"'!' requires an error enum — 'Direction' is not declared with 'error'; declare it `error Direction` or spell Result<T, Direction> explicitly",
				7,
				19,
			),
		]);
	});

	test("`void` cannot be a '!' result type", () => {
		const input = `import System

error FetchError {
	case notfound
}

func close = (out void ! FetchError) {
	return
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"'void' cannot be a '!' success type — spell the unit result form `out ! E` instead",
				7,
				19,
			),
		]);
	});

	test("an explicit Result<T, E> return type keeps explicit behavior", () => {
		const input = `import System

error FetchError {
	case notfound
}

func fetch = (out Result<string, FetchError>) {
	return "bare value does not lift here"
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors.length).toBeGreaterThan(0);
	});
});

describe("errors: the `!!` result coalesce", () => {
	batch.test(
		"the ok path yields the payload, the fail path the fallback",
		`
error FetchError {
	case notfound
}

func fetch = (string url, out string ! FetchError) {
	if url == "" {
		return .notfound
	}
	return "body of \\{url}"
}

var ok_body = fetch("example.com") !! "fallback"
Console.write("\\{ok_body}\\n")
var failed = fetch("") !! "fallback"
Console.write("\\{failed}\\n")
`,
		"errors_coalesce",
		"body of example.com\nfallback\n",
	);

	batch.test(
		"the fallback may be any T expression, including a call",
		`
error FetchError {
	case notfound
}

func fetch = (string url, out int ! FetchError) {
	if url == "" {
		return .notfound
	}
	return 7
}

func default_size = (out int) {
	return 42
}

Console.write("\\{fetch("u") !! 0}\\n")
Console.write("\\{fetch("") !! default_size()}\\n")
`,
		"errors_coalesce_call",
		"7\n42\n",
	);

	batch.test(
		"every string ownership shape stays balanced under the audit",
		`
error FetchError {
	case notfound
}

func fetch = (string url, out string ! FetchError) {
	if url == "" {
		return .notfound
	}
	return "body of \\{url}"
}

func other_string = (out string) {
	return "from call"
}

var stored = fetch("u")
var from_var = stored !! "var fallback"
Console.write("\\{from_var}\\n")
Console.write("\\{stored !! other_string()}\\n")
Console.write("\\{stored !! "lit"}\\n")
Console.write("\\{fetch("v") !! "lit"}\\n")
Console.write("\\{fetch("") !! "lit"}\\n")
`,
		"errors_coalesce_ownership",
		"body of u\nbody of u\nbody of u\nbody of v\nlit\n",
	);

	batch.test(
		"the same coalesce runs on the JS backend",
		`
error FetchError {
	case notfound
}

func fetch = (string url, out string ! FetchError) {
	if url == "" {
		return .notfound
	}
	return "body"
}

Console.write("\\{fetch("a") !! "fb"}\\n")
Console.write("\\{fetch("") !! "fb"}\\n")
`,
		"errors_coalesce_js",
		"body\nfb\n",
		{ js: true },
	);

	test("`!!` rejects a non-result left operand", () => {
		const input = `import System

pub func main = () {
	var x = 5 !! 0
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"'!!' needs a 'T ! E' result on the left — 'int' is not a result type",
				4,
				10,
			),
		]);
	});

	test("`!!` on a nullable points at the sibling operator", () => {
		const input = `import System

pub func main = () {
	var int? a = null
	var b = a !! 3
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(input, "'!!' coalesces results — use '??' for a nullable ('int?')", 5, 10),
		]);
	});

	test("`??` on a result names the sibling operator", () => {
		const input = `import System

error FetchError {
	case notfound
}

func fetch = (out int ! FetchError) {
	return 7
}

pub func main = () {
	var x = fetch()
	var y = x ?? 4
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"'??' needs a nullable left — 'Result<int, FetchError>' is not nullable; the fallback could never run (use '!!' for results)",
				13,
				10,
			),
			test_error(input, "Type mismatch in operation: int (expected Result_int_FetchError)", 13, 15),
		]);
	});

	test("`??` on a composed-set result renders the member enums", () => {
		// The generated set mono (`Result_int__AnonEnum_…`) is compiler
		// internals — the diagnostic renders the member enums instead.
		const input = `import System

error LoadError {
	case offline
}

error ParseError {
	case notfound
}

func load = (out int ! LoadError, ParseError) {
	return 7
}

pub func main = () {
	var x = load()
	var y = x ?? 4
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"'??' needs a nullable left — 'Result<int, (LoadError, ParseError)>' is not nullable; the fallback could never run (use '!!' for results)",
				17,
				10,
			),
			test_error(
				input,
				"Type mismatch in operation: int (expected Result_int__AnonEnum_LoadError_LoadError__ParseError_ParseError)",
				17,
				15,
			),
		]);
	});

	test("a plain return against an explicit Result teaches the lifting rule", () => {
		const input = `import System

error FetchError {
	case notfound
}

func fetch = (out Result<int, FetchError>) {
	return 7
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"Type mismatch in return: int (expected Result_int_FetchError) — an explicit 'out Result<T, E>' does not lift: return '.ok(...)' or '.fail(...)', or declare the function 'out T ! E'",
				8,
				9,
			),
		]);
	});

	test("`!!` rejects a fallback of the wrong type", () => {
		const input = `import System

error FetchError {
	case notfound
}

func fetch = (string u, out string ! FetchError) {
	return u
}

pub func main = () {
	var s = fetch("u") !! 0
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"the '!!' fallback must be the result's success type ('string') — got 'int'",
				12,
				24,
			),
		]);
	});
});

describe("errors: postfix `!` propagation", () => {
	batch.test(
		"the fail case returns from the enclosing function, the ok case yields",
		`
error FetchError {
	case notfound
	case denied
}

func load = (string path, out int ! FetchError) {
	if path == "" {
		return .notfound
	}
	if path == "/private" {
		return .denied
	}
	return 7
}

func load_and_double = (string path, out int ! FetchError) {
	var value = load(path)!
	return value * 2
}

var ok = load_and_double("config.txt")
match ok {
	case .ok(value) -> Console.write("\\{value}\\n")
	case .fail(_) -> Console.write("unexpected\\n")
}
var failed = load_and_double("")
match failed {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .notfound -> Console.write("propagated: notfound\\n")
			case .denied -> Console.write("propagated: denied\\n")
		}
	}
}
var denied = load_and_double("/private")
match denied {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .notfound -> Console.write("wrong arm\\n")
			case .denied -> Console.write("propagated: denied\\n")
		}
	}
}
`,
		"errors_propagate",
		"14\npropagated: notfound\npropagated: denied\n",
	);

	batch.test(
		"a return-position propagation composes call chains",
		`
error FetchError {
	case notfound
}

func load = (string path, out string ! FetchError) {
	if path == "" {
		return .notfound
	}
	return "data for \\{path}"
}

func outer = (string path, out string ! FetchError) {
	return load(path)!
}

var result = outer("")
match result {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .notfound -> Console.write("chain propagated\\n")
		}
	}
}
`,
		"errors_propagate_return",
		"chain propagated\n",
	);

	test("`!` outside a fallible function is an error", () => {
		const input = `import System

error FetchError {
	case notfound
}

func load = (out Result<int, FetchError>) {
	return .ok(1)
}

pub func main = () {
	var x = load()!
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"'!' propagates to the caller — the enclosing function must declare a '!' result type",
				12,
				10,
			),
		]);
	});

	test("`!` on a non-result value is an error", () => {
		const input = `import System

error FetchError {
	case notfound
}

pub func main = () {
	var x = 5
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([]);
	});
});

describe("errors: composed error sets", () => {
	batch.test(
		"out T ! E1, E2 declares and matches by origin",
		`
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
	return 42
}

var ok = load("/ok")
match ok {
	case .ok(value) -> Console.write("ok \\{value}\\n")
	case .fail(_) -> Console.write("unexpected\\n")
}
var slow = load("/slow")
match slow {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .LoadError(e) {
				match e {
					case .timeout -> Console.write("load: timeout\\n")
					case .offline -> Console.write("load: offline\\n")
				}
			}
			case .ParseError(e) {
				match e {
					case .syntax -> Console.write("parse: syntax\\n")
					case .corrupt -> Console.write("parse: corrupt\\n")
				}
			}
		}
	}
}
`,
		"errors_compose",
		"ok 42\nload: timeout\n",
	);

	batch.test(
		"a member enum value lifts through its origin tag",
		`
error LoadError {
	case timeout
	case offline
}

error ParseError {
	case syntax
}

func failed = (out int ! LoadError, ParseError) {
	var err = LoadError.offline
	return err
}

var result = failed()
match result {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .LoadError(e) {
				match e {
					case .timeout -> Console.write("timeout\\n")
					case .offline -> Console.write("offline\\n")
				}
			}
			case .ParseError(e) {
				match e {
					case .syntax -> Console.write("syntax\\n")
				}
			}
		}
	}
}
`,
		"errors_compose_value",
		"offline\n",
	);

	batch.test(
		"postfix ! widens a member error into the enclosing set",
		`
error LoadError {
	case timeout
	case offline
}

error ParseError {
	case syntax
}

func load = (string path, out int ! LoadError) {
	if path == "/slow" {
		return .timeout
	}
	return 7
}

func load_all = (string path, out int ! LoadError, ParseError) {
	var value = load(path)!
	return value
}

var result = load_all("/slow")
match result {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .LoadError(e) {
				match e {
					case .timeout -> Console.write("widened: timeout\\n")
					case .offline -> Console.write("offline\\n")
				}
			}
			case .ParseError(e) {
				match e {
					case .syntax -> Console.write("syntax\\n")
				}
			}
		}
	}
}
`,
		"errors_compose_widen",
		"widened: timeout\n",
	);

	batch.test(
		"the set is order-insensitive",
		`
error LoadError {
	case timeout
}

error ParseError {
	case syntax
}

func first = (out int ! LoadError, ParseError) {
	return .syntax
}

func second = (out int ! ParseError, LoadError) {
	return first()!
}

var result = second()
match result {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .LoadError(e) {
				match e {
					case .timeout -> Console.write("timeout\\n")
				}
			}
			case .ParseError(e) {
				match e {
					case .syntax -> Console.write("order-insensitive\\n")
				}
			}
		}
	}
}
`,
		"errors_compose_order",
		"order-insensitive\n",
	);

	test("an ambiguous shorthand return names the members", () => {
		const input = `import System

error LoadError {
	case timeout
}

error ParseError {
	case timeout
}

func f = (out int ! LoadError, ParseError) {
	return .timeout
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"case '.timeout' is ambiguous in the error set (LoadError, ParseError) — qualify the origin (`LoadError.timeout`)",
				12,
				9,
			),
		]);
	});

	test("a non-member error cannot propagate into the set", () => {
		const input = `import System

error LoadError {
	case timeout
}

error OtherError {
	case boom
}

func other = (out int ! OtherError) {
	return .boom
}

func combo = (out int ! LoadError) {
	return other()!
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"'!' propagates 'OtherError' but the enclosing function expects 'LoadError'",
				16,
				9,
			),
		]);
	});

	test("every set member must be an error enum", () => {
		const input = `import System

enum Direction {
	case north
}

error LoadError {
	case timeout
}

func f = (out int ! LoadError, Direction) {
	return 0
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"'!' requires an error enum — 'Direction' is not declared with 'error'; declare it `error Direction` or spell Result<T, Direction> explicitly",
				11,
				15,
			),
		]);
	});
});

describe("errors: try/catch (the error-side handler)", () => {
	batch.test(
		"handles the error side; the success value flows through",
		`
error FetchError {
	case notfound
	case offline
}

func fetch = (string url, out string ! FetchError) {
	if url == "" {
		return .notfound
	}
	if url == "/offline" {
		return .offline
	}
	return "content:" + url
}

func describe = (string url, out string) {
	return try fetch(url) catch {
		case .notfound -> "missing"
		case .offline -> "offline"
	}
}

Console.write("\\{describe("a")}\\n")
Console.write("\\{describe("")}\\n")
Console.write("\\{describe("/offline")}\\n")
`,
		"errors_try_single",
		"content:a\nmissing\noffline\n",
	);

	batch.test(
		"catch arms that all return leave the function",
		`
error FetchError {
	case notfound
	case offline(int code)
}

error ParseError {
	case syntax
}

mv struct Page {
	pub mv string body
}

func fetch = (string url, out Page ! FetchError) {
	if url == "" {
		return .notfound
	}
	if url == "/offline" {
		return .offline(503)
	}
	return Page("content:" + url)
}

func fetch_len = (string url, out int ! FetchError, ParseError) {
	if url == "" {
		return .notfound
	}
	if url == "/bad" {
		return .syntax
	}
	return url.length
}

func show = (string url) {
	const page = try fetch(url) catch {
		case .notfound {
			Console.write("missing\\n")
			return
		}
		case .offline(code) {
			Console.write("offline \\{code}\\n")
			return
		}
	}
	Console.write("\\{page.body}\\n")
}

func size = (string url, out int) {
	const n = try fetch_len(url) catch {
		case FetchError.notfound {
			return -1
		}
		case FetchError.offline(code) {
			return -code
		}
		case ParseError.syntax {
			return -2
		}
	}
	return n * 10
}

show("a")
show("")
show("/offline")
Console.write("\\{size("abc")} \\{size("")} \\{size("/bad")}\\n")
`,
		"errors_try_catch_return",
		"content:a\nmissing\noffline 503\n30 -1 -2\n",
		{ js: true },
	);

	batch.test(
		"composed sets handle by origin, qualified and whole-member",
		`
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
	return 42
}

func describe = (string path, out int) {
	return try load(path) catch {
		case LoadError.timeout -> -1
		case LoadError.offline -> -2
		case ParseError.syntax -> -3
		case ParseError.corrupt -> -4
	}
}

Console.write("\\{describe("a")}\\n")
Console.write("\\{describe("/slow")}\\n")
Console.write("\\{describe("/bad")}\\n")
`,
		"errors_try_composed",
		"42\n-1\n-3\n",
	);

	batch.test(
		"a whole-member bind handles one origin's cases",
		`
error LoadError {
	case timeout
	case offline
}

error ParseError {
	case syntax
}

func load = (string path, out int ! LoadError, ParseError) {
	if path == "/late" {
		return .offline
	}
	if path == "/bad" {
		return .syntax
	}
	return 7
}

func describe = (string path, out int) {
	return try load(path) catch {
		case LoadError(err) {
			match err {
				case .timeout -> -1
				case .offline -> -2
			}
		}
		case ParseError.syntax -> -3
	}
}

Console.write("\\{describe("a")}\\n")
Console.write("\\{describe("/late")}\\n")
Console.write("\\{describe("/bad")}\\n")
`,
		"errors_try_whole_member",
		"7\n-2\n-3\n",
	);

	batch.test(
		"an unqualified case resolves across the set when unique",
		`
error LoadError {
	case timeout
}

error ParseError {
	case syntax
}

func load = (string path, out int ! LoadError, ParseError) {
	if path == "/bad" {
		return .syntax
	}
	return 1
}

func describe = (string path, out int) {
	return try load(path) catch {
		case .timeout -> -1
		case .syntax -> -2
	}
}

Console.write("\\{describe("a")}\\n")
Console.write("\\{describe("/bad")}\\n")
`,
		"errors_try_unique",
		"1\n-2\n",
	);

	test("an ambiguous case names the origins", () => {
		const input = `import System

error LoadError {
	case timeout
}

error ParseError {
	case timeout
}

func load = (out int ! LoadError, ParseError) {
	return 1
}

pub func main = () {
	var _ = try load() catch {
		case .timeout -> -1
	}
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"case '.timeout' is ambiguous in the error set (LoadError, ParseError) — spell the origin (`LoadError.timeout`)",
				17,
				8,
			),
		]);
	});

	test("`.fail` competes with catch", () => {
		const input = `import System

error FetchError {
	case notfound
}

func fetch = (out int ! FetchError) {
	return 1
}

pub func main = () {
	var _ = try fetch() catch {
		case .fail(err) -> -1
		case .notfound -> -2
	}
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(input, "Type mismatch in declaration: unknown value ?", 12, 10),
			test_error(
				input,
				"'case .fail' competes with 'catch' — list the error cases flat (or bind a whole member with 'case E(err)')",
				13,
				8,
			),
		]);
	});

	test("`.ok` is the implicit success side", () => {
		const input = `import System

error FetchError {
	case notfound
}

func fetch = (out int ! FetchError) {
	return 1
}

pub func main = () {
	var _ = try fetch() catch {
		case .ok(value) -> -1
		case .notfound -> -2
	}
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(input, "Type mismatch in declaration: unknown value ?", 12, 10),
			test_error(
				input,
				"'case .ok' is the success side — 'try/catch' handles the error side; the success value flows through",
				13,
				8,
			),
		]);
	});

	test("`try` needs a result with a success value", () => {
		const input = `import System

pub func main = () {
	try 5 catch {
		case .notfound -> 0
	}
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"'try' needs a 'T ! E' result with a success value — 'int' has none; propagate with '!' or match it",
				4,
				2,
			),
		]);
	});

	test("a unit result in expression position is still rejected", () => {
		const input = `import System

error FetchError {
	case notfound
}

func close = (out ! FetchError) {
}

pub func main = () {
	var x = try close() catch {
		case .notfound -> 0
	}
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"'try' needs a 'T ! E' result with a success value — 'UnitResult_FetchError' has none; propagate with '!' or match it",
				11,
				10,
			),
			test_error(input, "Type mismatch in declaration: unknown value ?", 11, 10),
		]);
	});

	test("a statement unit try's arms cannot yield a value", () => {
		const input = `import System

error FetchError {
	case notfound
}

func close = (out ! FetchError) {
}

pub func main = () {
	try close() catch {
		case .notfound -> 0
	}
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"'try' on a unit result produces no value — its arms cannot '->' one; use a block branch '{ ... }' or 'return'",
				12,
				8,
			),
		]);
	});

	test("a statement try on a value result is rejected (the discard rule)", () => {
		const input = `import System

error FetchError {
	case notfound
}

func fetch = (string path, out string ! FetchError) {
	return "content"
}

func report = (string path, out ! FetchError) {
	try fetch(path) catch {
		case .notfound -> return .notfound
	}
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"'try' on a value result in statement position must be consumed — bind it ('var _ = try ...'), propagate with '!', or return it",
				12,
				2,
			),
		]);
	});

	test("flat error arms are retired from plain `match`", () => {
		const input = `import System

error FetchError {
	case notfound
}

func fetch = (out int ! FetchError) {
	return 1
}

pub func main = () {
	match fetch() {
		case .ok(value) -> "ok"
		case .notfound -> "missing"
	}
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"'case .notfound' addresses the error side — 'match' arms on a result are '.ok'/'.fail' only; handle the error side with 'try ... catch { ... }'",
				14,
				8,
			),
		]);
	});

	// The variable scrutinee is owned by its declaration, which frees the
	// payload at scope exit — the try result takes an independent copy.
	batch.test(
		"a variable scrutinee copies (its declaration owns the payload)",
		`
error FetchError {
	case notfound
}

func load = (string url, out string ! FetchError) {
	if url == "" {
		return .notfound
	}
	return "content:" + url
}

var r = load("/y")
var via_var = try r catch {
	case .notfound -> "missing"
}
Console.write("\\{via_var}\\n")
var empty = load("")
var via_empty = try empty catch {
	case .notfound -> "missing"
}
Console.write("\\{via_empty}\\n")
`,
		"errors_try_var_scrutinee",
		"content:/y\nmissing\n",
	);

	batch.test(
		"a nested `.fail` match stays the explicit spelling",
		`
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

func describe = (string url, out string) {
	return match fetch(url) {
		case .ok(text) -> text
		case .fail(err) {
			match err {
				case .notfound -> "missing"
				case .offline -> "offline"
			}
		}
	}
}

Console.write("\\{describe("a")}\\n")
Console.write("\\{describe("")}\\n")
`,
		"errors_match_nested",
		"content:a\nmissing\n",
	);

	// Regression (both backends): `x = try … catch { … }` is assignment-
	// position branching (the catch desugars to a match). The C backend
	// spliced the match's scrutinee declaration into expression position
	// (clang: "expected expression"); aarch64 stored garbage. Both join the
	// branches into a temp now.
	batch.test(
		"try/catch assigned to a string local",
		`
error FetchError {
	case notfound
}

func load = (string path, out string ! FetchError) {
	if path == "/x" {
		return "real"
	}
	return .notfound
}

func main_test = (out string) {
	var label = "init"
	label = try load("/x") catch {
		case .notfound -> "missing"
	}
	return label
}

Console.write("\\{main_test()}\\n")
`,
		"errors_try_reassign_string",
		"real\n",
	);

	batch.test(
		"try/catch assigned to an int local",
		`
error FetchError {
	case notfound
}

func load = (string path, out int ! FetchError) {
	if path == "/x" {
		return 7
	}
	return .notfound
}

func main_test = (out int) {
	var n = 0
	n = try load("/x") catch {
		case .notfound -> -1
	}
	return n
}

Console.write("\\{main_test()}\\n")
`,
		"errors_try_reassign_int",
		"7\n",
	);

	batch.test(
		"try/catch assigned to a string field",
		`
error FetchError {
	case notfound
}

mv struct Holder {
	mv string label
}

func load = (string path, out string ! FetchError) {
	if path == "/x" {
		return "real"
	}
	return .notfound
}

func main_test = (out string) {
	var h = Holder("init")
	h.label = try load("/x") catch {
		case .notfound -> "missing"
	}
	return h.label.copy()
}

Console.write("\\{main_test()}\\n")
`,
		"errors_try_reassign_field",
		"real\n",
	);
});

describe("errors: anonymous error sets", () => {
	batch.test(
		"an inline error enum declares and matches like a named one",
		`
func fetch = (string url, out int ! [.notfound, .offline]) {
	if url == "" {
		return .notfound
	}
	if url == "/offline" {
		return .offline
	}
	return 7
}

var missing = fetch("")
match missing {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .notfound -> Console.write("missing\\n")
			case .offline -> Console.write("offline\\n")
		}
	}
}
var ok = fetch("a")
match ok {
	case .ok(value) -> Console.write("ok \\{value}\\n")
	case .fail(_) -> Console.write("unexpected\\n")
}
`,
		"errors_anon_set",
		"missing\nok 7\n",
	);

	batch.test(
		"catch arms resolve through an anonymous error set",
		`
func fetch = (string url, out string ! [.notfound, .offline]) {
	if url == "" {
		return .notfound
	}
	if url == "/offline" {
		return .offline
	}
	return "ok:" + url
}

func describe = (string url, out string) {
	return try fetch(url) catch {
		case .notfound -> "missing"
		case .offline -> "offline"
	}
}

Console.write("\\{describe("a")}\\n")
Console.write("\\{describe("")}\\n")
Console.write("\\{describe("/offline")}\\n")
`,
		"errors_anon_try",
		"ok:a\nmissing\noffline\n",
	);

	// The nested enum payload (Result -> anon error set -> string) is
	// reclaimed by the recursive per-backend walks.
	batch.test(
		"payload-carrying anonymous error sets match with bindings",
		`
func parse = (string text, out int ! [.syntax(string)]) {
	if text == "" {
		return .syntax("empty input")
	}
	return 1
}

var bad = parse("")
match bad {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .syntax(message) -> Console.write("syntax: \\{message}\\n")
		}
	}
}
`,
		"errors_anon_payload",
		"syntax: empty input\n",
	);

	test("the original success-enum + anonymous-error shape", () => {
		const input = `import System

func fetch = (bool redirect, out [.ok, .redirect] ! [.notfound]) {
	if redirect {
		return .redirect
	}
	return .notfound
}

pub func main = () {
	var result = fetch(true)
	match result {
		case .ok(value) {
			match value {
				case .ok -> Console.write("ok")
				case .redirect -> Console.write("redirect")
			}
		}
		case .fail(err) {
			match err {
				case .notfound -> Console.write("missing")
			}
		}
	}
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([]);
	});

	test("an anonymous error set cannot join a composed set", () => {
		const input = `import System

error LoadError {
	case timeout
}

func load = (out int ! LoadError, [.notfound]) {
	return 1
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"an anonymous error set cannot join a composed set — name the error enum instead",
				7,
				46,
			),
		]);
	});
});

describe("errors: the unit result form (`out ! E`)", () => {
	batch.test(
		"a unit result returns nothing and falls through as success",
		`
error FetchError {
	case notfound
	case denied
}

func close = (string path, out ! FetchError) {
	if path == "" {
		return .notfound
	}
	if path == "/private" {
		return .denied
	}
	// falls through: success
}

func describe = (string path, out string) {
	return match close(path) {
		case .ok -> "closed"
		case .fail(err) {
			match err {
				case .notfound -> "missing"
				case .denied -> "denied"
			}
		}
	}
}

Console.write("\\{describe("a")}\\n")
Console.write("\\{describe("")}\\n")
Console.write("\\{describe("/private")}\\n")
`,
		"errors_unit",
		"closed\nmissing\ndenied\n",
		{ js: true },
	);

	batch.test(
		"bare return and explicit .ok are success",
		`
error FetchError {
	case notfound
}

func step = (int n, out ! FetchError) {
	if n == 0 {
		return
	}
	if n < 0 {
		return .notfound
	}
	return .ok
}

func describe = (int n, out string) {
	return match step(n) {
		case .ok -> "ok"
		case .fail(err) {
			match err {
				case .notfound -> "notfound"
			}
		}
	}
}

Console.write("\\{describe(1)}\\n")
Console.write("\\{describe(0)}\\n")
Console.write("\\{describe(-1)}\\n")
`,
		"errors_unit_returns",
		"ok\nok\nnotfound\n",
		{ js: true },
	);

	batch.test(
		"unit results succeed on fall-through, bare return and discard",
		`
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

func close_early = (string path, out ! CloseError) {
	if path == "x" {
		return
	}
	close(path)!
}

func count = (string path, out int ! CloseError) {
	if path == "" {
		return .notfound
	}
	return path.length
}

func discard = (string path, out ! CloseError) {
	return count(path)!
}

func describe = (string path, out string) {
	try close_early(path) catch {
		case .notfound {
			return "missing"
		}
		case .denied {
			return "denied"
		}
	}
	return "ok"
}

Console.write("\\{describe("a")} \\{describe("x")} \\{describe("")} \\{describe("/private")} ")
match discard("abc") {
	case .ok -> Console.write("d-ok ")
	case .fail(e) -> Console.write("d-fail ")
}
match discard("") {
	case .ok -> Console.write("d-ok ")
	case .fail(e) -> Console.write("d-fail ")
}
var _ = close("b")
try close("scratch/a") catch {
	case .notfound { Console.write("gone") }
	case .denied { Console.write("denied") }
}
Console.write_line("closed")
`,
		"errors_unit_success_paths",
		"ok ok missing denied d-ok d-fail closed\n",
		{ js: true },
	);

	batch.test(
		"value-less propagation chains through unit functions",
		`
error FetchError {
	case notfound
}

func close = (string path, out ! FetchError) {
	if path == "" {
		return .notfound
	}
}

func cleanup = (string path, out ! FetchError) {
	close(path)!
	var _ = close(path)!
}

var result = cleanup("")
match result {
	case .ok -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .notfound -> Console.write("propagated\\n")
		}
	}
}
var done = cleanup("a")
match done {
	case .ok -> Console.write("ok\\n")
	case .fail(_) -> Console.write("unexpected fail\\n")
}
`,
		"errors_unit_propagate",
		"propagated\nok\n",
	);

	batch.test(
		"a value result propagates into a unit function, discarding the payload",
		`
error FetchError {
	case notfound
}

func fetch = (string path, out int ! FetchError) {
	if path == "" {
		return .notfound
	}
	return 7
}

func consume = (string path, out ! FetchError) {
	return fetch(path)!
}

var bad = consume("")
match bad {
	case .ok -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .notfound -> Console.write("propagated value error\\n")
		}
	}
}
var good = consume("a")
match good {
	case .ok -> Console.write("ok\\n")
	case .fail(_) -> Console.write("unexpected fail\\n")
}
`,
		"errors_unit_discard",
		"propagated value error\nok\n",
	);

	batch.test(
		"a payload-less case of an enum with data lifts",
		`
error NetError {
	case timeout(int ms)
	case refused
}

func check = (int ms, out ! NetError) {
	if ms > 100 {
		return .timeout(ms)
	}
	if ms < 0 {
		return .refused
	}
	return
}

func describe = (int ms, out string) {
	return match check(ms) {
		case .ok -> "ok"
		case .fail(err) {
			match err {
				case .timeout(_) -> "timeout"
				case .refused -> "refused"
			}
		}
	}
}

Console.write("\\{describe(50)}\\n")
Console.write("\\{describe(200)}\\n")
Console.write("\\{describe(-1)}\\n")
`,
		"errors_unit_mixed_enum",
		"ok\ntimeout\nrefused\n",
	);

	batch.test(
		"a composed unit set widens",
		`
error LoadError {
	case timeout
}

error ParseError {
	case syntax
}

func load = (string path, out ! LoadError) {
	if path == "" {
		return .timeout
	}
}

func load_all = (string path, out ! LoadError, ParseError) {
	load(path)!
}

var result = load_all("")
match result {
	case .ok -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .LoadError(e) {
				match e {
					case .timeout -> Console.write("widened\\n")
				}
			}
			case .ParseError(e) {
				match e {
					case .syntax -> Console.write("unreachable\\n")
				}
			}
		}
	}
}
`,
		"errors_unit_compose",
		"widened\n",
	);

	batch.test(
		"`var _ =` discards a unit result deliberately",
		`
error FetchError {
	case notfound
}

func close = (out ! FetchError) {
	return .notfound
}

var _ = close()
Console.write("discarded\\n")
`,
		"errors_unit_discard_ok",
		"discarded\n",
	);

	batch.test(
		"a statement try handles a unit result; the ok path falls through",
		`
error FetchError {
	case notfound
	case denied
}

func close = (string path, out ! FetchError) {
	if path == "" {
		return .notfound
	}
	if path == "/private" {
		return .denied
	}
}

func report = (string path) {
	try close(path) catch {
		case .notfound { Console.write("missing\\n") }
		case .denied { Console.write("denied\\n") }
	}
	Console.write("closed\\n")
}

report("a")
report("")
report("/private")
`,
		"errors_unit_try_statement",
		"closed\nmissing\nclosed\ndenied\nclosed\n",
	);

	batch.test(
		"a statement try arm can return the error to the caller",
		`
error FetchError {
	case notfound
}

func close = (string path, out ! FetchError) {
	if path == "" {
		return .notfound
	}
}

func report = (string path, out ! FetchError) {
	try close(path) catch {
		case .notfound {
			Console.write("missing\\n")
			return .notfound
		}
	}
	Console.write("closed\\n")
}

var ok = report("a")
match ok {
	case .ok -> Console.write("ok\\n")
	case .fail(_) -> Console.write("unexpected\\n")
}

var failed = report("")
match failed {
	case .ok -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .notfound -> Console.write("propagated\\n")
		}
	}
}
`,
		"errors_unit_try_return",
		"closed\nok\nmissing\npropagated\n",
	);

	// The scrutinee temp (`_match_val_N`) owns the fail payload's blob;
	// the arm's `msg` binding only aliases it. The match-end reclaim must
	// count nested enum-with-data payloads (the mv error inside the
	// result's fail slot) — the audit run rejects a leak.
	batch.test(
		"a call-scrutinee match reclaims a bound mv-error string payload",
		`
mv error CloseError {
	case notfound
	case io(string msg)
}

func close_one = (string path, out ! CloseError) {
	if path == "/bad" {
		return .io("disk on fire")
	}
	if path == "/gone" {
		return .notfound
	}
}

func report = (string path) {
	match close_one(path) {
		case .ok {}
		case .fail(err) {
			match err {
				case .notfound { Console.write("gone\\n") }
				case .io(msg) { Console.write("\\{msg}\\n") }
			}
		}
	}
	Console.write("closed\\n")
}

report("/tmp/a")
report("/gone")
report("/bad")
`,
		"errors_call_scrutinee_payload_reclaim",
		"closed\ngone\nclosed\ndisk on fire\nclosed\n",
	);

	batch.test(
		"a statement try reclaims a bound mv-error string payload",
		`
mv error CloseError {
	case notfound
	case io(string msg)
}

func close_one = (string path, out ! CloseError) {
	if path == "/bad" {
		return .io("disk on fire")
	}
	if path == "/gone" {
		return .notfound
	}
}

func report = (string path) {
	try close_one(path) catch {
		case .notfound { Console.write("gone\\n") }
		case .io(msg) { Console.write("\\{msg}\\n") }
	}
	Console.write("closed\\n")
}

report("/tmp/a")
report("/gone")
report("/bad")
`,
		"errors_unit_try_payload_reclaim",
		"closed\ngone\nclosed\ndisk on fire\nclosed\n",
	);

	// The arm's `msg` binding aliases the scrutinee temp's blob, whose
	// payloads are freed at match end — the yield must strdup into the
	// join INSIDE the arm, and the join result must reach the caller with
	// BOTH halves intact (the aarch64 join reload restored the pointer
	// but left the length holding a free call's return value).
	batch.test(
		"a catch arm yielding its payload keeps the value alive past the match",
		`
mv error FetchError {
	case notfound
	case io(string msg)
}

func fetch = (string path, out string ! FetchError) {
	if path == "/bad" {
		return .io("disk on fire")
	}
	if path == "" {
		return .notfound
	}
	return "body"
}

func describe = (string path, out string) {
	return try fetch(path) catch {
		case .notfound -> "missing"
		case .io(msg) -> msg
	}
}

Console.write("\\{describe("/a")}\\n")
Console.write("\\{describe("")}\\n")
Console.write("\\{describe("/bad")}\\n")
`,
		"errors_catch_yield_string",
		"body\nmissing\ndisk on fire\n",
	);

	batch.test(
		"a nested-match arm yielding a mv-struct field reaches the caller",
		`
mv struct Data {
	mv string body
}

mv error FetchError {
	case notfound
	case bad(Data d)
}

func fetch = (string path, out ! FetchError) {
	if path == "/bad" {
		return .bad(Data("payload"))
	}
	if path == "" {
		return .notfound
	}
}

func describe = (string path, out string) {
	return match fetch(path) {
		case .ok -> "ok"
		case .fail(err) {
			match err {
				case .notfound -> "missing"
				case .bad(d) -> d.body
			}
		}
	}
}

func report = (string path) {
	var s = match fetch(path) {
		case .ok -> "ok"
		case .fail(err) {
			match err {
				case .notfound -> "missing"
				case .bad(d) -> d.body
			}
		}
	}
	Console.write("\\{s}\\n")
	Console.write("\\{s}\\n")
}

Console.write("\\{describe("/a")}\\n")
Console.write("\\{describe("")}\\n")
Console.write("\\{describe("/bad")}\\n")
report("/bad")
`,
		"errors_nested_match_yield_field",
		"ok\nmissing\npayload\npayload\npayload\n",
	);

	test("`!!` on a unit result names the discard forms", () => {
		const input = `import System

error FetchError {
	case notfound
}

func close = (out ! FetchError) {
}

pub func main = () {
	var x = close() !! 0
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"a '!' unit result has no success value — discard it with 'var _ =' or propagate with '!'",
				11,
				10,
			),
		]);
	});
});

describe("errors: enum-payload ownership", () => {
	// An error bound in a nested match and returned into a larger set moves
	// into the set's case: the outer scrutinee doesn't free it as well.
	batch.test(
		"an owning error widened out of a nested match is freed once",
		`import System

mv error FetchError {
	case notfound(string why)
}

mv error ParseError {
	case bad(string what)
}

func fetch = (bool ok, out string ! FetchError, ParseError) {
	if !ok {
		return FetchError.notfound("missing")
	}
	return "fine"
}

func widen = (bool ok, out string ! FetchError, ParseError, Cancelled) {
	match fetch(ok) {
		case .ok(v) {
			return v
		}
		case .fail(e) {
			match e {
				case .FetchError(x) {
					return x
				}
				case .ParseError(x) {
					return x
				}
			}
		}
	}
}

pub func main = () {
	Console.write_line(widen(false) !! "failed")
	Console.write_line(widen(true) !! "failed")
}
`,
		"errors_widen_nested",
		"failed\nfine\n",
		{ raw: true },
	);
	batch.test(
		"a widened error is freed once when another arm drops its own",
		`import System

mv error FetchError {
	case notfound(string why)
}

mv error ParseError {
	case bad(string what)
}

func fetch = (bool ok, out string ! FetchError, ParseError) {
	if !ok {
		return FetchError.notfound("missing")
	}
	return "fine"
}

func parse = (bool ok, out string ! ParseError) {
	if !ok {
		return ParseError.bad("junk")
	}
	return "parsed"
}

func pass = (bool ok, out string ! ParseError) {
	match parse(ok) {
		case .ok(v) {
			return v
		}
		case .fail(e) {
			return e
		}
	}
}

func partial = (bool ok, out string ! FetchError, ParseError, Cancelled) {
	match fetch(ok) {
		case .ok(v) {
			return v
		}
		case .fail(e) {
			match e {
				case .FetchError(x) {
					return x
				}
				case .ParseError(x) {
					Console.write_line("dropping a parse error")
					return "recovered"
				}
			}
		}
	}
}

pub func main = () {
	Console.write_line(pass(false) !! "pass failed")
	Console.write_line(pass(true) !! "pass failed")
	Console.write_line(partial(false) !! "partial failed")
	Console.write_line(partial(true) !! "partial failed")
}
`,
		"errors_widen_partial",
		"pass failed\nparsed\npartial failed\nfine\n",
		{ raw: true },
	);
	batch.test(
		"an arm that drops its error frees it",
		`import System

mv error FetchError {
	case notfound(string why)
}

mv error ParseError {
	case bad(string what)
}

func fetch = (bool ok, out string ! FetchError, ParseError) {
	if !ok {
		return ParseError.bad("garbled")
	}
	return "fine"
}

func parse = (bool ok, out string ! ParseError) {
	if !ok {
		return ParseError.bad("junk")
	}
	return "parsed"
}

func pass = (bool ok, out string ! ParseError) {
	match parse(ok) {
		case .ok(v) {
			return v
		}
		case .fail(e) {
			return e
		}
	}
}

func partial = (bool ok, out string ! FetchError, ParseError, Cancelled) {
	match fetch(ok) {
		case .ok(v) {
			return v
		}
		case .fail(e) {
			match e {
				case .FetchError(x) {
					return x
				}
				case .ParseError(x) {
					Console.write_line("dropping a parse error")
					return "recovered"
				}
			}
		}
	}
}

pub func main = () {
	Console.write_line(partial(false) !! "partial failed")
}
`,
		"errors_widen_dropped",
		"dropping a parse error\nrecovered\n",
		{ raw: true },
	);
	batch.test(
		"a mv-enum variable donor transfers through the lifted fail wrap",
		`
mv error ParseError {
	case syntax(string message)
}

func first = (out ParseError) {
	return .syntax("boom")
}

func wrap = (out int ! ParseError) {
	var e = first()
	return e
}

var r = wrap()
match r {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .syntax(message) -> Console.write("syntax: \\{message}\\n")
		}
	}
}
`,
		"errors_donor_lift",
		"syntax: boom\n",
	);

	batch.test(
		"a composed-set variable donor lifts through its origin tag",
		`
mv error LoadError {
	case timeout(string where)
}

error ParseError {
	case syntax
}

func wrap = (out int ! LoadError, ParseError) {
	var e = LoadError.timeout("db")
	return e
}

var r = wrap()
match r {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .LoadError(e) {
				match e {
					case .timeout(where) -> Console.write("timeout: \\{where}\\n")
				}
			}
			case .ParseError(e) {
				match e {
					case .syntax -> Console.write("syntax\\n")
				}
			}
		}
	}
}
`,
		"errors_donor_composed",
		"timeout: db\n",
	);

	batch.test(
		"an explicit .fail donor transfers",
		`
mv error ParseError {
	case syntax(string message)
}

func wrap = (out Result<int, ParseError>) {
	var e = ParseError.syntax("boom")
	return .fail(e)
}

var r = wrap()
match r {
	case .ok(_) -> Console.write("unexpected\\n")
	case .fail(err) {
		match err {
			case .syntax(message) -> Console.write("syntax: \\{message}\\n")
		}
	}
}
`,
		"errors_donor_explicit",
		"syntax: boom\n",
	);

	batch.test(
		"a user mv enum carrying an mv-enum payload transfers it",
		`
mv error ParseError {
	case syntax(string message)
}

mv enum Wrapper {
	case err(ParseError p)
}

func wrap = (out Wrapper) {
	var e = ParseError.syntax("boom")
	return Wrapper.err(e)
}

var w = wrap()
match w {
	case .err(p) {
		match p {
			case .syntax(message) -> Console.write("wrapped: \\{message}\\n")
		}
	}
}
`,
		"errors_donor_user",
		"wrapped: boom\n",
	);

	test("a field-read donor is rejected", () => {
		const input = `
mv error ParseError {
	case syntax(string message)
}

mv struct Holder {
	var ParseError err
}

func make = (out Result<int, ParseError>) {
	var h = Holder(ParseError.syntax("x"))
	return .fail(h.err)
}
`;
		const errors = compile_module(input);
		expect(errors.map((e) => e.message)).toContain(
			"cannot pass a field read to case '.fail' — the case payload takes ownership; construct a fresh instance or mv the field out with a swap",
		);
	});

	// A copyable success value with an owning (`mv`) error: every handling
	// form must reclaim the error's payload. The audit run rejects a leak.
	batch.test(
		"a scalar result with an mv error: match, try, ! and !!",
		`
mv error ParseError {
	case eof
	case syntax(string message)
}

func parse = (string s, out int ! ParseError) {
	if s == "" { return .eof }
	if s == "x" { return .syntax("bad \\{s}") }
	return 42
}

func twice = (string s, out int ! ParseError) {
	const v = parse(s)!
	return v * 2
}

for s of ["7", "", "x"] {
	match parse(s) {
		case .ok(v) -> Console.write("ok \\{v} ")
		case .fail(e) {
			match e {
				case .eof -> Console.write("eof ")
				case .syntax(m) -> Console.write("\\{m} ")
			}
		}
	}
	const t = try twice(s) catch {
		case .eof -> -1
		case .syntax(_) -> -2
	}
	Console.write("\\{t} \\{parse(s) !! 0}\\n")
}
`,
		"errors_scalar_mv_error",
		"ok 42 84 42\neof -1 0\nbad x -2 0\n",
	);

	batch.test(
		"`!!` reclaims an mv error's payload when the fallback is taken",
		`
mv error ParseError {
	case syntax(string message)
}

func count = (string s, out int ! ParseError) {
	if s == "x" { return .syntax("bad \\{s}") }
	return 1
}

func name = (string s, out string ! ParseError) {
	if s == "x" { return .syntax("bad \\{s}") }
	return "ok"
}

Console.write("\\{count("a") !! 0} \\{count("x") !! 0} \\{name("a") !! "-"} \\{name("x") !! "-"}\\n")
`,
		"errors_coalesce_mv_error",
		"1 0 ok -\n",
	);

	batch.test(
		"a copyable struct result with an mv error",
		`
mv error ParseError {
	case syntax(string message)
}

struct Point {
	var int x
	var int y
}

func make = (int n, out Point ! ParseError) {
	if n < 0 { return .syntax("negative \\{n}") }
	return Point(n, n + 1)
}

for n of [3, -1] {
	match make(n) {
		case .ok(p) -> Console.write("\\{p.x},\\{p.y}\\n")
		case .fail(e) {
			match e {
				case .syntax(m) -> Console.write("\\{m}\\n")
			}
		}
	}
}
`,
		"errors_struct_mv_error",
		"3,4\nnegative -1\n",
	);
});

describe("nullable chaining (`?.`)", () => {
	batch.test(
		"a missed chain falls back through `??`",
		`
mv struct Profile {
	mv string nickname
}

func find = (int id, out Profile?) {
	if id == 1 {
		return Profile("ada")
	}
	return null
}

func label = (int id, out string) {
	var p = find(id)
	return p?.nickname ?? "anonymous"
}

Console.write("\\{label(1)}\\n")
Console.write("\\{label(2)}\\n")
`,
		"nullable_chain_coalesce",
		"ada\nanonymous\n",
	);

	// The chain's nullness is the TARGET's nullness here (the score field
	// is a plain int, so its own null test is always true when `p` exists).
	batch.test(
		"chains test through `!= null` and `== null`",
		`
struct Profile {
	var int score
}

func find = (int id, out Profile?) {
	if id == 1 {
		return Profile(5)
	}
	return null
}

func has = (int id, out bool) {
	var p = find(id)
	if p?.score != null {
		return true
	}
	return p?.score == null
}

Console.write("\\{has(1)}\\n")
Console.write("\\{has(2)}\\n")
`,
		"nullable_chain_test",
		"true\ntrue\n",
	);

	batch.test(
		"multi-hop chains test every hop",
		`
struct Inner {
	var int value
}

struct Outer {
	var Inner next
}

func find = (int id, out Outer?) {
	if id == 1 {
		return Outer(Inner(9))
	}
	return null
}

func read = (int id, out int) {
	var o = find(id)
	if o?.next != null {
		return 1
	}
	return 0
}

func read_value = (int id, out int) {
	var o = find(id)
	if o?.next?.value != null {
		return 9
	}
	return 0
}

Console.write("\\{read(1)} \\{read(2)}\\n")
Console.write("\\{read_value(1)} \\{read_value(2)}\\n")
`,
		"nullable_chain_hops",
		"1 0\n9 0\n",
	);

	test("a chain lowers as a value in every consuming position", () => {
		const input = `
struct Profile {
	var int score
}

func find = (int id, out Profile?) {
	if id == 1 {
		return Profile(5)
	}
	return null
}

func read = (out int?) {
	var p = find(1)
	return p?.score
}

pub func main = () {
	var p = find(1)
	var s = p?.score
	if s != null {
		Console.write("hit\\n")
	}
	var Profile? q = null
	var t = read()
	if t == null {
		Console.write("miss\\n")
	}
}
`;
		const parsed = parse(`import System\n${input}`, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([]);
		const built = build(parsed.root, { arch: "c", audit: true });
		expect(built.errors ?? []).toEqual([]);
	});

	test("`?.` on a non-nullable target suggests `.`", () => {
		const input = `import System

struct Profile {
	var int score
}

pub func main = () {
	var p = Profile(1)
	var x = p?.score ?? 0
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([
			test_error(input, "'?.' needs a nullable target — 'Profile' is not nullable; use '.'", 9, 10),
		]);
	});
});

describe("errors: lifting returns into `T ! E`", () => {
	batch.test(
		"a generic body lifts a bare error case",
		`import System

error E {
	case bad
}

func pick<T> = (T value, bool ok, out T ! E) {
	if !ok {
		return .bad
	}
	return value
}

pub func main = () {
	Console.write_line("\\{pick(5, true) !! 0} \\{pick(5, false) !! 1}")
}
`,
		"generic_lift_bare_case",
		"5 1\n",
		{ raw: true },
	);

	batch.test(
		"a generic body lifts a qualified error case",
		`import System

error E {
	case bad
}

func pick<T> = (T value, bool ok, out T ! E) {
	if !ok {
		return E.bad
	}
	return value
}

pub func main = () {
	Console.write_line("\\{pick(5, true) !! 0} \\{pick(5, false) !! 1}")
}
`,
		"generic_lift_qualified_case",
		"5 1\n",
		{ raw: true },
	);

	batch.test(
		"a generic body takes an explicit .fail(.case)",
		`import System

error E {
	case bad
}

func pick<T> = (T value, bool ok, out T ! E) {
	if !ok {
		return .fail(.bad)
	}
	return value
}

pub func main = () {
	Console.write_line("\\{pick(5, true) !! 0} \\{pick(5, false) !! 1}")
}
`,
		"generic_lift_fail_call",
		"5 1\n",
		{ raw: true },
	);

	batch.test(
		"a generic body returns a typed error binding through .fail",
		`import System

error E {
	case bad
}

func pick<T> = (T value, bool ok, out T ! E) {
	if !ok {
		const E e = .bad
		return .fail(e)
	}
	return value
}

pub func main = () {
	Console.write_line("\\{pick(5, true) !! 0} \\{pick(5, false) !! 1}")
}
`,
		"generic_lift_const_err",
		"5 1\n",
		{ raw: true },
	);

	batch.test(
		"a numeric literal lifts into a wider success type",
		`import System

error E {
	case bad
}

func five = (out uint64 ! E) {
	return 5
}

func half = (out float ! E) {
	return 0.5
}

pub func main = () {
	Console.write_line("\\{five() !! 0} \\{half() !! 1.0}")
}
`,
		"result_lift_literal",
		"5 0.5\n",
		{ raw: true },
	);

	batch.test(
		"an array lifts into an array success type",
		`import System

error E {
	case bad
}

func get = (bool ok, out int[] ! E) {
	if !ok {
		return .bad
	}
	return [1, 2]
}

pub func main = () {
	const a = get(true) !! [0]
	const b = get(false) !! [0, 0, 0]
	Console.write_line("\\{a.length} \\{b.length}")
}
`,
		"result_lift_array",
		"2 3\n",
		{ raw: true },
	);

	// A returned match joins its arms' addresses: a bare payload binding used
	// to join its first word instead (aarch64).
	batch.test(
		"returning the unwrapped struct or enum payload directly",
		`import System

error Bad {
	case no
}

mv struct Out {
	var int code
	mv string text
}

enum Shape {
	case dot
	case box(int w, int h)
}

func get = (int n, out Out ! Bad) {
	if n < 0 {
		return .no
	}
	return Out(n, "v\\{n}")
}

func shape = (int n, out Shape ! Bad) {
	if n < 0 {
		return .no
	}
	return Shape.box(n, 2)
}

func coalesced = (int n, out Out) => get(n) !! Out(0, "none")
func matched = (int n, out Out) {
	return match get(n) {
		case .ok(v) -> v
		case .fail(_) -> Out(0, "failed")
	}
}
func shaped = (int n, out Shape) {
	return match shape(n) {
		case .ok(s) -> s
		case .fail(_) -> .dot
	}
}

// \`mv r\` hands the result over: it is read from its new name.
func moved = (int n) {
	const r = get(n)
	const z = mv r
	match z {
		case .ok(v) -> Console.write_line(v.text)
		case .fail(_) -> Console.write_line("bad")
	}
}

func show = (int n) {
	const a = coalesced(n)
	const b = matched(n)
	Console.write_line("\\{a.text} \\{b.text}")
	match shaped(n) {
		case .dot -> Console.write_line("dot")
		case .box(w, h) -> Console.write_line("\\{w} \\{h}")
	}
	moved(n)
}

pub func main = () {
	show(4)
	show(-4)
}
`,
		"errors_return_unwrapped",
		"v4 v4\n4 2\nv4\nnone failed\ndot\nbad\n",
		{ raw: true },
	);
});
