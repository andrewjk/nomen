import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("nonliteral_field_defaults");

// Non-literal struct field DEFAULTS (`var string a = "de" + "fault"`,
// `var int n = answer()`) are evaluated fresh by the constructor on both
// backends. The aarch64 backend used to skip them entirely (the field kept
// stack garbage — SEGFAULT on first read); the ctor now evaluates the
// expression into the field slot. A heap-mv default (a string op, a
// heap-returning call) is recorded at the ctor-binding site so scope exit
// frees it and displaced stores (overrides, reassignments) reclaim it; a
// literal-returning call leaves rodata in the field and is never recorded
// (never freed).

describe("non-literal struct field defaults", () => {
	batch.test(
		"auto-ctor evaluates the default; reassignment re-evaluates and reclaims",
		`
import System

mv struct Pair {
	mv string a = "de" + "fault"
	mv string b
}

pub func main = (Init init) {
	var Pair p = Pair("x")
	Console.write("a=\\{p.a}\\n")
	Console.write("b=\\{p.b}\\n")
	p = Pair("y")
	Console.write("a=\\{p.a}\\n")
	Console.write("b=\\{p.b}\\n")
}
`,
		"nonliteral_default_hold",
		"a=default\nb=x\na=default\nb=y\n",
		{ raw: true },
	);

	batch.test(
		"custom #init ctor evaluates the default before the body runs",
		`
import System

mv struct Pair {
	mv string a = "de" + "fault"
	mv string b

	func #init = (ref self, string s) {
		self.b = s.copy()
	}
}

pub func main = (Init init) {
	var Pair p = Pair("x")
	Console.write("a=\\{p.a}\\n")
	Console.write("b=\\{p.b}\\n")
}
`,
		"nonliteral_default_custom_init",
		"a=default\nb=x\n",
		{ raw: true },
	);

	batch.test(
		"override displacing the evaluated default reclaims it (return + decl)",
		`
import System

mv struct Pair {
	mv string a = "de" + "fault"
	mv string b
}

func make = (out Pair) {
	return [ .. Pair("x"), a = "override" ]
}

pub func main = (Init init) {
	var Pair p = make()
	var Pair q = [ .. Pair("x"), a = "o2" ]
	Console.write("p=\\{p.a}\\{p.b}\\n")
	Console.write("q=\\{q.a}\\{q.b}\\n")
}
`,
		"nonliteral_default_override",
		"p=overridex\nq=o2x\n",
		{ raw: true },
	);

	batch.test(
		"override displacing the evaluated default reclaims it (reassignment)",
		`
import System

mv struct Pair {
	mv string a = "de" + "fault"
	mv string b
}

pub func main = (Init init) {
	var Pair p = Pair("x")
	p = [ .. Pair("y"), a = "after" ]
	Console.write("a=\\{p.a}\\n")
	Console.write("b=\\{p.b}\\n")
}
`,
		"nonliteral_default_override_reassign",
		"a=after\nb=y\n",
		{ raw: true },
	);

	batch.test(
		"class-typed struct evaluates the default; destroy owns it",
		`
import System

mv struct Box {
	mv string tag = "de" + "fault"
}

pub func main = (Init init) {
	var Box b = Box()
	Console.write("tag=\\{b.tag}\\n")
}
`,
		"nonliteral_default_class",
		"tag=default\n",
		{ raw: true },
	);

	batch.test(
		"non-string default expression is evaluated by the auto-ctor",
		`
import System

func answer = (out int) {
	return 42
}

struct Config {
	var int n = answer()
	var int m = 7
}

pub func main = (Init init) {
	var Config c = Config()
	Console.write("n=\\{c.n}\\n")
	Console.write("m=\\{c.m}\\n")
}
`,
		"nonliteral_default_scalar",
		"n=42\nm=7\n",
		{ raw: true },
	);

	batch.test(
		"literal-returning default stays rodata; heap-returning default is owned",
		`
import System

func ro = (out string) {
	return "static"
}

func fresh = (out string) {
	return "fr" + "esh"
}

mv struct Lit {
	mv string s = ro()
}

mv struct Owned {
	mv string s = fresh()
}

pub func main = (Init init) {
	var Lit l = Lit()
	var Owned o = Owned()
	Console.write("l=\\{l.s}\\n")
	Console.write("o=\\{o.s}\\n")
}
`,
		"nonliteral_default_ownership",
		"l=static\no=fresh\n",
		{ raw: true },
	);
});
