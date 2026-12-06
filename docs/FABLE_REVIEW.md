# Fable Bug Review

Review date: 2026-12-06, against `044f2410` (`Fix: reject h?.p copy of an owning field`).

## Method

Small Nomen programs were compiled and run on all three backends (`--arch aarch64`,
`--arch c`, `--arch js`) from the repo source (`tsx cli/src/index.ts run`), with
`--audit` on the native backends, and the outputs compared. Every finding below was
re-run against the commit above and reproduces. This was black-box differential
testing plus a read of `core/System/String.nm`, `core/System/Text/Json.nm` and
`cli/src/index.ts`; the compiler passes themselves were not audited line by line, so
root causes are given only where the source was read.

Not counted as bugs: features the JS backend reports as unsupported (`array.to_string`,
default trait methods), JS never running `#destroy` (documented in `docs/JS.md`), JS
strings being UTF-16 (in `FOLLOWUP.md`), and JSON's six fixed decimals on encode (in
`FOLLOWUP.md`).

All repros assume these helpers, which stop the compiler folding constants:

```
import System

func id = (int x, out int) => x
func ids = (string x, out string) => x.copy()
```

Severity: **High** is memory unsafety, a silent wrong result, or a hang. **Medium**
is a crash or a build failure on valid code. **Low** is a wrong rejection, a
diagnostic problem, or a doc mismatch.

## Summary

| #   | Severity | Backends       | Finding                                                                    |
| --- | -------- | -------------- | -------------------------------------------------------------------------- |
| 1   | High     | checker        | `mv` inside a loop, `if` or `match` arm isn't tracked: double free         |
| 2   | High     | aarch64        | Array of payload enums reads garbage                                       |
| 3   | High     | aarch64, C     | `int as bool` isn't normalized: `== true` false, `match` runs no arm       |
| 4   | High     | aarch64, JS    | Sized integers don't wrap in a loop update: infinite loop                  |
| 5   | High     | aarch64, C     | Sized arithmetic isn't truncated before a comparison                       |
| 6   | High     | aarch64, C     | Reassigned `int[]` keeps the old length                                    |
| 7   | High     | C              | `#destroy` runs twice (reassign after `mv`; owning tuple)                  |
| 8   | High     | aarch64, C     | `#destroy` never runs for a variable reassigned after `mv`                 |
| 9   | High     | aarch64        | Nullable `mv struct`: `= null` skips `#destroy`; reassignment double-frees |
| 10  | High     | C              | Early `return a` leaves the other owner undestroyed on the fall-through    |
| 11  | High     | aarch64, C, JS | `List` element mutation `l.at(0).x += 1` has three different behaviors     |
| 12  | High     | C, JS          | `continue` skips a `for … of` update clause                                |
| 13  | High     | library        | JSON decode drops the rest of an object after `1.5` or `2e3`               |
| 14  | High     | aarch64, C     | `p?.nick ?? "none"` returns `""` when `nick` is null                       |
| 15  | Medium   | aarch64, C, JS | `"ab" * n` with negative `n` crashes or hangs                              |
| 16  | Medium   | aarch64        | `uint as float` converts as signed                                         |
| 17  | Medium   | C              | `.length` of an array bound with `mv` inside a block is 1                  |
| 18  | Medium   | aarch64, C     | Interpolating a computed or nested array fails to link                     |
| 19  | Medium   | aarch64, C     | Array literal inside an interpolation fails to build                       |
| 20  | Medium   | aarch64        | Interpolating a `bool[]` emits an unknown mnemonic                         |
| 21  | Medium   | aarch64        | Exponent float literal inside an interpolation fails to assemble           |
| 22  | Medium   | all            | `f(a)(b)` is accepted and the second call is dropped                       |
| 23  | Medium   | aarch64, C     | Generic `at_or` on a `string[]` leaks                                      |
| 24  | Medium   | CLI            | `nomen run/build/check` exit 0 on compile errors and crashes               |
| 25  | Medium   | library        | JSON encodes `inf`, `nan` and large floats as wrong numbers                |
| 26  | Medium   | JS             | `as` casts to sized or unsigned ints don't truncate                        |
| 27  | Medium   | C, JS          | Float-to-int casts out of range: garbage on C, exception on JS             |
| 28  | Low      | checker        | Generic `T[]` parameter mis-infers `T` from a named array                  |
| 29  | Low      | checker        | `List<[int, string]>` can't take a `[int, string]`                         |
| 30  | Low      | checker        | Minimum-value literals rejected (`int8 = -128`, `uint` max)                |
| 31  | Low      | checker        | A func-typed variable can't be reassigned from a call                      |
| 32  | Low      | checker        | `s?.length` on a `string?` is "Field not found"                            |
| 33  | Low      | parser         | `List<func (int, out int)>()` reports an error inside `core/`              |
| 34  | Low      | diagnostics    | Errors with no location, cascades, leaked internal names                   |
| 35  | Low      | JS             | Format specs and string methods differ from native                         |
| 36  | Low      | library docs   | `substring` says reversed bounds are swapped; they aren't                  |

