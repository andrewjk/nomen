import { output_batch } from "./output_batch";

const batch = output_batch("moved_array_params");

// A `mv T[]` parameter takes the buffer over, as `mv Array<T>` does: the
// callee returns it, hands it on or frees it. Run under --audit.
const pre = `
mv struct Pt {
	var int x
	mv string s
}
func text = (string[] xs, out string) {
	var s = ""
	for x of xs {
		s += x + ","
	}
	return s
}
func keep = (mv string[] xs, out string[]) { return xs }
func total = (mv string[] xs, out int) {
	var n = 0
	for x of xs {
		n += x.length
	}
	return n
}
func pts = (mv Pt[] ps, bool k, out Pt[]) {
	if k {
		return ps
	}
	return [Pt(0, "zero")].copy()
}
func fwd = (mv string[] xs, int n, out string[]) {
	if n > 0 {
		const ys = keep(mv xs)
		return ys
	}
	return keep(mv xs)
}
func apply = (mv string[] xs, func (mv string[], out string[]) f, out string[]) {
	return f(mv xs)
}
struct Holder {
	func hold = (self, mv string[] xs, int n, out string[]) {
		if n > 3 {
			return xs
		}
		return ["h"].copy()
	}
}
func pick = (int n, out string[]) {
	const a = ["a\\{n}", "b"].copy()
	if n > 0 {
		return a
	}
	return ["none"].copy()
}
func make_pts = (int n, out Pt[]) {
	return [Pt(1, "one"), Pt(2, "t\\{n}")]
}
func count = (mv Pt[] ps, out int) => ps.length
const n = 7
`;

batch.test(
	"returned to the caller",
	`${pre}const a = ["a\\{n}", "b"].copy()
const b = keep(mv a)
Console.write_line("\\{b.length} \\{text(b)}")
Console.write_line(text(keep(["r\\{n}", "s"])))
Console.write_line(text(keep(["p\\{n}"].copy())))`,
	"a_ret",
	"2 a7,b,\nr7,s,\np7,\n",
	{ audit: true, js: true },
);

batch.test(
	"read and freed by the callee",
	`${pre}const a = ["a\\{n}", "b"].copy()
Console.write_line("\\{total(mv a)} \\{total(["r\\{n}", "s"])} \\{total(["r", "s"].copy())}")`,
	"a_read",
	"3 3 2\n",
	{ audit: true, js: true },
);

batch.test(
	"returned on one path only",
	`${pre}const h = Holder()
const a = ["a\\{n}", "b"].copy()
Console.write_line(text(h.hold(mv a, 5)))
const c = ["a\\{n}", "b"].copy()
Console.write_line(text(h.hold(mv c, 1)))
Console.write_line("\\{text(pick(1))} \\{text(pick(-1))}")`,
	"a_cond",
	"a7,b,\nh,\na1,b, none,\n",
	{ audit: true, js: true },
);

batch.test(
	"forwarded",
	`${pre}const a = ["a\\{n}", "b"].copy()
Console.write_line(text(fwd(mv a, 1)))
const c = ["a\\{n}", "b"].copy()
Console.write_line(text(fwd(mv c, 0)))`,
	"a_fwd",
	"a7,b,\na7,b,\n",
	{ audit: true, js: true },
);

batch.test(
	"moved on one pass of a loop",
	`${pre}var i = 0
while i < 3 {
	const a = ["a\\{i}", "b"].copy()
	if i == 1 {
		const b = keep(mv a)
		Console.write_line(text(b))
	}
	i += 1
}`,
	"a_loop",
	"a1,b,\n",
	{ audit: true, js: true },
);

batch.test(
	"elements that own a string",
	`${pre}const a = make_pts(n)
const b = pts(mv a, true)
const c = make_pts(n)
const d = pts(mv c, false)
Console.write_line("\\{b.length} \\{d.length} \\{count(make_pts(n))} \\{count([Pt(1, "o\\{n}")])}")`,
	"a_struct",
	"2 1 2 1\n",
	{ audit: true, js: true },
);

batch.test(
	"through a function value",
	`${pre}const a = ["a\\{n}", "b"].copy()
Console.write_line(text(apply(mv a, keep)))
Console.write_line(text(apply(["q\\{n}"].copy(), (mv xs) => ["l\\{xs.length}"].copy())))
const func (mv string[], out string[]) g = keep
Console.write_line(text(g(["w\\{n}"].copy())))`,
	"a_value",
	"a7,b,\nl1,\nw7,\n",
	{ audit: true, js: true },
);
