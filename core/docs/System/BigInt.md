# BigInt

## `mv struct BigInt`

An arbitrary-precision signed integer, for values too large for `int`. The operators
(`a + b`, `a < b`) make a new number each time. In a hot loop, write into an existing one
instead (`r.add_to(a, b)` sets `r` to `a + b`), which reuses its storage.

```
var a = BigInt(1)
var r = BigInt()
var scratch = BigInt()
r.mul_to(a, a, ref scratch)
```

**Members:**

- `readonly sign = 0` — The sign: 0 for zero, 1 for positive, -1 for negative.
- `readonly len = 0` — The number of 64-bit limbs in use.
- `func #init = (ref self {})` — Zero.
- `func #init = (ref self { digits }, int val)` — The value `val`.
- `func #op_eq = (self, BigInt other, out bool)` — Whether this is the same number as `other`.
- `func #op_cmp = (self, BigInt other, out int)` — Compare with `other`: -1 when this is smaller, 0 when equal, 1 when larger.
- `func #op_add = (self, BigInt other, mv out BigInt)` — `a + b`, as a new number.
- `func #op_sub = (self, BigInt other, mv out BigInt)` — `a - b`, as a new number.
- `func #op_mul = (self, BigInt other, mv out BigInt)` — `a * b`, as a new number.
- `func #op_div = (self, BigInt other, mv out BigInt)` — `a / b`, as a new number. Truncates toward zero, like `int` division. Panics when `b` is zero.
- `func #op_mod = (self, BigInt other, mv out BigInt)` — `a % b`, as a new number. Takes the sign of `a`, like `int`. Panics when `b` is zero.
- `func add_to = (ref self { digits }, BigInt a, BigInt b)` — Set this to `a + b`.
- `func sub_to = (ref self { digits }, BigInt a, BigInt b)` — Set this to `a - b`.
- `func mul_to = (ref self { digits }, BigInt a, BigInt b, ref BigInt scratch)` — Set this to `a * b`. `scratch` is working space; it must be a different value from this, `a` and `b`. This may be the same value as `a` or `b`.
- `func div_to = (ref self { digits }, BigInt a, BigInt b, ref BigInt remainder)` — Set this to `a / b` and `remainder` to `a % b`, truncating toward zero like `int` division: the quotient takes the sign of `a * b` and the remainder the sign of `a`.
- `func to_digit = (self, out int)` — The magnitude (ignoring sign) as an `int` when it fits in one limb, otherwise -1.
- `func copy_from = (ref self { digits }, BigInt other)` — Set this to a copy of `other`.
- `func set_int = (ref self { digits }, int val)` — Set this to `val`.
- `func set_u64 = (ref self { digits }, uint64 val)` — Set this to the unsigned value `val`.
- `func pow_to = (ref self { digits }, BigInt base, int exp, ref BigInt scratch)` — Set this to `base` raised to the power `exp`. An `exp` of 0 or below gives 1. `scratch` is working storage for the multiplications, as in `mul_to`, and must be a different value from this one.
- `func to_string = (self, mv out string)` — The value in base 10, with a leading `-` when it is negative.