## High

### 1. `mv` inside a loop, `if` or `match` arm isn't tracked

Straight-line use-after-move is rejected, but a move inside a nested block doesn't
invalidate the variable for later iterations or later statements.

```
mv struct R {
	var int id
	func #destroy = (self) {
		Console.write("~\{self.id} ")
	}
}
func mk = (int n, mv out R) => R(n)
func take = (mv R r) {
	Console.write("take\{r.id} ")
}
func eat = (mv string s) {
	Console.write("eat \{s} ")
}

func main = () {
	var x = mk(1)
	for i of 0..2 {
		take(mv x)          // accepted; prints "take1 ~1 take1 ~1"
	}

	var y = mk(2)
	if id(1) == 1 {
		take(mv y)
	}
	Console.write("\{y.id}")   // accepted; reads y after its #destroy ran

	var s = ids("hello")
	for i of 0..3 {
		eat(mv s)           // accepted
	}
}
```

The string loop prints `eat hello eat eat` and the audit runtime reports
`AUDIT-STALE-FREE: 2 pointer(s) freed that were not live audit allocations` on both
native backends. The same holds for a move in one `match` arm followed by a second
move after the `match`. `docs/MEMORY.md` says a runtime owns-flag "keeps conditional
moves honest" for `mv string` parameters; the loop case shows it doesn't, and there is
no such flag for `mv struct` values.

Expected: "used after mv" at the second use, or at the move for a loop body.

### 2. aarch64: array of payload enums reads garbage

```
enum Shape {
	case circle(int radius)
	case rect(int width, int height)
	case empty
}
func area = (Shape s, out int) {
	return match s {
		case .circle(r) -> 3 * r * r
		case .rect(w, h) -> w * h
		case .empty -> 0
	}
}

func main = () {
	const shapes = [Shape.circle(2), Shape.rect(3, 4), Shape.empty]
	for s of shapes {
		Console.write("\{area(s)} ")
	}
	Console.write("\n\{area(shapes.at(0))} \{area(shapes.at(1))}\n")
}
```

| Backend | Output                                                         |
| ------- | -------------------------------------------------------------- |
| C, JS   | `12 12 0` then `12 12`                                         |
| aarch64 | `0 1 0` then `6171091536 12` (the first value changes per run) |

A single enum value passed directly (`area(Shape.rect(3, 4))`) is correct, so the
fault is in the element read or the array literal layout.

### 3. Native: `int as bool` isn't normalized

```
const t = id(5) as bool
const u = id(1) as bool
Console.write("\{t == u} \{t == true} \{t as int}\n")
match t {
	case true -> Console.write("m true\n")
	case false -> Console.write("m false\n")
}
```

| Backend    | Output                                       |
| ---------- | -------------------------------------------- |
| JS         | `true true 1`, then `m true`                 |
| aarch64, C | `false false 5`, and **no `match` arm runs** |

The cast keeps the integer's bits, so two true values compare unequal and an
exhaustive `match` falls through. The cast should lower to `!= 0`.

### 4. aarch64 and JS: sized integers don't wrap in a loop update

```
var uint8 loop = 250
var cnt = 0
while loop != 4 && cnt < 1000; loop += 1 {
	cnt += 1
}
Console.write("\{cnt} \{loop}\n")

var int8 s = 120
var c2 = 0
while s > 0 && c2 < 1000; s += 1 {
	c2 += 1
}
Console.write("\{c2} \{s}\n")
```

| Backend | Output                      |
| ------- | --------------------------- |
| C       | `10 4` and `8 -128`         |
| aarch64 | `1000 226` and `1000 96`    |
| JS      | `1000 1250` and `1000 1120` |

