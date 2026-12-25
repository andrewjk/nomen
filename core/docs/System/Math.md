# Math

## `struct Math`

Mathematical functions. All members are static; angles are in radians.

`abs`, `sign`, `min`, `max` and `clamp` take ints or floats. A `float` result that has no
answer (`Math.sqrt(-1.0)`, `Math.log(-1.0)`) is NaN.

**Members:**

- `func pi = (out float)` — The ratio of a circle's circumference to its diameter, 3.14159…
- `func e = (out float)` — The base of natural logarithms, 2.71828…
- `func abs = (int x, out int)` — The distance of `x` from zero. The smallest int has no positive counterpart, so it gives itself.
- `func abs = (float x, out float)` — The distance of `x` from zero.
- `func sign = (int x, out int)` — -1, 0 or 1 as `x` is negative, zero or positive.
- `func sign = (float x, out int)` — -1, 0 or 1 as `x` is negative, zero or positive. NaN gives 0.
- `func min = (int a, int b, out int)` — The smaller of `a` and `b`.
- `func min = (float a, float b, out float)` — The smaller of `a` and `b`. When one of them is NaN, the other.
- `func max = (int a, int b, out int)` — The larger of `a` and `b`.
- `func max = (float a, float b, out float)` — The larger of `a` and `b`. When one of them is NaN, the other.
- `func clamp = (int x, int lo, int hi, out int)` — `x` limited to the range from `lo` to `hi`, both included. `lo` must not be above `hi`.
- `func clamp = (float x, float lo, float hi, out float)` — `x` limited to the range from `lo` to `hi`, both included. `lo` must not be above `hi`. NaN gives NaN.
- `func power = (int base, int exp, out int)` — `base` raised to the power `exp` by repeated multiplication. An `exp` of 0 or less gives 1. `pow` raises a float.
- `func sqrt = (float x, out float)` — The square root of `x`.
- `foreign func cbrt = (float x, out float)` — The cube root of `x`.
- `foreign func exp = (float x, out float)` — e raised to the power `x`.
- `foreign func log = (float x, out float)` — The natural logarithm of `x`.
- `foreign func log2 = (float x, out float)` — The base-2 logarithm of `x`.
- `foreign func log10 = (float x, out float)` — The base-10 logarithm of `x`.
- `foreign func sin = (float x, out float)` — The sine of `x` radians.
- `foreign func cos = (float x, out float)` — The cosine of `x` radians.
- `foreign func tan = (float x, out float)` — The tangent of `x` radians.
- `foreign func asin = (float x, out float)` — The angle in radians whose sine is `x`, from -pi/2 to pi/2.
- `foreign func acos = (float x, out float)` — The angle in radians whose cosine is `x`, from 0 to pi.
- `foreign func atan = (float x, out float)` — The angle in radians whose tangent is `x`, from -pi/2 to pi/2.
- `foreign func floor = (float x, out float)` — The nearest whole number at or below `x`: `floor(-1.5)` is -2.0.
- `foreign func ceil = (float x, out float)` — The nearest whole number at or above `x`: `ceil(-1.5)` is -1.0.
- `foreign func round = (float x, out float)` — The nearest whole number to `x`. A half rounds away from zero: `round(2.5)` is 3.0.
- `foreign func trunc = (float x, out float)` — `x` without its fraction: `trunc(-1.5)` is -1.0.
- `foreign func pow = (float x, float y, out float)` — `x` raised to the power `y`. `power` raises an int.
- `foreign func atan2 = (float y, float x, out float)` — The angle in radians, from -pi to pi, of the point `(x, y)` around the origin. Note the order: `y` comes first.
- `foreign func hypot = (float x, float y, out float)` — The length of the hypotenuse, `sqrt(x * x + y * y)`, without overflowing on the way.
- `func is_nan = (float x, out bool)` — Whether `x` is NaN, the result of an operation with no answer. NaN isn't equal to anything, itself included, so `==` can't find it.
- `func is_finite = (float x, out bool)` — Whether `x` is an ordinary number: not NaN and not an infinity.
- `foreign func fabs = (float x, out float)`
- `foreign func fmin = (float a, float b, out float)`
- `foreign func fmax = (float a, float b, out float)`
