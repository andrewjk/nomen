import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("override_ctor_return");

// The ANONYMOUS override constructor return (`return [ .. R(), f = local ]`,
// a func_call with `field_overrides`) was excluded from return-boundary
// normalization: the override store left the field ALIASING the local's
// pair, and the callee's scope-exit reclaim freed the buffer under the
// returned struct (use-after-free). The boundary now normalizes
// override-constructor returns (and forwarded-with-override returns from
// registered normalizers) — an overridden field is strdup'd unless the
// override value owns heap — and the classification registers those
// functions so caller bindings record and free every string field.

describe("override-constructor return normalization", () => {
	batch.test(
		"heap local override does not dangle (callee reclaims its own copy)",
		`
import System

mv struct Pair {
	mv string a = "default"
	mv string b
}

func make_pair = (string seed, out Pair) {
	var string mine = "heap" + "!"
	return [ .. Pair(mv seed), a = mine ]
}

pub func main = (Init init) {
	var Pair p = make_pair("x")
	Console.write("a=\\{p.a}\\n")
	Console.write("b=\\{p.b}\\n")
}
`,
		"override_ctor_heap_local",
		"a=heap!\nb=x\n",
		{ raw: true },
	);

	batch.test(
		"override from a fresh call result transfers raw (no extra copy)",
		`
import System

mv struct Pair {
	mv string a = "default"
	mv string b
}

func fresh = (out string) {
	return "fresh" + "!"
}

func make_pair = (string seed, out Pair) {
	return [ .. Pair(mv seed), a = fresh() ]
}

pub func main = (Init init) {
	var Pair p = make_pair("x")
	Console.write("a=\\{p.a}\\n")
	Console.write("b=\\{p.b}\\n")
}
`,
		"override_ctor_fresh_result",
		"a=fresh!\nb=x\n",
		{ raw: true },
	);

	batch.test(
		"override via mv transfers the local's buffer",
		`
import System

mv struct Pair {
	mv string a = "default"
	mv string b
}

func make_pair = (string seed, out Pair) {
	var string mine = "heap" + "!"
	return [ .. Pair(mv seed), a = mv mine ]
}

pub func main = (Init init) {
	var Pair p = make_pair("x")
	Console.write("a=\\{p.a}\\n")
	Console.write("b=\\{p.b}\\n")
}
`,
		"override_ctor_move_local",
		"a=heap!\nb=x\n",
		{ raw: true },
	);

	batch.test(
		"forwarded call with overrides normalizes through the base",
		`
import System

mv struct Pair {
	mv string a = "default"
	mv string b
}

func make_base = (string seed, out Pair) {
	var string s = seed + "-base"
	return Pair(mv s)
}

func make_override = (string seed, out Pair) {
	var string mine = "heap" + "!"
	return [ .. make_base(seed), a = mine ]
}

pub func main = (Init init) {
	var Pair p = make_override("x")
	Console.write("a=\\{p.a}\\n")
	Console.write("b=\\{p.b}\\n")
}
`,
		"override_ctor_forwarded",
		"a=heap!\nb=x-base\n",
		{ raw: true },
	);

	batch.test(
		"call-site override on a registered normalizer stays balanced",
		`
import System

mv struct Pair {
	mv string a = "default"
	mv string b
}

func make_base = (string seed, out Pair) {
	var string s = seed + "-base"
	return Pair(mv s)
}

pub func main = (Init init) {
	var Pair p = [ .. make_base("x"), a = "override" ]
	Console.write("a=\\{p.a}\\n")
	Console.write("b=\\{p.b}\\n")
}
`,
		"override_ctor_site_override",
		"a=override\nb=x-base\n",
		{ raw: true },
	);

	batch.test(
		"plain constructor return normalization unchanged",
		`
import System

mv struct Pair {
	mv string a = "default"
	mv string b
}

func make_pair = (string seed, out Pair) {
	var string s = seed + "-s"
	return Pair(mv s)
}

pub func main = (Init init) {
	var Pair p = make_pair("x")
	Console.write("b=\\{p.b}\\n")
}
`,
		"override_ctor_plain_regression",
		"b=x-s\n",
		{ raw: true },
	);

	batch.test(
		"returned value consumed as a call argument stays sound",
		`
import System

mv struct Pair {
	mv string a = "default"
	mv string b
}

func make_pair = (string seed, out Pair) {
	var string mine = "heap" + "!"
	return [ .. Pair(mv seed), a = mine ]
}

pub func main = (Init init) {
	var Pair p = make_pair("x")
	Console.write("a=\\{p.a}\\n")
	Console.write("len=\\{p.a.length}\\n")
}
`,
		"override_ctor_expr_consumer",
		"a=heap!\nlen=5\n",
		{ raw: true },
	);
});