Without the `cnt < 1000` bound both loops never end on aarch64 and JS. On aarch64 the
value is truncated only when printed; on JS it isn't truncated at all (a `uint8` holds
1250). A `uint8` `+=` inside a `for` body, outside the loop header, wraps correctly on
all three.

### 5. Native: sized arithmetic isn't truncated before a comparison

SPEC "Integer Overflow" says sized arithmetic wraps. The printed value does, but a
comparison sees the wide result.

```
func u8 = (uint8 x, out uint8) => x
func i32 = (int32 x, out int32) => x
func u32 = (uint32 x, out uint32) => x

func main = () {
	const uint8 a = 200
	const uint8 b = 100
	const int32 m = 2147483647
	const uint32 um = 4294967295
	Console.write("\{u8(a) + u8(b)} \{(u8(a) + u8(b)) > u8(b)}\n")
	Console.write("\{(i32(m) + i32(1)) < i32(0)}\n")
	Console.write("\{(u32(um) + u32(1)) == u32(0)} \{u32(um) * u32(um)}\n")
}
```

| Line                          | JS       | C        | aarch64                      |
| ----------------------------- | -------- | -------- | ---------------------------- |
| `44`, then `44 > 100`         | `false`  | `true`   | `true`                       |
| `(i32 max + 1) < 0`           | `true`   | `true`   | `false`                      |
| `(u32 max + 1) == 0`, product | `true 1` | `true 1` | `false 18446744065119617025` |

C gets the 8-bit case wrong through integer promotion; aarch64 gets every width wrong.

### 6. Native: a reassigned `int[]` keeps the old length

```
func len_of = (int[] xs, out int) => xs.length
func grow = (int n, out int[]) {
	var l = List<int>()
	for i of 0..n {
		l.push(i)
	}
	return l.to_array()
}

func main = () {
	var int[] b = [1, 2, 3, 4, 5]
	b = grow(id(2))
	Console.write("\{b.length} \{len_of(b)}\n")
	var int[] d = []
	d = d + [1]
	d = d + [2, 3]
	Console.write("\{d.length} \{len_of(d)}\n")
}
```

| Backend | Output                                                     |
| ------- | ---------------------------------------------------------- |
| JS      | `2 2` and `3 3`                                            |
| aarch64 | `5 5` and `0 0`, plus `LEAK: 3 allocation(s)`              |
| C       | does not compile: `array type 'long[1]' is not assignable` |

`b` holds two elements but reports five, so `b.at(4)` passes its bounds contract and
reads past the buffer. Related: with the same declaration, `b = [7, 8]` is rejected
with `Type mismatch in assignment: int[2] (expected int[5])` even though `b` was
declared `int[]`. The variable takes its initializer's fixed length as its type.

### 7. C: `#destroy` runs twice

Using `R`, `mk` and `take` from finding 1:

```
var x = mk(1)
take(mv x)
x = mk(3)
```

C prints `take1 ~1 ~1`: the reassignment destroys the value that was already moved
out. aarch64 prints `take1 ~1`.

An owning tuple does the same at scope exit:

```
const t = [mk(50), "s" + "t"]
```

C prints `~50 ~50`; aarch64 prints `~50`.

### 8. Native: no `#destroy` for a variable reassigned after `mv`

In the first snippet of finding 7, neither native backend ever prints `~3`. The value
assigned after the move is not destroyed when the scope ends.

### 9. aarch64: nullable `mv struct` lifecycle

```
var R? n = mk(20)
n = null
Console.write("| ")
var R? k = null
k = mk(21)
k = mk(22)
Console.write("| ")
k = null
Console.write("end: ")
```

| Backend | Output                   |
| ------- | ------------------------ |
| C       | `~20 \| ~21 \| ~22 end:` |
| aarch64 | `\| ~21 \| end:`         |

Assigning `null` never runs the destructor on aarch64. When the struct owns heap
fields, reassignment double-frees instead:

```
mv struct User {
	mv string name
	var int age
	mv List<string> tags = List<string>()
}
func make = (int n, mv out User) {
	var u = User("user\{n}", n)
	u.tags.push("t\{n}")
	return u
}

func main = () {
	var User? nu = null
	nu = make(7)
	nu = make(8)
	Console.write("\{nu?.name ?? "none"}\n")
}
```

