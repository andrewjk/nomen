import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// BigInt's unrolled limb kernels (mul_1, add_n3 / sub_n3, add_n / sub_n
// and submul_row) carry their chains four limbs per pass with a 1x tail, so the
// shapes that matter are n % 4 != 0, n = 0..5, extreme limbs (0 / 1 /
// 2^64-1, which make carries ripple across a whole pass) and exact aliasing
// (`x.mul_to(x, ten)`: dst == src). Every result is compared against an
// independent per-limb reference computed in plain Nomen, so the programs
// carry no golden values.

/** The shared random-limb helpers. */
const helpers = `
var uint64 rng = 88172645463325252

func next_u64 = (ref uint64 state, out uint64) {
	state = state * 6364136223846793005 + 1442695040888963407
	state = state ^ (state >> 33)
	return state
}

// A random limb, often an extreme one so carry and borrow chains run long.
func rand_limb = (ref uint64 state, out uint64) {
	const uint64 l = next_u64(ref state)
	const int p = ((l >> 40) & 7) as int
	if p == 0 {
		return 0
	}
	if p == 1 || p == 2 {
		return 18446744073709551615
	}
	if p == 3 {
		return 1
	}
	return l
}

// x := n random limbs with a nonzero top limb, as a positive value.
func make = (ref BigInt x { digits }, int n, ref uint64 state) {
	x.ensure(n + 1)
	var i = 0
	while i < n; i += 1 {
		x.set(i, rand_limb(ref state))
	}
	if x.get(n - 1) == 0 {
		x.set(n - 1, 1)
	}
	x.len = n
	x.sign = 1
}

// True when x holds exactly the canonical positive value whose limbs are
// r[0..n) (n counting any zero top limbs, which x must have trimmed).
func same_value = (BigInt x, BigInt r, int n, out bool) {
	var top = n
	while top > 1 && r.get(top - 1) == 0 {
		top -= 1
	}
	if x.len != top {
		return false
	}
	var i = 0
	while i < top; i += 1 {
		if x.get(i) != r.get(i) {
			return false
		}
	}
	return true
}
`;

