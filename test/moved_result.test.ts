import { expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("moved_result");

// Taking an owning payload out of a NAMED result (`mv r !! x`, `(mv r)!`,
// `match mv r`): the result gives it up, so exactly one owner frees it on
// every path. The plain spellings (`r !! x`) would leave two owners and are
// errors. Run under --audit.
const pre = `
error Bad {
	case no
}

mv struct Out {
	var int code
	mv string text
}

func get = (int n, out Out ! Bad) {
	if n < 0 {
		return .no
	}
	return Out(n, "v\\{n}")
}
func words = (int n, out List<string> ! Bad) {
	if n < 0 {
		return .no
	}
	var a = List<string>()
	a.push("w\\{n}")
	return a
}
func str = (int n, out string ! Bad) {
	if n < 0 {
		return .no
	}
	return "s\\{n}"
}
`;
const post = `
show(4)
show(-4)
`;

batch.test(
	"coalescing a moved result",
	pre +
		`
func show = (int n) {
	const r = get(n)
	const a = mv r !! Out(0, "none")
	Console.write_line(a.text)
}
` +
		post,
	"moved_result_co_mv",
	"v4\nnone\n",
	{ audit: true, js: true },
);

batch.test(
	"coalescing a moved string result",
	pre +
		`
func show = (int n) {
	const r = str(n)
	const a = mv r !! "none"
	Console.write_line(a)
}
` +
		post,
	"moved_result_str_mv",
	"s4\nnone\n",
	{ audit: true, js: true },
);

batch.test(
	"coalescing a moved list result",
	pre +
		`
func show = (int n) {
	const r = words(n)
	const a = mv r !! List<string>()
	Console.write_line("\\{a.length}")
}
` +
		post,
	"moved_result_list_mv",
	"1\n0\n",
	{ audit: true, js: true },
);

batch.test(
	"moving a reassigned variable twice",
	pre +
		`
func show = (int n) {
	var r = get(n)
	const a = mv r !! Out(0, "none")
	r = get(n)
	const b = mv r !! Out(0, "none")
	Console.write_line("\\{a.text}\\{b.text}")
}
` +
		post,
	"moved_result_co_var_mv",
	"v4v4\nnonenone\n",
	{ audit: true, js: true },
);

batch.test(
	"coalescing a moved parameter",
	pre +
		`
func f = (mv Out ! Bad r) {
	const a = mv r !! Out(0, "none")
	Console.write_line(a.text)
}
func show = (int n) {
	const r = get(n)
	f(mv r)
}
` +
		post,
	"moved_result_co_param_mv",
	"v4\nnone\n",
	{ audit: true, js: true },
);

batch.test(
	"propagating from a moved result",
	pre +
		`
func f = (int n, out Out ! Bad) {
	const r = get(n)
	const a = (mv r)!
	return a
}
func show = (int n) {
	const x = f(n) !! Out(0, "none")
	Console.write_line(x.text)
}
` +
		post,
	"moved_result_prop_mv",
	"v4\nnone\n",
	{ audit: true, js: true },
);

batch.test(
	"matching a moved result yields its payload",
	pre +
		`
func show = (int n) {
	const r = get(n)
	const a = match mv r {
		case .ok(v) -> v
		case .fail(_) -> Out(0, "none")
	}
	Console.write_line(a.text)
}
` +
		post,
	"moved_result_ma_mv",
	"v4\nnone\n",
	{ audit: true, js: true },
);

batch.test(
	"returning the payload of a moved result",
	pre +
		`
func f = (int n, out Out) {
	const r = get(n)
	match mv r {
		case .ok(v) {
			return v
		}
		case .fail(_) {
			return Out(0, "none")
		}
	}
}
func show = (int n) {
	Console.write_line(f(n).text)
}
` +
		post,
	"moved_result_ma_ret_mv",
	"v4\nnone\n",
	{ audit: true, js: true },
);

batch.test(
	"a moved result with an early exit",
	pre +
		`
func f = (int n, out Out) {
	const r = get(n)
	const a = mv r !! return Out(0, "none")
	return a
}
func show = (int n) {
	Console.write_line(f(n).text)
}
` +
		post,
	"moved_result_orr_mv",
	"v4\nnone\n",
	{ audit: true, js: true },
);

batch.test(
	"a moved variable as the fallback",
	pre +
		`
func show = (int n) {
	const r = get(n)
	const d = Out(7, "d\\{n}")
	const a = mv r !! mv d
	Console.write_line(a.text)
}
` +
		post,
	"moved_result_w6_fallbackvar",
	"v4\nd-4\n",
	{ audit: true, js: true },
);

batch.test(
	"binding a moved enum parameter",
	pre +
		`
func f = (mv Out ! Bad r) {
	const q = mv r
	match q {
		case .ok(v) -> Console.write_line(v.text)
		case .fail(_) -> Console.write_line("none")
	}
}
func show = (int n) {
	const r = get(n)
	f(mv r)
}
` +
		post,
	"moved_result_p1_paramplain",
	"v4\nnone\n",
	{ audit: true, js: true },
);

batch.test(
	"binding a moved enum variable twice",
	pre +
		`
func show = (int n) {
	var r = get(n)
	const q = mv r
	r = get(n)
	const p = mv r
	match q {
		case .ok(v) -> Console.write_line(v.text)
		case .fail(_) -> Console.write_line("none")
	}
	match p {
		case .ok(v) -> Console.write_line(v.text)
		case .fail(_) -> Console.write_line("none")
	}
}
` +
		post,
	"moved_result_p2_varplain",
	"v4\nv4\nnone\nnone\n",
	{ audit: true, js: true },
);

batch.test(
	"moving on one path only",
	pre +
		`
func eat = (mv Out o) => Console.write_line(o.text)
func show = (int n) {
	const o = Out(n, "c\\{n}")
	if n > 0 {
		eat(mv o)
	}
	Console.write_line("end")
}
` +
		post,
	"moved_result_z3_condmove",
	"c4\nend\nend\n",
	{ audit: true, js: true },
);

batch.test(
	"moving into a case payload on one path",
	pre +
		`
mv enum In {
	case a(Out o)
	case b
}
mv enum Ou {
	case w(In i)
	case z
}
func pr = (Ou o) {
	match o {
		case .w(_) -> Console.write_line("w")
		case .z -> Console.write_line("z")
	}
}
func show = (int n) {
	const r = In.a(Out(n, "a\\{n}"))
	if n > 0 {
		const o = Ou.w(mv r)
		pr(o)
		return
	}
	Console.write_line("end")
}
` +
		post,
	"moved_result_ba_wrapcond",
	"w\nend\n",
	{ audit: true, js: true },
);

batch.test(
	"returning a result on one path",
	pre +
		`
func f = (int n, out Out ! Bad) {
	const r = get(n)
	if n > 0 {
		return r
	}
	if n < -100 {
		return mv r
	}
	return Out(1, "alt\\{n}")
}
func show = (int n) {
	const a = f(n) !! Out(0, "none")
	Console.write_line(a.text)
}
` +
		post,
	"moved_result_bb_retcond",
	"v4\nalt-4\n",
	{ audit: true, js: true },
);

batch.test(
	"assigning a moved result on one path",
	pre +
		`
func show = (int n) {
	const r = get(n)
	var q = get(1)
	if n > 0 {
		q = mv r
	}
	match q {
		case .ok(v) -> Console.write_line(v.text)
		case .fail(_) -> Console.write_line("none")
	}
}
` +
		post,
	"moved_result_bc_assigncond",
	"v4\nv1\n",
	{ audit: true, js: true },
);

batch.test(
	"a moved result with a swap",
	pre +
		`
func show = (int n) {
	var r = get(n)
	const q = mv r swap get(2)
	match q {
		case .ok(v) -> Console.write_line(v.text)
		case .fail(_) -> Console.write_line("none")
	}
	match r {
		case .ok(v) -> Console.write_line(v.text)
		case .fail(_) -> Console.write_line("none")
	}
}
` +
		post,
	"moved_result_bd_swap",
	"v4\nv2\nnone\nv2\n",
	{ audit: true, js: true },
);

batch.test(
	"assigning a moved result with a swap",
	pre +
		`
func show = (int n) {
	var r = get(n)
	var q = get(1)
	q = mv r swap get(2)
	match r {
		case .ok(v) -> Console.write_line(v.text)
		case .fail(_) -> Console.write_line("none")
	}
	match q {
		case .ok(v) -> Console.write_line(v.text)
		case .fail(_) -> Console.write_line("none")
	}
}
` +
		post,
	"moved_result_bh_aswap",
	"v2\nv4\nv2\nnone\n",
	{ audit: true, js: true },
);

batch.test(
	"moving a result in a loop",
	pre +
		`
func show = (int n) {
	var prev = get(n)
	var i = 0
	while i < 3 {
		var cur = get(i)
		prev = mv cur
		cur = get(i + 10)
		i += 1
	}
	match prev {
		case .ok(v) -> Console.write_line(v.text)
		case .fail(_) -> Console.write_line("none")
	}
}
` +
		post,
	"moved_result_be_loopassign",
	"v2\nv2\n",
	{ audit: true, js: true },
);

batch.test(
	"moving a struct on some paths of a loop",
	pre +
		`
func eat = (mv Out o) => Console.write_line("ate \\{o.text}")
func show = (int n) {
	var i = 0
	while i < 3 {
		const o = Out(i, "o\\{n}")
		i += 1
		if i == 2 {
			const q = mv o
			Console.write_line(q.text)
			continue
		}
		if i == 3 {
			eat(mv o)
		}
	}
	const p = Out(9, "p\\{n}")
	switch {
		case n > 100 {
			const q = mv p
			Console.write_line(q.text)
		}
		case n > 0 -> eat(mv p)
	}
}
` +
		post,
	"moved_result_ac_loopstruct",
	"o4\nate o4\nate p4\no-4\nate o-4\n",
	{ audit: true, js: true },
);

batch.test(
	"an array payload",
	pre +
		`
func ga = (int n, out int[] ! Bad) {
	if n < 0 {
		return .no
	}
	return [1, 2].copy()
}
func show = (int n) {
	const r = ga(n)
	match r {
		case .ok(v) -> Console.write_line("\\{v.length}")
		case .fail(_) -> Console.write_line("bad")
	}
	const b = match r {
		case .ok(v) -> v.copy()
		case .fail(_) -> [0].copy()
	}
	Console.write_line("\\{b.length}")
	const c = match mv r {
		case .ok(v) -> v
		case .fail(_) -> [0].copy()
	}
	Console.write_line("\\{c.length}")
}
` +
		post,
	"moved_result_ab_arrfield",
	"2\n2\n2\nbad\n1\n1\n",
	{ audit: true, js: true },
);

batch.test(
	"a moved payload yielded with let",
	pre +
		`
func show = (int n) {
	const a = match get(n) {
		case .ok(v) {
			const w = Out(v.code, v.text.copy())
			let mv w
		}
		case .fail(_) -> Out(0, "none")
	}
	Console.write_line(a.text)
}
` +
		post,
	"moved_result_y8_matchlet_mv",
	"v4\nnone\n",
	{ audit: true, js: true },
);

batch.test(
	"a match that yields the variable it assigns",
	pre +
		`
func show = (int n) {
	var l = List<string>()
	l.push("l\\{n}")
	l = match n {
		case 0 -> List<string>()
		case _ -> l
	}
	Console.write_line("\\{l.length}")
	var o = Out(1, "o\\{n}")
	o = if n > 0 -> Out(2, "p\\{n}") else -> o
	Console.write_line(o.text)
}
` +
		post,
	"moved_result_selfl",
	"1\np4\n1\no-4\n",
	{ audit: true, js: true },
);

function messages(body: string): string[] {
	return parse_with_imports(`${pre}${body}
pub func main = () {
	show(4)
}
`).errors.map((e) => e.message);
}

test("coalescing a named result needs mv", () => {
	expect(
		messages(`
func show = (int n) {
	const r = get(n)
	const a = r !! Out(0, "none")
	Console.write_line(a.text)
}
`),
	).toEqual([
		"cannot take the 'Out' out of 'r', which still owns it --> move the whole result with 'mv r', or read it in place with 'match'",
	]);
});

test("propagating from a named result needs mv", () => {
	expect(
		messages(`
func f = (int n, out Out ! Bad) {
	const r = get(n)
	const a = r!
	return a
}
func show = (int n) {
	const x = f(n) !! Out(0, "none")
	Console.write_line(x.text)
}
`),
	).toEqual([
		"cannot take the 'Out' out of 'r', which still owns it --> move the whole result with 'mv r', or read it in place with 'match'",
	]);
});

test("a field's payload can't be taken", () => {
	expect(
		messages(`
mv struct H {
	mv Out ! Bad r
}
func show = (int n) {
	const h = H(get(n))
	const a = h.r !! Out(0, "none")
	Console.write_line(a.text)
}
`),
	).toEqual([
		"cannot take the 'Out' out of a field, which still owns it --> read it in place with 'match', and '.copy()' what you keep",
	]);
});

test("yielding a borrowed payload needs mv", () => {
	expect(
		messages(`
func show = (int n) {
	const r = get(n)
	const a = match r {
		case .ok(v) -> v
		case .fail(_) -> Out(0, "none")
	}
	Console.write_line(a.text)
}
`),
	).toEqual([
		"'v' borrows its payload from 'r', which still owns it, so it cannot be moved --> match on 'mv r', or use 'v.copy()'",
	]);
});

test("returning a borrowed payload needs mv", () => {
	expect(
		messages(`
func f = (int n, out Out) {
	const r = get(n)
	match r {
		case .ok(v) {
			return v
		}
		case .fail(_) {
			return Out(0, "none")
		}
	}
}
func show = (int n) {
	Console.write_line(f(n).text)
}
`),
	).toEqual([
		"'v' borrows its payload from 'r', which still owns it, so it cannot be moved --> match on 'mv r', or use 'v.copy()'",
	]);
});