aarch64 reports `AUDIT-STALE-FREE: 1 pointer(s) freed that were not live audit
allocations`. C is clean.

### 10. C: an early `return a` leaves the other owner undestroyed

```
func choose = (bool f, mv out R) {
	const a = R(1)
	const b = R(2)
	if f {
		return a
	}
	return b
}

func main = () {
	const d = choose(false)
	Console.write("got \{d.id} end: ")
}
```

aarch64 prints `~1 got 2 end: ~2`. C prints `got 2 end: ~2`: `a` is never destroyed
when the function returns `b`. `choose(true)` destroys `b` correctly on both.

### 11. `List` element mutation has three behaviors

```
struct Point {
	var int x
	func bump = (ref self) {
		self.x += 1
	}
}

func main = () {
	var l = List<Point>()
	l.push(Point(5))
	l.at(0).bump()
	l.at(0).x += 10
	Console.write("\{l.at_or_panic(0).x}\n")
}
```

| Backend | Result                                                               |
| ------- | -------------------------------------------------------------------- |
| JS      | `16` (mutates the element)                                           |
| aarch64 | `5` (silently mutates a copy)                                        |
| C       | does not compile: `List_Point_at(&l, 0L).x += 10L` is not assignable |

The same statements on a `Point[]` array mutate the element on all three. Either the
checker should reject the `List` form or the backends should agree.

### 12. C and JS: `continue` skips a `for … of` update clause

```
const items = [1, 2, 3]
var total = 0
for item of items; total += item {
	if item == 2 {
		continue
	}
	total += 100
}
Console.write("\{total}\n")
```

aarch64 prints `206`; C and JS print `204`. A `while cond; update` loop runs its
update after `continue` on all three, so `for … of` on C and JS is the odd one out.

### 13. JSON decode drops the rest of an object after some numbers

```
import System::Text

mv struct A {
	var count = 0
	var ratio = 0.0
	mv user = ""
}

func main = () {
	var a = A()
	json_decode_into("{\"count\": 1.5, \"user\": \"x\"}", ref a)
	Console.write("\{a.count} [\{a.user}]\n")       // 1 []
	var b = A()
	json_decode_into("{\"ratio\": 2e3, \"user\": \"y\"}", ref b)
	Console.write("\{b.ratio} [\{b.user}]\n")       // 2.0 []
}
```

`json_read_int` ([Json.nm:705](../core/System/Text/Json.nm:705)) stops at `.`, and
`json_read_float` ([Json.nm:727](../core/System/Text/Json.nm:727)) has no exponent
handling. Both leave the cursor in the middle of the number, and the object decoder
then abandons every later key without any signal. So `2e3` decodes as `2.0` and
`user` stays empty. Same result on all backends.

Two smaller problems in the same functions: `0.3` decodes to `0.30000000000000004`
(the fraction is summed with a repeatedly divided `scale`), and an integer too large
for `int` wraps silently (`99999999999999999999` becomes `7766279631452241919`).

### 14. Native: `p?.nick ?? "none"` returns `""` for a null final field

```
mv struct Profile {
	var int score
	mv string? nick
}
func find = (int n, mv out Profile?) {
	if n == 2 {
		return Profile(0, null)
	}
	return null
}

func main = () {
	const p = find(2)
	Console.write("[\{p?.nick ?? "none"}]\n")
}
```

JS prints `[none]`; aarch64 and C print `[]`. SPEC "Nullable Chaining" says a final
member that is itself nullable joins the chain's null test.

## Medium

### 15. `"ab" * n` with a negative `n`

```
const n = id(-2)
const s = "ab" * n
```

Both native binaries die (SIGBUS on C); JS throws `RangeError: Invalid count value`.
In `string.#op_mul` ([String.nm:297](../core/System/String.nm:297)) the C arm computes
`str_len * (size_t)count + 1`, and the aarch64 arm loops on `cbz x22`, which a
negative count never reaches. `string.repeat` already treats a count below 1 as `""`,
and the SPEC says the same for array `*`.

### 16. aarch64: `uint as float` converts as signed

```
func u = (uint x, out uint) => x

func main = () {
	var uint big = 0
	big -= 1
	Console.write("\{(u(big) as float) > 1.0}\n")
}
```

C and JS print `true`; aarch64 prints `false`.