describe("bigint kernels", () => {
	test("raw kernels match per-limb references (n % 4, aliasing, extremes)", async () => {
		const program =
			helpers +
			`
// The limb planted one past each kernel's range: it must survive.
func sentinel = (out uint64) {
	return 16045690984503098046
}

func fill = (ref BigInt x { digits }, int n, ref uint64 state) {
	x.ensure(n + 1)
	var i = 0
	while i < n; i += 1 {
		x.set(i, rand_limb(ref state))
	}
	x.set(n, sentinel())
}

func copy_limbs = (ref BigInt dst { digits }, BigInt src, int n) {
	dst.ensure(n + 1)
	var i = 0
	while i <= n; i += 1 {
		dst.set(i, src.get(i))
	}
}

// x[0..n) == r[0..n), and x[n] (one past the end) is still the sentinel.
func same_limbs = (BigInt x, BigInt r, int n, out bool) {
	var i = 0
	while i < n; i += 1 {
		if x.get(i) != r.get(i) {
			return false
		}
	}
	return x.get(n) == sentinel()
}

// mul_1: d = s * m. alias: d is s itself.
func check_mul_1 = (int n, uint64 m, bool alias, ref uint64 state, out bool) {
	var s = BigInt()
	var d = BigInt()
	var r = BigInt()
	fill(ref s, n, ref state)
	d.ensure(n + 1)
	d.set(n, sentinel())
	r.ensure(n + 1)
	var uint64 carry = 0
	var i = 0
	while i < n; i += 1 {
		const uint64 sv = s.get(i)
		const uint64 lo = sv * m
		var uint64 hi = s.mul_wide_hi(sv, m)
		const uint64 res = lo + carry
		if res < lo {
			hi += 1
		}
		r.set(i, res)
		carry = hi
	}
	if alias {
		const uint64 got = s.mul_1(s.data_ptr(), s.data_ptr(), n, m)
		return got == carry && same_limbs(s, r, n)
	}
	const uint64 got = d.mul_1(d.data_ptr(), s.data_ptr(), n, m)
	return got == carry && same_limbs(d, r, n)
}

// add_n3 / sub_n3: d = a +/- b. mode 0: d separate; 1: d is a; 2: d is b;
// 3: d, a and b are all one value. The in-place add_n / sub_n (a +/-= b):
// mode 4, and mode 5 with b being a itself.
func check_addsub = (int n, int mode, bool sub, ref uint64 state, out bool) {
	var a = BigInt()
	var b = BigInt()
	var d = BigInt()
	var r = BigInt()
	fill(ref a, n, ref state)
	if mode == 3 || mode == 5 {
		copy_limbs(ref b, a, n)
	} else {
		fill(ref b, n, ref state)
	}
	d.ensure(n + 1)
	d.set(n, sentinel())
	r.ensure(n + 1)
	var uint64 c = 0
	var i = 0
	while i < n; i += 1 {
		const uint64 x = a.get(i)
		const uint64 y = b.get(i)
		if sub {
			const uint64 t = x - y
			var uint64 nb = 0
			if y > x {
				nb = 1
			}
			const uint64 t2 = t - c
			if c > t {
				nb = 1
			}
			r.set(i, t2)
			c = nb
		} else {
			const uint64 t = x + y
			var uint64 nc = 0
			if t < x {
				nc = 1
			}
			const uint64 t2 = t + c
			if t2 < t {
				nc = 1
			}
			r.set(i, t2)
			c = nc
		}
	}
	var uint64 dp = d.data_ptr()
	if mode == 1 || mode == 3 || mode >= 4 {
		dp = a.data_ptr()
	}
	if mode == 2 {
		dp = b.data_ptr()
	}
	var uint64 bp = b.data_ptr()
	if mode == 3 || mode == 5 {
		bp = a.data_ptr()
	}
	var uint64 got = 0
	if mode >= 4 {
		if sub {
			got = d.sub_n(dp, bp, n)
		} else {
			got = d.add_n(dp, bp, n)
		}
	} else {
		if sub {
			got = d.sub_n3(dp, a.data_ptr(), bp, n)
		} else {
			got = d.add_n3(dp, a.data_ptr(), bp, n)
		}
	}
	if got != c {
		return false
	}
	if mode == 1 || mode == 3 || mode >= 4 {
		return same_limbs(a, r, n)
	}
	if mode == 2 {
		return same_limbs(b, r, n)
	}
	return same_limbs(d, r, n)
}

// submul_row: d -= s * m, returning the borrow-out limb. alias: s is d.
func check_submul = (int n, uint64 m, bool alias, ref uint64 state, out bool) {
	var s = BigInt()
	var d = BigInt()
	var r = BigInt()
	fill(ref d, n, ref state)
	if alias {
		copy_limbs(ref s, d, n)
	} else {
		fill(ref s, n, ref state)
	}
	r.ensure(n + 1)
	var uint64 b = 0
	var i = 0
	while i < n; i += 1 {
		const uint64 sv = s.get(i)
		const uint64 lo = sv * m
		var uint64 hi = s.mul_wide_hi(sv, m)
		const uint64 t = lo + b
		if t < lo {
			hi += 1
		}
		const uint64 u = d.get(i)
		if t > u {
			hi += 1
		}
		r.set(i, u - t)
		b = hi
	}
	var uint64 sp = s.data_ptr()
	if alias {
		sp = d.data_ptr()
	}
	const uint64 got = d.submul_row(d.data_ptr(), sp, n, m)
	return got == b && same_limbs(d, r, n)
}

// The multiplier for a trial: the edge values first, then random ones.
func pick_m = (int trial, ref uint64 state, out uint64) {
	if trial == 0 {
		return 0
	}
	if trial == 1 {
		return 1
	}
	if trial == 2 {
		return 10
	}
	if trial == 3 {
		return 18446744073709551615
	}
	if trial == 4 {
		return 18446744073709551614
	}
	if trial == 5 {
		return 9223372036854775808
	}
	return next_u64(ref state)
}

const int[] lengths = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 16, 31, 64]
var total = 0
var passed = 0
for n of lengths {
	var trial = 0
	while trial < 8; trial += 1 {
		const m = pick_m(trial, ref rng)
		var alias = false
		while true {
			total += 3
			if check_mul_1(n, m, alias, ref rng) {
				passed += 1
			} else {
				Console.write("FAIL mul_1 n=\\{n} trial=\\{trial} alias=\\{alias}\\n")
			}
			if check_submul(n, m, alias, ref rng) {
				passed += 1
			} else {
				Console.write("FAIL submul_row n=\\{n} trial=\\{trial} alias=\\{alias}\\n")
			}
			if check_mul_1(n, next_u64(ref rng), alias, ref rng) {
				passed += 1
			} else {
				Console.write("FAIL mul_1 random n=\\{n} alias=\\{alias}\\n")
			}
			if alias {
				break
			}
			alias = true
		}
	}
	var mode = 0
	while mode < 6; mode += 1 {
		var rep = 0
		while rep < 4; rep += 1 {
			total += 2
			if check_addsub(n, mode, false, ref rng) {
				passed += 1
			} else {
				Console.write("FAIL add n=\\{n} mode=\\{mode}\\n")
			}
			if check_addsub(n, mode, true, ref rng) {
				passed += 1
			} else {
				Console.write("FAIL sub n=\\{n} mode=\\{mode}\\n")
			}
		}
	}
}

// Division (div_school's submul_row step, divisor lengths 1..9 and
// quotients of 1..7 limbs, including the one-limb-quotient path): every
// result must satisfy b * q + r == a with 0 <= r < b.
var s1 = BigInt()
var div_total = 0
var div_passed = 0
var nb = 1
while nb <= 9; nb += 1 {
	var extra = 0
	while extra <= 6; extra += 1 {
		var rep = 0
		while rep < 3; rep += 1 {
			var a = BigInt()
			var b = BigInt()
			make(ref b, nb, ref rng)
			make(ref a, nb + extra, ref rng)
			var q = BigInt()
			var r = BigInt()
			q.div_to(a, b, ref r)
			var bq = BigInt()
			bq.mul_to(b, q, ref s1)
			var back = BigInt()
			back.add_to(bq, r)
			div_total += 1
			if back.cmp(a) == 0 && r.cmp(b) < 0 && r.sign >= 0 {
				div_passed += 1
			} else {
				Console.write("FAIL div nb=\\{nb} extra=\\{extra}\\n")
			}
		}
	}
}

Console.write("kernels \\{passed}/\\{total}\\n")
Console.write("div \\{div_passed}/\\{div_total}\\n")
`;
		await build_and_check_output(program, "bigint_kernels_raw", "kernels 1536/1536\ndiv 189/189\n");
	});

	test("add/sub/mul-by-limb through the public API, every length pair and alias", async () => {
		// Native backends only: the JS backend's multi-limb BigInt paths do
		// not run yet (the hoisted data_ptr() pointer and copy_from's memcpy
		// have no JS form), so the Nomen fallback loops it keeps are pinned
		// by test/js_backend.test.ts's single-limb programs instead.
		const program =
			helpers +
			`
// r := a + b limb by limb (r has max_len + 1 limbs).
func ref_add = (ref BigInt r { digits }, BigInt a, BigInt b, out int) {
	var n = a.len
	if b.len > n {
		n = b.len
	}
	r.ensure(n + 1)
	var uint64 c = 0
	var i = 0
	while i < n; i += 1 {
		var uint64 x = 0
		if i < a.len {
			x = a.get(i)
		}
		var uint64 y = 0
		if i < b.len {
			y = b.get(i)
		}
		const uint64 t = x + y
		var uint64 nc = 0
		if t < x {
			nc = 1
		}
		const uint64 t2 = t + c
		if t2 < t {
			nc = 1
		}
		r.set(i, t2)
		c = nc
	}
	r.set(n, c)
	return n + 1
}

// r := a - b limb by limb (requires |a| >= |b|).
func ref_sub = (ref BigInt r { digits }, BigInt a, BigInt b, out int) {
	const n = a.len
	r.ensure(n + 1)
	var uint64 c = 0
	var i = 0
	while i < n; i += 1 {
		const uint64 x = a.get(i)
		var uint64 y = 0
		if i < b.len {
			y = b.get(i)
		}
		const uint64 t = x - y
		var uint64 nb = 0
		if y > x {
			nb = 1
		}
		const uint64 t2 = t - c
		if c > t {
			nb = 1
		}
		r.set(i, t2)
		c = nb
	}
	return n
}

// r := a * m limb by limb.
func ref_mul_1 = (ref BigInt r { digits }, BigInt a, uint64 m, out int) {
	const n = a.len
	r.ensure(n + 1)
	var uint64 c = 0
	var i = 0
	while i < n; i += 1 {
		const uint64 x = a.get(i)
		const uint64 lo = x * m
		var uint64 hi = a.mul_wide_hi(x, m)
		const uint64 t = lo + c
		if t < lo {
			hi += 1
		}
		r.set(i, t)
		c = hi
	}
	r.set(n, c)
	return n + 1
}

var total = 0
var passed = 0
var scratch = BigInt()
var na = 1
while na <= 9; na += 1 {
	var nb = 1
	while nb <= 9; nb += 1 {
		var rep = 0
		while rep < 2; rep += 1 {
			var a = BigInt()
			var b = BigInt()
			var r = BigInt()
			make(ref a, na, ref rng)
			make(ref b, nb, ref rng)

			// c = a + b, then the aliased forms x = x + b and x = b + x.
			const add_n = ref_add(ref r, a, b)
			var c = BigInt()
			c.add_to(a, b)
			var x = BigInt()
			x.copy_from(a)
			x.add_to(x, b)
			var y = BigInt()
			y.copy_from(a)
			y.add_to(b, y)
			total += 3
			if same_value(c, r, add_n) {
				passed += 1
			} else {
				Console.write("FAIL add na=\\{na} nb=\\{nb}\\n")
			}
			if same_value(x, r, add_n) {
				passed += 1
			} else {
				Console.write("FAIL add x=x+b na=\\{na} nb=\\{nb}\\n")
			}
			if same_value(y, r, add_n) {
				passed += 1
			} else {
				Console.write("FAIL add y=b+y na=\\{na} nb=\\{nb}\\n")
			}

			// The larger magnitude minus the smaller, plain and aliased
			// (x = x - small, and small = big - small).
			var big = BigInt()
			var small = BigInt()
			if a.cmp(b) >= 0 {
				big.copy_from(a)
				small.copy_from(b)
			} else {
				big.copy_from(b)
				small.copy_from(a)
			}
			if big.cmp(small) != 0 {
				const sub_n = ref_sub(ref r, big, small)
				var d = BigInt()
				d.sub_to(big, small)
				var u = BigInt()
				u.copy_from(big)
				u.sub_to(u, small)
				var v = BigInt()
				v.copy_from(small)
				v.sub_to(big, v)
				total += 3
				if same_value(d, r, sub_n) {
					passed += 1
				} else {
					Console.write("FAIL sub na=\\{na} nb=\\{nb}\\n")
				}
				if same_value(u, r, sub_n) {
					passed += 1
				} else {
					Console.write("FAIL sub u=u-s na=\\{na} nb=\\{nb}\\n")
				}
				if same_value(v, r, sub_n) {
					passed += 1
				} else {
					Console.write("FAIL sub v=b-v na=\\{na} nb=\\{nb}\\n")
				}
			}
		}
	}

	// a * m for a single-limb m, plain and as x.mul_to(x, m).
	var rep = 0
	while rep < 6; rep += 1 {
		var a = BigInt()
		var r = BigInt()
		make(ref a, na, ref rng)
		var uint64 m = next_u64(ref rng)
		if rep == 0 {
			m = 10
		}
		if rep == 1 {
			m = 18446744073709551615
		}
		var mb = BigInt()
		mb.set_u64(m)
		const mul_n = ref_mul_1(ref r, a, m)
		var p = BigInt()
		p.mul_to(a, mb, ref scratch)
		var x = BigInt()
		x.copy_from(a)
		x.mul_to(x, mb, ref scratch)
		var y = BigInt()
		y.copy_from(a)
		y.mul_to(mb, y, ref scratch)
		total += 3
		if same_value(p, r, mul_n) {
			passed += 1
		} else {
			Console.write("FAIL mul na=\\{na} rep=\\{rep}\\n")
		}
		if same_value(x, r, mul_n) {
			passed += 1
		} else {
			Console.write("FAIL mul x=x*m na=\\{na} rep=\\{rep}\\n")
		}
		if same_value(y, r, mul_n) {
			passed += 1
		} else {
			Console.write("FAIL mul y=m*y na=\\{na} rep=\\{rep}\\n")
		}
	}
}

Console.write("api \\{passed}/\\{total}\\n")
`;
		await build_and_check_output(program, "bigint_kernels_api", "api 1134/1134\n");
	});
});
