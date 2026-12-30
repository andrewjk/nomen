import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports.ts";

const batch = output_batch("error_sets");

const decls = `
error Small {
	case tiny
	case none
}

mv error Text {
	case blank
	case bad(string line, int at)
}

error Sized {
	case long(int a, int b, int c)
}

error Extra {
	case more
}
`;

describe("error sets", () => {
	batch.test(
		"! passes a set on into a larger one",
		`
import System
${decls}
func inner = (int n, out string ! Text, Small, Sized) {
	if n == 1 { return .none }
	if n == 2 { return .bad("line " + "two", 2) }
	if n == 3 { return .blank }
	if n == 4 { return .long(7, 8, 9) }
	return "ok" + " value"
}

func outer = (int n, out int ! Extra, Sized, Small, Text) {
	const held = "held" + " text"
	if n == 5 { return .more }
	const got = inner(n)!
	const again = inner(n)
	const more = (mv again)!
	return got.length + more.length + held.length
}

func unit = (int n, out ! Text, Extra, Small, Sized) {
	inner(n)!
}

func show = (int n) {
	match outer(n) {
		case .ok(v) { Console.write_line("ok \\{v}") }
		case .fail(err) {
			match err {
				case .Small(e) { Console.write_line("small \\{e == .none}") }
				case .Text(e) {
					match e {
						case .blank { Console.write_line("blank") }
						case .bad(line, at) { Console.write_line("\\{line} at \\{at}") }
					}
				}
				case .Sized(e) {
					match e {
						case .long(a, b, c) { Console.write_line("\\{a} \\{b} \\{c}") }
					}
				}
				case .Extra(e) { Console.write_line("extra") }
			}
		}
	}
}

pub func main = () {
	for n of 0..6 { show(n) }
	match unit(2) {
		case .ok { Console.write_line("no") }
		case .fail(e) { Console.write_line("unit failed") }
	}
}
`,
		"error_sets_widen",
		"ok 25\nsmall true\nline two at 2\nblank\n7 8 9\nextra\nunit failed\n",
		{ raw: true },
	);

	batch.test(
		"a case named by its enum is returned into an owning set",
		`
import System
${decls}
func one = (int n, out ! Text) {
	if n == 1 { return Text.blank }
	if n == 2 { return Text.bad("a" + "b", 3) }
}

func two = (int n, out ! Text, Small) {
	if n == 1 { return Text.blank }
	if n == 2 { return Small.tiny }
}

pub func main = () {
	for n of 0..3 {
		match two(n) {
			case .ok { Console.write_line("ok") }
			case .fail(err) {
				match err {
					case .Text(e) { Console.write_line("text \\{e == .blank}") }
					case .Small(e) { Console.write_line("small") }
				}
			}
		}
		match one(n) {
			case .ok { Console.write_line("ok") }
			case .fail(e) { Console.write_line("blank \\{e == .blank}") }
		}
	}
}
`,
		"error_sets_named_case",
		"ok\nok\ntext true\nblank true\nsmall\nblank false\n",
		{ raw: true },
	);

	batch.test(
		"a task that fails with a set gives that set and Cancelled",
		`
import System
${decls}
func work = (int n, out int ! Text, Small) {
	if n == 1 { return Text.blank }
	if n == 2 { return .bad("from " + "task", 4) }
	return n
}

func run = (int n, out int ! Text, Small, Cancelled) {
	async {
		var t = Coroutine(work(n)).start()
		return t.result()!
	}
}

pub func main = () {
	for n of 0..3 {
		match run(n) {
			case .ok(v) { Console.write_line("ok \\{v}") }
			case .fail(err) {
				match err {
					case .Text(e) {
						match e {
							case .blank { Console.write_line("blank") }
							case .bad(line, at) { Console.write_line("\\{line} \\{at}") }
						}
					}
					case .Small(e) { Console.write_line("small") }
					case .Cancelled(e) { Console.write_line("cancelled") }
				}
			}
		}
	}
}
`,
		"error_sets_task",
		"ok 0\nblank\nfrom task 4\n",
		{ raw: true },
	);

	test("! still needs every error of the set in the larger one", () => {
		const parsed = parse_with_imports(`
${decls}
func inner = (out ! Text, Small) {
	return .tiny
}

func outer = (out ! Text, Extra) {
	inner()!
}
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"'!' propagates 'Small, Text' but the enclosing function expects one of the set's error enums (Text, Extra)",
		]);
	});

	test("a field of an owning error still can't be shared", () => {
		const parsed = parse_with_imports(`
${decls}
mv struct Holder {
	pub var Text e
}

func take = (Holder h, out ! Text, Small) {
	return h.e
}
`);
		expect(parsed.errors.map((e) => e.message)).toContain(
			"cannot pass a field read to case '.Text' — the case payload takes ownership; construct a fresh instance or mv the field out with a swap",
		);
	});
});