### 17. C: `.length` after a `mv` binding inside a block

```
var a = [1, 2, 3]
if id(1) == 1 {
	const m = mv a
	Console.write("\{m.length}\n")
}
```

C prints `1`. The generated code is `long *m = a;` followed by
`sizeof(m) / sizeof(long)`, and clang warns about it. aarch64 and JS print `3`.

### 18. Native: interpolating a computed or nested array fails to link

```
const a = [3, 1, 2]
const c = a * 2
Console.write("\{c}\n")
```

Both native backends reference an `Array_int_to_string` that is never emitted (C:
"call to undeclared function"; aarch64: "Undefined symbols"). The same happens for
`grid.copy()` and for a nested literal such as `[[1], [2, 3]] + [[4]]`, where the call
is also made with the wrong element type. Interpolating a plain `int[]` literal
binding works.

### 19. Native: array literal inside an interpolation

```
Console.write("\{[1.5, 2.5]} \{["x", "yy"]} \{['a', 'b']}\n")
```

C emits `float_to_string({1.5, 2.5}[_i])` ("expected expression"). aarch64 reports
`asm: unparseable instruction [in _main] — 1.5, 2.5`.

### 20. aarch64: interpolating a `bool[]`

```
const bl = [true, false]
Console.write("\{bl}\n")
```

`asm: unknown mnemonic 'uxtb' [in _main] — uxtb w0, w0`. The instruction is emitted at
[build_access_node.ts:4677](../src/build_aarch64/build_access_node.ts:4677) but the
built-in assembler doesn't know it. C prints `truefalse`.

### 21. aarch64: exponent float literal inside an interpolation

```
Console.write("\{1e20} \{1.5e3}\n")
```

`asm: malformed operand(s) for 'adr' [in _main] — adr x0, 1e20`. Binding the literal
first (`const a = 1e20`) works, and C and JS print `1e+20 1500.0`.

### 22. `f(a)(b)` is accepted and the second call is dropped

```
func make_adder = (int n, out func (int, out int)) {
	return (int x, out int) => x + n
}

func main = () {
	const v = make_adder(3)(1)
	Console.write("\{v}\n")
}
```

The checker accepts it. JS binds `v` to the closure and prints the function's source.
Both native backends fail to link on an undefined `func_to_string`. Either support the
call or reject it.

### 23. Native: generic `at_or` on a `string[]` leaks

```
func first<T> = (T[] xs, T fallback, out T) => xs.at_or(0, fallback)

func main = () {
	Console.write("\{first(["x"], "d")}\n")
}
```

`LEAK: 1 allocation(s)` on both native backends. The non-generic equivalent
(`xs.at_or(5, "zz")` on a local `string[]`) is clean.

### 24. CLI: exit code is always 0

`processFile` in [cli/src/index.ts](../cli/src/index.ts) prints parse and build errors
and returns (around lines 438 and 459), and the top-level handler is
`catch (err) { console.log("UH", err) }` (around line 266). As a result
`nomen run`, `nomen build` and `nomen check` exit 0 when:

- the program has compile errors,
- clang fails to compile or link the output,
- the compiled program crashes or exits non-zero (the Node error object is dumped
  after `UH`),
- the `--in` path doesn't exist ("Path not found").

Errors also go to stdout. Scripts and CI can't detect failure from the status.

### 25. JSON encode of non-finite and large floats

`json_append_float` ([Json.nm:885](../core/System/Text/Json.nm:885)) casts the value to
`int`. With the `A` struct from finding 13:

| `ratio`     | Encoded                       |
| ----------- | ----------------------------- |
| `1.0 / 0.0` | `-9223372036854775808.000000` |
| `1e19`      | `-9223372036854775808.000000` |
| `0.0 / 0.0` | `0.000000`                    |

On JS the same call throws `RangeError: The number Infinity cannot be converted to a
BigInt`.

### 26. JS: `as` casts to sized or unsigned ints don't truncate

```
const x = id(300)
Console.write("\{x as int8} \{x as uint8} \{id(-1) as uint}\n")
```

Native prints `44 44 18446744073709551615`; JS prints `300 300 -1`. Likewise
`(-100 as int8) as uint8` is `156` natively and `-100` on JS, and a `uint32` max cast
to `int32` is `-1` natively and `4294967295` on JS. `docs/JS.md` says integers wrap at
their declared width.

### 27. Float-to-int casts out of range

```
Console.write("\{1e30 as int} \{(0.0 / 0.0) as int} \{300.7 as uint8} \{-1.0 as uint}\n")
```

| Backend | Output                                                                      |
| ------- | --------------------------------------------------------------------------- |
| aarch64 | `9223372036854775807 0 44 18446744073709551615`                             |
| C       | `4296181600 4296181600 29 4296181600` (undefined behavior in the emitted C) |
| JS      | throws `RangeError: The number NaN cannot be converted to a BigInt`         |

The SPEC doesn't define these casts; the three backends should at least agree, and
the C output is arbitrary.

## Low

### 28. Generic `T[]` parameter mis-infers `T` from a named array

```
func first<T> = (T[] xs, T fallback, out T) => xs.at_or(0, fallback)

func main = () {
	const xs = [7, 8]
	const f = first(xs, 0)
}
```

`Type mismatch in return: Array<int> (expected _Wrap_Arr_int)`, plus three more errors
that name the internal `_Wrap_Arr_int`. Passing the literal directly
(`first([7, 8], 0)`) compiles.

### 29. `List<[int, string]>` can't take a `[int, string]`

```
const [int, string] p1 = [1, "a"]
var pairs = List<[int, string]>()
pairs.push(p1)
```

`Type mismatch in param: [int, string] (expected tuple)`. Passing the literal
`pairs.push([1, "a"])` reports `Array<int> (expected tuple)` instead, and reading
`pr._0` from an element is "Field not found".

### 30. Minimum-value and maximum-value literals rejected

```
const int8 c = -128                      // Type mismatch in declaration: int (expected int8)
const int16 d = -32768                   // same, expected int16
const uint b = 18446744073709551615      // Type mismatch in declaration: int (expected uint)
```

`-127` is accepted, and so are `const uint64 a = 9223372036854775808` and
`0xFFFFFFFFFFFFFFFF`. The negative literal is probably range-checked as `128` before
the sign is applied.

### 31. A func-typed variable can't be reassigned from a call

```
var func (int, out int) g = make_adder(1)
g = make_adder(2)        // Error: Expected a function name
```

`g = (x, out int) => x * 2` is accepted. SPEC "Anonymous Functions" describes
assigning a func-typed binding as a transfer.

### 32. `s?.length` on a `string?`

```
var string? s = null
s = ids("abc")
Console.write("\{s?.length ?? -1}\n")    // Error: Field not found: length
```

### 33. `List<func (int, out int)>()` reports an error inside `core/`

```
var fs = List<func (int, out int)>()
```

Two errors: `Missing return` at an unrelated later line of the user's file, and
`Expected token` at `core/System/Range.nm:50:1`. A func type as a generic argument
derails the parser, and the error is attributed to a library file.

### 34. Diagnostics

- Capturing a func parameter in a returned lambda reports
  `Cannot capture 'f' in a closure: capturing a function parameter by mv comes later`
  at `File: :1:1` with the source line shown as `// file://main.nm`.
- `return (x, out int) => x + n` from a function declared
  `out func (int, out int)` reports `Unknown value: x`. The lambda's parameter type
  isn't inferred from the return type, and the message doesn't say so.
- A syntax error in `main` (for example `{ name: "n" }`) produces a cascade of
  `Unknown value: Console` and `Function not found: string.copy` at unrelated lines.
- aarch64 assembler errors (findings 19 to 21) are reported at `File: :0:1`.

### 35. JS: format specs and string methods differ from native

| Expression                   | Native     | JS         |
| ---------------------------- | ---------- | ---------- |
| `\{0.5:0.##}`                | `0.5`      | `0`        |
| `\{2.5:.0}`                  | `2`        | `3`        |
| `\{-0.5:.0}`                 | `-0`       | `-1`       |
| `\{-1.5:08.2}`               | `-0001.50` | `000-1.50` |
| `"hello".substring(-3, 2)`   | `he`       | (empty)    |
| `"abc".replace_all("", "x")` | `abc`      | `xaxbxcx`  |

### 36. `substring` doc and behavior disagree

The doc comment at [String.nm:567](../core/System/String.nm:567) says "a reversed pair
is swapped (like JavaScript's `substring`)". The code raises `end` to `start` instead,
so `"hello".substring(4, 1)` is `""` on every backend, not `"ell"`.
