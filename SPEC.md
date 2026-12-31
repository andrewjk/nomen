# Nomen Language Specification

## Overview

Nomen is a statically typed, compiled language. It compiles to C, AArch64
assembly, or JavaScript, and supports imperative, object-oriented, and
functional styles.

## Comments

```
// Single-line comment

/* Block comment
   /* nested comments supported */ */
```

Block comments nest, so every `/*` inside one needs its own `*/`. A comment
that never closes, or runs past the end of its file, is an error reported at
the stray `/*`. The usual cause is something like `cluster/*` in a doc comment.

A `/** ... */` block comment immediately before a declaration is a **doc
comment**. `nomen docs` attaches it to the following struct, trait, enum,
bitset, function, field, enum case, or bitset flag, and renders it into a
markdown tree under `<root>/docs/`. There is one file per source file, laid out
like your source. The delimiters and the conventional leading `*` are stripped,
`@tag` lines (e.g. `@param`) are kept verbatim, and you can nest `/* */` inside
a doc comment. `nomen docs` warns about any top-level `pub` item that has no
doc comment.

```
/**
 * Returns the sum of two ints
 **/
pub func add = (int a, int b, out int) {
    return a + b
}
```

## Reserved Words

The following words are reserved. You can't use them as variable, parameter,
field, type, or enum case names, apart from the exceptions below. `class` is
reserved only so the compiler can point you to its replacement.

`as` `async` `bitset` `break` `case` `class` `const` `continue` `else`
`enum` `error` `foreign` `extend` `for` `func` `if` `import` `internal` `let`
`match` `mv` `of` `out` `panic` `private` `pub` `raw` `readonly` `ref`
`return` `struct` `switch` `swap` `todo` `trait` `try` `catch` `unsafe` `var`
`view` `while`

The literals `true`, `false`, and `null`, and `self`, are reserved too. Using a
reserved word as a name is a compile error:

```
var out = StringBuilder()
// Error: 'out' is a reserved word and cannot be used as a name
```

There are no classes. Writing `class` produces an error that names what to use
instead:

```
class Box { var int value }
// Error: 'class' has retired — declare `mv struct` (single-owner, move-only)
//   and spell sharing where it happens (`ref`, `Box<T>`, `Locked<T>`,
//   `WeakHandle<T>`)
```

Function and method names are exempt. The name after `func` is unambiguous, and
calls always use `.name(...)`, so library methods can use reserved words (e.g.
`Text::Regex.match(...)`):

```
const m = Regex.match("[0-9]+", "abc123")
Console.write("\{m}")
```

Type names are exempt the same way. The name after `struct`, `trait`, `enum`,
`bitset`, or `error` is unambiguous, so a GUI module can declare types such as
`struct view`:

```
struct view {
    var int id
}

trait view {
    func draw = (self)
}

var v = view(1)   // constructor calls read the name plainly
```

Enum and bitset case names are exempt too. The name after `case` in a type body
is unambiguous, and every use starts with a dot (`.todo`, `Status.todo`, the
match arm `case .todo`, `Perm.import`):

```
enum Status {
    case todo
    case done
}

var s = Status.todo
s = .done
```

Case payload parameters are still reserved, because they are parameters like any
other. So are bindings, parameters, and fields. A type named with a keyword
works where a bare name is expected: constructor calls, trait conformance, and
qualified enum cases. It doesn't work in type positions where it could be read
as a modifier. For those, spell it in PascalCase (`View`), which is never
reserved.

The System traits that have a special meaning to the compiler are reserved type
names: `Appendable`, `AsyncScoped`, `BoxReferable`, `ChannelElement`,
`Comparable`, `Copyable`, `Disposable`, `Drainable`, `Enumerable`, `Equatable`, `Hashable`,
`Indexable`, `Iterable`, `Sendable`, `SlotBorrowable`,
`Spawnable`, `StableIndexable`, and `WeakReferable`. You can't declare a trait, struct, or enum with one of these
names, at file scope or inside a function, because conforming to your type
would trigger the compiler's rules for System's trait. Conform to System's
trait instead.

## Types

### Basic Types

- **Integers**: `int`, `uint`, `int8`, `int16`, `int32`, `int64`, `uint8`, `uint16`, `uint32`, `uint64` (`int` and `uint` are 64 bits wide)
- **Floating-point**: `float`, `float32`, `float64`
- **String**: `string` (a pointer to a heap buffer plus a length; `.length` is the byte count)
- **Character**: `char` (an 8-bit character; string indexing and `.length` count bytes, not code points)
- **Boolean**: `bool`
- **Null**: `null` (the absence of a value for nullable types)
- **Void**: `void` (for functions that return nothing)

A numeric literal converts to a sized numeric type when the value fits.
Unsigned types (`uint*`) reject negative literals, and a signed value never
converts to an unsigned type without `as` (see [Type
Coercion](#type-coercion)):

```
const int16 small = 300
const int doubled = small * 2
const ratio = 0.5
const scaled = ratio * 2.0
Console.write("\{doubled} \{scaled}\n")
```

### Array Types

Arrays are declared as `T[]`, where `T` is the element type:

```
const int[] numbers = [1, 2, 3, 4]
const char[] letters = ['a', 'b', 'c']
```

An array can have a fixed length, written `T[N]`:

```
const int[10] buffer = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
```

Use `.length` to get an array's length:

```
const len = numbers.length
```

### `Array<T>` Type

`Array<T>` is a generic name for the array type `T[]`. It has the same storage
and operations, but spells out the element type. That helps with type inference
and with passing arrays through generic code:

```
const ints = Array<int>(1, 2, 3)   // equivalent to [1, 2, 3] as int[]
const Array<string> names = ["a", "b"]

// Type args can be supplied at the constructor for clarity
const nums = Array<int>(0, 1, 2)
```

`Array<T>` has static methods such as `Array.with(...)`, which builds an array
from repeated or variadic elements. If you leave out the type argument, `T` is
inferred from the first argument:

```
const zeros = Array.with(0, 3)      // Array<int> of [0, 0, 0] (inferred int)
const strs = Array<string>.with("x", 2)  // Array<string> of ["x", "x"]
```

`copy()` returns a new heap array with its own storage, so changing the copy
never affects the source. The copy is deep. String elements get their own
bytes, nested arrays copy every row, struct elements are copied with their own
`copy()`, a `mv enum` copies its payloads, and a `Box<T>` clones the value it
holds. It's a compile error if an element can't be copied.

```
const Array<string> names = Array.with("x", 2)
var mine = names.copy()             // independent of `names`
const grid = [[1, 2], [3, 4]]
var grid2 = grid.copy()             // new rows too
```

Binding or storing an existing heap array creates a second owner, so you must
say what you mean: `mv` transfers the buffer, and `.copy()` duplicates it. A
bare binding would share the buffer, so it is an error. An array a function
returned (`var q = make()`, whether it returns `Array<T>` or `T[]`) is a heap
array too:

```
var Array<int> q = [1, 2]
const w = q            // Error: Binding 'q' to 'w' would share its buffer
var c = q.copy()       // OK: an independent copy
const m = mv q         // OK: q can no longer be used
```

A fixed-size array, such as a `T[N]` or a literal bound without `Array<T>`, is
different: binding it to a new name copies it.

`Array<T>` and `T[]` are the same type. Casts, indexing (`.at`/`.set`), and
`.length` behave identically. This document uses `Array<T>` wherever a typed
array needs to be spelled out, such as to tell it apart from a tuple.

A dynamic `Array<T>` struct field owns its heap buffer, so only an `mv struct`
can declare one. A plain struct is copyable, and a copy would share the buffer.

- The struct frees the buffer, and any element strings, when it is destroyed.
- Reassigning the field frees the old buffer.
- The array you store must be fresh, or moved in with `mv`.
- The struct's `copy()` copies each `Array<T>` field with `Array.copy()`. If a
  field's elements can't be copied, the struct has no `copy()`.
- A field written `T[]` (no length) is the same dynamic field. You can assign it
  an array of any length.
- A literal default builds a fresh buffer and copies string literals into it, so
  the struct owns every element.

Only `T[N]` is stored inline. An `mv struct`'s `string[N]` field still owns its
elements the same way: they are copied in, freed by `set` and on destroy, and
copied by `copy()`.

```
mv struct Blocks {
    var Array<int> block = Array.with(0, 4)
    var string[] tags = ["new", "draft".copy()]   // a dynamic Array<string>

    func reset = (ref self { block }) {
        self.block = Array.with(0, 8)    // frees the displaced buffer
    }
}

mv struct Names {
    var Array<string> items
}

func make_names = (mv out Names) {
    const Array<string> items = Array.with("x", 2)
    return Names(mv items)               // a plain `Names(items)` would share the buffer
}

func clone_names = (Names src, mv out Names) {
    return src.copy()                    // copy() copies each Array<T> field
}
```

```
struct Plain {
    var Array<int> xs    // Error: 'Plain' cannot be copyable — field 'xs' owns heap memory
}
```

### Nullable Types

Append `?` to make any type nullable:

```
var int? x = null
var string? name = null
```

A nullable variable holds either a value of the base type or `null`. Assigning `null` to a non-nullable type is a compile error:

```
const int x = null      // Error: cannot assign null to non-nullable int
var int? y = null        // OK
```

The compiler tracks which nullable variables may be null. Using one that may be is a compile error:

```
var int? x = null
const y = x + 1          // Error: Variable 'x' may be null
```

A nullable variable initialized with a non-null value can be used freely:

```
var int? x = 5
const y = x + 1          // OK, y = 6
```

A nullable value returned by a call, or produced by `?.`, may be null. Before
using the binding, test it with `!= null`, or read it through `??` or `?.`. You
can pass it to a nullable parameter or store it in a nullable binding without
checking:

```
func find = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}

const a = find(1)
const b = a + 1          // Error: Variable 'a' may be null
if a != null {
    const c = a + 1      // OK
}
const d = a ?? 0         // OK
```

The same applies to the call or chain itself. Every operator except `==`, `!=`,
and `??` needs a value, so coalesce first. `==` and `!=` compare nullness too
(null equals only null):

```
func find = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}

const e = find(1) + 1           // Error: '+' needs a value, but the call may be null
const f = (find(1) ?? 0) + 1    // OK
const g = find(2) == 10         // OK, g = false
```

`??` groups to the right, so a chain tries each nullable in turn: `a ?? b ?? 0`
is `a ?? (b ?? 0)`. Because the result is non-null, the final fallback can't be
null:

```
func find = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}

const e = find(2) ?? find(1) ?? 0   // 10
const f = find(2) ?? find(1)        // Error: the '??' fallback may be null
```

A `mv struct` has one owner, so a variable on either side of `??` needs `mv`
when the result is kept:

```
mv struct Name {
    mv string text
}
func name_of = (int id, out Name?) {
    if id == 1 {
        return Name("Ann")
    }
    return null
}
const a = name_of(1)
const b = mv a ?? Name("nobody")
const c = name_of(2)
const d = c ?? Name("nobody")   // Error: cannot copy 'Name' by value
```

A heap array can be nullable too. An `Array<int>?` is an array that may be
`null`, while an `Array<int?>` is an array whose elements may be. A nullable
array is a pointer, so `null` costs nothing extra. Test it with `== null` or
`!= null`, which narrows the type, or coalesce it with `??`. The result borrows
whichever array is live:

```
var Array<int>? xs = null
const Array<int> none = [0]
const n = (xs ?? none).length    // 1
xs = [1, 2, 3]                   // frees the previous array, if any
if xs != null {
    Console.write_line("\{xs.length}")
}
```

`?.` reads a member of a nullable array. `xs?.length` is an `int?`, which is
null when `xs` is. A member that returns an array gives an `Array<T>?`. A fresh
array (`xs?.copy()`) is owned by its binding. A member array or nested row
(`p?.xs`, `grid?.at(0)`) is borrowed and must be bound with `const`.

```
var Array<int>? xs = null
const n = xs?.length ?? 0        // 0
const first = xs?.at_or(0, -1)   // int?, null
const c = xs?.copy()             // Array<int>?, null
```

Array elements can be nullable too: `int?[]`, `Array<string?>`, and `Color?[4]`
hold values or `null`. Reading an element (`at`, `at_or`, `first`, or a
`for … of` binding) gives a nullable value, so test or coalesce it before use.
A literal that mixes `null` with values of one type infers a nullable element
type. A fixed-length array with no initializer starts out all `null`:

```
var int?[] scores = [90, null, 75]
scores.set(1, 60)
for s of scores {
    Console.write_line("\{s ?? 0}")
}
const names = ["ann", null]            // Array<string?>
const first = names.at_or(0, null) ?? "nobody"
var bool?[3] flags                     // [null, null, null]
flags.set(0, false)
const filled = Array<int?>.with(null, 4)
```

`null` never stands in for `0` or `false`: each slot stores a null flag next to
its value. Nested arrays can have nullable elements (`int?[][]`) or nullable
rows (`Array<Array<int>?>`), and `copy()`, `+`, and `*` copy nullable elements
like any others. You must spell out the element type for an array literal that
holds only `null`, or that puts `null` beside values more complex than literals
and names:

```
const a = [null, null]   // Error: Can't infer the element type of an array literal holding null
```

A `List` of nullable elements converts the same way:
`List<int?>.to_array()` returns an `Array<int?>`.

### Nullable Chaining

`a?.b` reads a member only when the nullable target holds a value. The result
has the member's type, made nullable: it is null when the target is null, and
the member's value otherwise.

You can build a chain from:

- repeated hops: `a?.b?.c`
- a plain `.` after a hop: `a?.b.c` or `a?.b.m(args)` (guarded by the `?.` hop)
- a method call: `a?.m(args)` (runs only when `a` is not null)
- a call as the base: `f()?.x` (the call is evaluated once)

A chain is a nullable value, so you can use it anywhere a nullable value is
accepted.

```
struct Profile {
    var int score
}

func find = (int id, out Profile?) {
    if id == 1 {
        return Profile(7)
    }
    return null
}

func describe = (int id, out string) {
    var p = find(id)
    if p?.score != null {
        return "found"
    }
    return "missing"
}

func score_or = (int id, out int) {
    var p = find(id)
    return p?.score ?? 0
}

func score_of = (int id, out int?) {
    var p = find(id)
    return p?.score
}

pub func main = () {
    var p = find(1)
    var s = p?.score          // a chain initializes a `int?` local
    Console.write("\{score_of(2) ?? -1}")   // a chain returns through `int?`
}
```

In practice:

- `chain ?? fallback` picks the member or the fallback. It is evaluated lazily,
  exactly once.
- `chain != null` and `chain == null` test the whole chain: every nullable hop,
  including a final member that is itself a nullable field read with a plain
  `.`.
- A plain field read on a nullable struct or scalar base coalesces the same way.
  `y.v ?? fb`, where `y` is a `T?` local or parameter, tests whether `y` is
  null, so it means the same as `y?.v ?? fb`.

Edge cases:

- `?.` on a non-nullable value is an error that tells you to use `.`.
- `??` with a non-nullable left side is an error, since the fallback could never
  run.
- A chain whose path contains a call evaluates the base only once, however many
  hops are tested.
- A nullable chain can't be a `??` fallback: `x ?? a?.b` is rejected, because
  the fallback can't pass along the chain's nullness. Coalesce the chain first:
  `x ?? (a?.b ?? fb)`.

### Constraints

Constraints are compile-time assertions on parameters, fields, and variables. Write `:` after the name, followed by a boolean expression. Every value stored there has to satisfy it. The compiler checks a compile-time constant directly, and a runtime value has to be proved (see [How Constraints Are Evaluated](#how-constraints-are-evaluated)).

#### Parameter Constraints

A parameter constraint is checked at every call site where the argument is a compile-time constant:

```
func restricted = (int x: x > 5) {
    Console.write("\{x}")
}

restricted(10)   // OK, 10 > 5
restricted(2)    // Error: Parameter constraint not satisfied: x
```

A constraint can refer to other parameters, including array properties like `.length`:

```
func safe_index = (string[] source, int i: i >= 0 && i < source.length, out string) {
    return source.at(i)
}

const items = ["a", "b", "c"]
safe_index(items, 1)   // OK, 1 >= 0 && 1 < 3
safe_index(items, 5)   // Error: Parameter constraint not satisfied: i
```

Constraints also work when you pass a `const` variable:

```
func above_zero = (int x: x > 0) {
    Console.write("\{x}")
}

const threshold = 10
above_zero(threshold)   // OK, 10 > 0
```

A method can constrain `self`. Each call then has to prove it about the value the
method is called on:

```
struct Meter {
    var int count
    pub func average = (self: self.count > 0, out int) => 100 / self.count
}

func show = (Meter m, out int) {
    if m.count > 0 {
        return m.average()
    }
    return m.average()     // Error: Parameter constraint cannot be verified: self
}
```

#### Field Constraints

Struct fields can have constraints. If a constrained field has no default value, its constraint carries over to the matching parameter of the auto-generated `#init`:

```
struct Bounded {
    var int x: x > 0
    var int y: y < 100
}

const b = Bounded(5, 50)     // OK
const b2 = Bounded(-1, 50)   // Error: Parameter constraint not satisfied: x
```

A field with a default value is checked where it is declared:

```
struct Config {
    var int retries: retries >= 0 = 3     // OK, 3 >= 0
    var int timeout: timeout > 0 = 0      // Error: Constraint not satisfied: timeout
}
```

Every write to the field is checked too, inside the struct's own methods as well
as outside. If the constraint names another field, it means the one in the same
value:

```
struct Range {
    var int low
    var int high: high >= low
}

func widen = (ref Range r, int n) {
    r.high = n             // Error: Constraint cannot be verified: high

    if n >= r.low {
        r.high = n         // OK — the guard proves it
    }
}
```

Writing a field also checks the constraints of the other fields that name it, so
moving `low` above `high` is an error too:

```
struct Range {
    var int low
    var int high: high >= low
}

func shift = () {
    var r = Range(1, 5)
    r.low = 10             // Error: Constraint not satisfied: high
}
```

Each write has to leave the value valid. To move both fields, write them in an order
that does (`r.high = 20`, then `r.low = 10`), or replace the value:
`r = Range(10, 20)`.

Since every write is checked, a comparison between the field and a number is a fact
wherever the field is read. The library declares its lengths this way, and so can
you:

```
struct Cursor {
    var int pos: pos >= 0 = 0
}

func current = (Cursor c, int[] xs, out int) {
    if c.pos < xs.length {
        return xs.at(c.pos)    // OK — the constraint says pos >= 0
    }
    return 0
}
```

Since [integers wrap](#integer-overflow), adding to such a field needs an upper
bound: `self.pos += 1` alone could end up negative.

```
struct Ring {
    const int cap: cap > 0
    var int count: count >= 0 = 0

    func add = (ref self) {
        if self.count < self.cap {
            self.count += 1        // OK — count + 1 <= cap
        }
    }
}
```

A comparison with another field is a fact too:

```
struct Slot {
    var int first: first >= 0
    var int last: last >= first
}

func ends = (Slot s, int[] xs, out int) {
    if s.last < xs.length {
        return xs.at(s.first) + xs.at(s.last)    // OK — 0 <= first <= last
    }
    return 0
}
```

A constraint with `||` isn't used as a fact.

A value that no code set can't have a constrained field either, unless zero satisfies
the constraint. So `var Meter[3] ms` needs a value, and `Map.get`, which gives a zeroed
struct when the key is missing, is an error for such a struct: use `get_or`.

A field that is a struct keeps its constraint too, and what it says of a part is a fact
where the part is read:

```
mv struct Playlist {
    mv List<int> songs: songs.length > 0
}

func first = (Playlist p, out int) {
    return p.songs.at(0)       // OK — the constraint says there is one
}
```

A method that changes the part it names can be called on the field if it declares how
(`out: self.length -= 1`, see [Length Effects](#length-effects)), and the constraint is sure
to hold afterwards:

```
mv struct Buffer {
    mv List<int> items
    var int pos: pos >= 0 && pos <= items.length = 0

    func trim = (ref self) {
        self.items.pop()           // Error: Constraint cannot be verified: pos

        if self.pos < self.items.length {
            self.items.pop()       // OK — pos <= length - 1
        }
    }
}
```

Passing the field by `ref` to a function that declares such a change
(`out: xs.length -= 1`) works the same way. Anything else that may change that part has
to be given a copy: check the copy, and store it back.

A new struct's memory holds whatever was there before. So a custom `#init` has to
assign every field that has no default, with a constraint or not, on every path and
before anything reads it:

```
struct Meter {
    var int count: count > 0
    func #init = (ref self, int n) {   // Error: some path doesn't assign it
        if n > 0 {
            self.count = n
        }
    }
}
```

`#init` can assign two fields that a constraint compares in either order. The constraint
is checked when the second gets its value:

```
struct Window {
    var int low
    var int high: high >= low

    func #init = (ref self, bool is_wide) {
        if is_wide {
            self.high = 100
            self.low = 0       // OK — 100 >= 0
        } else {
            self.low = 40
            self.high = 60     // OK — 60 >= 40
        }
    }
}
```

Between the two, it can't call a method or function that uses either field.

#### Variable Constraints

A variable's constraint is checked when it is initialized and again on each write. A compound assignment is checked on its result:

```
func process = () {
    var int x: x > 5 = 10     // OK, 10 > 5
    x = 20                    // OK, 20 > 5
    x += 1                    // OK, 21 > 5
    x = 2                     // Error: Constraint not satisfied: x
}
```

A value from an `if`, `switch` or `match` is checked in each arm, and `null` has
nothing to prove:

```
func process = (int n) {
    var int x: x > 5 = 10
    x = n                         // Error: Constraint cannot be verified: x
    x = if n > 5 -> n else -> 6   // OK — each arm proves it
}
```

#### Constraints and `ref`

A constraint on a `ref` parameter is checked at the call, and again at every
write in the body, so the caller gets back a value that still satisfies it. A
constrained variable or field can only be passed by `ref` to a parameter whose
constraint is at least as strict:

```
func reset = (ref int n) {
    n = 0
}

func raise = (ref int n: n > 5) {
    n = 10
}

func run = () {
    var int x: x > 5 = 6
    raise(ref x)      // OK
    reset(ref x)      // Error: Constraint cannot be verified: x
}
```

A trait's field can be written through the trait, so when a type's `var` field has
a constraint, the trait has to declare the same one. In the other direction, a constraint
on a trait's field has to be on every type's field, so it is a fact when the field is read
through the trait.

#### Result Constraints

A constraint on the `out` type is a promise about the result. In it, `out` names
the result. Every `return` must prove the constraint, just as an argument must
prove its parameter's, and callers can then rely on it:

```
func clamp = (int[] xs: xs.length > 0, int n, out int: out >= 0 && out < xs.length) {
    if n >= 0 && n < xs.length {
        return n       // OK — the guard proves it
    }
    return 0           // OK — xs isn't empty
}

func pick = (int[] xs: xs.length > 0, int n, out int) {
    return xs.at(clamp(xs, n))   // OK — clamp promises an index
}
```

```
func clamp = (int[] xs, int n, out int: out >= 0 && out < xs.length) {
    return n           // Error: Return constraint cannot be verified: out
}
```

A `null` result, or the error of a `T ! E` function, has nothing to prove. When a
trait method has a result constraint, every type that implements the trait must
prove it too.

The bound has to be strict to prove an index. `out <= xs.length` allows
`xs.length` itself, which is one past the last item. It is enough for the end of
a slice, but not for `at`:

```
func half = (int[] xs, out int: out >= 0 && out <= xs.length) {
    return xs.length / 2
}

func middle = (int[] xs, out int) {
    const m = half(xs)
    return xs.at(m)    // Error: Parameter constraint not satisfied: index
}
```

Every path has to return, in any function with a result:

```
func big = (int n, out int) {   // Error: Missing return
    if n > 5 {
        return n
    }
}
```

#### Named Constrained Types

`type` gives a base type and a constraint a name, so the constraint doesn't have
to be repeated. `self` is the value:

```
type Month = uint8: self >= 1 && self <= 12

func quarter = (Month m, out string) {
    return match m {
        case 1..=3 -> "Q1"
        case 4..=6 -> "Q2"
        case 7..=9 -> "Q3"
        case 10..=12 -> "Q4"
    }
}
```

`Month m` means `uint8 m: m >= 1 && m <= 12`, so everything above applies to it. A
`Month` goes anywhere a `uint8` does. The other way, the value has to be proved, by
a literal, a guard or `check`:

```
type Month = uint8: self >= 1 && self <= 12

func set_alarm = (Month m) {
    Console.write("\{m}")
}

func from_input = (int n, uint8 k) {
    set_alarm(5)                        // OK, 1 <= 5 <= 12

    const m = Month.check(n) ?? return  // a Month?, null if n isn't one
    set_alarm(m)

    if k >= 1 && k <= 12 {
        set_alarm(k)                    // OK — the guard proves it
    }
}
```

```
type Month = uint8: self >= 1 && self <= 12

func next = (Month m, out Month) {
    return m + 1       // Error: Return constraint cannot be verified: out
}
```

`check` takes any `int` when the base type is narrower than 64 bits, and the base
type otherwise. There is no `Month(n)`: a value out of range would have to stop the
program. Nor does `n as Month` compile, since a cast checks nothing.

- The base is an integer type, a float type, `string`, or another named type, whose
  constraint is added to: `type Summer = Month: self >= 6 && self <= 8`.
- The constraint compares `self`, or `self.length` for a `string`, with constants,
  using `<`, `<=`, `>` and `>=` joined by `&&`. An integer can also be `!= 0`.
- A parameter, field or variable can add a constraint of its own:
  `Month m: m > 3`.
- It is declared at the top level of a file, and is private to its namespace unless
  it is `pub` or `internal`, like any type. `type` is still a name you can use.

A named type can also be the type of an element: `List<Month>`, `Month[]`,
`Map<string, Month>`, `[Month, int]`, an enum's payload or any other type argument.
Each value is proved where it is put in, and known to be a `Month` where it is read:

```
type Month = uint8: self >= 1 && self <= 12

func add = (ref List<Month> months, uint8 k) {
    months.push(3)
    months.push(k)             // Error: Parameter constraint cannot be verified: value
}
```

- `List<Month>` and `List<uint8>` are different types, and neither can be used as the
  other: something that takes a `ref List<uint8>` could put any `uint8` in it.
- An element can't be borrowed to write to (`for ref m of months`). Use `set`.
- What gives a zero for a missing value (`Map.get`, `var Month[3] ms`) is an error,
  unless zero is allowed. Use `get_or`.
- An element takes 16 bytes, or 24 for a `string`, rather than the base type's size.

A cast, a function type (`func (Month)`) and a variadic parameter can't use one.

#### How Constraints Are Evaluated

Constraints are checked at every use. When the value is a compile-time constant
(an integer or boolean literal, or a `const` variable with a known value), the
compiler evaluates the constraint, and a violation is an error. When the value
is only known at runtime (a parameter or a call result), the compiler must be
able to prove the constraint from the surrounding code: a guard such as
`if x > 0`, a range-for, or the argument's own initializer. Otherwise it rejects
the argument with `Parameter constraint cannot be verified`, and you need to add
the proof:

```
func above_zero = (int x: x > 0) {
    Console.write("\{x}")
}

func run = (int n) {
    above_zero(n)        // Error: Parameter constraint cannot be verified

    if n > 0 {
        above_zero(n)    // OK — the guard proves it
    }
}
```

A failed constraint goes on to say what the compiler knows, and gives values that
fit those facts but break the rule. For `if i >= 0 && i <= xs.length { xs.at(i) }`:

```text
Parameter constraint not satisfied: i
  i >= 0 && i < self.length
  Not known: i < xs.length
  Known: i >= 0, i <= xs.length
  Nothing rules out: i = 0, xs.length = 0
```

When the rule is beyond what the compiler can work out, such as one about a
product of two variables, it says that it couldn't decide.

The compiler can prove facts from these:

- **Guards.** A comparison in an `if` condition holds inside the branch, and so
  does each part of an `&&`. A zero check that always exits proves the opposite
  for the code after it. After `if n == 0 { return 0 }`, `n != 0` holds for
  everything that follows. After `if n != 0 { return }`, `n` is `0`. Any other
  comparison works the same way: `if xs.length < 3 { return }` proves `xs.at(2)`.
- **Both arms.** Inside `else`, the condition is known to be false, so each part
  of an `||` is negated (De Morgan) and `!c` flips to `c`. When exactly one arm
  can fall through (the other always exits), that arm's facts also hold after
  the whole `if`, with or without an explicit `else`.
- **Loops.** A `while` condition holds in the loop body, including each part of
  an `&&` and any null checks. `for i of 0..n` proves `i >= 0 && i < n` in the
  body. After a `while` loop, its condition is false, unless a `break` can leave
  the loop: `while j >= n { … }` proves `j < n` afterwards only when nothing in
  the body breaks out. A fact from before the loop holds in the body only if
  every pass keeps it. A variable the loop never changes keeps all its facts, and
  a counter that only grows by small literal steps stays at or above where it
  started. Anything else must be true again each time the body starts over.
- **Field constraints.** A field declared with `count >= 0` is at least 0 wherever
  it is read (see [Field Constraints](#field-constraints)). The library's lengths
  are declared so. So comparing a saved length against another length is
  enough to prove an index is in bounds:

```
func last = (string[] a, string[] b, out string) {
    var n = a.length
    if n < b.length {
        return b.at(n)   // OK — n >= 0 (length fact), n < b.length (guard)
    }
    return ""
}
```

A counter's starting value proves an index for the first pass only, so bound
it in the loop condition or guard the access:

```
func fill = (int times) {
    var slots = Array<int>.with(0, 4)
    var i = 0
    var left = times
    while left > 0 {
        slots.set(i, left)       // Error: Parameter constraint cannot be verified
        i += 1
        left -= 1
    }

    i = 0
    left = times
    while left > 0 && i < slots.length {
        slots.set(i, left)       // OK — true on every pass
        i += 1
        left -= 1
    }
}
```

The compiler can also prove some index expressions from facts about their parts:

- **Equal lengths.** Inside `if a.length == b.length`, every bound on one length
  applies to the other, so `i < a.length` also proves `i < b.length`. A parameter
  can ask for it (`List<int> b: b.length == a.length`): each call then has to
  prove the lengths equal, with a guard like this one or a contract of its own.
- **Remainder.** `x % n` is below `n` when `n > 0`, and non-negative when
  `x >= 0` too. So `i = (i + 1) % xs.length` keeps an index in range.
- **Not zero.** An integer that is at least 0 and isn't 0 is at least 1. So
  `i == 0 || xs.at(i - 1) == x` verifies for a counter that starts at 0.
- **Mask.** `x & m` with a literal `m >= 0` is in `0..m`.
- **Division.** `e / c` with a literal `c >= 1` is non-negative when `e` is, and
  below `e` when `e > 0` and `c >= 2`. So `xs.at(xs.length / 2)` needs only
  `xs.length > 0`.
- **Midpoint.** `lo + (hi - lo) / c` lies between `lo` and `hi` when
  `0 <= lo <= hi`, and below `hi` when `lo < hi`.
- **Reverse index.** `n - 1 - i` is below `n` when `i >= 0`, and non-negative
  when `i < n`.
- **Sums.** `i + 1` is above 0 when `i >= 0`, and `i + j` is non-negative when
  both parts are, but only if the sum can't overflow.
- **Rows and columns.** `y * w + x` is below `w * h` when `0 <= x < w` and
  `0 <= y < h`, but only if `w * h` can't overflow.

Integers wrap (see [Integer Overflow](#integer-overflow)), so the sum of two
large positive numbers can be negative. The compiler uses a sum or a difference
in a proof only when it knows the result fits the type. It knows that for
lengths, for a counter that starts at a literal and moves by small literal
steps, and for `i + 1` when `i` is below something of the same type. For the sum
of two unknown numbers, bound one by what the other leaves, or check the sum
itself:

```
func at_sum = (int[] xs, int i, int j, out int) {
    if i >= 0 && j >= 0 && i + j < xs.length {
        return xs.at(i + j)    // Error: Parameter constraint cannot be verified
    }
    return 0
}
```

```
func at_sum = (int[] xs, int i, int j, out int) {
    if i >= 0 && j >= 0 && i < xs.length - j {
        return xs.at(i + j)    // OK — i leaves room for j
    }
    const k = i + j
    if k >= 0 && k < xs.length {
        return xs.at(k)        // OK — the sum itself is checked
    }
    return 0
}
```

A product needs its factors bounded, on both sides, by numbers. Without the
first line of this guard, a `w` and an `h` of 2^32 would make `w * h` wrap to 0,
the length of an empty array:

```
func pixel = (int[] px, int w, int h, int x, int y, out int) {
    if w <= 10000 && h <= 10000 &&
        x >= 0 && x < w && y >= 0 && y < h && px.length == w * h {
        return px.at(y * w + x)
    }
    return 0
}
```

Loops keep such facts when every pass does. In a binary search, `lo` only rises
and `hi` only falls, so `mid` is always an index:

```
func lower_bound = (int[] xs, int value, out int) {
    var lo = 0
    var hi = xs.length
    while lo < hi {
        const mid = lo + (hi - lo) / 2
        if xs.at(mid) < value { lo = mid + 1 } else { hi = mid }
    }
    return lo
}
```

A counter that a loop steps by 1 while it is below a limit is at most that limit
afterwards, even if the loop ends early:

```
func first_word = (string s, out int) {
    var end = 0
    while end < s.length && s.at(end) != ' ' {
        end += 1
    }
    view word = s.slice(0, end)     // OK — end <= s.length
    return word.length
}
```

A variable that a loop stores an index in is bounded by whatever bounds both the
index and the starting value, inside the loop and after it:

```
func last_of = (int[] xs, int value, out int: out < xs.length) {
    var found = -1
    for i of 0..xs.length {
        if xs.at(i) == value { found = i }
    }
    return found             // OK — -1 and i are both below xs.length
}
```

Null checks work the same way. `x != null` narrows `x` in the arm where the
test is true, and `x == null` narrows it in the arm where the test is false. One
guard can cover several bindings, and the facts carry into either arm:

```
func above_zero = (int x: x > 0) {
    Console.write("\{x}")
}

func find = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}

func run = (int n) {
    const a = find(n)
    const b = find(n + 1)
    if a == null || b == null || n <= 0 {
        return
    }
    // a, b non-null and n > 0 — every disjunct is false here
    above_zero(n)
    Console.write("\{a + b}")

    if n > 10 {
        Console.write("big")
    } else {
        Console.write("small")   // n <= 10 here
    }

    var i = n
    while !(i <= 0) {
        above_zero(i)            // i > 0 in the loop body
        i = i - 1
    }
}
```

Reassigning a variable drops everything known about it, and so does writing to a
`ref` parameter or passing a variable by `ref`. For an index that no
guard can prove, use the runtime-checked accessors (see
[Indexing](#indexing)).

Constraint expressions support:

- Comparisons: `>`, `<`, `>=`, `<=`, `==`, `!=`
- Logical operators: `&&`, `||`, `!`, and parentheses
- Arithmetic in a comparison: `+`, `-`, `*`, `/`
- Fields, such as an array's `.length`
- Other parameters or fields, by name

The compiler has no way to check anything else, such as `%`, a bitwise operator,
a function call or a test for `null`, so using it in a constraint is an error:

```
func half = (int x: x % 2 == 0, out int) {   // Error: Constraint can't be checked
    return x / 2
}
```

A constraint can use arithmetic that a guard can't prove. `x * 2 < 10` is
checked for a constant, but an unknown `n` can't be passed even inside
`if n * 2 < 10`. Write `x < 5` instead.

#### Length Effects

A function that changes the length of its receiver, or of a `ref` parameter,
declares the change in its `out` contract. That way callers keep what they know
about the length across the call. A term shaped like an assignment is an effect.
A boolean term is a condition on the result.

- `out: self.length += 1`: grows by at least 1 (`push`)
- `out T: self.length -= 1`: shrinks by at most 1 (`pop`)
- `out: self.length += 0`: never shrinks (`set`)
- `out: self.length = n`: becomes `n` (`truncate`)
- `out: xs.length -= 1`: the effect on a `ref` parameter `xs`

With `+= k` and `-= k`, the length afterwards is at least the old length plus or
minus `k`, and it may be any amount higher. At the call site, every lower bound
on the length shifts by `k` and every upper bound is dropped. After a shrink, a
value that was below the old length is only known to be that much closer to the
new one: `i < xs.length - 1` becomes `i < xs.length`, and `i < xs.length` becomes
`i <= xs.length`. A `ref self`
method or `ref` parameter that declares no effect may change any of its fields
by any amount, so everything known about its fields is dropped. An effect speaks
only for the field it names: facts about the others are dropped too. `out` with
no return type (`out:`) carries only effects.

Effects work on any integer field, not just `length`. A container that counts
with `self.extent` declares `out: self.extent += 1`, and facts from its
constraints (`i < self.extent`) survive the call.

A `const` field never changes after construction, so no call affects what is
known about it. A `readonly` field changes only through a function that declares
the change. So a call that declares no effect on it keeps the caller's facts
about it. This covers the receiver's or parameter's own `readonly` fields, not
ones nested deeper, like `self.items.cap`. A function that changes a `readonly`
field without declaring it is an error. So if you make a counter `readonly`,
only the methods that declare a change to it affect what the caller knows:

```
mv struct Pool {
    readonly size = 0

    pub func touch = (ref self) {
    }

    pub func reset = (ref self, out: self.size = 0) {
        self.size = 0
    }

    pub func get = (self, int i: i >= 0 && i < self.size, out int) {
        return i
    }
}

func run = () {
    var p = Pool()
    if p.size > 0 {
        p.touch()
        Console.write("\{p.get(0)}")   // OK — touch declares no change to size
        p.reset()
        Console.write("\{p.get(0)}")   // Error: Parameter constraint not satisfied
    }
}
```

```
mv struct Bag {
    mv items = List<int>()

    pub func add_two = (ref self, int a, int b, out: self.items.length += 2) {
        self.items.push(a)
        self.items.push(b)
    }
}

func run = () {
    var bag = Bag()
    if bag.items.length > 0 {
        bag.add_two(1, 2)
        Console.write("\{bag.items.at(2)}")   // OK — the length is > 2 now
    }
}
```

The compiler checks the body against the declaration. Every path to a return
must change the length by at least the declared amount. Paths that panic don't
count. Calls inside the body count their own declared effects, and a `ref` call
that declares none may change the length by any amount. A `= e` effect requires
every path to end with the length set to `e`:

```
mv struct Bag {
    mv items = List<int>()

    pub func add = (ref self, int a, out: self.items.length += 2) {
        self.items.push(a)
        if a > 0 {
            self.items.push(a)
        }
    }   // Error: Length effect not met — only grows by 1 on some path
}
```

#### Returned Fields

A method that returns one of its receiver's fields can say so in its `out`
contract: `out int: out == self.count`. A call then counts as that field when
constraints are checked, so a guard or loop bound on the call proves constraints
on the field. The body must return exactly that field:

```
mv struct Shelf {
    mv items = List<int>()

    pub func size = (self, out int: out == self.items.length) {
        return self.items.length
    }

    pub func get = (self, int i: i >= 0 && i < self.items.length, out int) {
        return self.items.at(i)
    }
}

func show = (Shelf s) {
    if s.size() > 0 {
        Console.write("\{s.get(0)}")   // OK — size() is items.length
    }
}
```

`LinkedList.length()` and `Tree.length()` declare this, so
`for i of 0..ll.length()` can read `ll.at(i)`.

### Reference Types

Prefix any type with `ref` to make it a reference type:

```text
ref int       // reference to an int
ref Character // reference to a Character struct
ref Node?     // nullable reference to a Node
```

A `ref` type holds a pointer to a value instead of the value itself. It lets functions change the caller's variables, and lets structs link to other structs.

#### Reference Parameters

A function can take a parameter by reference with `ref`. The caller must also write `ref` at the call site, so the change is visible there:

```
func make_five = (ref int x) {
    x = 5
}

var num = 1
make_five(ref num)
// num is now 5
```

Leaving out `ref` at the call site is a compile error:

```
make_five(num)  // Error: Missing 'ref' keyword for ref parameter 'x'
```

So is using `ref` for a parameter that isn't `ref`:

```
func print = (int x) {
    Console.write("\{x}")
}
print(ref 5)   // Error: Unexpected 'ref' keyword for non-ref parameter 'x'
```

You can't pass a `const` value to a `ref` parameter, because the function may
change it. Declare the variable with `var`:

```
const fixed = 1
make_five(ref fixed)   // Error: Cannot pass const 'fixed' to ref parameter 'x'

var mutable = 1
make_five(ref mutable) // OK — mutable is now 5
```

A `ref T?` parameter can set the caller's variable to `null`, so the variable
has to be declared `T?`:

```
func clear = (ref int? x) {
    x = null
}

var int? maybe = 5
clear(ref maybe)       // OK — maybe is now null

var count = 5
clear(ref count)       // Error: Cannot pass 'count' to ref parameter 'x': it can be set to null, so it needs to be declared nullable
```

A `ref` array parameter reaches the caller's elements, not the variable holding
the array, so it can't be given a whole new one:

```
func reset = (ref int[] xs) {
    for i of 0..xs.length {
        xs.set(i, 0)   // OK — the caller sees it
    }
    xs = [0, 0]        // Error: 'xs' can't be given a whole new array
}
```

#### Declared Field Effects

A `ref self` method can declare which fields of its object it may replace, as a
set in braces after `self`. The compiler checks the method body against this
declaration. A call then invalidates only borrowed values taken through the
declared fields. Borrows taken through other fields stay valid.

```
mv struct Stats {
    var int hits
}

mv struct Item {
    var int weight
    mv Box<Stats> stats

    func rebalance = (ref self { stats }) {
        self.stats = mv Box<Stats>(mv Stats(0))
    }

    func touch = (ref self {}, int by) {
        self.weight = self.weight + by   // value-type fields never need declaring
    }
}

var item = Item(1, mv Box<Stats>(mv Stats(2)))
var s = item.stats        // borrow rooted at item, via stats
item.touch(1)                        // declared: {} — s stays live
item.rebalance()                     // declared: { stats }
Console.write("\{s.hits}")          // Error: borrow 's' was invalidated
```

List the fields inside the braces (`{ stats, cache }`). The empty set `{}` means
no field is replaced, though the body can still write value-type storage. A
`ref self` method with no set may replace anything, so every borrow taken from
the object is invalidated. Plain `self` is read-only and has nothing to declare.

Only `self` can have a set. A `ref` parameter may replace anything in what it is
passed, so the call invalidates every borrow taken from the argument. To keep
those borrows, make the function a method and declare what it replaces:

```
func adjust = (ref Item item) {
    item.touch(1)
}

var item = Item(1, mv Box<Stats>(mv Stats(2)))
var s = item.stats
adjust(ref item)
Console.write("\{s.hits}")          // Error: borrow 's' was invalidated
```

A function that only reads its argument doesn't need `ref`. A plain parameter
lends the argument read-only, and the call invalidates nothing. The compiler
warns about a `ref` parameter that could be a plain one.

The method body is checked against three rules:

1. A write to a field (`self.stats = ...`) must target a declared field, unless
   the field is pure value storage (an `int`, or any field with no heap data
   inside).
2. Calling a mutating method on a field (`self.stats.recount()`), or passing it
   to a `ref` parameter, requires that field to be in the set.
3. Calling another `ref self` method on `self` requires that method's set to be a
   subset of yours. A method with a set can't pass `self` to a `ref` parameter,
   which may replace anything.

```
mv struct Shelf {
    mv Box<Stats> stats

    func bad = (ref self {}) {
        self.stats = mv Box<Stats>(mv Stats(0))
    }
}
// Error: 'bad' declares an empty field set, but the body writes self.stats
```

A trait method's declaration carries its set, and calls through the trait type
use it. A method that implements it must declare a subset of the trait's set. A
wider set is rejected at the method's declaration.

#### One Object, Two Parameters

You can't pass one object to two parameters if the function could free something
through one of them while reading through the other. The order of the arguments
doesn't matter. A method's receiver counts as an argument, and so does a field
of the same object:

```
func move_in = (ref Item item, Item from) {
    item.stats = mv Box<Stats>(mv Stats(from.weight))
}

var item = Item(1, mv Box<Stats>(mv Stats(2)))
var other = Item(5, mv Box<Stats>(mv Stats(6)))
move_in(ref item, other)
move_in(ref item, item)
// Error: Aliasing: 'item' passed as both 'item' and 'from'
```

A method that declares a [field set](#declared-field-effects) can share its
object with a plain parameter:

- One with an empty set replaces nothing, so it can be passed its own object.
- You can pass it a part of its object if the set doesn't name that part.

You can also pass a System method its own receiver as a plain argument
(`x.add_to(x, y)`).

A `string` counts as an object here, because assigning to it frees the old text.
A slice, or an element that owns memory, is part of the object it came from, so
the same rule applies to it:

```
func grow = (ref List<int> list, view int part) {
    list.push(part.length)
}

var xs = List<int>()
var ys = List<int>()
grow(ref xs, ys.slice(0, 0))
grow(ref xs, xs.slice(0, 0))
// Error: Aliasing: 'part' points into 'xs', which 'list' may change or free
```

### Range Types

A range produces an array of the integers from `start` up to, but not including, `end`:

```
const range = 0..10     // [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
```

### Struct Types

A struct is a user-defined type with fields and methods:

```
pub struct Point {
    pub var int x
    pub var int y

    pub func add = (self, Point other, out Point) {
        return Point(self.x + other.x, self.y + other.y)
    }
}
```

To construct a struct, call its name like a function. The compiler generates an `#init` with a parameter for every field that has no default value:

```
const point = Point(5, 10)
```

#### Readonly Fields

A `readonly` field can be read wherever it is visible, but only the declaring
struct's own methods can assign it, including methods in its `extend` blocks:

```
struct Counter {
    readonly count = 0

    func bump = (ref self, out: self.count += 1) {
        self.count = self.count + 1
    }
}

var c = Counter()
c.bump()
Console.write("\{c.count}")   // 1
```

A method that changes a `readonly` field declares the change in its `out`
contract (`out: self.count += 1`, `out: self.count = 0`; see [Length
Effects](#length-effects)). A function that calls such a method on a `ref`
parameter declares it too. This way a signature alone tells you which calls
leave facts about the field intact.

The library's containers are the exception. A function that pushes to
a `ref List<int>` doesn't have to declare that `length` changes, so a call that
declares nothing may have changed it, as for a `var` field.

Writing a `readonly` field from outside its type is an error. So is swapping a
value into it, or passing it to a `ref` parameter there, since the function
could write it:

```
struct Counter {
    readonly count = 0
}

var c = Counter()
c.count = 5
// Error: Cannot assign to readonly field 'count' from outside Counter
```

A container's `length` or `count` is `readonly`, since an index is checked
against it: use `push`, `pop` or `clear` instead of `xs.length = 0`.

This covers the field's whole value. From outside the declaring type, you can't
assign a field nested inside a `readonly` one (`s.tally.n = 0`) or call a
mutating (`ref self`) method on it. You can still read it and call its
non-mutating methods:

```
struct Tally {
    var n = 0

    func add = (ref self) {
        self.n += 1
    }
}

struct Scores {
    readonly tally = Tally()

    func record = (ref self) {
        self.tally.add()
    }
}

var s = Scores()
s.record()
Console.write("\{s.tally.n}")   // 1
s.tally.add()
// Error: Cannot call mutating method 'add' on readonly field 'tally' from outside Scores
```

A `const` field, by contrast, can't be changed anywhere, even inside its own
type.

### Initializers

An initializer must set every field that has no default value, and it can set `const` fields. Like any method, `#init` declares its receiver: `ref self` when it writes fields (the usual case), or plain `self` when it doesn't. Leaving out the receiver is an error.

```
pub struct Point {
    pub var int x
    pub var int y
    pub var int sum

    func #init = (ref self, int x, int y) {
        self.x = x
        self.y = y
        self.sum = x + y
    }
}
```

### Destroy Functions

If a struct has a `#destroy` function, it runs automatically when the struct
goes out of scope. `#destroy` takes only its receiver (`self`, or `ref self` if
it clears fields), which is required. You can't call it yourself.

A struct with `#destroy` must be an `mv struct`, so it has a single owner. On a
copyable struct, the destructor would run once per copy and release the same
resource each time. The compiler rejects this and tells you the fix.

```
pub mv struct Transaction {
    pub var int handle

    func #init = (ref self, int handle) {
        self.handle = handle
    }

    func #destroy = (self) {
        // automatically runs when the Transaction goes out of scope
    }
}
```

To destroy a value before its scope ends, discard it: `_ = expr` (or the
longer `var _ = expr`) takes ownership of the value and runs its `#destroy`
right after the statement. This is how a value moved out of a collection, or
a binding that is no longer needed, is released early:

```
var list = List<Transaction>()
list.push(Transaction(1))
list.push(Transaction(2))
_ = list.remove_at_or_panic(0)   // Transaction 1 is destroyed here

var t = Transaction(3)
_ = mv t                         // Transaction 3 is destroyed here; t is moved
```

A statement whose call returns an owned value that is not bound is discarded
the same way. A nested block (`{ ... }`) also ends its declarations' lifetime
at its closing brace.

A `#destroy` can't read the struct's `view` fields, directly or through a method
it calls. Variables are destroyed in the order they were declared, so what a view
points into may already be freed:

```
mv struct Logger {
    view string name

    func #destroy = (self) {
        Console.write_line("closing \{self.name}")
        // Error: '#destroy' reads the view field 'name'
    }
}
```

Keep an owned copy (`mv string name`) of anything `#destroy` needs.

### Consuming Methods (`mv self`)

A method that declares `mv self` takes ownership of its receiver: calling it
moves the value into the call, exactly like passing it as an `mv` argument.
The receiver can't be used afterwards, and the method destroys it at its exit
(unless it moves it on — returning it, or one of its fields).

```
mv struct Builder {
    mv string text

    func into_text = (mv self, out string) {
        return mv self.text
    }
}

const b = Builder("hello".to_string())
const s = b.into_text()   // b is moved into the call
// b.into_text()          // Error: b was moved
```

Only an owner can give a value away: a borrowed receiver (a bare or `ref`
parameter, a `ref` binding, or `self` in a method that doesn't take
`mv self`) can't call a consuming method, and neither can an element still in
its container (remove it first). The same goes for passing a borrowed value
whole to an `mv` parameter.

An owner can also move a single field out — a **partial move** — with
`mv value.field`. The rest of the value is freed as usual, without the field;
afterwards the moved field and the value as a whole can't be used, though its
other fields can:

```
mv struct Parts {
    mv string head
    mv string tail
}

func take_head = (mv Parts p, out string) {
    const head = mv p.head     // p.tail is still freed when p goes out of scope
    return head
}
```

A partial move is allowed on a local, an `mv` parameter or a consuming
method's `self`, in the block that declares it (not inside a branch or loop
nested in that block), and only for a type without a `#destroy` — that
`#destroy` would run on a value missing a field. A type with a `#destroy` is
taken apart in one of its finishers, where `#destroy` doesn't run. Elsewhere,
move a field out with `mv value.field swap <replacement>`.

### Finishers (`final func`)

A finisher is a consuming method that **ends** the value: once it has run,
the type's `#destroy` does not (the fields it didn't move out are still
freed). Its receiver is a plain `self` — `final` already says the value is
consumed. Use finishers when a value must end in one of several deliberate
ways, such as a transaction that is committed or rolled back:

```
pub mv struct Transaction {
    var int handle

    final func commit = (self) {
        // write the changes
    }

    final func rollback = (self) {
        // undo the changes
    }
}

func transfer = (bool ok) {
    const t = Transaction(1)
    if ok {
        t.commit()
    } else {
        t.rollback()
    }
}
```

A type with finishers and **no** `#destroy` has no implicit ending, so every
value of it must be finished — or moved on (returned, passed as `mv`, or
discarded on purpose with `_ = mv t`) — on every path before it goes out of
scope, returns, or leaves a loop by `break`/`continue`. Forgetting is a
compile error:

```
func forget = () {
    const t = Transaction(2)
}   // Error: 't' must be finished with commit() or rollback() before it goes out of scope
```

So is reading a field of such a value, or calling a method on it, right where a call
makes it (`begin().handle`), as nothing would have it afterwards. Keep it in a variable,
or finish it there (`begin().commit()`).

A type with finishers **and** a `#destroy` gets both: finishing is optional,
and a value that isn't finished is destroyed as usual.

A struct can hold a value that must be finished if its own finishers move it
out and finish it. Such a struct has finishers and no `#destroy`, so it must
be finished too:

```
pub mv struct Session {
    mv Transaction tx

    final func close = (self) {
        const tx = mv self.tx
        tx.commit()
    }
}
```

A `List` can hold values that must be finished, and then the list must be
emptied: take it with a [`for mv` loop](#for-loop) and finish
each value in the body, or move it on. Leaving that loop early is an error, and so
are methods that could drop an element unfinished, such as `clear` and `set`
(`pop` and `remove_at` are fine, as they hand the value to you):

```
func commit_all = (mv List<Transaction> open) {
    for mv t of open {
        t.commit()
    }
}
```

A value that must be finished can't be replaced (`t = Transaction(3)`) before it
is finished. For now it can't be an element of an array or another container,
nullable, or captured by a closure, because nothing could finish it there.

### Owning Structs

An `mv struct` has a single owner. Binding one moves it instead of copying it,
and declaring it `mv` is what makes it own things, whatever its fields are. A
struct with `#destroy` must be declared this way. Its heap resources (a
`Box<T>`, a `List<T>`, an OS handle) live exactly as long as the binding that
owns them, and `#destroy` runs when the scope ends.

```
mv struct Config {
    mv string name
}

var c = Config("x")
mv c2 = c        // transfer: c is invalid afterwards
var c3 = c.copy()  // deep copy: c stays valid
var c4 = c         // Error: cannot copy 'Config' by value — use 'mv' or .copy()
```

An `mv struct` has a `copy()` when each of its fields can be copied. One whose
fields are all plain values (`var int id`) has one too, unless it has a `#destroy`
or a [finisher](#finishers-final-func): ending the same thing twice would be a bug.

Construction, methods (`ref self` for mutation), and `#destroy` follow the usual
struct rules.

Function parameters of every type are **read-only by default**. `ref` borrows a
value mutably, and you write it at the call site too. `mv` transfers ownership.

A `mv string` parameter takes ownership of the buffer:

- The function frees it on exit, and `field = mv p` stores it without copying.
- The caller's `mv` argument can't be used afterwards.
- A literal is copied into an owned string at the call.
- A plain `string` parameter is only borrowed, so there is nothing to transfer
  from it. Pass `s.copy()`.

Constructors are the exception: their `mv string` parameters copy the string
into the owning field.

To share a value within a scope, say so at the binding. For a heap value, that
means aliasing its `Box`:

```
mv struct Node {
    var int value
}

var p = Box<Node>(Node(10))
ref Box<Node> q = p    // alias: owner defers its free; both names see writes
q.value = 99           // p.value is now also 99 — one instance, two names
```

A `ref` binding is an alias, not an owner. To change the value through it, the
source must be a `var`. You can't transfer ownership through it, so move the
owner instead. Assigning to the alias re-points it: after
`q = Box<Node>(...)`, `q` stops being an alias and owns the new value, while
`p` still owns the old one. Making a plain `var` copy of an aliased source is a
compile error. Use `ref` to share, `mv` to transfer, or `.copy()` for an
independent copy.

See [Move-Only Structs](#move-only-structs) for the field rules, the check on
copyable structs, `Box<T>`, and how nullable values work.

### Copies, Moves and Borrows

There are two rules.

- **Reads are free.** A bare argument, an element or field read, or a capture
  from a temporary needs no decision from you, and the source stays valid.
- **Creating a new owner from an existing value is spelled out.** For a binding,
  an assignment, a store into an owning field, or a `mv` parameter, write `mv`
  to transfer or `.copy()` to duplicate. After `mv`, using the source again is a
  "used after mv" error.

A fresh temporary (a constructor call, a literal, or a call result) moves in
automatically, since it exists only to initialize something. For an owning type,
an element read is not a temporary: `list.at(0)` names the slot. To own it,
write `.copy()`, or bind the slot in place with `ref`. A chained read such as
`list.at(0).m.copy()` copies only the part it reaches.

The table shows what each operation does for each kind of type, including which
types can be copied at all. When the compiler rejects a silent copy of an owning
value, the error message names the fix.

| Type                                                | Binding / assignment — creates an owner                                                                      | Argument pass — a read unless the parameter spells `mv`                                                  | Lambda capture — taken once, at creation                    | Destructure / element read                                                                                                                                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scalars (`int`, `float`, `bool`, `char`)            | copy                                                                                                         | copy                                                                                                     | copied at capture — a later write to the source is not seen | copies out                                                                                                                                                                                     |
| `string`                                            | move only: `mv t = s`, or `t = s.copy()`                                                                     | bare copies; a `mv string` parameter + `mv s` takes ownership                                            | moved — the donor is invalidated                            | needs `mv` / `.copy()` when the source outlives the read, or `view` to borrow; `.at(i)` lends the element (`ref out`)                                                                          |
| copyable `struct` (value-only tuples, anon structs) | copies the fields                                                                                            | copy                                                                                                     | copied at capture                                           | binds views into the source                                                                                                                                                                    |
| `mv struct`, `mv enum`, owning tuple                | move only: `mv`, or `.copy()` where the type has one                                                         | bare is a read-only borrow; `mv` transfers and invalidates the donor                                     | moved — the donor is invalidated                            | owning fields need `mv` (or `.copy()` the base first); a temporary right-hand side moves implicitly; an element read (`a.at(i)`, `list.at(i)`, `map.get_or_panic(k)`) needs `.copy()` or `ref` |
| `Box<T>`                                            | move only: `mv t = b`                                                                                        | no bare form — the parameter itself spells `mv` (transfer) or `ref` (alias)                              | moved — the donor is invalidated                            | — (field access is transparent through the box)                                                                                                                                                |
| Array (`T[]`)                                       | fixed-size: copy; `Array<T>` or built at run time: move only, `mv b = a` or `b = a.copy()`                   | passes (the parameter is const — mutation needs `ref`); a `mv` parameter + `mv xs` hands the buffer over | banned — arrays are heap-backed                             | `.at(i)` copies the element out                                                                                                                                                                |
| `ref` (an alias to a heap instance)                 | aliases a `Box<T>` held in a `var` — both names see writes; no ownership through it (`mv` the owner instead) | only into a `ref` parameter, `ref` spelled at the call site — writes land in the caller's variable       | banned — borrowed references are not owned                  | —                                                                                                                                                                                              |
| `view` (a borrowed slice)                           | re-binds the borrow                                                                                          | only into a `view T` parameter — `.to_string()` materializes an owned copy for `T`                       | banned — views are borrowed slices                          | —                                                                                                                                                                                              |
| Closure / func value                                | moves implicitly — the donor is invalidated; no `mv` spelling                                                | passes (the donor keeps it)                                                                              | moved — the donor is invalidated                            | —                                                                                                                                                                                              |

- **A bare argument is a read.** It never changes who owns the value, so the
  caller's variable stays valid. A plain parameter acts like a `const` inside
  the function: it is read-only and never takes the caller's value. That's why
  you have nothing to decide at a bare call site. A `const` or `var` binding, on
  the other hand, declares an owner, which frees or replaces its value. `ref`
  and `view` bindings borrow, just like the matching parameter forms. So
  `f(config)`, `c.name`, and `xs.at(i)` never copy or invalidate anything.
  `Box<T>` is the deliberate exception: a bare `Box` parameter wouldn't say who
  owns the value inside, so you must write `mv` or `ref`.
- **Destructuring without `mv` binds views** of value fields. Owning fields need
  `mv`, or a read from a `.copy()`. Named structs, anonymous structs, and tuples
  all follow this rule (see [Destructuring](#destructuring) and
  [Move Destructuring](#move-destructuring-and-literal-transfers)).
- **Closures capture once, when they are created** (see
  [Anonymous Functions (Lambdas)](#anonymous-functions-lambdas)). Owning values
  move in, and the original can't be used afterwards. Arrays and views can't be
  captured at all.

#### Returned Ownership (`out`, `mv out`, `ref out`)

A function's return slot says who owns what it returns, just as a parameter's
mode does for what it receives. Callers only need the signature, never the body:

| Return slot | The caller gets                     | The body may return                                                                                                  |
| ----------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `out T`     | an owned value (it frees it)        | anything — a borrowed string or literal is copied on the way out; an owning struct needs `.copy()`, as anywhere else |
| `mv out T`  | an owned value moved out of storage | a value it owns                                                                                                      |
| `ref out T` | a borrow of `self` or a parameter   | storage reached from `self` or a parameter, a `ref out` call on it, or a literal                                     |

The container accessors (`at`, `at_or`, `first`, `get`, `get_or`, …) return
`ref out`, so reading an element lends the slot instead of copying it. Storing
through an accessor (`xs.at(i) = v`, `buf.load(i) += 1`, `m.get(k) = v`) calls
the container's `set`. If the container has no matching `set`, it's an error.
Passing an accessor call to a `ref` parameter (`bump(ref xs.at(i))`) is also an
error, since the function would change a copy.

```
mv struct Shelf {
    mv titles = List<string>()

    func first = (self, ref out string) {
        return self.titles.at_or(0, "none")   // lends the element: no copy
    }

    func label = (self, out string) {
        return self.titles.at_or(0, "none")   // a copy (warns: see below)
    }
}
```

A `ref out` result is tied to the storage it came from. Changing the owner
invalidates it, so fetch it again, or `.copy()` it to keep it:

```
func first_then_add = (ref Shelf s, out string) {
    const first = s.first()
    s.titles.push("more")
    return first        // Error: Borrow 'first' was invalidated by a mutation of its owner of 's'
}
```

When every `return` in the method gives the same field of `self`, only a change to that
field ends the borrow. Changing another field doesn't.

A `ref out` body that returns a new value is an error, since nothing would free
it:

```
mv struct Shelf {
    mv titles = List<string>()

    func joined = (self, ref out string) {
        return self.titles.at_or(0, "") + "!"   // Error: 'joined' is declared 'ref out' but returns a new value here
    }
}
```

A `ref out` function may lend any of its arguments (`at_or` lends its
fallback), so a temporary argument (`xs.at_or(5, a + "!")`) lives until the end
of the block that contains the call. You can't re-point a borrowing variable
from an outer block at such a result (`.copy()` it instead), and a `ref out`
body can't pass a temporary argument through. Assigning the result to a variable
or field that owns its string copies it.

If a function returns a `ref out` call through a plain `out T`, you get a
warning with a quick fix that adds `ref`. The code works, but it returns a copy
of what you most likely meant to lend.

### Generic Structs

A struct can declare type parameters with `<T>`. The compiler generates a
separate type for each set of type arguments (`List<int>` becomes `List_int`),
so generic code needs no runtime type dispatch. `T` exists for compile-time type
checking.

```
pub struct List<T> {
    var length = 0
    var capacity = 0
    var T elem

    pub func push = (ref self, T value) {
        self.elem = value
    }
    pub func pop = (self, out T) {
        return self.elem
    }
}
```

To create a generic struct, give the type arguments in the constructor call:

```
var numbers = List<int>()
numbers.push(42)
const top = numbers.pop()
```

A type argument can be nullable or an array, and the generic keeps the `?` or
`[]`. A `List<int?>` accepts `null`, and its elements read back as `int?`. This
works for every generic: structs, functions, and enums (`Option<int?>`).
Nullable keys work too: in a `Set<int?>` or a `Map<string?, V>`, `null` is one
more key, distinct from `0` or `""`.

```
var scores = List<int?>()
scores.push(90)
scores.push(null)                    // no score yet
const second = scores.at_or_panic(1) // an int?, null here
Console.write_line("\{second ?? 0}")

var batches = Channel<int[]>()
batches.send([1, 2, 3])
const batch = batches.receive() !! [0]   // an int[]
Console.write_line("\{batch.length}")

var seen = Set<int?>()
seen.add(0)
seen.add(null)                       // a second key, not a duplicate of 0
Console.write_line("\{seen.length}") // 2
```

You can use type parameters in:

- Field types
- Parameter types
- Return types (`out T`)

Inside the struct body, a type parameter matches any concrete type during type checking. At the call site, the type argument (`<int>`) ensures the correct types are used.

Each instantiation is its own type, so you can't pass a `List<float>` where a
`List<int>` is expected. This holds even for a type parameter that no field
uses. You can use such a marker type to keep values with the same layout apart,
such as points in two coordinate spaces:

```
struct World { }
struct Screen { }

struct Point<Space> {
    var float x
    var float y
}

func to_screen = (Point<World> p, out Point<Screen>) {
    return Point<Screen>(p.x * 2.0, p.y * 2.0)
}

const world = Point<World>(1.0, 2.0)
const screen = to_screen(world)
const again = to_screen(screen)
// Error: Type mismatch in param: Point<Screen> (expected Point<World>)
```

Inside a generic body, `T()` **constructs** the type bound to `T`. A struct gets
its default constructor, and a scalar gets its zero value (`int` → `0`, `float`
→ `0.0`, `bool` → `false`, `string` → `""`). This works with `out T` returns:

```
mv struct Item {
    var n = 0
    mv label = ""
}

func default_of<T> = (T seed, out T) {
    var value = T()
    return value
}

func first_push<T> = (ref StableList<T> list, T seed) {
    var item = T()
    list.push(mv item)
}
```

A call binds the type parameters from its arguments, so you rarely write them.
A function argument helps too: a lambda takes its parameter types from the other
arguments, and its result gives the last type parameter here:

```
func map_all<T, U> = (List<T> values, func (T value, out U) convert, out List<U>) {
    var converted = List<U>()
    for value of values {
        converted.push(convert(value))
    }
    return converted
}

var sizes = List<int>()
sizes.push(3)

const labels = map_all(sizes, (n) => "\{n} cm")          // List<string>
const doubled = map_all(sizes, (n) => n * 2)             // List<int>
const spelled = map_all<int, bool>(sizes, (n) => n > 2)  // List<bool>
```

A lambda with a `{ }` body doesn't infer its result, so write its `out` type. A
type parameter bound by a function's result can't be nullable or an array. If
nothing binds a type parameter, you get an error asking for the type arguments.

A generic is checked again for each type it is used with. Passing a plain `T` parameter
on to an `mv` one would empty the caller's variable if `T` is an `mv struct`, so using
it with one is an error:

```
mv struct Bag {
    mv List<int> items = List<int>()
}

func add<T> = (ref List<T> xs, T value) {
    xs.push(value)             // Error: for Bag, missing 'mv' keyword for mv parameter
}

func run = () {
    var bags = List<Bag>()
    add(ref bags, Bag())
}
```

Declare it `mv T value` and pass `mv value`, which works for every `T`.

### Generic Methods

A method can declare its own type parameters after its name, in addition to the
struct's. Each call binds them from the written type arguments
(`p.map<string>(f)`), else from the arguments (including a lambda's parameter
and return types), else from the expected type. The compiler generates one copy
of the method for each binding:

```
mv struct Pair<T> {
    var T first
    var T second

    pub func map<U> = (self, func (T, out U) f, out Pair<U>) {
        return Pair<U>(f(self.first), f(self.second))
    }

    pub func fold<A> = (self, A start, func (A, T, out A) f, out A) {
        return f(f(start, self.first), self.second)
    }
}

const p = Pair<int>(3, 4)
const doubled = p.map((int x, out int) => x * 2)
const total = p.fold(0, (int acc, int x, out int) => acc + x)
const same = p.map<int>((int x, out int) => x)
```

If nothing binds a type parameter, you get an error asking for the type arguments:

```
struct Maker {
    var n = 0

    pub func make<V> = (self, out V?) {
        return null
    }
}

const m = Maker()
m.make()    // Error: Cannot infer 'V' for generic method Maker.make
```

### Trait Bounds

A type parameter can require traits: `<T: Stringable>`, joined with `+` for more
than one. A type argument that doesn't conform is an error where the generic is
used, not somewhere inside it:

```
func describe<T: Stringable> = (T value, out string) {
    return "<" + value.to_string() + ">"
}

struct Point {
    var int x
}

const five = describe(5)
const p = describe(Point(1))
// Error: Type argument 'Point' does not conform to bound 'Stringable' for type parameter 'T' of describe
```

Structs, functions and methods can have bounds, and a type parameter without one
takes any type.

A function or method with a bound has its body checked against its bounds, even
if nothing calls it. The body can use what the bounds provide and nothing else
that depends on the type, so changing the body can't break a caller whose types
conform:

```
func same<T: Equatable> = (T a, T b, out bool) {
    return a == b
}

func before<T: Equatable> = (T a, T b, out bool) {
    return a < b    // Error: No operator < defined for type T ('T' is only known to be Equatable)
}
```

A bounded type can always be an `mv struct`, so the body can read a value or move
it, but not copy it. To return or store a parameter, take it as `mv`, or add
`Copyable` and call `.copy()`. For a type such as `int`, `.copy()` is just the
value:

```
func larger<T: Comparable + Copyable> = (T a, T b, out T) {
    if a > b {
        return a.copy()
    }
    return b.copy()
}

func either<T: Comparable> = (mv T a, mv T b, out T) {
    if a > b {
        return a
    }
    return b
}

func first<T: Comparable> = (T a, T b, out T) {
    return a    // Error: cannot transfer ownership out of parameter 'a'
}
```

Bounds are joined with `+`. A comma starts the next type parameter, so
`<T: Comparable, Copyable>` is an error.

The body of a function with no bounds is checked for each type it is called
with instead. A `pub` one that orders values of an unbounded type parameter
(`a < b`) gets a warning, because its callers can't see that it needs an order:
declare `T: Comparable`.

- `Comparable` is met by every type that `<` orders, with nothing to declare:
  numbers, `char`, `string`, and structs with [`#op_cmp`](#operator-overloading).
  `Equatable`, `Hashable` and `Stringable` have to be declared.
- `Copyable` is met by every type that can be copied, also with nothing to
  declare: numbers, `string`, enums, plain structs, and an `mv struct` with a
  deep `copy()`. Arrays and nullables don't meet it.
- A trait that takes type arguments, such as `Iterable<T>`, can't bound a
  function's type parameter.

### Anonymous Structs

An anonymous struct is an inline set of named fields written `[ field = value, ... ]`. It has no declared name; the compiler generates one. Literals with the same field names and types share that type, whatever order the fields are written in.

#### As standalone values

When used as a value, an anonymous struct becomes a real struct, so you can read its fields and destructure it like any other:

```
const p = [ name = "bob", age = 5 ]
Console.write("\{p.name} \{p.age}")    // bob 5

const box = [ width = 3, height = 4 ]
var [width, height] = box                 // destructure by field name
Console.write("\{width * height}")       // 12
```

Its type is inferred from the literal and has no name you can write. So you can use an anonymous struct only where the type can be inferred: a `const` or `var` initializer, a reassignment, or a return value. It doesn't convert to a named struct. To build a named struct, call its constructor.

#### Overriding fields on construction

A struct literal can start from a base expression with `..` and then override fields by name. The base runs first, with its required fields set positionally in the constructor call. Then the overrides are applied. Each overridden field must have a declared default:

```
struct LayoutParams {
    var grow = 0
    var shrink = 0
}

const LayoutParams DEF = [ .. LayoutParams(), grow = 2, shrink = 3 ]
const LayoutParams ONE = [ .. LayoutParams(), grow = 7 ]
```

The base can be any value-struct expression: a constructor call, a factory function's result, or a plain variable. A variable is copied, and an `mv struct` requires `mv` or `.copy()`:

```
func layout = (int grow, out LayoutParams) {
    return [ .. LayoutParams(), grow = grow, shrink = 3 ]
}

const LayoutParams DEF = [ .. LayoutParams(), grow = 2, shrink = 3 ]
const LayoutParams TWO = [ .. DEF, grow = 2 ]
const LayoutParams THREE = layout(7)
```

`[ .. <base>, ... ]` is an ordinary expression, so it works in declarations, assignments, return values, and call arguments. The base runs before the overrides. Overrides can only target fields with a declared default. Set required fields positionally in the constructor call.

### Tuple Types

A tuple is an anonymous struct with positional fields named `_0`, `_1`, `_2`, and so on. Tuples group values of different types without a named struct.

#### Tuple Type Declaration

```
var [int, string] things
var [int, string, bool] triple
```

#### Tuple Values

```
const things = [1, "first"]                  // inferred as [int, string]
const triple = [42, "hello", true]           // [int, string, bool]
```

Without an explicit type, a bracketed list of different types is inferred as a tuple. To create a typed array instead, use `Array<T>`:

```
const Array<int> nums = [1, 2, 3]            // typed array, not tuple
const mixed = [1, "hello"]                   // inferred as [int, string] tuple
```

#### Tuple Field Access

Access tuple fields by their underscore-prefixed index:

```
const things = [42, "answer"]
Console.write("\{things._0} \{things._1}")  // "42 answer"
```

#### Destructuring Tuples

You can destructure a tuple into separate variables. See
[Destructuring](#destructuring) for all the forms, including arrays and structs:

```
func get_person = (int id, out [string, int]) {
    return ["Andrew", id + 100]
}

var [name, age] = get_person(12)
Console.write("\{name} \{age}")  // "Andrew 112"
```

Tuple literals can be destructured too:

```
var [a, b] = [11, "hello"]
Console.write("\{a} \{b}")  // "11 hello"
```

#### Tuple Return Types

Functions can return tuples:

```
func make_pair = (int a, int b, out [int, int]) {
    return [a, b]
}

const p = make_pair(10, 20)
Console.write("\{p._0} \{p._1}")  // "10 20"
```

#### Tuples as Struct Fields

A struct field can be a tuple:

```
mv struct Container {
    mv [int, string] payload
}

const c = Container([99, "bottles"])
Console.write("\{c.payload._0} \{c.payload._1}")  // "99 bottles"
```

#### Tuple Concatenation

`+` joins two tuples into a wider one, with the left operand's elements followed
by the right operand's:

```
const pair = [1, "a"]
const triple = pair + [2, true]         // [int, string, int, bool]
Console.write("\{triple._2} \{triple._3}")  // "2 true"
```

#### Arrays of Tuples

An array of tuples has the type `[T1, T2][]`, and `Array<T>` accepts the same
spelling:

```
const [int, bool][] flags = [[1, true], [2, false]]
const Array<[int, bool]> same = [[3, true]]
Console.write("\{flags.at(1)._0}")  // "2"
```

A bracketed literal whose elements are tuples of the same shape is inferred as
an array of tuples. Elements of different types still infer a single tuple.
Anonymous enums work the same way: `[.ok(int), .error][]` is an array whose
elements you match with the usual `case` forms.

Tuple elements can own heap resources (a `string` or `mv struct` field). The
array gets its own heap copies and frees each exactly once. Use `.copy()` when
you bind such a field to a local. Bind an element before destructuring it:
`var [a, b] = pairs.at(i)` is rejected, because the copy would share the array's
fields. Use `var e = pairs.at(i)` instead.

#### Nested Arrays

An array of arrays is written `T[][]` or `Array<Array<T>>`. You can nest up to
five levels (`T[][][]`, `Array<Array<Array<T>>>`, and so on). Every level is a
heap array with its own length, so rows can differ in length:

```
const int[][] grid = [[1, 2], [3, 4]]
const int[2][] fixed = [[1], [2, 3]]
const int[][][] cube = [[[1], [2, 3]], [[4]]]
Console.write("\{grid.at(1).at(0)} \{grid.at(0).length}")  // "3 2"
Console.write("\{cube.at(0).at(1).at(1)}")                  // "3"
```

A bracketed literal whose elements are array literals is inferred as a nested
array. Elements can be of any type, including owning ones such as `string[][]`
or arrays of `mv` structs. Every row and every owned element is freed exactly
once when the scope ends. A nested array is a single pointer, so you can return
it, pass it as a parameter, or store it in a struct field. Use `mv` to transfer
it to another owner.

#### Variadic Tuple Parameters

Put `...` before a tuple type to accept any number of tuple arguments:

```
func sum_pairs = (...[int, int] pairs, out int) {
    var total = 0
    var i = 0
    while i < pairs.length {
        total = total + pairs.at(i)._0 + pairs.at(i)._1
        i = i + 1
    }
    return total
}

sum_pairs([1, 2], [3, 4])  // 10 (1+2 + 3+4)
sum_pairs()                 // 0
```

You can mix variadic tuples with regular parameters:

```
func sum_with_base = (int base, ...[int, int] pairs, out int) {
    var total = base
    var i = 0
    while i < pairs.length {
        total = total + pairs.at(i)._0 + pairs.at(i)._1
        i = i + 1
    }
    return total
}

sum_with_base(100, [1, 2], [3, 4])  // 110
```

Variadic tuples can hold mixed types:

```
func first_parts = (...[string, int] pairs, out string) {
    var result = ">"
    var i = 0
    while i < pairs.length {
        result = result + pairs.at(i)._0
        i = i + 1
    }
    return result
}

first_parts(["count", 1], ["sum", 2])  // ">countsum"
```

### Anonymous Enums

An anonymous enum is an inline sum type written `[.case, .case(Type, ...), ...]`. It has no declared name; the compiler generates one. Annotations with the same case names and payload types share that type, whatever order the cases are written in.

An anonymous struct is a value whose type is inferred, but an anonymous enum is written as a _type_. A single-case literal like `.error("bad")` can't tell the compiler the full set of cases. So the bracketed form goes in annotations, and values use the `.case` shorthand, resolved against the expected type.

```
func parse_age = (string s, out [.ok(int), .error(string)]) {
    return .error("not a number")
}

var [.ok(int), .error(string)] result = .ok(42)
match result {
    case .ok(age) -> Console.write("\{age}")
    case .error(msg) -> Console.write("error \{msg}")
}
```

A case can have no payload. You can use the type anywhere a named enum can go, including parameter types, return types, and declarations:

```
func describe = ([.some(int), .none] opt, out string) {
    return match opt {
        case .some(v) -> "some"
        case .none -> "none"
    }
}

Console.write(describe(.none))  // "none"
```

Like anonymous structs, anonymous enums don't convert to or from named enums.

### Destructuring

`var [ ... ] = expr` (or `const [ ... ] = expr`) binds one or more names to
values pulled out of the right-hand side. The kind of value on the right decides
how the brackets are read:

- **Tuple**: binds by position, using `_0`, `_1`, and so on (see [Tuple Types](#tuple-types))
- **Array**: binds by index (`.at(i)`)
- **Struct**: binds by field name

For arrays and tuples, the name `_` skips that position without creating a
variable:

```
const int[] nums = [1, 2, 3]
var [first, _, last] = nums
Console.write("\{first} \{last}")  // "1 3"
```

#### Array Destructuring

A bracketed list of names on the left binds each array element by position:

```
const int[] arr = [1, 2, 3]
var [a, b, c] = arr
Console.write("\{a} \{b} \{c}")  // "1 2 3"
```

The first name gets index 0, the second index 1, and so on. Renaming
(`[0 = first]`) isn't supported for arrays.

You can destructure an array only when its length is **known at compile time**
(literals, constant ranges, `Array.with`, and so on), because each position is a
compile-time constant. Destructuring more values than the array holds is a
compile error:

```
var [a, b, c] = [1, 2]  // error: cannot destructure index 2 of an array with length 2
```

Destructuring an array whose length isn't known at compile time, such as an
`int[]` function parameter, is also a compile error.

#### Tuple Destructuring

A tuple binds by position: the first name gets `_0`, the second `_1`, and so
on:

```
var [a, b] = [11, "hello"]
Console.write("\{a} \{b}")  // "11 hello"
```

Binding more names than the tuple has elements is a compile error:

```
var [a, b, c] = [1, "two"]  // error: cannot destructure index 2 of a tuple with 2 elements
```

#### Struct Destructuring

A struct is destructured **by field name**. A bare name binds the field with that name:

```
struct Point {
    var int x
    var int y
}

const p = Point(3, 4)
var [x, y] = p
Console.write("\{x} \{y}")  // "3 4"
```

To give the variable a different name, use `[ field = name ]`:

```
const p = Point(3, 4)
var [x = px, y = py] = p
Console.write("\{px} \{py}")  // "3 4"
```

You can destructure just some fields, in any order:

```
struct Box {
    var int width
    var int height
    var int depth
}

const b = Box(2, 4, 6)
var [width = w, depth = d] = b
Console.write("\{w} \{d}")  // "2 6"
```

An `mv struct` destructures the same way. Use `mv` to take ownership of a field
instead of binding a view (see
[Move Destructuring](#move-destructuring-and-literal-transfers)):

```
mv struct Totals {
    var int count
    var int total
}

var c = Totals(5, 50)
var [count = mv n, total = mv t] = c
Console.write("\{n} \{t}")  // "5 50"
```

Naming a field that the struct doesn't have is a compile error. Without `mv`,
the bindings are views into the right-hand value. The right-hand value keeps
ownership, so the bindings are not freed when the scope ends.

#### Move Destructuring and Literal Transfers

A binding prefixed with `mv` takes ownership of the field instead of viewing it.
The field is replaced with a fresh default value of its type, so the right-hand
value can still be cleaned up safely:

```
func make = (out [List<string>, List<int>]) {
    var t = List<string>()
    var c = List<int>()
    return [mv t, mv c]
}

var [mv a, mv b] = make()
Console.write("\{a.length} \{b.length}")   // 0 0 — a and b own their lists
```

You need `mv` only when the source outlives the binding. A temporary right-hand
side (a call or a literal) exists only to feed the bindings, so its fields are
transferred without `mv`:

```
func make = (out [List<string>, List<int>]) {
    var t = List<string>()
    var c = List<int>()
    return [t, c]        // t and c are at their last use: the literal
}                        // transfers them — no `mv` required

var [a, b] = make()      // the temp dies after the bindings: a and b own
```

The same last-use rule applies to a literal's own elements. `[t, c]` transfers
`t` and `c` if neither is read again. If one is read later, that element is
rejected, just like a copy in a declaration (`use 'mv t' or 't.copy()'`). Both
binding forms accept `mv`: positional (`[mv a]`) and renamed
(`[field = mv name]`). Moved bindings are ordinary owned values. They are freed
when the scope ends, and you can't use the moved-out source again. Arrays can't
be move-destructured, because an element has no field to reset.

### Trait Types

A trait is an interface that structs can implement. Every trait method is an
instance method, so its signature declares a `self` or `ref self` receiver.
Leaving it out is a compile error:

```
pub trait Addable {
    func add = (self, #self other, out #self)
}
```

In a type position, `#self` means the implementing type. Here `add` takes
another value of the same type and returns one. In a trait's default method
body, `#self` also names that type in expressions (e.g. `META.info(#self)`).
The standard library's reflection defaults use this to derive methods for each
struct.

A struct implements traits by listing them after `:`, separated by commas:

```
trait Animal {
    func speak = (self, out string)
}

trait Named {
    func name = (self, out string)
}

struct Dog : Animal, Named {
    func speak = (self, out string) { return "woof" }
    func name = (self, out string) { return "Rex" }
}
```

You can assign a struct to a variable of a trait type it implements:

```
const Named named = Dog()
```

A trait function without a body is a declaration, so each implementing struct must provide the body:

```
pub trait Printable {
    func to_string = (self, out string)
}
```

An implementation can't put a constraint on a parameter that the trait's method
doesn't already promise, because a call through the trait only checks the
trait's. It may ask for less:

```
trait Picker {
    func pick = (self, int i: i >= 0, out int)
}

struct Any : Picker {
    func pick = (self, int i, out int) => i
}

struct Three : Picker {
    func pick = (self, int i: i >= 0 && i < 3, out int) => i
    // Error: 'pick' constrains 'i' (i >= 0 && i < 3), but the trait 'Picker' doesn't
}
```

`Indexable` and `Enumerable` are the exception. Their `at` and `set` state no
bound, because only the type knows its length, so they can't be called through
the trait. Take a `List<T>` instead, or call `set_or_panic`:

```
func fifth = (Indexable<int> xs, out int) => xs.at(4)
// Error: 'at' can't be called through 'Indexable'
```

### Extension Methods

An `extend` block adds methods to a struct outside its body. You can add only methods, since new fields would change the type's layout. The added methods behave exactly like ones declared in the struct: same dispatch, same visibility, and same overloading rules.

```
struct Point {
    var int x
    var int y
}

extend struct Point {
    pub func manhattan = (self, out int) {
        return self.x + self.y
    }
}

const p = Point(3, 4)
const m = p.manhattan()
```

An `extend` block can come before or after its target type, and can target a type from another module, including standard library types. Redeclaring a method name with the same parameter types is a duplicate error. Overloads with different parameter types are allowed. A method in an `extend` block can call one in the struct body, and the reverse.

To extend a generic type, name its type parameters as it declares them:

```
import System

extend struct List<T> {
    func second_or = (self, T other, out T) {
        if self.length > 1 {
            return self.at(1)
        }
        return other
    }
}

var xs = List<int>()
xs.push(1)
xs.push(2)
Console.write("\{xs.second_or(0)}")   // 2
```

An `extend` of a type from another package, such as the standard library, is
outside code. It can use what the type makes public, but it can't write its
`readonly` fields, reach its `internal` ones, or add an `#init`:

```
import System

extend struct List<T> {
    func forget = (ref self) {
        self.length = 0
        // Error: Cannot assign to readonly field 'length' from outside List
    }
}
```

An `extend` can also make an existing type implement traits: list them after `:`. The required methods can be in this `extend` block, another one, or the struct body:

```
trait Describable {
    func to_string = (self, out string)
}

struct Circle {
    var int radius
}

extend struct Circle : Describable {
    func to_string = (self, out string) {
        return "Circle"
    }
}

const Describable s = Circle(5)
```

Naming a trait the type already implements, from its body or an earlier `extend`, is a duplicate error. A trait added this way behaves exactly like one declared in the struct body: same dispatch, same generic trait arguments, and same derived methods.

## Enums

An enum defines a fixed set of options:

```
pub enum Direction {
    case north
    case east
    case south
    case west
}

var direction = Direction.north
```

You can compare and reassign enum values:

```
if direction == Direction.north {
    direction = Direction.south
}

const label = if direction == Direction.north -> "N"
              else -> "S"
```

When the type is known from context, you can write just the case name (`.case_name`):

```
var Direction dir = .east
dir = .west

if dir == .north {
    Console.write("north")
}
```

The shorthand works in declarations with an explicit type, in assignments (the type comes from the target), and in comparisons (the type comes from the left operand). A case with associated data takes its values in the shorthand too: `.rect(10, 20)` where `Shape` is the known type. You can also use the full form, `EnumName.case(args)`.

A case can carry data:

```
pub enum Status {
    case ok
    case fail(int code)
}

const result = Status.fail(5)
```

A case can have several fields:

```
pub enum Shape {
    case circle(int radius)
    case rect(int width, int height)
}

const shape = Shape.rect(10, 20)
```

A case's data may be nullable or an array. An array owns heap memory, so an enum that holds one is `mv`:

```
pub mv enum Reading {
    case value(int? celsius)
    case batch(int[] samples)
}

const missing = Reading.value(null)
const many = Reading.batch([20, 21, 19])
```

### Enum Methods and Traits

Like a struct, an enum can declare methods after its cases and conform to traits:

```
pub enum Shape: Stringable {
    case circle(int radius)
    case rect(int width, int height)

    pub func area = (self, out int) {
        return match self {
            case .circle(r) -> 3 * r * r
            case .rect(w, h) -> w * h
        }
    }
}

const shape = Shape.rect(10, 20)
Console.write("\{shape.area()} \{shape.to_string()}")
```

Enum methods take `self` by value. An enum is a value, so there is no `ref self`. Generic enums can't declare methods or traits yet.

The compiler derives some methods, so you don't have to write them. If you write one yourself, yours replaces the derived one.

- Every enum has `copy()`. On a `mv` enum it is a deep copy: each value the enum owns is copied.
- `Stringable` derives `to_string()`, which prints the case and its named fields: `Shape.rect(width=10, height=20)`.
- `Hashable` derives `hash()` from the case and its data.
- `Equatable` derives `eq` / `ne`, so `==` and `!=` compare the data as well as the case. Without it, `==` on an enum with data compares only the case: `Status.fail(1) == .fail(2)` is true.

```
pub mv enum Event: Equatable, Hashable {
    case log(string line)
    case tick(int n)
}

const e = Event.log("hello")
const c = e.copy()
if e == c && e != Event.log("bye") {
    Console.write("same \{e.hash() == c.hash()}")
}
```

Like a `mv` struct, a `mv` enum can be a `mv` parameter or field.

### Generic Enums

Enums can declare type parameters, and case data may use them. Each concrete set of type arguments produces its own type (`Result<int, string>` becomes `Result_int_string`):

```
pub enum Result<T, E> {
    case ok(T value)
    case fail(E err)
}

const Result<int, string> result = .fail("not a number")
match result {
    case .ok(age) -> Console.write("\{age}")
    case .fail(msg) -> Console.write("error \{msg}")
}
```

A shorthand case resolves against the concrete type. The full form uses the generic name, with type arguments inferred from context or written explicitly:

```
var Option<int> found = Option.some(4)
found = .none
```

The core library has two generic enums. `Result` is declared `checked`:

```
pub checked enum Result<T, E> {
    case ok(T value)
    case fail(E err)
}

pub enum Option<T> {
    case some(T value)
    case none
}
```

Because `Result` is checked, you can't silently discard the value of a fallible call. See [Checked Enums](#checked-enums).

### Checked Enums

The `checked` modifier means an enum's values can't be silently discarded. A call that stands alone as a statement and returns a checked enum is a compile error. Bind the value or match on it. You can still ignore it, but you have to do so on purpose, with `_`:

```
pub checked enum Attempt {
    case ok
    case fail(int code)
}

func try_it = (out Attempt) {
    return Attempt.fail(5)
}

_ = try_it()          // explicit discard (also `var _ = try_it()`)
const r = try_it()    // bound: a use
match try_it() {
    case .ok -> Console.write("ok")
    case .fail(code) -> Console.write("error \{code}")
}
```

A bare call statement discards the value and is rejected:

```
try_it()  // error: value of checked enum Attempt is discarded
```

You can combine `checked` with visibility and generics (`pub checked enum Result<T, E>`). It applies to every concrete type made from the enum, so `Result<int, string>` is checked too.

## Errors

A function that can fail declares `out T ! E`. The caller handles the error, passes it on, or discards it right at the call. Nothing is thrown, and an error can't be handled "somewhere up the chain". Errors work exactly like checked enums: `T ! E` is the type `Result<T, E>`, and an `error` enum is an enum that is always checked.

### Error Enums

The `error` keyword declares an error enum. It sits alongside `enum` and `bitset`. An error enum is an enum: cases, data, `match`, and `.case` shorthand all work the same way. The keyword adds two rules:

- It is always `checked`. Discarding a value with a bare statement is a compile error; `var _ =` discards it on purpose.
- It is the only kind of type that may follow `!`.

```
error FetchError {
    case notfound
}

func fetch = (string url, out Result<int, FetchError>) {
    return .fail(.notfound)
}

var _ = fetch("u")   // deliberate discard
```

A case whose data owns heap memory needs `mv`, just as in a plain enum:

```
mv error ParseError {
    case syntax(string message)
}
```

Like any enum, an error enum can declare methods and conform to traits, and it gets the same derived methods (see [Enum Methods and Traits](#enum-methods-and-traits)):

```
error ParseError: Stringable, Equatable {
    case syntax(int line)
    case eof

    pub func describe = (self, out string) {
        return match self {
            case .syntax(line) -> "syntax error on line \{line}"
            case .eof -> "unexpected end of input"
        }
    }
}

func report = (ParseError e, out string) {
    return "\{e.describe()} (\{e.to_string()})"
}
```

`error` is a reserved word. Putting a plain enum after `!` is a compile error. Declare it with `error`, or write `Result<T, Direction>` explicitly.

### The `T ! E` Result Form

In a function's `out` position, `T ! E` is short for `Result<T, E>`:

```
error FetchError {
    case notfound
}

func fetch = (string url, out int ! FetchError) {
    if url == "" {
        return .notfound
    }
    return 7
}
```

A function declared with `!` wraps the values you return:

- A value of type `T` becomes `Result.ok(value)`.
- A value or `.case` shorthand of `E` becomes `Result.fail(value)`.
- An explicit `Result` value passes through unchanged.

The compiler tries the value as it is first, then as `T`, then as `E`. Only the `!` form wraps values. A function declared with `out Result<T, E>` does not.

Callers handle the result like any other enum:

```
var result = fetch("u")
match result {
    case .ok(value) -> Console.write("\{value}")
    case .fail(err) {
        match err {
            case .notfound -> Console.write("missing")
        }
    }
}
```

### Unit Results (`out ! E`)

A function that returns nothing but can fail declares `out ! E`, with no success type. This is shorthand for the core `UnitResult<E>`, a `Result` whose `ok` case carries no data. The same rules apply: it is checked, you can match it, and you can list several error enums.

```
error FetchError {
    case notfound
}

func close = (string path, out ! FetchError) {
    if path == "" {
        return .notfound
    }
    // falls through: success
}

func describe = (string path, out string) {
    try close(path) catch {
        case .notfound { return "missing" }
    }
    return "closed"
}
```

Reaching the end of the function or using a bare `return` means success. Returning `.case` or an error value means failure. An explicit `.ok` or `.fail` passes through. If you return any other value from a unit-result function, it is evaluated and discarded, which gives you a natural way to pass errors on:

```
func cleanup = (string path, out ! FetchError) {
    close(path)!        // propagate; success yields nothing
}
```

`!` works the same way in a fallible function that returns a value. A failure becomes that function's failure, and on success execution continues with the next statement:

```
func read_all = (string path, out string ! FetchError) {
    close(path)!
    return "contents"
}
```

To discard the result on purpose, write `var _ = close(path)`. `!!` is rejected on a unit result because there is no success value to fall back from. The error message names the ways to discard it.

### The `!!` Result Coalesce

`a !! b` is the `Result` version of `??`. `a` must be a `Result<T, E>`, `b` must be a `T`, and the expression is a `T`. Using it counts as handling the `Result`, which satisfies the checked rule:

```
var body = fetch("example.com") !! 0
Console.write("\{body}")
```

It is a compile error if the left operand isn't a result or the fallback has the wrong type.

If the success value owns memory it can only move (an `mv struct`, a `List<T>`), and a named result still holds it. Taking it out takes the whole result, so write `mv`. The same goes for `r!`, and for a `match` arm that returns or yields the value:

```
error LoadError {
    case missing
}

mv struct Doc {
    mv string text
}

func load = (int id, out Doc ! LoadError) {
    if id < 0 {
        return .missing
    }
    return Doc("doc \{id}")
}

const r = load(1)
const doc = mv r !! Doc("")             // takes r

const text = match mv load(2) {
    case .ok(d) -> d.text.copy()
    case .fail(_) -> "none"
}
```

To read the value and keep the result, `match` it without `mv`: the arm borrows it.

### Early-Exit Coalesce (`?? return`, `!! return`)

Instead of a fallback value, `??` and `!!` can take an exit: `return` (with an
optional value on the same line), `break`, `continue`, or `panic("…")` /
`todo("…")`. If there is a value, you get it. If there isn't, the exit runs.
This does the job of `guard` or `let … else` in other languages:

```
error FetchError {
    case notfound
}

func fetch = (string url, out string ! FetchError) {
    if url == "" {
        return .notfound
    }
    return "content:" + url
}

func find = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}

func total = (string url, int id, out int) {
    const body = fetch(url) !! return -1    // the ok value, or return -1
    const n = find(id) ?? return -2         // non-null from here on
    return body.length + n
}

func sum = (out int) {
    var s = 0
    for i of 0..4 {
        const n = find(i) ?? continue       // skip the empty slots
        s += n
    }
    return s
}
```

The exit form can also appear inside a statement: in an assignment, an argument,
a return value, or an operand. It runs first, as if you had bound it just before
the statement, and the statement then reads the value. An owning value moves into
an assignment's target.

```
func label = (int id, out string?) {
    if id == 1 {
        return "one"
    }
    return null
}

func describe = (int id, out string) {
    var name = "?"
    name = label(id) ?? return "none"              // an assignment
    return (label(id) ?? return "none") + "!"       // an operand
}
```

A binding can end a `??` chain with an exit. Each nullable is tried in turn, and
the exit runs only if all of them are null. A variable operand is read, not
moved; a string is copied into the binding:

```
func label = (int id, out string?) {
    if id == 1 {
        return "one"
    }
    return null
}

func pick = (int a, int b, out string) {
    const name = label(a) ?? label(b) ?? return "none"
    return name + "!"
}
```

Running the exit first must not change what else runs. So the form inside a
statement is an error in these places, and the message tells you to use a
binding:

- after another call in the same statement (string interpolation counts as a
  call)
- anywhere that is only evaluated sometimes: the right side of `&&`, `||`, or
  another `??` outside a binding's chain, and after `?.`
- in a loop header

The left operand follows the operator's usual rule: `??` needs a nullable, and
`!!` needs a `T ! E` result with a success value. A `??` binding keeps the
nullable type, but it is known to be non-null for the rest of the scope, as if
you had written `if v == null { return }`.

A `panic` or `todo` exit stops the program instead of leaving the scope. Use it
for a value that must be there:

```
func lookup = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}

func required = (int id, out int) {
    const n = lookup(id) ?? panic("missing id")
    return n * 2
}
```

### Postfix `!` — Propagate

`expr!` evaluates `expr`, which must be a `Result<T, E>`. If it failed, the enclosing function returns the error immediately. If it succeeded, the expression's value is the `T`:

```
func load = (string path, out int ! FetchError) {
    if path == "" {
        return .notfound
    }
    return 7
}

func load_and_double = (string path, out int ! FetchError) {
    var value = load(path)!
    return value * 2
}

func outer = (string path, out int ! FetchError) {
    return load(path)!
}

var doubled = load_and_double("config.txt") !! 0
Console.write("\{doubled}")
```

The enclosing function must be declared with `!` and the same error enum. Otherwise the error is `'!' propagates to the caller`. If the function lists several error enums, an error from any one of them is converted into the function's combined set (see below).

### Composed Error Sets

The error side can list several error enums, separated by commas, like a list of traits:

```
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
    return 7
}
```

The compiler combines them into one enum with a case for each listed enum, and each case holds that whole enum. You don't declare these cases. Two functions that list the same enums have the same type, whatever order they list them in.

A shorthand return looks through the listed enums for the case. If more than one declares it, you get an error and must name the enum. Postfix `!` converts an error from one member enum, or from a smaller set, into the enclosing function's set:

```
func load_all = (string path, out int ! LoadError, ParseError) {
    var value = load(path)!
    return value
}

var result = load_all("/slow")
match result {
    case .ok(value) -> Console.write("\{value}")
    case .fail(err) {
        match err {
            case .LoadError(e) {
                match e {
                    case .timeout -> Console.write("timeout")
                    case .offline -> Console.write("offline")
                }
            }
            case .ParseError(e) {
                match e {
                    case .syntax -> Console.write("syntax")
                    case .corrupt -> Console.write("corrupt")
                }
            }
        }
    }
}
```

Only `error` enums can be listed in a set. If a member owns heap memory (a `mv error` with string data), ownership moves into the set:

- A bare local moves, and you can't use it afterwards.
- A freshly constructed value is taken as is.
- A bare field read is rejected. Construct a new value, or `mv` the field out with a swap.

### Anonymous Error Sets

The error side can be an inline anonymous enum. It lists cases with optional data types, just like a standalone anonymous enum:

```
func fetch = (string url, out int ! [.notfound, .offline]) {
    if url == "" {
        return .notfound
    }
    if url == "/offline" {
        return .offline
    }
    return 7
}

var result = fetch("")
match result {
    case .ok(value) -> Console.write("\{value}")
    case .fail(err) {
        match err {
            case .notfound -> Console.write("missing")
            case .offline -> Console.write("offline")
        }
    }
}
```

The inline enum is the function's error enum, so bare returns and `try/catch` arms work just as they do with a named `error` enum. It can't be part of a list of several error enums; declare a named enum for that. The success side can also be an anonymous enum (`out [.ok, .redirect] ! E`). You match it through `.ok(value)`, because `.ok` is still the case of the `Result`.

### Handling the Error Side: `try / catch`

Use `try expr catch` to handle a result's error right where it happens. The arms match the error enum directly. You don't write an `.ok` arm: on success, the value becomes the value of the expression.

```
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
    return try fetch(url) catch {
        case .notfound -> "missing"
        case .offline -> "offline"
    }
}
```

The result is evaluated once, and the chosen arm produces the expression's value. The arms must cover every case. A final `case _` arm catches all remaining errors.

You can also use `try` as a statement on a unit result (`out ! E`). It works the same way without a value. On success, execution continues. The arms are blocks or `return`s. `->` value arms are rejected, because there is no value to produce:

```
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

func finish = () {
    try close("scratch/a") catch {
        case .notfound { Console.write("gone") }
        case .denied { Console.write("denied") }
    }
    Console.write("closed")
}
```

In either form, a block arm can leave the function instead of producing a value. `case .notfound { return -1 }` returns from the enclosing function, as in any value branch (see [Branch Values](#branch-values)). This holds even when every arm returns.

When `try` is used as an expression, it needs a `T ! E` result with a success value. For a unit result, pass it on with `!`, discard it with `var _ =`, or match on it.

With several error enums, an arm can name the enum. `LoadError.timeout` matches one case of one enum. `LoadError(err)` binds that enum's whole error, and an inner match then handles its cases:

```
func describe = (string path, out int) {
    return try load(path) catch {
        case LoadError.timeout -> -1
        case LoadError.offline -> -2
        case ParseError.syntax -> -3
        case ParseError.corrupt -> -4
    }
}
```

An unqualified `.timeout` works if exactly one of the listed enums declares it. If several do, you get an error and must name the enum. The usual `match` rules apply:

- For each enum, you must cover every case or bind the whole error with `case E(err)`.
- If you bind a whole enum with `case E(err)`, you can't also write arms for its individual cases.
- `.ok` and `.fail` arms are rejected inside `catch`, because success is handled implicitly.

To inspect both success and failure, use `match`. Its arms are the result's own cases, `.ok(value)` and `.fail(err)`. An error case written there is an error that points you to `try/catch`.

## Bitsets

A bitset defines a fixed set of options that you can combine with bitwise operators:

```
pub bitset Permissions {
    case read
    case write
    case execute
}

const perms = Permissions.read | Permissions.write
```

Like an enum, a bitset can be declared `checked` (`pub checked bitset Flags`), with the same discard rules. See [Checked Enums](#checked-enums).

You can combine, test, and toggle bitset values:

```
var flags = Permissions.read

// Add an option
flags = flags | Permissions.write

// Check if an option is set
const can_write = (flags & Permissions.write) == Permissions.write

// Toggle an option
flags = flags ^ Permissions.execute
```

## Declarations

### Variables

```
const name = "Alice"
var age = 30
var uint count = 10  // explicit annotation when `int` isn't the wanted type
```

If you leave out the type, it is inferred from the initializer:

- `true`/`false` → `bool`
- `"..."` → `string`
- `'h'` → `char`
- integers → `int`
- floats → `float`
- `null` → `null` (you must write a nullable type)

`view` declares a borrowed slice that doesn't own its data. A plain `view` is
read-only and can't be reassigned. A `var view` is mutable, and you can point it
somewhere else. The element type is inferred. See [Slicing](#slicing).

#### Global Variables

A `const` or `var` declared at file scope is a global. Every function in the
file can see it, and `pub` exports it to importers, following the usual
visibility modifiers. It lives as long as the program, and the file doesn't need
a `main`:

```
var total = 0

func bump = () {
    total += 1
}

pub func main = () {
    bump()
    bump()
    Console.write_line("\{total}")   // 2
}
```

Globals are set in order, from the top of the file down. Constants and plain numbers
come first, wherever they are. Anything else must be declared above the code that
uses it, including through a function it calls:

```
var first = early()        // Error: 'early' uses 'names', which isn't set yet when this runs
const names = List<string>()

func early = (out int) {
    return names.length
}
```

Any call may change a `var` global, so the compiler drops what a guard proved
about one (a bound, a null check, a non-zero divisor, a borrow into it) at each
call that may write it, directly or through the functions it calls. A function
also starts out knowing nothing about a global that other code writes. Copy the
value to a `const`, or guard it again after the call:

```
var names = List<string>()

func clear_names = () {
    names.clear()
}

func first = (out string) {
    if names.length > 0 {
        const name = names.at(0).copy()
        clear_names()
        return name
    }
    return ""
}

func first_again = (out string) {
    if names.length > 0 {
        clear_names()
        return names.at(0).copy()   // Error: constraint cannot be verified: i
    }
    return ""
}
```

You can't pass a global to a function that also changes that global by name: its
parameter and the global would be the same value.

A call that may wait (`Coroutine.yield()`, `Channel.receive`, `Task.wait`, a lock, a
sleep, or a function that calls one) lets other tasks run. If one of them can write a
`var` global, the same rules apply to the wait: what a guard proved about the global is
dropped, a borrow into it ends, a `for` loop over it can't wait, and it can't be passed
to a function that waits. So does the end of an `async` block. A global that is filled
before any task starts, and not changed while they run, isn't affected:

```
var names = List<string>()

func clear_names = () {
    names.clear()
}

func show_first = () {
    if names.length > 0 {
        view name = names.at(0)
        Coroutine.yield()
        Console.write_line(name)   // Error: another task may have changed 'names'
    }
}

pub func main = () {
    names.push("one".copy())
    async {
        Coroutine(show_first()).start()
        Coroutine(clear_names()).start()
    }
}
```

Prefer passing state through parameters. Use a global only for a value that
lives as long as the process, such as an app-wide `Channel` or a shared
registry. For concurrency, a global has its own lifetime. You can pass it across
a task boundary as is, because it can never dangle (see [Sendable](#sendable)).

```
const greeting = "hello world"
view hi = greeting.slice(0, 5)       // const view, inferred `view string`
var view cursor = greeting.slice(0, 3)  // mutable, re-pointable
```

### Functions

```
pub func greet = (string name) {
    Console.write("Hello, \{name}.\n")
}

pub func add = (int a, int b, out int) {
    return a + b
}

// Arrow syntax for single-expression body (implicit return)
pub func double = (int x, out int) => x * 2
```

In a struct or trait function, a first parameter named `self` automatically has the type of the enclosing struct:

```
pub struct Point {
    var int x

    // `self` is automatically typed as `Point`
    pub func get_x = (self, out int) {
        return self.x
    }
}
```

To declare a return type, write `out` before the type in the parameter list.

#### Default Parameter Values

Parameters can have default values:

```
func greet = (string name = "world") {
    Console.write("Hello, \{name}!")
}

greet()        // "Hello, world!"
greet("Alice") // "Hello, Alice!"
```

#### Named Arguments

You can name the parameter an argument fills, as `name = value`. Named arguments
come after any positional ones and can be in any order. You can skip a parameter
that has a default and still name a later one. `ref` and `mv` go on the value:
`bump(n = ref count)`.

```
func describe = (string name, int count = 1, string unit = "item", out string) {
    return "\{name}: \{count} \{unit}"
}

describe("pens")                          // "pens: 1 item"
describe("pens", unit = "box")            // "pens: 1 box"
describe(unit = "crate", name = "pens")   // "pens: 1 crate"
```

Arguments are evaluated in the order you write them, not in parameter order.
`sub(b = first(), a = second())` calls `first` before `second`. Skipped
defaults are evaluated last.

Names work on direct calls to functions, methods, and constructors
(`Span(hi = 5, lo = 1)`). A function value's type doesn't include parameter
names. So a call through a `func` parameter or variable, or a lambda, takes
arguments by position only.

These are errors:

- an unknown name
- a parameter given twice
- a positional argument after a named one
- a missing required parameter
- named arguments to a variadic function

Parameter names are part of a `pub` function's interface. Renaming one breaks
callers that use it.

#### Variadic Parameters

Put `...` before a parameter's type to accept any number of arguments. Inside the function, the parameter is an array:

```
func sum = (...int numbers, out int) {
    var total = 0
    var i = 0
    while i < numbers.length {
        total = total + numbers.at(i)
        i = i + 1
    }
    return total
}

sum(1, 2, 3)    // 6
sum(42)          // 42
sum()            // 0
```

You can mix a variadic parameter with regular ones. It must be the last parameter before any `out` return type:

```
func add_to = (int base, ...int numbers, out int) {
    var total = base
    var i = 0
    while i < numbers.length {
        total = total + numbers.at(i)
        i = i + 1
    }
    return total
}

add_to(10, 1, 2, 3)  // 16
```

A variadic parameter can have any type, including `string`:

```
func count = (...string items, out int) => items.length

count("a", "b", "c")  // 3
```

The arguments stay the caller's, as with any plain parameter: a string you pass
can still be used after the call.

Rules:

- A variadic parameter must be the last parameter in the list
- It can't have a default value
- You must write its type; it isn't inferred

#### `var` and `ref` Parameters

Parameters are `const` by default. If you need a value you can change, copy it into a local `var`. Use `ref` to pass by reference:

```
func increment = (int x, out int) {
    var y = x        // mutable local copy — the caller never sees it
    y = y + 1
    return y
}

func make_five = (ref int x) {
    x = 5  // modifies the caller's variable
}
```

Changes to a local `var` copy don't affect the caller. `ref` passes a pointer to the caller's variable, so the caller sees your changes. You must write `ref` both in the definition and at the call (see [Reference Types](#reference-types)).

Read-only covers everything the parameter owns: its fields, what a `Box` field points to, the elements of its collections, and a `match` payload. You can't change any of it by assignment, with a `ref self` method, by passing it to a `ref` parameter, or through a local that borrows it. Plain `self` and `const` locals follow the same rule:

```
mv struct Hero {
    var health = 10
    mv items = List<string>()
}

func rest = (Hero hero) {
    Console.write("\{hero.items.length}")  // reading is fine
    hero.items.push("tent")
    // Error: Update to const: hero — declare the parameter 'ref' to change
    // the caller's value
}
```

An `Atomic` is there to be shared, so you can still change one through a read-only parameter.

Passing something to a `ref` parameter invalidates every borrow the caller took from it. A `ref self` method can list the fields it may replace instead (`ref self { stats }`). See [Declared Field Effects](#declared-field-effects).

#### Function-Typed Parameters (Higher-Order Functions)

A parameter can have a function type:

```
func apply = (func (int, out int) mapper, int value, out int) {
    return mapper(value)
}

var func (int, out int) doubler = (x) => x * 2
var func (out int) three = () => 3
var func (int) log = func (int x) { Console.write("\{x}") }
```

A `func` type can also appear inside another signature, as a parameter type or a
return type. A function that returns a `func` (`out func (...)`) builds
closures. The caller owns the returned closure. Like any value that captures, a
capturing closure can only be moved.

```
func twice = (func (out int) f, out int) { return f() + f() }

func make_adder = (int n, out func (out int)) {
    return () => n
}

func make_three = (out func (out int)) {
    return () => 3
}
```

Function types can nest to any depth:

```
func run = (func (func (out int), out int) g, func (out int) v, out int) {
    return g(v)
}
```

A function value's signature must match where you use it. This applies to
arguments (against the parameter's signature), returned values (against a
`func` return type), and initializers and assignments (against the declared
type). The compiler compares the number of parameters, each parameter type
(including nested `func` parameters), and the result type. Whether a type is
nullable is part of the signature.

A function type can't state a parameter constraint, so a call through it
couldn't check one. A function with a constrained parameter therefore can't be
used as a value. Pass a function that checks the value first:

```
func third = (int i: i >= 0 && i < 3, out int) => i * 10

func third_or_zero = (int i, out int) {
    if i >= 0 && i < 3 {
        return third(i)
    }
    return 0
}

const func (int, out int) f = third_or_zero
const func (int, out int) g = third
// Error: 'third' constrains 'i', but a function type can't carry that
```

A parameter that takes its argument over is written `mv` in the function type
too, and the call passes `mv`:

```
mv struct Job {
    mv string name
}

func finish = (mv Job job, out string) => "done " + job.name

func run_job = (mv Job job, func (mv Job, out string) f, out string) {
    return f(mv job)
}

Console.write(run_job(Job("build"), finish))
```

#### Nullable Function Types

Add `?` to a function type (`func?`) so it can hold `null`. Use this for
optional callbacks, and check for `null` before you call one:

```
func run = (func? (out int) callback) {
    if callback != null {
        callback()
    } else {
        Console.write("skipped")
    }
}

func five = (out int) {
    return 5
}

run(five)   // calls the callback
run(null)   // prints "skipped"
```

Assigning `null` to a non-nullable function type is a compile error. So is
calling a value that might still be null. Only a `!= null` check that has passed
lets you call it:

```
var func? (out int) f = null
f()                        // Error: Variable 'f' may be null
if f != null {
    f()                    // OK
}
```

You can make a function type nullable anywhere it appears: parameters (including
nested ones), `out` return types (`out func? (...)`), locals, and struct fields
(`var func? (int) close_node = null`).

#### Foreign Functions

A `foreign func` has no body. It maps to the C library symbol with the same
name. Parameter and return types must be scalars or `string`.

- A `string` parameter is passed as a C `char*`, with a NUL-terminated buffer.
- A `string` return becomes an owned string that knows its length. With a plain
  `out string`, the memory belongs to the C function, so it is copied. With
  `mv out string`, you take over a heap string that the C function allocated (as
  `strdup` does).
- A NULL result reads as `""`.

Foreign functions run native code, which the compiler's memory checks don't
cover. The `js` backend can't call them; a call fails at run time.

```
foreign func getenv = (string name, out string)
foreign func abs = (int x, out int)

pub func main = () {
    Console.write_line("\{getenv("HOME")} \{abs(-4)}")
}
```

#### Function Overloading

Struct methods can share a name if their parameter types differ:

```
struct Vec2 {
    var int x
    var int y

    pub func scale = (ref self, int s) {
        self.x = self.x * s
        self.y = self.y * s
    }

    pub func scale = (ref self, Vec2 other) {
        self.x = self.x * other.x
        self.y = self.y * other.y
    }
}

var v = Vec2(2, 3)
v.scale(4)       // calls scale(int) -> (8, 12)
v.scale(v)       // calls scale(Vec2) -> (64, 144)
```

Constructors (`#init`) can be overloaded the same way. The arguments decide which one runs:

```
struct Point {
    var int x
    var int y

    pub func #init = (ref self, int x, int y) {
        self.x = x
        self.y = y
    }

    pub func #init = (ref self, int x) {
        self.x = x
        self.y = 0
    }
}

const a = Point(2, 3)   // calls #init(int, int)
const b = Point(5)      // calls #init(int)
```

The compiler picks an overload by the number and types of the parameters other than `self`. You can overload operators too:

```
struct Vec2 {
    var int x
    var int y

    pub func #op_add = (self, Vec2 other, out Vec2) {
        return Vec2(self.x + other.x, self.y + other.y)
    }

    pub func #op_add = (self, int scalar, out Vec2) {
        return Vec2(self.x + scalar, self.y + scalar)
    }
}
```

#### Anonymous Functions (Lambdas)

```
// Arrow expression (implicit return)
var func (int, int, out int) adder = (a, b, out int) => a + b

// Keyword form (block body, explicit return)
var func (int, out int) quadrupler = func (x, out int) {
    return x * 4
}
```

`=>` must be followed by a single expression, whose value the lambda returns. For
a block body, use the `func` keyword and explicit `return` statements. Both
`(x, out int) => { ... }` and a bare `(x, out int) { ... }` block are syntax
errors.

A lambda can capture locals and parameters of the enclosing function. It
captures them once, when the lambda value is created:

- Scalars and value structs that aren't `mv` are **copied**. The lambda doesn't
  see later writes to the original.
- Strings are **moved** into the closure. The lambda holds the value from the
  time of capture, and you can't use the original local again (that is a
  use-after-move error). To keep using the local, capture a copy (`tag.copy()`).
- Value structs that own memory, trait-typed values (whatever kind of type is
  behind them), and other closures are **moved** into the closure. You can't use
  the original local again (that is a use-after-move error). A capturing closure
  can only be moved: initializing or assigning a function-typed variable from one
  transfers it.
- `ref`/`var` borrows, views, arrays, and raw pointers can't be captured.
- A lambda inside another lambda can capture copied values and strings from outside
  both, but not the moved ones: the outer lambda may run more than once.

```
pub func main = () {
    const base = 10
    var func (int, out int) add_base = (x, out int) => x + base
    Console.write("\{add_base(1)} \{add_base(2)}")
}
```

You can also write both forms directly as call arguments. There is no target
signature to infer from there. An arrow expression infers its return type from
its body (`apply(() => a + b)`). A keyword block must declare its return type
(`apply(func (out int) { return a + b })`). A block that returns a value without
declaring `out T` is rejected.

#### Nested Functions and Structs

You can define functions and structs inside other functions:

```
func process = (int value, out int) {
    struct Wrapper {
        var int inner
    }

    func double = (int x, out int) {
        return x * 2
    }

    const w = Wrapper(value)
    return double(w.inner)
}
```

A nested function is not a closure. It can't read the enclosing function's
parameters or locals. Pass them as arguments, or use a lambda, which captures.

The exception is a `const` initialized with a literal: a number, `true`/`false`,
a character, or a string without interpolation. Its value is fixed at compile
time, so a nested function or a nested struct's field default can read it, even
if it is declared below the nested function.

### Imports

```
import ModuleName
```

Use `::` to import a namespace inside a module:

```
import System::Controls   // imports the Controls namespace from System
```

An import names a **namespace**, which is a folder in the library. You can't
import a module file such as `Controls/Geometry.nm`. Writing
`import System::Controls::Geometry` is a compile error that names the namespace
to import instead: `Can't import System::Controls::Geometry: imports name
namespaces (folders), not module files or types --> use 'import
System::Controls'`. A path that doesn't exist, such as `import System::Contrls`
(note the typo), gives `Unknown import path: System::Contrls`.

Because a namespace is a folder, the folder name must be an identifier. A
hyphenated name (`import render-console`) is a compile error that suggests
renaming the folder to `render_console`.

If a file uses names from a namespace it doesn't import, you get one error per
missing import, at the first use. It names the declaration and the fix:
`Namespace System is not imported: List --> add 'import System' to this file`.

Imports must be at the top level of a file. An `import` inside a function,
struct, or other scope is a compile error.

#### Qualified References

You can refer to a library type, free function, or value by its namespace path,
using `::`. It means the same as the unqualified name. The path shows where the
name comes from, and the compiler checks it:

```
import System
import System::Text
import System::Controls

const ok = Text::Regex.test("a+b", "aaab")
const size = Controls::Size()
```

A `::` path always names a type, a free function, or a value. Use `.` for
members and methods: `Text::Regex.test(...)`, not `Text::Regex::test(...)`.

Every part before the last is a namespace, which is a folder in the library.
Module files never appear in the path. `Size` is declared in `Geometry.nm`, but
you write `Controls::Size()`, never `Controls::Geometry::Size()`. Including the
file name is a compile error: `Unknown namespace: Controls::Geometry`.

A qualified reference works only if the file can reach the namespace: it is the
file's own namespace, an ancestor of it, or an imported one (see
[Visibility Modifiers](#visibility-modifiers)). `import System` alone does not
expose names from `Text` or `Controls`, however you write them. Writing
`Control::Button` (note the missing `s`) is a compile error:
`Namespace Control::Button is not imported`.

### Match, Switch and If as Expressions

You can use `match`, `switch`, and `if`/`else` as expressions, for example to
initialize a `const` or `var` or as a return value. As expressions, `switch` and
`match` on a non-exhaustive type need a `case _` arm, and the branch types must
be compatible:

```
const label = match x {
    case 1 -> "one"
    case 2 -> "two"
    case _ -> "other"
}
```

```
const size = switch {
    case x > 100 -> "big"
    case x > 10 -> "medium"
    case _ -> "small"
}
```

```
const verdict = if ok -> "yes"
                else -> "no"
```

The exhaustiveness rules are the same for statements and expressions (see
[Match Statement](#match-statement) and [Switch Statement](#switch-statement)).
A one-line arm gives its value with `->`. A block arm gives its value with `let`
(see [Branch Values](#branch-values)).

### Structs

A struct groups related data and behavior. Declare fields with `var`, or with
`const` for values known at compile time. Methods are functions whose first
parameter is `self`. The compiler generates a `#init` from the fields that have
no default value, so you construct a struct by calling its name:

```
pub struct Point {
    pub var int x
    pub var int y

    pub func translate = (ref self, int dx, int dy) {
        self.x = self.x + dx
        self.y = self.y + dy
    }

    pub func distance_from_origin = (self, out int) {
        return (self.x * self.x + self.y * self.y)
    }
}

var p = Point(3, 4)       // auto-generated #init
p.translate(1, 1)
const d = p.distance_from_origin()   // 3*3 + 4*4 = 25
```

#### Move-Only Structs

A `mv struct` is move-only: assigning it moves it instead of copying it.
Ownership follows from the declaration, not from what the fields happen to
contain. A plain `struct` is copyable, and the compiler checks that it really
can be:

- A plain struct with a field declared `mv` is rejected, and the error names the
  fix.
- A struct with a `#destroy` must be declared `mv struct`. A type with a
  destructor can't be copyable.

```
mv struct Config {
    mv string name
}

var c = Config("x")
mv c2 = c        // transfer: c is invalid afterwards
var c3 = c.copy()  // explicit deep copy, c stays valid
var c4 = c         // Error: cannot copy 'Config' by value — use 'mv' or .copy()
```

```
mv struct Config {
    mv string name
}

struct Wrapper {          // Error: 'Wrapper' cannot be copyable — field 'c'
    var Config c          //   owns heap memory --> mark the struct
}                         //   `mv struct Wrapper` and declare the field
                          //   `mv Config c`, or remove the field
```

Enums follow the same rule. A plain `enum` whose case data is a `mv struct` must
be declared `mv enum`, and `mv enum` values move instead of copying.

**Deep copies: `Copyable`.** If all of a `mv struct`'s fields can be deep
copied, the compiler generates a `copy()` for it, like `c.copy()` above. If you
write your own `copy`, the struct must declare the `Copyable` trait, whose one
method is `copy = (self, out #self)`. The compiler calls your method whenever it
copies the struct's values itself, such as when `Array.copy()` copies each
element or a `List` or `Map` copies its contents. `List`, `StableList`, `Set`,
and `Map` are `Copyable`.

```
mv struct Tag: Copyable {
    mv string name

    func copy = (self, out Tag) {
        return Tag(self.name.copy())
    }
}

func run = () {
    const tags = [Tag("a".copy()), Tag("b".copy())]
    const again = tags.copy()   // calls Tag.copy() for each element
    Console.write(again.at(0).name)
}
```

Without the declaration, those copies would share what the struct owns. So a
`mv struct` that writes `copy` without declaring `Copyable` is an error. On a
plain `struct`, `copy` is an ordinary method:

```
mv struct Label {
    mv string text

    func copy = (self, out Label) {   // Error: 'Label' writes its own copy() but doesn't declare 'Copyable'
        return Label(self.text.copy())
    }
}
```

**Fields that receive moves need `mv`.** Mark a field `mv` if an owned value can
move into it. `mv` describes how values get in, not who owns them.

- The type decides ownership. An owning field is destroyed along with the
  struct, and reassigning it frees the old value, with or without `mv`. That is
  why a `const` field can own a value and a `view` field can borrow one, and
  neither uses `mv`: nothing ever moves into them.
- Fields that hold an owned value (a `string`, a `Box<T>`, another `mv struct`,
  a `mv enum`, a trait value) do receive moves. Construction and assignment
  transfer ownership into them, and storing a borrow is rejected. The generated
  `#init` takes these as `mv` parameters. You must write `mv` on these fields.
- A plain `struct` can't have these fields. It is rejected, and the error names
  the fix.

```
mv struct Dog {
    var int id
}

mv struct Holder {
    mv Dog d        // owned slot: Holder(mv d) transfers, `mv` is the spelling
}
```

**Trait-typed fields.** A field can have a trait as its type, so an `mv struct`
can own a value of any type that conforms to the trait.

- Storing a value moves it to the heap, and method calls on the field run the
  stored type's own methods.
- Reassigning the field destroys the old value, and so does destroying the
  struct.
- Reading the field (`var Speaker p = h.pet`) borrows the value. To take it out,
  write `mv h.pet swap <replacement>`.
- A plain `struct` can't have a trait-typed field, because the field owns heap
  memory. `Box<Trait>` is rejected too: declare the trait field itself.

```
trait Speaker {
    func speak = (self, out string)
}

struct Cat: Speaker {
    var int lives
    func speak = (self, out string) { return "cat" }
}

struct Dog: Speaker {
    func speak = (self, out string) { return "dog" }
}

mv struct Holder {
    mv Speaker pet  // any type that conforms to Speaker
}

var h = Holder(Cat(9))
Console.write(h.pet.speak())
h.pet = Dog()       // the Cat is destroyed and the Dog takes its place
```

**How nullable fields are stored.** `T?` behaves the same for every type, but
is stored in one of two ways. A pointer type such as `Box<T>?` uses the null
pointer for `null`. An inline struct `T?`, `mv` or not, carries a separate flag
that records whether a value is present. The compiler never boxes a value behind
your back.

#### Box

A `Box<T>` is a `mv` pointer to a value on the heap. Use it to break a cycle
between types or to give a value a stable address.

- A `Box` is one pointer at run time, so `Box<T>?` uses the null pointer for
  `null`.
- Creating a box moves the value into it, and the box owns it.
- Destroying the box frees the value.
- You access fields and methods through the box directly: `box.f` means the
  boxed value's `f`.

```
mv struct Node {
    var int value
    mv Box<Node>? next      // the sanctioned pointer field: breaks the cycle
}

var n = Node(1, null)
var b = Box<Node>(mv n)   // boxing moves: n is invalid after
Console.write_line("\{b.value}")      // 1 — access through the box
Console.write_line("\{b.next == null}")   // true (the pointee's next slot)
```

A struct that contains itself inline, directly or through other types, is a
compile error. The error names the fix:

```
mv struct Node {
    var int value
    var Node next     // Error: field 'next' closes an inline containment
                      //   cycle — declare it `Box<Node>`
}
```

If a field has no default value but has constraints, the constraints also apply
to the matching parameter of the generated `#init` (see
[Field Constraints](#field-constraints)). To control construction fully, write
your own `#init` (see [Initializers](#initializers)).

A plain struct is a value type: assigning it copies the fields. For heap
ownership and shared access within a scope, use `mv struct` with `Box<T>` or
`ref` (see [Move-Only Structs](#move-only-structs)).

### Traits

A trait declares method signatures that a struct must provide. A trait method
with no body is a declaration, and each struct that implements the trait
supplies the body. Traits give you polymorphism: you can assign a struct value
to a variable typed as the trait.

```
pub trait Printable {
    func to_string = (self, out string)
}

pub struct Point: Printable {
    pub var int x
    pub var int y

    // Implements Printable.to_string
    pub func to_string = (self, out string) {
        return "Point(\{self.x}, \{self.y})"
    }
}

// Assign a concrete struct to a trait-typed variable
const Printable p = Point(1, 2)
const s = p.to_string()   // "Point(1, 2)"
```

A struct lists the traits it implements after `:`, separated by commas (see
[Trait Types](#trait-types)). Through a trait-typed variable you can call only
the trait's methods. The struct's fields and other methods aren't accessible.

### Auto-Derived Methods

If a struct conforms to `Stringable`, `Equatable`, or `Hashable` and doesn't
write the method itself, the compiler supplies the trait's default, much as it
generates `#init`. A method you write always wins. The default is a `#for` loop
over `META.info(#self).fields`, expanded separately for each struct, with
`#self` as that struct's type. So if a field can't be derived (its type has no
`to_string`, no `==`, or no `hash`, as the trait requires), you get a compile
error for that field. It is never silently skipped.

```
pub struct Point: Equatable, Stringable {
    pub var int x
    pub var int y
}

const a = Point(1, 2)
const b = Point(1, 2)
const same = a == b                  // true  — derived #op_eq
const diff = a != b                  // false — derived from #op_eq
const s = a.to_string()              // "Point(x=1, y=2)" — derived to_string
```

- `Stringable` derives a `to_string` that lists each field as `name=value`.
- `Equatable` derives `#op_eq` by comparing fields with `==`, and `!=` as its
  negation.
- `Hashable` derives a `hash` method, returning `uint`, that combines the field
  values. Scalar fields (int/bool/char) are cast to `uint`, and other conforming
  fields call their own `hash`.

A nullable field compares and hashes `null` as a value of its own:
`K(null) != K(0)`. A nested struct works as long as it conforms to the same
trait, because the compiler simply calls the method on the field's type.

The derived code is ordinary library code, and attributes configure it. The
`Hashable` default skips fields marked `@hash_ignore`. Use it for fields that
shouldn't affect the hash, such as a cache slot or a stamp. A trait of your own
can provide a default built on the same reflection.

## Statements

### If/Else

The condition must be a `bool`. The `else` branch is optional. Each branch is
either a single expression introduced with `->`, or a block (`{ }`):

```
if x > 0 {
    Console.write("positive")
} else {
    Console.write("zero")
}
```

When you use `if` as an expression, it needs an `else`. Without one, the skipped
branch has no value:

```
const result = if x > 0 -> "positive"
               else -> "zero"
```

`else if` is **not** supported. Use a `switch` to chain conditions:

```
switch {
    case x > 0 -> Console.write("positive")
    case x < 0 -> Console.write("negative")
    case _ -> Console.write("zero")
}
```

### If Expression (with `->` return syntax)

```
const result = if condition -> "yes"
               else -> "no"
```

### Match Statement

`match` compares a value against cases:

```
const result = match x {
    case 1 -> "one"
    case 2 -> "two"
    case _ -> "other"
}
```

Each `case` value is type-checked against the type of the matched value. A branch is either `->` followed by an expression, or a `{ }` block. When you use a `match` as a value and the type has no fixed set of cases (such as `int`), you need a `case _` arm. Enums and `bool` can be exhaustive without one, and so can an integer whose arms cover every value its constraint or a guard allows (see [Named Constrained Types](#named-constrained-types)). A `case _` arm must be the last arm, and you can have only one.

You can match enums with the shorthand syntax:

```
enum Direction {
    case north
    case south
    case east
    case west
}

const direction = Direction.north
match direction {
    case .north -> Console.write("north")
    case .south -> Console.write("south")
    case .east -> Console.write("east")
    case .west -> Console.write("west")
}
```

You can write an enum case as `.north` or in full as `Direction.north`. A match on an enum without a `case _` arm must cover every case, or you get a compile error.

You can also match bools:

```
match flag {
    case true -> Console.write("yes")
    case false -> Console.write("no")
}
```

A `bool` match without a `case _` arm must cover both `true` and `false`. A match on `int` or another such type does not have to be exhaustive, so `case _` is optional unless you use the match as a value.

Enum cases can carry associated data, and `match` can bind it:

```
enum Status {
    case ok
    case fail(int code)
}
const result = Status.fail(10)
const message = match result {
    case .ok -> "it's ok"
    case .fail(code) -> "error \{code} encountered"
}
```

A struct or enum payload is bound in place, so you can change it through the
binding when you could change the matched value. A number, `bool` or string
binding is the arm's own, so changing it leaves the matched value alone:

```
mv struct Tab {
    var visits = 0
    mv history = List<string>()
}
mv enum Pane {
    case tab(Tab tab)
    case count(int n)
}

var pane = Pane.tab(Tab())
match pane {
    case .tab(tab) {
        tab.visits += 1            // changes the Tab in 'pane'
        tab.history.push("home")
    }
    case .count(n) {
        n += 1                     // changes only the arm's copy
    }
}
```

Matching an element read directly (`match panes.at(0)`) copies the element, so
its payload is read-only. Bind the element first: `ref pane = panes.at(0)`.

A payload borrows from the matched value, so it can't be used once that value has
been replaced, moved or passed to a `ref` parameter. A number or `bool` is a copy
and still can:

```
var next = Pane.tab(Tab())
match next {
    case .tab(tab) {
        next = Pane.count(1)
        tab.visits += 1    // Error: Borrow 'tab' was invalidated by a mutation of its owner of 'next'
    }
    case _ -> Console.write("")
}
```

#### Match Guards

Add a guard after a pattern with `&&`. The arm matches only when the pattern
matches and the guard is true. The guard can use the names the arm binds, and
it narrows them the way an `if` condition does. If the guard is false, matching
moves on to the next arm:

```
enum Shape {
    case circle(int radius)
    case rect(int w, int h)
}

func describe = (Shape s, out string) {
    return match s {
        case .rect(w, h) && w == h -> "square \{w}"
        case .rect(w, h) -> "rect \{w}x\{h}"
        case .circle(radius) && radius > 10 -> "big circle"
        case .circle(radius) -> "circle \{radius}"
    }
}

func sign = (int n, out string) {
    return match n {
        case 0 -> "zero"
        case _ && n < 0 -> "negative"
        case _ -> "positive"
    }
}
```

A guarded arm does not count toward exhaustiveness. Any case it covers also
needs an unguarded arm (or `case _`). Otherwise the match is rejected as
non-exhaustive.

#### Or-Patterns

One arm can list several patterns, separated by `,`. It matches when any of them
does. Every alternative must bind the same names. A guard after the last
alternative applies to whichever one matched:

```
enum Shape {
    case circle(int radius)
    case rect(int w, int h)
    case dot
}

func size = (Shape s, out int) {
    return match s {
        case .circle(n), .rect(n, _) -> n
        case .dot -> 0
    }
}

func small = (int n, out bool) {
    return match n {
        case 1, 2, 3 -> true
        case _ -> false
    }
}
```

```
match shape {
    case .circle(n), .rect(w, h) -> 1    // Error: the alternatives bind different names
    case .dot -> 0
}
```

#### Nested and Struct Patterns

Where a case carries a payload, you can put another pattern in place of a name:
an enum case, a literal, `_`, or a struct pattern. A struct pattern lists fields
in brackets. `[x = 0, y]` checks that the field `x` is `0` and binds the field
`y` to the name `y`. Inside a nested position, a bare lowercase name always
binds:

```
enum Shape {
    case circle(int radius)
    case rect(int w, int h)
}

enum Slot {
    case empty
    case full(Shape shape)
}

struct Point {
    var int x
    var int y
}

func slot = (Slot s, out string) {
    return match s {
        case .full(.circle(r)) -> "circle \{r}"
        case .full(.rect(w, 0)) -> "flat \{w}"
        case .full(_) -> "other shape"
        case .empty -> "empty"
    }
}

func where = (Point p, out string) {
    return match p {
        case [x = 0, y = 0] -> "origin"
        case [x = 0, y] -> "on the y axis at \{y}"
        case [x, y] && x == y -> "diagonal"
        case _ -> "elsewhere"
    }
}
```

A payload pattern such as `.full(.circle(r))` covers only part of its case. It
counts toward exhaustiveness only when another arm covers the rest.

#### Range Patterns

`lo..hi` matches a number or `char` in the half-open range `lo <= v < hi`. This
is the range that `for i of lo..hi` walks. `lo..=hi` is the closed range
`lo <= v <= hi`. The endpoints are literals or names. You can use a range at the
top level, as an alternative in an or-pattern, or in a payload position. For any
other test, use a guard:

```
func grade = (int score, out string) {
    return match score {
        case 90..=100 -> "A"
        case 80..90 -> "B"
        case _ && score >= 0 -> "C"
        case _ -> "invalid"
    }
}

func is_letter = (char c, out bool) {
    return match c {
        case 'a'..='z', 'A'..='Z' -> true
        case _ -> false
    }
}
```

`..=` works only in patterns. Ranges in `for` loops and slices are always
half-open.

### Switch Statement

`switch` tests a series of independent boolean conditions:

```
switch {
    case x > 100 {
        Console.write("big")
    }
    case x > 10 {
        Console.write("medium")
    }
    case _ {
        Console.write("small")
    }
}
```

A `->` arm produces the value of the switch. Bind that value, as in `var label = switch { ... }`. A `switch` used as a statement discards it.

Unlike `match`, each `case` has its own boolean condition. When you use a `switch` as a value, you need a `case _` arm.

### While Loop

```
while x < 10 {
    Console.write("\{x}")
    x += 1
}

// With update clause
while x < 10; x += 1 {
    Console.write("\{x}")
}
```

### For Loop

Loop over each item in an array:

```
const int[] items = [1, 2, 3]
for item of items {
    Console.write("\{item}")
}
```

Loop over a range:

```
for i of 0..10 {
    Console.write("\{i}")
}
```

A range's end is read once, before the first pass. Changing what it reads inside
the body doesn't change the number of passes. `for i of 0..xs.length` runs once
for each element `xs` had when the loop started, even if the body pushes onto
`xs`.

Loop variables are **const**: assigning to `x` in `for x of arr` is an error,
whatever the element type. Use `for ref x of arr` to change the elements. There
is no `for var`; for a copy you can change, write `var y = x` in the body:

```
var Point[] points = [Point(0, 0), Point(0, 0)]
for ref p of points {
    p.x = 1     // mutates the element in the array
}
```

The loop variable **borrows the element**. It is not a copy. Your writes land in
the array immediately, so later reads of the array, or of any alias, see them
within the same pass. Nothing is written back when the pass ends. Arrays have a
fixed length, so the element stays in place for the whole loop.

`for ref` requires a `var` array. A `const` array is rejected. You can't use
`for ref` with a range.

`for ref` works the same way over a `List`, `StableList`, `LinkedList`, `Tree`
or `Graph`. Each element is borrowed in place, so writes land in the container.
The body can't change the container itself: no `push`, `add` or `set` while you
iterate over it:

```
var scores = List<int>()
scores.push(10)
scores.push(20)
for ref s of scores {
    s = s + 1       // the list now holds 11, 21
}
```

Your own `Enumerable` types can't lend their elements in place, so `for ref`
over one is an error. Loop over the indices instead, and write back through the
type's methods.

`for mv x of list` takes the list, and the body owns each element in turn, first
to last. You can move `x` on, and it ends with the pass if you don't. The list
can't be used after the loop. Leaving the loop early destroys the elements that
are left:

```
var names = List<string>()
names.push("Ada")
names.push("Grace")
var long_names = List<string>()
for mv name of names {
    if name.length > 3 {
        long_names.push(mv name)
    }
}
```

It works with a `List`: a variable you own, a call's result, or a field you may
move out.

A loop can have an update clause:

```
var total = 0
for item of items; total += item {
    // total accumulates after each iteration
}
```

A `for` over a `List` borrows each element in turn. The body can read the list
but can't change it: no `push`, `pop` or `set`, no `ref` pass, and no
assignment. To change the list while looping, loop over its indices:

```
var counts = List<int>()
counts.push(1)
for c of counts {
    Console.write("\{c} of \{counts.length}")   // reading is fine
}
for i of 0..counts.length {
    counts.set(i, counts.at(i) * 2)             // an index loop may change it
}
```

You can also loop over a `List` returned by a call. The call runs once. The loop
owns the result and frees it when the loop ends:

```
func evens = (int count, mv out List<int>) {
    var l = List<int>()
    for i of 0..count {
        l.push(i * 2)
    }
    return l
}

func sum_evens = (int count, out int) {
    var total = 0
    for e of evens(count) {
        total += e
    }
    return total
}
```

`for x of` works with any type that conforms to `Enumerable<T>`: `List`,
`StableList`, `LinkedList`, `Tree`, `Graph`, or your own. The trait requires
`at(self, int i, ref out T)`. Your `at` must bound `i` by one of the type's
fields, or a field of one, such as `self.books.length`. The loop runs `i` from 0
up to that bound and binds `.at(i)`:

```
mv struct Shelf: Enumerable<string> {
    mv List<string> books
    func at = (self, int i: i >= 0 && i < self.books.length, ref out string) {
        return self.books.at(i)
    }
}

var books = List<string>()
books.push("Emma")
books.push("Dune")
const shelf = Shelf(mv books)
for b of shelf {
    Console.write("\{b} ")    // Emma Dune
}
```

A struct with the same members but no `: Enumerable<T>` can't be looped over. If
a type declares the trait and its `at` has no such bound, you get an error at
that declaration.

A `Set` loops over its values, and a `Map` over its entries, with a name for
the key and one for the value (`_` skips one):

```
var ages = Map<string, int>()
ages.set("Ada", 36)
ages.set("Alan", 41)
for [name, age] of ages {
    Console.write_line("\{name} is \{age}")
}

var tags = Set<string>()
tags.add("new")
for tag of tags {
    Console.write_line(tag)
}
```

The order is the table's own: it isn't the order things were added in, and it
can change when the table grows. Sort `ages.keys()` for a set order. As with a
`List`, the names borrow what the table holds and the body can't change the
table; loop over `ages.keys()`, a copy, to add or remove entries. One name over
a `Map` is an error, and `for ref` isn't available for either.

A type that works its items out as they're asked for, instead of storing them,
conforms to `Iterable<T>`: `has_next` says whether there is another item, and
`next` gives it and moves past it. `string.split` and `string.lines` return one.
Their items are views of the string, so the loop copies nothing:

```
const csv = "ada,36\nalan,41"
for line of csv.lines() {
    for field of line.split(",") {
        Console.write("[\{field.to_string()}]")    // [ada][36][alan][41]
    }
}
const fields = csv.split(",").to_list()   // a List<string>, to keep or index
```

Your own types work the same way:

```
struct Countdown: Iterable<int> {
    var int left
    func has_next = (self, out bool) => self.left > 0
    func next = (ref self {}, out int) {
        self.left -= 1
        return self.left + 1
    }
}

for n of Countdown(3) {
    Console.write("\{n} ")    // 3 2 1
}
```

The loop works on its own copy, so looping over a variable twice gives the same
items twice. A type that owns memory isn't copied: looping over a variable of one
uses it up. The body can't change what the items point into, and `for ref` isn't
available.

The same `[a, b]` form over a list or an array destructures each element, by
position for a tuple and by field name for a struct:

```
for [width, resizable] of [[640, true], [800, false]] {
    Console.write_line("\{width} \{resizable}")
}
```

### Break and Continue

```
var should_exit = false
var should_skip = false
while true {
    if should_exit {
        break
    }
    if should_skip {
        continue
    }
    // ...
}
```

### Nested Blocks

A bare `{ ... }` block is a plain lexical scope. Values declared inside it are
destroyed at the closing brace, in a predictable order. This is a
zero-cost way to release a `mv` value before the enclosing function ends. A
name declared in the block is not visible after it, and can shadow an outer
binding:

```
const shared = "outer"
{
    var temp = "heap value".to_string()
    Console.write(temp)         // "heap value"
}                               // temp's storage is released here
Console.write(shared)           // "outer"
```

A `return` inside a nested block returns from the enclosing function.

### Return

```
return value
```

### Branch Values

A one-line branch gives its value with `->`. A block branch gives its value with
`let`, which works like `return` in a lambda body. A bare expression in a block
does not produce a value:

```
const result = if x > 0 -> "yes"
               else -> "no"

const grade = if score > 90 {
    var bonus = 2
    let "A+\{bonus}"
} else {
    let "B"
}
```

`let` does not return from the function. A function must use `return` to produce
its value. Using `let` outside a branch, such as in a plain function body or
block, is a compile error. A `return` inside a branch of an expression returns
from the enclosing function and skips the rest of the expression:

```
func size = (string text, out int) {
    const n = if text == "" {
        return -1
    } else {
        let text.length
    }
    return n * 10
}
```

### Panic

```
panic("something went wrong")
```

`panic` ends the program with your message, and says where it was:

```text
something went wrong
  at src/main.nm:12
```

When a method of the System library panics (`map.get_or_panic(key)` for a key
that isn't there), the line is the one that called it. Finding it takes a debug
build, which is the default: a `--release` build may print the message alone.

### Todo

```
todo("not implemented yet")
```

`todo` marks code you haven't written yet. When it runs, it prints the message and exits. It also satisfies return requirements, so code containing `todo` type-checks.

## Expressions

### Literals

```
// Numbers
const a = 42
const b = 3.14
const c = -5

// Integer literals in other bases
const hex = 0xFF            // hexadecimal (255)
const oct = 0o377           // octal      (255)
const bin = 0b11111111      // binary     (255)
const group = 0xCAFE_F00D   // underscores are digit separators

// Strings (multiline supported - start continuation lines with ")
const s = "Hello, World!"
const multi =
    "Line 1
    "Line 2

// Characters
const ch = 'h'

// Booleans
const flag = true

// Null
var int? nothing = null
```

You can write integer literals in four bases. Use the `0x` prefix for
hexadecimal, `0o` for octal and `0b` for binary. All are case-insensitive and
are inferred as `int`:

```
const int mask = 0xFF00FF00
const int perms = 0o755
const int flags = 0b101010
```

You can separate digits with underscores in any base (`1_000`, `0xCAFE_F00D`,
`0b1010_1010`). The underscores are ignored. Like decimal literals, literals in
other bases convert to any integer type whose range they fit (see
[Type Coercion](#type-coercion)):

```
const uint8 byte = 0xFF         // Valid: 255 fits in uint8
const uint8 overflow = 0x100    // Error: 256 out of range
```

### Compile-time Embedding

`#embed_file("path")` is a string literal that holds the contents of the file at
`path`. The file is read once, at compile time. The built program does not read
it at run time or depend on its location. The path is relative to the package
root (the folder containing `package.jsonc`). If there is no package root, it is
relative to the folder of the file being compiled:

```
const banner = #embed_file("assets/banner.txt")
Console.write(banner)
```

The result behaves like any string literal you type: `.length`, slicing and
concatenation all work. If the file can't be read, you get a compile error.

### Arrays

```
const numbers = [1, 2, 3, 4, 5]
const int[] empty = []

// Array operations
const combined = [1, 2] + [3, 4]    // [1, 2, 3, 4]
const repeated = [1, 2] * 3         // [1, 2, 1, 2, 1, 2]
```

`+` and `*` build a new `Array<T>` that owns copies of the elements. Strings get
their own bytes, and structs and nested rows are copied. The result never shares
storage with its operands. Repeating an array fewer than 1 times gives an empty
array.

### Ranges

```
const range = 0..5     // [0, 1, 2, 3, 4]
```

### Operators

#### Arithmetic

- `+`, `-`, `*`, `/`, `%` (modulo)
- `+=`, `-=`, `*=`, `/=`, `%=` (compound assignment)

#### Comparison

- `==`, `!=`, `<`, `<=`, `>`, `>=`

#### Logical

- `&&` (AND), `||` (OR), `!` (NOT)

#### Bitwise

- `<<`, `>>` (bit shift)
- `&` (bitwise AND), `|` (bitwise OR), `^` (bitwise XOR)

#### Operator Precedence (lowest to highest)

| Precedence | Operators                                                                          |
| ---------- | ---------------------------------------------------------------------------------- |
| 1          | `=`, `+=`, `-=`, `*=`, `/=`, `%=`                                                  |
| 2          | `??`, `!!`                                                                         |
| 3          | `\|\|`                                                                             |
| 4          | `&&`                                                                               |
| 5          | `==`, `!=`                                                                         |
| 6          | `<`, `<=`, `>`, `>=`                                                               |
| 7          | `\|`                                                                               |
| 8          | `^`                                                                                |
| 9          | `&`                                                                                |
| 10         | `<<`, `>>`                                                                         |
| 11         | `+`, `-`                                                                           |
| 12         | `*`, `/`, `%`                                                                      |
| 13         | unary `-`, `!` (unary NOT)                                                         |
| 14         | postfix `.` member, `?.`, `()` call, postfix `!` (propagate), `as`, `[i]` (unsafe) |

The range operator `..` isn't in the table because its two sides bind differently.
Its end is the whole expression to the right, so `0..n + 1` is `0..(n + 1)`. Its
start is only the term just before it, so write `(n + 1)..10` with parentheses.

A prefix operator applies to the whole postfix chain after it: `!a.b.c()` is
`!(a.b.c())`. Postfix operators bind tighter than any binary operator, so
`a ?? b.c` is `a ?? (b.c)`. The coalescing operators `??` and `!!` bind more
loosely than `&&`, so `a ?? false && false` is `a ?? (false && false)`. The
bitwise operators bind **tighter** than comparisons, so `flags & mask == mask`
is `(flags & mask) == mask` without parentheses.

#### Operator Overloading

A struct can define how operators work on it, using functions whose names start
with `#`:

```
struct Vec2 {
    var int x
    var int y

    func #op_add = (self, Vec2 other, out Vec2) {
        return Vec2(self.x + other.x, self.y + other.y)
    }

    func #op_mul = (self, int scalar, out Vec2) {
        return Vec2(self.x * scalar, self.y * scalar)
    }
}
```

The supported operator functions are `#op_add` (+), `#op_sub` (-), `#op_mul` (\*), `#op_div` (/), `#op_mod` (%), `#op_eq` (==), `#op_ne` (!=) and `#op_cmp` (`<`, `<=`, `>`, `>=`). The `as` cast has its own function, `#op_as` (see [Custom Struct Casting](#custom-struct-casting)).

Define either `#op_eq` or `#op_ne` and you get both `==` and `!=`. A struct with
`#op_eq` but no `#op_ne` gets `!=` as the negation of `==`, and the reverse also
works:

```
struct Vec2 {
    var int x
    var int y

    func #op_eq = (self, Vec2 other, out bool) {
        return self.x == other.x && self.y == other.y
    }
}

const a = Vec2(1, 2)
const b = Vec2(1, 2)
const bool same = a == b   // true
const bool diff = a != b   // false
```

Each function covers the matching infix operator and its compound assignment
form:

```
struct Vec2 {
    var int x
    var int y

    func #op_add = (self, Vec2 other, out Vec2) {
        return Vec2(self.x + other.x, self.y + other.y)
    }

    func #op_sub = (self, Vec2 other, out Vec2) {
        return Vec2(self.x - other.x, self.y - other.y)
    }

    func #op_mul = (self, Vec2 other, out Vec2) {
        return Vec2(self.x * other.x, self.y * other.y)
    }

    func #op_div = (self, Vec2 other: other.x != 0 && other.y != 0, out Vec2) {
        return Vec2(self.x / other.x, self.y / other.y)
    }

    func #op_mod = (self, Vec2 other: other.x != 0 && other.y != 0, out Vec2) {
        return Vec2(self.x % other.x, self.y % other.y)
    }
}

const a = Vec2(4, 6)
const b = Vec2(1, 2)
const sum = a + b   // Vec2(5, 8)
const diff = a - b  // Vec2(3, 4)
const prod = a * b  // Vec2(4, 12)
const quot = a / b  // Vec2(4, 3)
const rem = a % b   // Vec2(0, 0)
```

When the left side of `+=`, `-=`, `*=`, `/=` or `%=` is a struct with the
matching `#op_*` function, the assignment calls that function.

`#op_cmp` is a three-way comparison. It returns a negative `int` when `self`
comes before `other`, zero when they are equal in order, and a positive `int`
when `self` comes after. This one function gives you all four ordering
operators: `a < b` means `a.cmp(b) < 0`, and likewise for `<=`, `>` and `>=`.
They also work in generic code: every type that has an order meets the
`Comparable` bound (see [Trait Bounds](#trait-bounds)), so `larger` or a sort can
order any struct that declares it:

```
struct Version {
    var int major
    var int minor

    func #op_cmp = (self, Version other, out int) {
        if self.major != other.major {
            return self.major - other.major
        }
        return self.minor - other.minor
    }
}

func larger<T: Comparable + Copyable> = (T a, T b, out T) {
    if a > b {
        return a.copy()
    }
    return b.copy()
}

const a = Version(1, 2)
const b = Version(1, 10)
const older = a < b              // true
const top = larger(a, b)         // Version(1, 10)
```

A struct without `#op_cmp` has no ordering:

```
struct Point {
    var int x
}

const lt = Point(1) < Point(2)   // Error: No operator < defined for type Point — declare '#op_cmp' (a negative, zero or positive int) to order it
```

### Division and Modulo by Zero

The right side of integer `/` and `%` has a compile-time contract, as if it were
declared `int other: other != 0`. If the compiler can prove the divisor is zero,
you get a compile error. If it can't prove a run-time divisor is non-zero, you
must guard it. `.at()` treats indices the same way:

```
struct Ratio {
    var int value

    func #op_div = (self, int scale: scale != 0, out Ratio) {
        return Ratio(self.value / scale)
    }
}

var r = Ratio(100)
var half = r / 2        // 2 is provably non-zero

var n = 2
var q = 10 / n          // n's initializer proves it non-zero

if n != 0 {
    var third = 10 / n  // the guard discharges the divisor contract
}
```

- `5 / 0` and `5 % 0` are compile errors: `Parameter constraint
  not satisfied: divisor`.
- A run-time divisor that can't be verified gives the error `Parameter constraint
  cannot be verified`, except in code inside the System library. To fix it, add
  a guard (`if n != 0`, `if n > 0`, or a clamp) or use a value that is provably
  non-zero.
- Float division by zero has no constraint. It gives IEEE ±inf or NaN.
- NaN fails every ordered comparison, so `x < 0.0` being false doesn't prove `x >= 0.0`.
  To leave early, write the guard as `if !(x >= 0.0) { return }`.
- The built-in integer types declare this contract on their operator functions
  (`#op_div = (self, int divisor: divisor != 0, out
  int)`). These declarations only state the contract. Arithmetic on these types
  still compiles to native instructions. Any operator function, built-in or your
  own, carries its contracts the same way, and they are checked everywhere the
  operator is used.
- If you put a constraint on a parameter of your own operator function
  (`#op_div … int scale: scale != 0`), it is checked wherever the operator is
  used, and an argument that provably violates it is an error. Inside the
  function, the constraint also satisfies the checks on its own divisions.

### Integer Overflow

Integer arithmetic wraps silently, using two's complement. It does not trap,
promote to a wider type or panic:

```
var uint8 a = 200
a += 100
Console.write("\{a}")   // 44 — wrapped

var int8 b = 120
b += 120
Console.write("\{b}")   // -16 — wrapped
```

The only compile error is for a literal that doesn't fit its target type (see
[Literal Coercion](#literal-coercion)). Values computed at run time wrap. If you
don't want wrapping, use a wider type (`int64`, `uint64`) or constrain the
operands before the operation. Constraint checks allow for wrapping: a sum
proves an index only when it can't overflow (see
[How Constraints Are Evaluated](#how-constraints-are-evaluated)).

A shift (`<<`, `>>`) takes its count modulo the width of the value being
shifted: 64 for `int`, 32 for `int32`, 8 for `uint8`. A left shift wraps the
result to the type, like other arithmetic. The count can be any integer type,
signed or unsigned (see [Shift Counts](#shift-counts)):

```
var x = 1
x = x << 70
Console.write("\{x}")   // 64 — 70 modulo 64 is 6

var int32 y = 1
y = y << 33
Console.write("\{y}")   // 2 — 33 modulo 32 is 1
```

### Evaluation Order

Operands are evaluated from left to right. A method call's receiver is evaluated
before its arguments. Arguments are evaluated from left to right, and each one's
side effects finish before the next one starts.

What proves an argument's constraint must still hold once the later arguments
have run. So `item(xs, 0, drop(ref xs))` is an error when `item` needs
`i < xs.length` and `drop` may shorten the list.

`&&` and `||` short-circuit: the right side runs only if the left side doesn't
decide the result. `?.` and `??` evaluate the left side once. `a?.m(x)` runs the
call, including its arguments, only when `a` is not null. `a ?? b` runs `b` only
when `a` is null. `!!` works like `??` for results.

### Cast Operator (`as`)

Use `as` to convert a value to another type:

```
const x = 42
const f = x as float
const b = x as int8
```

These casts are allowed:

- `int` ↔ `int` (any sizes)
- `int` ↔ `float`
- `float` ↔ `float`
- `bool` ↔ `int`
- `char` ↔ `int`

`as` converts the value, so `2.7 as int` is 2. A float to int cast truncates
toward zero and saturates at the limits of the target type: `1e30 as int` is the
largest `int`, `300.7 as uint8` is 255, `-1.0 as uint` is 0, and NaN is 0. An int
to int cast wraps instead: `300 as uint8` is 44. To get a float's IEEE 754 bits
instead of converting its value, use `x.to_bits()` and `float.from_bits(bits)`.
The bits are a `uint64` for `float` and `float64`, and a `uint32` for `float32`.

#### Enum Case Casts

Use `as` to convert between a base enum value and its case-typed (`Enum.case`)
form:

```
mv enum Res {
    case err(string message)
    case ok(int count)
}

var r = Res.ok(42)
var Res.ok ok = r as Res.ok
var back = ok as Res
```

- `r as Res.ok` is a **checked cast**. It checks the value's case at run time and
  panics if it doesn't match (`base to case conversion: the value carries
  a different variant`). You have to ask for this check, like with the
  `_or_panic` methods. A base value never converts to a case type implicitly.
- Both directions **copy**. The result is an independent value, and the source
  keeps ownership.
- If an enum's payloads can't be deep-copied (a trait or `mv` struct payload),
  the cast is rejected. Use `match` to move the payload out.

#### Custom Struct Casting

A struct can define its own cast with `func #op_as`:

```
struct Dog {
    var int value

    func #op_as = (self, out Cat) {
        return Cat(self.value + 1)
    }
}

struct Cat {
    var int value
}

const dog = Dog(9)
const cat = dog as Cat
```

#### Implicit Casting

Some widening happens without `as`. The rules are exactly those of
[Type-to-Type Coercion](#type-to-type-coercion): to a type of the same
signedness that is the same size or larger, from unsigned to a larger signed
type, never from signed to unsigned, and constants wherever their value fits.
This includes the operands of arithmetic and bitwise operators, so `uint + int`
needs an `as`. Comparisons are the exception: a signed and an unsigned operand
are compared by value (see [Mixed-Sign Comparisons](#mixed-sign-comparisons)).

### String Operations

```
const greeting = "Hello, " + name     // Concatenation
const dashes = "-" * 10              // Repetition: "----------"
```

You can compare strings with `==` and `!=`, and order them with `<`, `<=`, `>`
and `>=` (the library's `string.#op_cmp`). The order is lexicographic by byte, so
a prefix sorts first (`"app" < "apple"`, `"ab" < "b"`).

### String Interpolation

Put an expression in a string with `\{...}`. It calls `.to_string()` on the value for you:

```
Console.write("Hello, \{name}. You are \{age} years old.")
const arr = [1, 2, 3]
Console.write("\{arr}")             // Arrays stringify element-by-element
```

A float is written as the shortest decimal text that reads back as exactly the
same value. `0.1` is `0.1`, `3.0` is `3.0` (whole values keep a `.0`), and
`1.0 / 3.0` is `0.3333333333333333`. Values below `1e-4`, or from `1e16` up, use
exponent form (`1e-05`, `1.5e+20`). Infinities and NaN are `inf`, `-inf` and
`nan`. `float.to_string()` gives the same text. For a fixed number of decimals,
use a precision (`\{x:.2}`, below).

```
Console.write_line("\{0.1} \{3.0} \{1.0 / 3.0} \{0.00001}")   // 0.1 3.0 0.3333333333333333 1e-05
```

A format spec after the expression, `\{expr:spec}`, pads, aligns or changes the
base of the output. The spec is checked at compile time against the type of the
expression. An invalid spec or a type mismatch is a compile error, never a
run-time surprise. A spec has a fill, a width, a float precision and an integer
base, in that order. Each part is optional:

- `<N` / `>N`: left-align or right-align in a field N characters wide, padded
  with spaces. A width on its own right-aligns (pads on the left).
- `0N`: pad with zeros to width N, between the sign and the digits. Integers and
  floats only. `0` and `<`/`>` are alternative fills and can't be combined.
- `.N`: write a float with N decimal places, in fixed notation. A precision on a
  non-float is a compile error.
- `x` / `X` / `b` / `o`: write an integer in hexadecimal (lower or upper case),
  binary or octal. A base on a non-integer is a compile error. In every base, a
  negative value is written as a `-` followed by its magnitude.
- `n` (or `N`): add a thousands separator every three digits. Integers and floats
  only. A float without a precision gets two decimals, and `.N` changes that.
  You can combine this with width and alignment, but not with zero padding.
  A 64-bit integer is written exactly.
- `e` / `E`: write a float in exponential notation (lower or upper case `e`).
  Floats only. A float without a precision gets six decimals. `.N` and width
  work as usual.

```
var price = 9.5
var count = 3
var flags = 255
var label = "Go"
var total = price * (count as float)
var audience = 1234567
var speed = 0.00025
Console.write("total \{total:.2}")
Console.write("[\{label:>8}] [\{count:03}] [\{flags:x}]")
Console.write("[\{label:<8}] [\{flags:08X}] [\{flags:b}]")
Console.write("\{audience:n} viewers")
Console.write("\{total:.2n} owed")
Console.write("speed \{speed:.2e} m/s")
```

A spec that contains `#` or `,` is a custom pattern, also checked at compile
time. A pattern can start with a `<N` or `>N` alignment. Everything after that is
the pattern:

- `0`: a digit slot that is always written, padding with zeros.
- `#`: a digit slot that is written only when there is a digit for it.
- `.`: the decimal point. The slots after it write decimals. Slots ending in `#`
  trim trailing zeros, so `0.00` is exactly two decimals and `0.##` is up to two.
- `,`: the group separator between digit slots. The digits after the rightmost
  comma set the size of every group.
- `%`: multiplies the value by 100 and writes `%` at that position.
- `'...'`: quoted literal text. Any other character is copied as is, so
  `$#,##0.00` needs no quotes.
- `;`: separates at most two sections (`positive;negative`). A negative value is
  written as its absolute value using the second section, which must supply any
  sign. `#,##0.00;(#,##0.00)` gives accounting parentheses.

Patterns don't support exponential notation, the per-mille sign, scaling by a
trailing comma or a third section. For scientific output, use the `:e` spec.
Values are rounded to nearest.

```
var audience = 1234567
var total = 1234567.5
var share = 0.125
var debt = -9876
Console.write("\{audience:#,##0} viewers")
Console.write("\{total:#,##0.00} owed")
Console.write("\{share:0.0%} share")
Console.write("\{debt:#,##0.00;(#,##0.00)}")
Console.write("[\{total:>14#,##0.00}]")
```

Anything else in a spec is a compile error, such as an unknown character, a fill
with no width, or a precision combined with a base:

```
var n = 5
Console.write("\{n:.2}")
// Error: format spec ':.2': precision requires a float, but the value is int
```

### Indexing

Read elements of arrays and strings with `.at()`, and change them with `.set()`:

```
var arr = [10, 20, 30]
const first = arr.at(0)  // 10
arr.set(1, 99)           // arr is now [10, 99, 30]

const str = "hello"
const second = str.at(1)  // 'e' (as char)
```

When the index is a constant, `.at()` checks the bounds at compile time:

```
const arr = [10, 20, 30]
const x = arr.at(5)  // Error: Parameter constraint not satisfied
```

If no guard can prove an index is in range, use one of the forms that check at
run time, so you don't get a compile error:

```
var arr = [10, 20, 30]
var c = arr.at_or_null(50) ?? 0   // null when out of range → 0
var v = arr.at_or(50, 0)          // the fallback when out of range
```

In a nested array, each element is a row. `at_or_null` then returns a nullable
row (`Array<int>?`) that borrows from the outer array:

```
const grid = [[1, 2], [3]]
const row = grid.at_or_null(1) ?? [0]   // [3]
```

`at_or_panic(index)` traps if the index is out of range. Use it when an
out-of-range index is a bug rather than a case to handle. `string` (with `char`
elements), `List`, `StableList` and `LinkedList` have the same set of methods.

### Slicing

`slice(start, end)` returns a `view T`, which is not `mv`. It is a `(ptr, len)`
borrow of the source's buffer, covering the half-open range `[start, end)`. It
copies no elements, so it takes constant time. `T` is the container's element
type: `char` for `string`, and `T` for `Array<T>` and `List<T>`. Read the slice
in place with `.at(i)` and `.length`. For string views, `.to_string()` makes an
owned copy.

A `view T` is always a slice of `T` elements, even when `T` is a struct. A
`view Point` parameter takes `points.slice(0, 2)`, not a single `Point`, and you
read fields through an element (`ps.at(i).x`). To borrow one struct, use a plain
`Point` parameter.

A `view string` is a view of one string's chars. A view of string _elements_,
which is what slicing a `string[]` gives you, is written `view string[]` (or
`view Array<string>`). Passing one where the other is expected is a type
mismatch. For other element types, the array spelling means the same as the
plain one (`view int[]` is `view int`), and `view int[][]` views rows:

```
func total_length = (view string[] words, out int) {
    var t = 0
    for w of words {
        t = t + w.length
    }
    return t
}

const words = ["a", "bb", "ccc"]
const n = total_length(words.slice(0, 2))   // 3
```

You must declare a view binding with the `view` keyword, so the borrow is visible
where it is declared. `view` on its own is a const view. `var view` is a mutable
view that you can point at another slice. The element type is inferred, so you
rarely need to write it:

```
const str = "hello world"
view v = str.slice(0, 5)          // const view, type inferred as `view string`
Console.write(v.to_string())      // "hello"
Console.write("\{v.length}")         // 5

const nums = [10, 20, 30, 40, 50]
view s = nums.slice(1, 4)         // `view int`
Console.write("\{s.length}")          // 3
Console.write("\{s.at(0)}")           // 20
Console.write("\{s.at(2)}")           // 40

var list = List<int>()
list.push(1)
list.push(2)
list.push(3)
view t = list.slice(0, 2)         // delegates to the backing Buffer's slice
Console.write("\{t.at(1)}")           // 2
```

Binding a view without `view` is an error:

```
var v = str.slice(0, 5)   // Error: binding a view requires the 'view' keyword
```

You can also write the type out. `view string v` and `const view string v` are
both const views, and `var view string v` is a mutable view:

```
var view string greeting = "hello world"
var view hi = greeting.slice(0, 5)   // mutable view, re-pointable
hi = greeting.slice(6, 11)
```

#### Borrowing a whole string

A string field can't be copied into a local without saying so. If you only want to
read it, `view` borrows it where it is, with no copy:

```
mv struct Page {
    mv title = "untitled"
    mv string? author = null
}

func describe = (Page page) {
    view title = page.title
    view author = page.author
    if author != null {
        Console.write_line("\{title} by \{author}")
    }
}
```

This works for a field, a variable, or anything a `ref out` call lends
(`xs.at(0)`). The result is a `string` (or `string?`), so you can pass it to any
function that reads one. Its owner still frees it, so you can't move it, store it
or capture it in a closure without a `.copy()`. As with a slice, changing or moving
the source ends the borrow:

```
var page = Page()
view title = page.title
page.title = "new"
Console.write_line(title)   // Error: Borrow 'title' was invalidated by a mutation of its owner
```

#### User-defined sliceable containers

Slicing is a **convention**, not a builtin. To make a struct sliceable, conform
to the `Viewable` trait and write a `slice(start, end, out view T)` method. A
container usually passes the call on to its `Buffer`'s `slice`, all in ordinary
Nomen:

```
pub mv struct UserList: Viewable {
    var length = 0
    mv Buffer<int> items = Buffer<int>()
    pub func slice = (
        self,
        int start: start >= 0,
        int end: end >= start && end <= self.items.cap,
        out view int,
    ) {
        return self.items.slice(start, end)
    }
}
```

`Buffer.slice` borrows a `view` of the buffer's storage, and its `end` constraint
is `end <= cap`. A method that delegates to it must require, or prove, a bound no
larger than that capacity.

A `view` borrows from its source, so the borrow checker enforces three rules:

- **Non-escaping.** You can't assign a view to a variable in an outer scope,
  because it must not outlive its source. You can _return_ a view that borrows
  from `self`, or one you were passed. This is how a `slice` method hands its
  result to the caller, where the view borrows from the value you called it on.
  Slicing a parameter and returning the slice is rejected.
- **Invalidation.** Reassigning the source (`nums = [...]`) frees the buffer the
  view points into. The view becomes invalid, and reading it is a compile error.
  Slice again after the source changes. In a loop, a change further down the body
  comes before the next pass, so a view taken before the loop can't be read at
  the top of a body that changes its source. The same goes for a `ref` borrow.
  Storing a field frees what it held, so it invalidates views taken from it.
- **Every possible source counts.** A view returned by a call borrows from each
  argument it could have come from, because the caller reads only the signature.
  A view set in one arm of a branch may borrow from what either path gave it.
  Changing any of them invalidates it.

```
func bad = (int[] a: a.length >= 2, out view int) {
    return a.slice(0, 2)   // Error: cannot return a view borrowing from a parameter
}

var arr = [1, 2, 3]
view v = arr.slice(0, 2)
arr = [9, 9, 9]
Console.write("\{v.length}")  // Error: borrow invalidated by source reassignment
```

```
var s = "one".copy()
var view w = s.slice(0, 0)
for i of 0..3 {
    Console.write("\{w.length}")  // OK: w is taken again below
    s = "pass \{i}"
    w = s.slice(0, 0)
}
view v = s.slice(0, 0)
for i of 0..3 {
    Console.write("\{v.length}")  // Error: invalidated later in this loop
    s = "pass \{i}"
}
```

```
func same = (view string s, out view string) => s

var name = "ada".copy()
view v = same(name)
name = "grace".copy()
Console.write("\{v.length}")  // Error: v may point into the old name
```

#### Views in structs

A struct can have `view T` fields. Each is a non-`mv` `(ptr, len)` pair stored by
value, so copying the struct copies the borrow, and destroying it frees nothing.
This lets you keep small records over a buffer owned in the same scope, without
copying:

```
pub struct Line {
    var view string text
    var start = 0
    var len = 0
}

var doc = "name other"
var first = Line(doc.slice(0, 4))
first.text.to_string()   // "name" — no heap copy of the slice was made
```

A struct with `view` fields is a **scope-local bundle**. It borrows storage from
the scope that built it, so nothing may keep it for longer. A function can read
one through a plain parameter, because the call ends before that scope does:

```
func render = (Line l) {
    Console.write_line("\{l.start}: \{l.text.to_string()}")
}

render(first)   // 0: name
```

These are all compile errors:

- passing it to a `ref`, `mv`, nullable or variadic parameter, to a constructor
  or a container, or to a task
- returning it when a view borrows from the function's own variables, or inside
  an array, a tuple or a nullable
- assigning it to an outer scope, or capturing it in a closure
- passing it to a call that takes its source by `ref`

A function can return one whose views borrow from `self` or from its `view`
parameters, since those outlive the call. The caller's result then borrows from
what it passed:

```
func first_word = (view string text, out Line) {
    var words = text.split(" ")
    return Line(words.next())
}

const word = first_word(doc)   // borrows from `doc`
```

You can also call methods on it, read its fields, and point them elsewhere while
it lives. A function or method can't store a `view` it was passed in a struct
that belongs to its caller, because the view may not live as long. Set the field
where the source is in scope. A constructor can: its `view` parameters are
checked where it is called.

```
struct Cursor {
    var view string text

    func reset = (ref self, view string text) {
        self.text = text   // Error: borrow escapes its scope
    }
}
```

```
func make_line = (out Line) {
    var doc = "hi"
    return Line(doc.slice(0, 2))   // Error: its 'view' field(s) borrow from this scope
}
```

To keep many records over one long-lived buffer, store `(start, length)` integers
and slice again when you need the data. The records can't outlive the source, so
the scope itself provides the check. Changing a source invalidates every bundle
that borrows from it, until you point the field somewhere valid again. A
`.copy()` of a bundle borrows from the same sources:

```
var doc = "name other"
var first = Line(doc.slice(0, 4))
doc = "other name"
first.text.to_string()
// Error: view field 'text' was invalidated by a mutation of its source
```

Passing the struct to a function or calling a method on it is the same error,
since either could read the field.

### Field Access

```
const point = Point(5, 10)
const x = point.x
```

A field belongs to a value, even one declared `const` with a default. Reading it
from the type is an error. For a constant you can read from the type, declare a
function without `self`:

```
struct Circle {
    pub const sides = 1
    var float radius

    pub func pi = (out float) => 3.14159
}

const pi = Circle.pi()
const sides = Circle.sides
// Error: 'sides' is a field of each 'Circle' value
```

### Method Calls

A method that declares `self` or `ref self` is an **instance method**, which you
call on a value. A method without one is **static**, which you call on the type.
There is no `static` keyword. The call must match the declaration: calling a
static method on a value, or an instance method on a type, is a compile error.

```
// Instance method
point.add(other)

// Static method — called on the type
const zeros = Array.with(0, 3)
```

## Visibility Modifiers

- `pub`: public. Usable from any package, wherever the name is reachable.
- `internal`: usable wherever the name is reachable, but only inside the package
  that declares it.
- No modifier: usable only in the declaring namespace and its descendants.

Visibility depends on **namespaces** and **packages**. A namespace is a directory
path joined with `::`. Library files have namespaces such as `System` and
`System::Controls`. Your program's folders have namespaces relative to the entry
file's directory (`Blah`, `Blah::Sub`). A package is a set of namespaces compiled
together: your program, the System library, or one dependency. Three rules apply
to every access:

1. **Reachability.** Code in namespace `A` can reach a name if the name's
   namespace is `A`, an **ancestor** of `A`, or a namespace that `A`'s file
   **imports**. Parent namespaces need no import: `System::Collections` uses
   `System`'s names directly. `import System` gives you only `System`'s own
   names, never those of its descendants. To use `Controls` names, you need
   `import System::Controls`.
2. **`internal` stays inside the package.** You can use an `internal` declaration
   from any namespace in the same package that can reach it: descendants
   directly, and siblings through an import. No other package can use it. This
   lets the System library share low-level internals, such as `Buffer`'s slab
   accessors, across the library while everything `pub` works for you.
3. **Unmarked stays inside the namespace tree.** A top-level declaration with no
   modifier is usable from its own namespace and its descendants. It is not
   usable from parents or siblings, or through imports. Use this for helpers that
   are private to a namespace, such as `fold_pattern` in `Text::Regex` or a
   container's scratch type.

Each namespace has its own table of types and free functions, so several
namespaces can declare the same name. Your program can have a `Buffer` next to
System's, and both `Neon` and `Neon::Sub` can have a `Pair`. A bare name refers
to the **nearest** declaration you can reach: your own namespace first, then each
parent going outward, then imported namespaces. A qualified name (`Neon::Pair`)
refers to the declaration in that namespace. If the name isn't in your namespace
or a parent, and two imported namespaces both declare it, using the bare name is
an error (`'Pair' is ambiguous`). Qualify it with the namespace you mean.

Library code looks up the library's names first. Declaring a type or function
with the same name as a System internal never changes how System behaves.

The built-in scalar types (`int`, `uint`, the sized ints, floats, `char`,
`string`, `bool`, `func`) are part of the language, not the library. Their names,
operators and members such as `to_string` work in every namespace. Everything
else in `System`, such as `Console`, `Buffer` and `Size`, follows the rules
above.

Struct, enum and extend members are `pub` by default. Fields are the main way you
use a value type, and a trait member is exported as part of the trait's contract.
An `internal` trait member is rejected. `private` is not a keyword. Writing it is
a compile error that points you to leaving the declaration unmarked.

`readonly` is not a visibility. It is a separate modifier that controls who can
write a field. The field can still be read at its declared visibility, but only
the declaring type's own methods can assign it. See
[Readonly Fields](#readonly-fields).

## Type Coercion

### Literal Coercion

A numeric literal converts to the target type if its value fits:

```
const int8 x = 42      // Valid
const uint8 y = 255    // Valid
const int8 z = 256     // Error: value out of range
```

Integer constant expressions convert the same way. A constant expression uses
only integer literals, parentheses, unary `-`, and the arithmetic and bitwise
operators (`+`, `-`, `*`, `/`, `%`, `<<`, `>>`, `&`, `|`, `^`). The compiler
computes its value, which then converts to any integer type it fits. A reference
to a `const` that was initialized from a constant also counts as a constant:

```
const uint32 limit = 4294967295 - 1000
const uint64 bit = 1 << 40
const mask = 0xFF << 8
const uint16 field = mask
var uint64 flags = 0
flags = flags | (1 << 63)
```

A constant that doesn't fit is an error. A negative constant never fits an
unsigned type:

```
const uint8 big = 200 + 100   // Error: 300 does not fit in uint8
const uint64 all = -1         // Error: negative
```

Constants are computed with the same 64-bit arithmetic used at run time. Every
value, including intermediate ones, must fit in `int` or `uint64`, so
`(1 << 63) | 1` is a `uint64` constant. `/`, `%` and `>>` treat their operands as
signed, so those operands must fit in `int`. A shift count must be from 0 to 63,
and dividing by zero is not a constant. An expression that names a variable,
calls a function or casts is not a constant, even if its operands are.

A `const` holds its value in its own type, and a reference to it converts as that
value. After `const int c = 1 << 63`, `c` is negative and does not fit a
`uint64`.

### Type-to-Type Coercion

An integer converts implicitly only to a type that can hold every value of its
current type:

```
const uint8 a = 255
const int b = a        // Valid: uint8 fits in int
const uint c = a       // Valid: uint8 fits in uint
const uint32 d = 4000000000
const int e = d        // Valid: uint32 fits in int (64 bits)
const int32 f = -7
const int64 g = f      // Valid: int32 fits in int64
```

The rules are:

- **Same signedness:** you can convert to a type that is at least as wide, such as
  `int32` to `int` or `uint8` to `uint64`. `int` and `int64` are both 64 bits, as
  are `uint` and `uint64`.
- **Unsigned to signed:** only to a strictly wider type. `uint32` converts to
  `int`, but `uint64` does not.
- **Signed to unsigned:** never. A negative value would silently become a huge
  one, so you must write the conversion with `as`.
- **Constants** (literals and the constant expressions above) convert to any
  integer type their value fits.

These rules apply wherever a value meets a type: declarations, assignments,
arguments, returns, and the operands of arithmetic, bitwise and comparison
operators. In an operation, the right operand converts to the left operand's
type, and an integer constant on the left adapts to the type of the right
operand. The one exception is comparing a signed value with an unsigned one,
described below.

```
func add_count = (uint64 total, int count, out uint64) {
    return total + count as uint64   // explicit: count is signed
}

func add_small = (int count, uint32 small, out int) {
    return count + small             // Valid: uint32 converts to int
}
```

```
func add_count = (uint64 total, int count, out uint64) {
    return total + count   // Error: cannot implicitly convert signed int to unsigned uint64; use 'as uint64'
}

func mask = (uint64 bits, int keep, out uint64) {
    return bits & keep     // Error: signed int into unsigned uint64
}

func add_back = (int count, uint64 total, out int) {
    return count + total   // Error: unsigned uint64 may not fit in int
}
```

`var n = 0` infers `int`. If a counter feeds unsigned code, declare it unsigned:
`var uint64 n = 0`.

#### Mixed-Sign Comparisons

Comparing a signed operand with an unsigned one compares their values, in either
order. A negative value is less than every unsigned value. In C, `-1 < 0u` is
false, because `-1` silently becomes the largest unsigned value. In Nomen it is
true, with no cast:

```
func in_range = (int i, uint64 size, out bool) {
    return i >= 0 && i < size
}

func past_end = (uint64 size, int i, out bool) {
    return size <= i
}
```

When the unsigned operand is a 64-bit `uint` or `uint64`, the compiler has to read
one operand twice to get this right. So one side must contain no calls: a
variable, a field, or arithmetic on them. Comparing two call results is an error
that asks you to use a variable or `as`:

```
func id = (int x, out int) => x
func size = (out uint64) => 10

func check = (out bool) {
    return id(-1) < size()   // Error: bind one side to a variable first, or use 'as'
}
```

A constant on either side still follows the coercion rules above. So `size < -1`
is an error, because a negative constant never fits an unsigned type. It is not a
comparison that is always false.

#### Shift Counts

The right operand of `<<` and `>>` is the count. It can be any integer type,
signed or unsigned. It is taken modulo the width of the left operand (see
[Integer Overflow](#integer-overflow)), and the result has the left operand's
type:

```
func shift = (uint32 bits, int n, out uint32) {
    return bits << n        // a uint32, shifted by an int count
}

func power_of_two = (uint8 k, out int) {
    return 1 << k           // an int: a literal left operand is an int
}
```

## Auto-free

At the end of each scope, the compiler automatically:

- calls `#destroy` on `mv` values that go out of scope
- frees heap-allocated strings and owned values
- cleans up every scope you leave with `break`, `continue` or `return`

Auto-free applies only to types that own heap resources:

- **structs** with a `#destroy` function (see [Destroy Functions](#destroy-functions))
- **strings**, which have heap-allocated character buffers

Value types that own no heap memory need no cleanup: **enums**, **bitsets**,
**tuples**, **arrays of value types**, integers, floats, bools and chars. An enum
or bitset that holds a string still has that string freed automatically, but it
has no destroy logic of its own.

See [MEMORY.md](docs/MEMORY.md) for the full memory model.

## Unsafe Code

`unsafe` is a small set of typed pointer features reserved for the **System
library**. It lets the library write low-level code such as `Buffer`, inline
`Array` storage, `StringBuilder` and `BigInt` once in plain Nomen, instead of
writing raw blocks under `#if META.arch` for each target (see
[CORE_RAW.md](docs/CORE_RAW.md)). Using it in your own code is a compile error:

```
unsafe {
    var p = 0
}
// Error: 'unsafe' is reserved for the System library — raw pointer
// manipulation is not available to user code
```

All of these are reserved for System library source: `unsafe` declarations and
blocks, `ptr` types (for locals, fields, parameters and return types), pointer
casts and indexing, the per-instantiation constants, **and raw code blocks**,
which can do everything `unsafe` can. No expression you can write has a pointer
type, so your code can't hold or dereference a pointer.

In the library, `unsafe func` makes the whole function body an unsafe context,
and `unsafe { ... }` limits it to one block:

```
// In the System library:
unsafe func decode = (ref self, int i, out char) {
    return (self as ptr char)[i]
}
```

The two forms are interchangeable, but the block form is preferred. The System
library declares a plain `func` with an `unsafe { ... }` block inside, not an
`unsafe func`. Callers see an ordinary function that has already been vetted.

An unsafe context allows three extra things:

- **`ptr T` values:** a machine word that holds the address of a `T`. You declare
  it like any other type (`var ptr uint64 p = ...`). It is passed as a scalar and
  is 8 bytes on both backends.
- **Indexing:** `p[i]` loads a `T` from `p + i * sizeof(T)`, and `p[i] = v` stores
  one. `T` can be a scalar, a `string` (the two-word pointer and length pair) or
  a value struct. Indexing a heap `Array<T>` reaches its inline element storage.
- **Pointer casts:** between integers and `ptr T` (reinterpreting the bits), from
  `string` to `ptr char` (the string's bytes), and from a struct pointer to
  `uint64` (for example, `self as uint64` to reach a header word).

Everything else works as usual. Parameter bounds constraints are still verified
at compile time, named string and struct locals are still auto-freed, and pointer
operations outside an unsafe context are still rejected.

Generic bodies can use these per-instantiation constants as ordinary expressions:
`T_SIZE` (the element's size in bytes), and `T_NEEDS_STRDUP` and `T_FAT` (bools
that are true when `T` is `string`). Each specialization replaces them with
literals and removes the dead branch of any `if` they control.

## Compile-Time Conditionals

Compile-time conditionals choose code for each compilation target **before any
checking happens**. They work on ordinary Nomen code, use the language's own
keywords, and also select a target's raw code block. Conditions read the `META`
namespace and must be compile-time constants.

For several arms, use `#switch`. You write it exactly like the runtime switch:

```
#switch {
    case META.arch == "aarch64" -> Console.write_line("arm")
    case META.arch == "c" { Console.write_line("c target") }
    case _ -> Console.write_line("other")
}
```

As there, `case _` is the catch-all. It must be the last arm, and you can have
only one. Without it, nothing is compiled when no case matches.

For a single either-or choice, use `#if` with a bare `else`, like the runtime
`if`:

```
#if META.arch == "c" {
    Console.write_line("portable path")
} else {
    Console.write_line("not c")
}
```

`META.arch` is the compilation target: `"c"`, `"aarch64"` or `"js"`. The
raw-block dialect is a separate choice. `#raw` is the target's default, which
is assembly on aarch64 and C on the C backend. `#raw("c")` marks C source that
is compiled as a companion file (see "Unsafe Code"). `META.platform` is the
target platform: `"macos"`, `"linux"` or `"windows"` by default, or whatever
`--platform` passes.

Conditions combine with `==`, `!=`, `<`, `<=`, `>`, `>=`, `&&`, `||`, `!`,
parentheses and arithmetic (`+ - * / %`). Arithmetic works on integers only,
and dividing by zero at compile time is an error. `META.arch` and
`META.platform` are compile-time strings, and int literals are compile-time
ints. A bare `META` value is an error. A condition must be a bool, so compare:

```
#if META.arch == "c" && 2 + 3 >= 4 {
    Console.write_line("portable path")
}
```

When a **raw** arm is meant for one target, name that target: `#if META.arch ==
"aarch64" { #raw { ... } }`. Don't use `else` for it. The `else` arm means
"every other target", which includes `"js"`, and a raw body means nothing
there. The JS backend ignores raw blocks entirely, so an explicit arm just
adds nothing to a JS build.

```
#if META.arch { }
// Error: #if condition must be a bool — compare META values with
// == / != (e.g. META.arch == "c")
```

Arms hold ordinary Nomen:

- statements inside a function body
- whole declarations at file scope
- fields and methods inside a struct or trait body

In a type body, the selected arm's members become part of the type before it is
checked. The constructor covers selected fields like any other.

Conditionals are resolved before the checker runs, and only the selected arm is
checked. A dead arm may refer to names that don't exist for this target. If no
arm matches and there is no `else`, the whole conditional disappears:

```
#if META.platform == "macos" {
    struct MacOnly {
        pub func hello = (self, out string) {
            return "mac"
        }
    }
}
```

A type body can choose its own members per target:

```
struct Config {
    var a = 1
    #if META.arch == "c" {
        var c_only = 7
    } else {
        var portable = 9
    }
}
```

A function body can switch implementation per target:

```
func clamp8 = (int v, out int) {
    #if META.arch == "aarch64" {
        return v
    } else {
        if v < 0 { return 0 }
        if v > 255 { return 255 }
        return v
    }
}
```

### Compile-Time Errors (`#error`)

`#error "message"` fails the compile with that message. It is checked like a
statement, so it never fires inside an `#if` arm that wasn't selected. The
usual use is to reject a target:

```
#if META.arch == "js" {
    #error "this module needs a native target"
}
```

A live `#error` always fails, wherever it appears: at file scope, in a function
body or inside a selected arm.

```
#error "Feature X requires a license header"
```

The message can also be a compile-time interpolated string. The `\{...}` parts
are folded like any compile-time string, so a reflection loop can name the
member that broke a rule:

```
#for field of META.info(Point).fields {
    #error "field \{field.name} is not allowed here"
}
```

If the message can't be folded to a compile-time string, for example because it
uses a runtime value, that is a compile error.

### Compile-Time Reflection (`#for` over `META.info(T).fields`)

`#for` repeats a body once for each field of a struct, at compile time. Here it
loops over `META.info(T).fields`. The loop binding is a compile-time value, and
its members are erased before code generation:

```
func describe<T> = (T value, out string) {
    var s = META.info(T).name + "("
    #for field of META.info(T).fields {
        s = s + field.name + " "
    }
    s = s + ")"
    return s
}
```

- `field.name` is the field's name as a compile-time string. You can use it in
  expressions. A `+` between compile-time strings is folded immediately, and so
  is interpolation such as `"tag_\{field.name}"`. Every `\{...}` part must be a
  compile-time value: with a runtime value, the interpolation happens at
  runtime. A format spec (`\{i:08x}`) is never folded.
- `META.info(T).field_count` is the number of fields the loop visits, as a
  compile-time int. You can use it in expressions and compile-time conditions.

### Type-Body Loops and Generated Names (`#` splices)

`#for` also works inside a struct or trait body, where it generates a member for
each reflected field. A `#` splice builds names and types from the loop binding:

- In a member's name, a splice such as `#{field.name}` becomes part of the real
  name.
- In a type position, `#{field.type}` copies the source field's whole type: an
  `int?` field gives an `int?` member, and a `List<int>` field gives a
  `List<int>`. `#{field.type.name}` is the type's name alone, without its `?`
  or its generic arguments. See [Splices in Types](#splices-in-types).
- Inside a generated method's body, `#self` is the type the method landed on.

Names are templates. You can put literal text before the splice
(`get_#{field.name}`) or on either side of a braced splice (`#{field.name}_id`).
The braces stop the splice from swallowing the text after it.

```
pub struct Mirror {
    #for field of META.info(Base).fields {
        pub var #{field.name} = 0
        pub var #{field.name}_count = 0
        pub var #{field.type.name} mirrored
        pub func get_#{field.name} = (self, out string) {
            return META.info(#self).name + "." + field.name
        }
    }
}
```

A generated field behaves like one you wrote by hand, so the constructor covers
it if it has no default. Two things are errors:

- generating a member that is not a field or a method
- looping over an unbound type parameter, because no later specialization can
  check the type body again

A `#for` body may contain another `#for`, such as a member loop inside a
generated type, or a loop inside another loop's body. The outer loop leaves the
inner body alone, so the inner loop's templates resolve against the inner
binding. It folds only the inner loop's iterable, which may use the outer
binding (`META.info(#t).fields`). Inner bodies can use outer bindings too. Each
dotted path resolves against the active bindings, innermost first:

```
struct Base {
    var width = 0
}

#for w of META.info(Base).fields {
    mv struct S_#{w.name} {
        #for f of META.info(Base).fields {
            var #{f.name} = 0
            pub func describe_#{f.name} = (out string) {
                return w.name + "/" + f.name
            }
        }
    }
}
```

Each generated `S_#{w.name}` has the same fields as `Base`. Its methods combine
the outer and inner bindings, so `describe_width` returns `"width/width"`. The
same works for case loops in an enum body, and for loops nested inside a
function-body loop (`#w` and `#i` are folded at each level).

### Compile-Time Iterables (`#for` over ranges and tables)

`#for` can also loop over a compile-time range. The end is excluded, as in a
runtime range loop. The binding is a compile-time value. Write `#i` in
expressions, where it becomes an int literal, and `#{i}` in name templates,
where it becomes the number as text:

```
#for i of 0..4 {
    pub func slot_#{i} = (out int) {
        return #i * 100
    }
}
```

The bounds must be compile-time ints. An empty range (`5..5`) generates nothing.

You can loop over a table, which is a list of compile-time strings. The binding
is a string value: `#word` in expressions and `#{word}` in name templates.

```
#for word of ["get", "post"] {
    pub func handle_#{word} = (out string) {
        return "handled " + #word
    }
}
```

Every table entry must fold to a compile-time string.

`META.info(E).cases` loops over an enum's cases. The binding has:

- `.name`: the case name, as a compile-time string
- `.param_count`: the number of payload parameters, as a compile-time int
- `.params[i]`: one payload parameter, with `.name` and `.type`
  (`.type.name` gives the type's name)

You can use this loop at file or body scope to generate members for each case.
You can also use it inside an enum body, where the loop holds `case`
declarations. Their payload parameters can be spliced from the binding:

- the whole source parameter, type and name exactly (`#{c.params[0]}`)
- just the type, in the type position (`#{c.params[0].type}` or
  `#{c.params[0].type.name}`)
- just the name, in the name position (`#{c.params[0].name}`)

This lets one enum mirror another and keep its payloads:

```
mv enum Shape {
    case point(int x, int y)
}

mv enum Mirror {
    #for c of META.info(Shape).cases {
        case #{c.name}(#{c.params[0]}, #{c.params[1]})
    }
}

pub func main = () {
    var Mirror.point m = Mirror.point(3, 4)
    match m {
        case .point(px, py) {
            Console.write_line("point \{px},\{py}")
        }
    }
}
```

An index past the case's last parameter is a compile error that names the case
and its parameter count (`params[2] is out of range`). Payload splices are
rejected in loops over struct fields, ranges or tables, because only a case
binding has `.params`.

```
pub enum Mirrored {
    #for c of META.info(Shape).cases {
        case #{c.name}
    }
    #if META.arch == "c" {
        case extra
    }
}
```

An `#if` or `#switch` inside an enum body selects cases. A selected case needs a
literal name, because a `#{...}` template needs a `#for` binding. Generated
cases are added after the conditionals are processed.

`META.types_with("attr")` loops over every non-generic struct that has the
attribute (`@attr` above the declaration), in registration order. The binding is
a type. `.name` is the type's name, `#{t.name}` splices it into generated names,
and `META.info(#t)` reflects over the type. You can combine this with field
reflection:

```
@entity
pub mv struct User {
    pub mv name = ""
    pub var age = 0
}

#for t of META.types_with("entity") {
    pub func keys_#{t.name} = (out string) {
        var s = ""
        #for f of META.info(#t).fields {
            s = s + f.name + ","
        }
        return s
    }
}
```

To reflect through a type binding, use `META.info(#t)`. The only member of a
type binding is `.name`.

### Splices in Types

Inside a `#for` body, `#{...}` can go anywhere a type can: a field, parameter or
return type, a generic argument (`List<#{t.name}>`), a cast, a trait's
arguments or an enum case's payload. It also names a type in an expression, to
construct it (`#{t.name}Columns()`) or call one of its functions. This generates
a struct of arrays for every struct marked `@soa`, with one list per field:

```
@soa
pub struct Star {
    pub var int x
    pub var float y
}

#for t of META.types_with("soa") {
    pub mv struct #{t.name}Columns {
        #for f of META.info(#t).fields {
            pub mv #{f.name} = List<#{f.type}>()
        }
        pub func push = (ref self, #{t.name} row) {
            #for f of META.info(#t).fields {
                f.get(self).push(f.get(row))
            }
        }
    }
}

var stars = StarColumns()
stars.push(Star(3, 8.5))
stars.push(Star(6, 1.5))
for x of stars.x {
    Console.write_line("\{x}")   // 3, then 6
}
```

`f.get(self)` works on any value with a field of that name, which is how `push`
pairs each field with its list.

`#{field.type}` copies a type exactly as the field declares it, so it takes no
generic arguments of its own. A `?` or `[]` after it adds to the copied type. A
splice in an expression has to be followed by a call, a member or generic
arguments: a type isn't a value.

### Comptime Binding Spellings

Inside a `#for` body, the loop binding is substituted when the loop expands. It
is not a runtime value. There are three ways to write it:

- **A member is written bare**: `field.name`, `field.get(obj)`,
  `field.set(obj, value)`, `case.name`, `t.name`. The member access shows that
  you mean the binding. `.name` becomes a string literal, `.get` and `.set`
  become ordinary field access and assignment, and `.type.*` reads the declared
  type. An unknown member is an error. `field.name_id` means a member called
  `name_id`, because you can't glue a suffix on in an expression.
- **The binding's whole value needs `#`**: `#i` (a range index), `#word` (a
  table string) or `#t` (the type itself, as in `META.info(#t)`). Loops expand
  before names are resolved, so the compiler can't tell the binding from a local
  with the same name. The binding name is therefore reserved inside the body,
  and a bare `word` there is an error. The `#` marker becomes the value:
  `"handled " + #word` turns into `"handled " + "get"`, `#i` into an int literal
  and `#t` into the type's name.
- **A splice inside an identifier needs `#{...}`**: `#{field.name}`,
  `keys_#{t.name}`, `#{i}`. A declaration's name is plain text, not an
  expression, so it needs this template form. The braces are required, and any
  text glued to either side of `#{...}` is literal (`get_#{field.name}`,
  `#{field.name}_id`).

The reason for the difference is that loops expand before checking. In an
expression, the compiler can recognize the binding from a member access or from
the `#` marker. A name is read by the parser before any binding exists, so it
needs a template.

### Declaration Generation

At file scope, `#for` generates whole declarations: one struct, trait, function
or enum per item, with its name spliced from the binding. Later code uses it by
that generated name. Inside a generated type's body, `#self` is the generated
type's name. A name can have a literal prefix, as in `struct id_#{field.name}`.

```
pub struct Config {
    pub var http = 3
    pub var disk = 4
}

#for field of META.info(Config).fields {
    pub mv struct #{field.name}: Stringable {
        pub var int value
        pub func tag = (self, out string) {
            return META.info(#self).name
        }
    }
}

var h = http(7)          // the generated struct, spelled by its known name
Console.write_line(h.tag())   // "http"
```

A file-scope loop can also add members to an existing type.
`extend struct #{t.name} { ... }` merges the generated methods into that type
before it is checked, along with any `: Trait` conformance written outside the
type. They behave exactly like methods written in the type's body, including
`self` and `ref self`, trait dispatch and the name they are emitted under. The
target type can be declared anywhere in the file.

A generated enum splices its name the same way, and an `#if` inside its body
still selects cases:

```
#for w of ["get", "post"] {
    pub enum Route_#{w} {
        case known
        case unknown
    }
}

var r = Route_get.known
```

```
@entity
pub struct User {
    pub var int id
}

#for t of META.types_with("entity") {
    extend struct #{t.name} {
        pub func kind = (self, out string) {
            return t.name
        }
    }
}

var u = User(1)
Console.write_line(u.kind())   // "User"
```

Generated declarations work with all the other compile-time features. Their
members can use `#if`, derive from the marker traits (the derived methods are
reflection-based defaults) and refer to `META.info(#self)`. Building a type from
computed data, in the style of `@Type`, isn't supported yet. The things you can
loop over are the ones above: `META.info(T).fields`, `META.info(E).cases`,
ranges, string tables and `META.types_with(...)`.

A field binding from `META.info(T).fields` has these members too:

- `#{field.type}`, in a type position, is the field's whole type.
- `field.type.name` is the field's type name as a compile-time string. An `if`
  with a compile-time constant condition keeps only its live arm, so you can
  dispatch on each field's type naturally:

```
mv struct Tagged {
    var int n
    mv string label
}

func zero_ints = (mv Tagged c, mv out Tagged) {
    #for field of META.info(Tagged).fields {
        if field.type.name == "int" {
            field.set(c, 0)
        }
    }
    return c
}
```

- `field.type.args[i]` is one of the field type's generic arguments. Each is
  itself a type, so `args[0].name`, `.arg_count` and `.args[i]` work at any
  depth. Used directly in a comparison, it is the type's name: for
  `StableList<Feature>`, `args[0] == "Feature"`, and for
  `StableList<StableList<int>>`, `args[0].args[0] == "int"`. Together with
  `field.type.arg_count`, this lets you dispatch on containers. It is folded for
  each instantiation, in both source structs and generic instantiations.
- `field.is_struct` is a compile-time bool. It is true when the field is a
  struct that is neither built-in nor a container, which tells you to decode it
  recursively.
- `field.is_array` is a compile-time bool: whether the field is an `Array<T>` (not a
  fixed-size `T[N]`). Its `field.type.name` is the element's name, so check this first
  when you dispatch on names.
- `field.array_depth` is a compile-time int: how many arrays are nested in the field's
  type. It is 1 for `Array<int>`, 2 for `Array<Array<int>>` and 0 for a field that isn't
  an array.
- `field.is_constrained` is a compile-time bool: whether the field has a constraint, or
  another field has one that names it.
- `field.get(obj)` reads the field, with its concrete type.
- `field.copy(obj)` reads a copy of it, which can be changed and stored with `field.set`.
- `field.set(obj, value)` assigns it. It is a statement, not an expression.
- `field.accepts(obj, value)` is what the constraints say about `value`: whether
  setting it would keep the field's own, and those of other fields that name it. Both arguments have to be variables. It is
  `true` for a field without any. `json_decode_into` skips a value that fails it.

`META.generic_name(T)` is the generic type that `T` is an instantiation of: `"List"` for
`List<int>`, and `""` for a type that isn't generic. `META.is_array(T)` is true when `T`
is an array element of another list. As with a named type, its one field in
`META.info(T).fields` is the value.

`META.is_named_type(T)` is true when `T` is an element of a
[named type](#named-constrained-types). Its one field in `META.info(T).fields` is the
value, with the type's constraint.

Inside a generic body where `T` is not yet bound, the loop is **deferred**. It
expands when the body is specialized and `T` is known, and each instantiation
gets ordinary checked code. That is why one generic function can serve every
struct. A `to_string`, `==` or `hash` built on reflection matches the
auto-derived versions field for field.

`META` exists only in these compile-time positions. It is not a runtime value.
Errors are reported at the loop. Examples include an unknown type, a generic
type (reflect over a concrete instantiation instead) or a binding used without
`.name`, `.get` or `.set`:

```
#for field of META.info(Nope).fields {
    var x = 1
}
// Error: META.info: unknown type 'Nope' — reflection is over struct types
```

### Layout Introspection (`META.size_of` / `META.align_of` / `META.offset_of`)

Sizes and offsets are compile-time ints, taken from the same layout the backends
emit. Every struct value starts with an 8-byte vtable word. The fields follow,
packed in order of descending alignment, each at its natural alignment. The
total is padded at the end to a multiple of 8.

```
struct Pair {
    var int64 a
    var int32 b
}

const PAIR_BYTES = META.size_of(Pair)

func probe = () {
    if META.offset_of(Pair, "b") == 16 {
        Console.write_line("b follows a")
    }
}
```

- `META.size_of(T)` is the size in bytes. A `string` is 16 bytes (pointer and
  length), an enum is its tag word plus its widest payload, and a `Box<T>` is
  the heap pointer.
- `META.align_of(T)` is the natural alignment: 1 for `bool`, 4 for `int32` and 8
  for every composite type.
- `META.offset_of(T, "field")` is the field's offset in bytes from the start of
  the value, including the vtable word.

Scalars and built-ins work like structs: `META.size_of(int)` is 8 and
`META.size_of(bool)` is 1.

`T` is a bare type name or a `type T` parameter, which is folded for each
specialization, like the predicates. The field argument is a compile-time
string, so you can use it with reflection:

```
func dump = () {
    #for field of META.info(Pair).fields {
        if META.offset_of(Pair, field.name) >= 8 {
            Console.write_line(field.name)
        }
    }
}
```

Sizes are for the compile target. Native and C builds differ in one case: a
fixed-size stack-array field (`uint64[4] slots`). The native backend stores a
length header before the elements, while the C target uses an inline C array.
`META.size_of` follows the target being checked.

Errors point you to the spelling that works. A generic type has no layout, so
use a concrete one, and a missing field names the type:

```
func probe = () {
    var a = META.offset_of(Point, "z")
}
// Error: META.offset_of: type 'Point' has no field 'z'
```

### Type Parameters (`type T`)

A free function can take a **type** as a parameter. Write it as `type T`, in the
usual `Type name` order, and pass a bare type name when you call it. The
parameter exists only at compile time. It has no runtime slot, and each
specialization's signature leaves it out:

```
struct Point {
    var x = 0
    var y = 0
}

func zero = (type T, out T) {
    var x = T()
    return x
}

const int z = zero(int)
const p = zero(Point)
```

Inside the body, you can use `T` wherever a type goes:

- in declarations: `var x = T()`, or `var T x` with no initializer
- in construction: `T()` calls the struct constructor or gives the built-in's
  zero value. If the struct's fields have no defaults, it builds a zeroed value
  field by field, recursively.
- as a return type

Because `T` is a type, all of reflection works with it: `META.info(T)`, the
compile-time predicates and `#for`. One function can serve every struct:

```
mv struct Sample {
    var count = 0
    mv label = ""
}

func describe = (type T, out string) {
    var s = META.info(T).name + "("
    #for field of META.info(T).fields {
        s = s + field.name + " "
    }
    return s + ")"
}

const names = describe(Sample)
```

Compile-time predicates on the bound type, such as `META.is_struct(T)` and
`META.is_container(T)`, are folded for each specialization. Dead arms are
removed before they are ever checked. A generic function can pass its own type
parameter on as a `type` argument (`inner(T)`), which is bound when the outer
function is specialized.

A `type` argument is a bare name for a concrete struct or built-in type, or a
generic instantiation. `List<int>` names the specialized struct directly, and it
is created on the spot if nothing else has used it yet. Enums, traits, bitsets
and bare generic names are rejected, and so is anything that isn't a type name:

```
func f = (type T, out int) {
    return 0
}
const int bad = f("Point")
// Error: a 'type' parameter takes a bare type name — f(type T)
```

An instantiation argument becomes the specialized type's name, so reflection
works on it like on any concrete type:

```
func name_of = (type T, out string) {
    return META.info(T).name
}

const s = name_of(List<int>)
```

Only free functions can have `type` parameters. A generic method takes ordinary
`<U>` type parameters instead (see [Generic Methods](#generic-methods)). A
`type` parameter takes no declaration keyword, constraint or default value.

### Attributes

Attributes attach compile-time metadata to structs and fields, for reflection
code to read. Write `@name` for a flag, or `@name(args)` with compile-time
literal arguments (string, int, float or bool). Put them on the line or lines
above the declaration, separated by commas. Each attribute holds one value.
Names are snake_case. They are just keys for `attr` and `has_attr`, not symbols,
so they never resolve to types or functions.

```
@sql_table("users")
pub mv struct User {
    @rename("user_name"), @sql_type("VARCHAR")
    mv string user_name
    var int age
    @deprecated
    mv string old_field
}
```

The compiler gives attribute names no meaning. Your generic code reads them
through `META`:

- on a struct: `META.info(T).attr("sql_table")` and `.has_attr("sql_table")`
- on a field: `field.attr("rename")` and `field.has_attr("rename")`

`has_attr` is a compile-time bool, so an `if` on it is folded and the branch not
taken is never checked:

```
func keys<T> = (T value, out string) {
    var s = META.info(T).attr("sql_table") + ": "
    #for field of META.info(T).fields {
        if field.has_attr("rename") {
            s = s + field.attr("rename")
        } else {
            s = s + field.name
        }
        s = s + ","
    }
    return s
}
```

Reading a missing attribute with `attr` is a compile error, never an empty
string, so check `has_attr` first. An attribute carries one value. If you want
to pack several into it, repeat the attribute instead of adding arguments.

Attribute names are ordinary identifiers, but never symbols. A name that matches
a library type does not link that type. For example, `@Table("users")` does not
pull `Controls::Table` into your program.

## Programs

A program starts at `pub func main`. It takes either no parameters or a single
`Init`, which gives you the argument count (`argc`), the arguments (`argv`,
starting with the program name) and whether stdout is a terminal (`is_tty`):

```
import System

pub func main = (Init init) {
    Console.write_line("\\{init.argc} arguments")
}
```

`init.args` holds the first 16 arguments in a fixed-length array whose unused
slots are `""`. A constant index into it is always in range, so
`init.args.at(1)` needs no guard:

```
import System

pub func main = (Init init) {
    for i of 1..init.argv.length {
        Console.write_line(init.argv.at(i))
    }
    Console.write_line("first: \\{init.args.at(1)}")
}
```

`main` can also fail. Declare its errors with `out ! E`, and `!` passes an error
on from any call in it. An error that `main` returns is printed to stderr, and the
program exits with status 1:

```
import System
import System::IO

error ConfigError {
    case empty
}

pub func main = (out ! FileError, ConfigError) {
    const text = File.read_all("config.txt")!
    if text == "" {
        return .empty
    }
    Console.write_line(text)
}
```

When the file is missing, this prints `Error: FileError.not_found`. A case's data is
printed after its name, as in `Error: ParseError.bad_line(line=3)`. An error enum
that has its own `to_string` method is printed with that instead. `main` can't return
a value: call `Process.exit(code)` to end with another status.

A normal return exits with status 0. `panic("message")` prints the message to
stderr with its file and line, and ends the program with a non-zero status, and `todo("...")` does the same. A test
file (below) needs no `main`, because the test harness supplies one.

## Testing

A test is any `pub func <name> = (ref Tester t)` in a `*.test.nm` file. `nomen
test` finds every such file under the current folder, builds a harness that
calls each test function in order, and reports pass or fail for each test:

```
import System
import System::Test

func add = (int a, int b, out int) => a + b

pub func test_add = (ref Tester t) {
    t.expect(add(1, 1) == 2, "1 + 1 should be 2")
}
```

- `t.expect(condition, "message")` records a pass, or a failure with the message.
- `t.equal(actual, expected)` does the same for two equal values, and shows both
  when they differ: `got 3, expected 2`. The type needs `==` and `to_string`. A
  third argument is a message to put before them.
- `t.fail("message")` always fails the test.
- `t.assert(nullable, "message")` fails when the nullable value is null. It has
  an overload for each nullable primitive (`int?`, `string?`, `bool?`, ...).
- `t.expect_panic("message")` says that the rest of the test panics, with a
  message that contains this one. The test fails if it reaches its end instead.
  The file's other tests still run.
- `t.expect_error("code", "message")` says that `code`, which could be the body of
  a function in this file, doesn't compile. The second argument is part of the
  error's message, or its [code](https://nomenlang.dev/errors). Both are string
  literals, written in the test itself.
- `t.bench("label", fn)` benchmarks `fn`, a function with no arguments.
  `t.bench_n("label", fn, n)` fixes the sample count. Run with `--release` to
  get numbers worth comparing.

```
import System
import System::Test

func set_age = (int age: age >= 0, out int) => age

pub func test_pop_empty = (ref Tester t) {
    var Queue<int> queue = Queue()
    t.expect_panic("queue is empty")
    queue.pop()
}

pub func test_negative_age = (ref Tester t) {
    t.expect_error("set_age(-1)", "constraint not satisfied")
}
```

A test fails if it ends without running any check, because it would pass
whatever the code did.

In a test file, a function that looks like a test but can't run as one is an
error, so that no test is skipped silently:

```
pub func test_sum = (ref Tester t, int n) {   // Error: it takes other parameters
    t.expect(n > 0, "positive")
}
```

See [TESTING.md](docs/TESTING.md) for how the test harness is designed. Use
`-f <regex>` to choose which test files run. If a file fails, anything its tests
printed is shown beneath it.

## Standard Library

Import the `System` library (in `core/System/`) with `import System`. The main
entry points are documented below. The rest of the library is a set of small,
focused modules. The table gives one line for each, with a link to its source.
The source files have doc comments, so `nomen docs` renders the full reference.

| Item                                                               | Description                                                                                            |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| [List](core/System/List.nm)                                        | growable, ordered list of values (`push`/`pop`/`at`/`insert`/`sort`); see [List](#list)                |
| [Map](core/System/Map.nm)                                          | key-value map; keys must be `Hashable` + `Equatable`; see [Map and Set](#map-and-set)                  |
| [Set](core/System/Set.nm)                                          | set of unique values; elements `Hashable` + `Equatable`; see [Map and Set](#map-and-set)               |
| [Queue](core/System/Queue.nm)                                      | first in, first out; adds and removes at both ends; see [Queue](#queue)                                |
| [PriorityQueue](core/System/PriorityQueue.nm)                      | gives back the smallest priority first; see [PriorityQueue](#priorityqueue)                            |
| [SortedMap](core/System/SortedMap.nm)                              | key-value map in key order; keys must be ordered by `<`; see [SortedMap](#sortedmap)                   |
| [StableList](core/System/StableList.nm)                            | grow-only list whose element addresses stay valid across `push`                                        |
| [StringBuilder](core/System/StringBuilder.nm)                      | growable byte buffer for building strings piece by piece                                               |
| [Option](core/System/Option.nm)                                    | `Option<T>`: `some(T)` or `none`                                                                       |
| [Result](core/System/Result.nm)                                    | `Result<T, E>`: the checked `ok`/`fail` enum behind `T ! E`                                            |
| [Math](core/System/Math.nm)                                        | math functions (`abs`, `round`, `pow`, `sin`, …); see [Math](#math)                                    |
| [Duration](core/System/Duration.nm)                                | a length of time, such as `Duration.seconds(5)`; see [Time](#time)                                     |
| [Instant](core/System/Instant.nm)                                  | a moment on the monotonic clock, for measuring elapsed time; see [Time](#time)                         |
| [DateTime](core/System/DateTime.nm)                                | a date and time with an offset from UTC: arithmetic, RFC 3339, patterns; see [Time](#time)             |
| [Time](core/System/Time.nm)                                        | sleeping, and the wall clock as a number (static members); see [Time](#time)                           |
| [Random](core/System/Random.nm)                                    | fast splitmix64 pseudo-random generator (not for secrets: see `Crypto::SecureRandom`)                  |
| [Uuid](core/System/Uuid.nm)                                        | unique identifiers, random (`v4`) or in time order (`v7`); see [Uuid](#uuid)                           |
| [Arena](core/System/Arena.nm)                                      | generational arena: one owner, cheap copyable `ArenaRef<T>` handles                                    |
| [LinkedList](core/System/LinkedList.nm)                            | arena-backed doubly-linked list (stable int node ids)                                                  |
| [Tree](core/System/Tree.nm)                                        | arena-backed binary tree (stable int node ids)                                                         |
| [Graph](core/System/Graph.nm)                                      | arena-backed directed graph (stable int node and edge ids)                                             |
| [BigInt](core/System/BigInt.nm)                                    | arbitrary-precision integer (sign-magnitude)                                                           |
| [Text::Regex](core/System/Text/Regex.nm)                           | regular expressions: `test`/`match`/`replace_all`; `compile` once to reuse; `import System::Text`      |
| [Text::Json](core/System/Text/Json.nm)                             | the implementation of `json_decode_into` / `json_encode`                                               |
| [Text::Base64](core/System/Text/Base64.nm)                         | RFC 4648 base64, standard and URL-safe: `encode`/`decode` (`T ! E`)                                    |
| [Text::Hex](core/System/Text/Hex.nm)                               | hex (base16) `encode`/`decode` of bytes, such as digests                                               |
| [Text::Csv](core/System/Text/Csv.nm)                               | read and write comma-separated values; see [Csv](#csv)                                                 |
| [Crypto::Sha256](core/System/Crypto/Sha256.nm)                     | SHA-256 digests: incremental `update`/`finish` or one-shot `hash`                                      |
| [Crypto::Sha512](core/System/Crypto/Sha512.nm)                     | SHA-512 digests: incremental `update`/`finish` or one-shot `hash`                                      |
| [Crypto::HmacSha256](core/System/Crypto/HmacSha256.nm)             | HMAC-SHA256 tags: one-shot `sign`/`verify`, or `update`/`finish`                                       |
| [Crypto::EcdsaP256](core/System/Crypto/EcdsaP256.nm)               | ECDSA P-256 / SHA-256 (ES256): `sign` with a PEM private key, `verify`                                 |
| [Crypto::Ed25519](core/System/Crypto/Ed25519.nm)                   | Ed25519 (EdDSA): `sign` with a seed or PEM private key, `verify`                                       |
| [Crypto::ChaCha20Poly1305](core/System/Crypto/ChaCha20Poly1305.nm) | authenticated encryption (RFC 8439): `seal`/`open` (`T ! E`); `XChaCha20Poly1305` takes 24-byte nonces |
| [Crypto::Scrypt](core/System/Crypto/Scrypt.nm)                     | scrypt password key derivation (RFC 7914): `derive`; also `Pbkdf2HmacSha256`                           |
| [Crypto::SecureRandom](core/System/Crypto/SecureRandom.nm)         | the OS's secure random source: `bytes(n)` for keys, salts and nonces                                   |
| [Buffer](core/System/Buffer.nm)                                    | internal growable slab that the containers use for storage                                             |
| [File](core/System/IO/File.nm)                                     | read, write, copy and describe files, in one call or through a handle; see [Files](#files)             |
| [FileLock](core/System/IO/FileLock.nm)                             | keep other programs out of the same work: a lock on a file or directory                                |
| [Directory](core/System/IO/Directory.nm)                           | create, list, walk and remove directories; see [Files](#files)                                         |
| [Path](core/System/IO/Path.nm)                                     | take file paths apart and join them; see [Files](#files)                                               |
| [Gzip](core/System/IO/Gzip.nm)                                     | compress and decompress; also `Zlib` and `Deflate`; see [Compression](#compression)                    |
| [Tcp](core/System/Net/Tcp.nm)                                      | non-blocking sockets that park coroutines while they wait                                              |
| [Tls](core/System/Net/Tls.nm)                                      | TLS connections using the platform's TLS (clients check certificates)                                  |
| [Http](core/System/Net/Http.nm)                                    | minimal HTTP/1.1 client built on `Tcp`, with `https://` over `Tls`                                     |
| [HttpServer](core/System/Net/HttpServer.nm)                        | HTTP/1.1 server (HTTPS via `listen_tls`) that accepts `HttpConnection`s                                |
| [Url](core/System/Net/Url.nm)                                      | take URLs apart, change them and follow links; see [Url](#url)                                         |
| [QueryParams](core/System/Net/QueryParams.nm)                      | the names and values in a URL's query; see [Url](#url)                                                 |
| [Process](core/System/Process.nm)                                  | run programs: capture output, pipe stdin, spawn and kill children                                      |
| [Env](core/System/Env.nm)                                          | this program's environment variables: `get` (`string?`), `set`, `remove`, `erase` (for secrets)        |
| [Signal](core/System/Signal.nm)                                    | notice Ctrl-C instead of being stopped by it: `catch_interrupt`, `interrupted`                         |
| [Logger](core/System/Logger.nm)                                    | log lines with levels and named values, as text or JSON; see [Logger](#logger)                         |

To use names in nested folders (`IO`, `Net`, `Text`, `Crypto`, `Controls`), import
their namespace, such as `import System::Text`. `import System` only gives you
`System`'s own names (see
[Visibility Modifiers](#visibility-modifiers)).

### Console

Read from `stdin` and write to `stdout` or `stderr`:

```
Console.write("no newline")           // write a string
Console.write_line("with newline")    // write a string followed by '\n'
Console.write_error_line("oops")      // the same to stderr; write_error adds no newline

const line = Console.read_line()   // read a line from stdin (no trailing '\n')
const pw = Console.read_password("Password: ")   // a line typed without echo (`string?`)
const c     = Console.read_char()    // read a single character from stdin
const p   = Console.platform()     // current target platform, e.g. "macos"
const tty = Console.output_is_terminal()   // false when stdout is a file or a pipe
const dev = Console.terminal_name()        // stdin's terminal, e.g. "/dev/ttys003" (`string?`)
```

### Signal and exit

`Signal.catch_interrupt()` records Ctrl-C instead of letting it stop the program,
and `Signal.interrupted()` says whether it was pressed since the last call.
`Process.exit(code)` ends the program with an exit status; it flushes output but
doesn't clean up open values.

```
Signal.catch_interrupt()
while !Signal.interrupted() {
    Time.sleep_ms(50)
}
Process.exit(130)
```

### Ansi

`Ansi` helpers style terminal output with ANSI escapes. Each function wraps a
string in the matching SGR sequence and adds a reset (`ESC[0m`) at the end, so a
style never leaks past the text it wraps:

```
Console.write("\{Ansi.bg_red("ERROR")}: it didn't work")
Console.write_line(Ansi.bold(Ansi.green("success")))
```

- Foreground colors: `black`, `red`, `green`, `yellow`, `blue`, `magenta`,
  `cyan`, `white`, plus `bright_*` variants.
- Background colors: a `bg_*` for each foreground color.
- Styles: `bold`, `dim`, `italic`, `underline`, `blink`, `reverse`, `hidden`,
  `strikethrough`.

### List

`List<T>` is the growable array. Beyond `push`, `pop`, `at` and `set`:

```
var names = List<string>()
names.push("Grace")
names.push("Ada")
names.insert(0, "Edsger")             // before index 0; an index of `length` appends
names.insert_or_panic(3, "Barbara")   // for an index the compiler can't prove

const at = names.index_of("Ada")      // the first match, or -1
const has = names.contains("Alan")

names.sort()                          // by `<`
names.sort_by((a, b) => a.length < b.length)   // `a` belongs before `b`
names.reverse()
names.clear()                         // keeps the storage for refilling
```

`sort` and `sort_by` sort the list in place and are stable: elements that
compare equal keep their order. `sort` needs elements that `<` compares, which
are the numbers, `char`, `string`, and a struct that declares `#op_cmp`;
anything else is a compile error. `sort_by` takes the order as a function and
works for any element. Give it a strict order (`<`, not `<=`), or equal elements
lose their order.

```
mv struct Chore {
    mv string title
    var int priority
}

var chores = List<Chore>()
chores.push(Chore("write", 2))
chores.push(Chore("plan", 1))
chores.sort_by((a, b) => a.priority < b.priority)
```

### Map and Set

`Map<TK, TV>` and `Set<T>` are hash tables. Loop over one with
`for [key, value] of map` and `for value of set` (see [For Loop](#for-loop)), or
copy its contents into a `List`:

```
var stock = Map<string, int>()
stock.set("pear", 3)
stock.set("apple", 7)

var fruit = stock.keys()       // List<string>
fruit.sort()
const counts = stock.values()  // List<int>, in the order keys() lists them

var seen = Set<int>()
seen.add(4)
const all = seen.to_list()     // List<int>
```

The lists hold copies, so `keys`, `values` and `to_list` are errors for
elements that can't be copied, such as trait objects. A loop borrows instead,
and works for any element.

### Queue

`Queue<T>` gives elements back in the order they went in. `push` adds at the back
and `pop` takes from the front:

```
var jobs = Queue<string>()
jobs.push("wash")
jobs.push("dry")
jobs.push_front("sort")         // ahead of the others

while jobs.length > 0 {
    const job = jobs.pop()      // sort, wash, dry
}
const none = jobs.pop_or_null() // null: the queue is empty
```

`push_front` and `pop_back` work the other ends. All four take constant time,
where `List.insert(0, x)` moves every element. `pop`, `pop_back` and `first`
panic when the queue is empty; `pop_or_null` and `pop_back_or_null` give `null`.
`at(i)` counts from the front, and as in a `List`, the index must be provably in
range. A `for` loop goes from front to back and leaves the elements in the queue.

### PriorityQueue

`PriorityQueue<T, TP>` holds values with priorities, and `pop` takes the value with
the smallest one. Equal priorities come out in the order they went in:

```
var due = PriorityQueue<string, int>()
due.push("sweep", 30)
due.push("cook", 10)
due.push("wash", 30)

while due.length > 0 {
    const minute = due.first_priority()   // 10, 30, 30
    const chore = due.pop()               // cook, sweep, wash
}
```

A priority is anything `<` compares: a number, `char`, `string`, or a struct with
`#op_cmp`. Any other type is a compile error. To take the largest first, negate a
number, or give a struct the reverse order. `first` and `first_priority` read the
next entry without removing it. Like `pop`, they panic when the queue is empty and
have `_or_null` forms that don't.

### SortedMap

`SortedMap<TK, TV>` is a map in key order. It has `Map`'s methods except `get`,
and its loops, `keys` and `values` go from the smallest key to the largest. It also
finds the first, last and nearest keys, which are `null` when there isn't one:

```
var prices = SortedMap([10, "small"], [50, "large"], [25, "medium"])
prices.set(75, "huge")
prices.remove(10)

for [price, size] of prices {
    Console.write_line("\{price}: \{size}")   // 25, 50, 75
}

const cheapest = prices.first_key()    // 25; last_key() is 75
const next = prices.key_after(50)      // 75
const within = prices.key_up_to(60)    // 50
const above = prices.key_from(80)      // null
```

| Method       | The key it finds                    |
| ------------ | ----------------------------------- |
| `first_key`  | the smallest                        |
| `last_key`   | the largest                         |
| `key_from`   | the smallest that is `key` or above |
| `key_after`  | the smallest above `key`            |
| `key_up_to`  | the largest that is `key` or below  |
| `key_before` | the largest below `key`             |

Together they walk part of a map:

```
const sales = SortedMap([3, 120], [21, 80], [24, 95], [30, 60])
var total = 0
var day = sales.key_from(20)
while day != null && day < 27 {
    total += sales.get_or(day, 0)
    day = sales.key_after(day)
}
// total is 175
```

Keys need `<`, as priorities do, and not `hash` or `==`: two keys are the same when
neither comes before the other. Each operation takes time proportional to the
logarithm of the length, so use a `Map` when the order doesn't matter.

### Parsing numbers

`int.parse` and `float.parse` read a number from the start of a string and give
0 when there isn't one. `parse_or_null` is for input that may be wrong: the whole
string has to be the number, or the result is `null`. Every other width has both
too (`uint8.parse`, `int32.parse_or_null`). `parse` gives the nearest number that
fits, and `parse_or_null` gives `null` for one that doesn't.

```
const a = int.parse("12px")               // 12
const b = int.parse("abc")                // 0

const c = int.parse_or_null("-12") ?? 0   // -12
const d = int.parse_or_null("12px")       // null: text after the number
const e = int.parse_or_null("")           // null
const f = int.parse_or_null("9999999999999999999")   // null: too large for an int

const g = float.parse_or_null("2.5e3")    // 2500.0
const h = float.parse_or_null("1e999")    // null: too large for a float
```

It accepts a leading `+` or `-` but no spaces. The `float` form also reads the
`inf`, `-inf` and `nan` that `to_string` writes.

### Math

Every function is static, and angles are in radians:

```
const a = Math.abs(-3)                 // ints or floats: abs, sign, min, max, clamp
const b = Math.clamp(1.7, 0.0, 1.0)    // 1.0
const c = Math.round(2.5)              // 3.0: a half rounds away from zero
const d = Math.floor(-1.5)             // -2.0
const e = Math.pow(2.0, 0.5)           // floats; Math.power(2, 10) raises an int
const f = Math.sin(Math.pi() / 2.0)    // 1.0
```

| Functions                                              | Description                               |
| ------------------------------------------------------ | ----------------------------------------- |
| `abs` `sign` `min` `max` `clamp`                       | for `int` and `float`                     |
| `floor` `ceil` `round` `trunc`                         | to a whole number, still a `float`        |
| `sqrt` `cbrt` `pow` `hypot` `exp` `log` `log2` `log10` | roots, powers and logarithms              |
| `sin` `cos` `tan` `asin` `acos` `atan` `atan2`         | trigonometry; `atan2` takes `y` first     |
| `power`                                                | an `int` raised to an `int`               |
| `is_nan` `is_finite`                                   | tests for NaN, and for NaN or an infinity |
| `pi` `e`                                               | the constants                             |

A float result that has no answer, such as `Math.sqrt(-1.0)`, is NaN. `==` can't
find it, since NaN isn't equal to anything; use `Math.is_nan`.

### Time

`Duration` is a length of time, `Instant` a moment to measure from, and `DateTime`
a date and time. All three are plain values, exact to the nanosecond.

A `Duration` can be negative. Make one with `days` (of 24 hours), `hours`,
`minutes`, `seconds`, `milliseconds`, `microseconds` or `nanoseconds`, or from a
`float` with `from_seconds`. Each unit has a reader that gives whole units and
drops the rest (`to_hours`, `to_seconds`, …), and `to_seconds_float` keeps it:

```
const timeout = Duration.minutes(1) + Duration.milliseconds(1500)
Console.write_line("\{timeout}")               // 1m1.5s
const half = timeout / 2                       // + - * / and the comparisons
const long = timeout > Duration.seconds(90)    // false
const ms = timeout.to_milliseconds()           // 61500
const tidy = timeout.round_to(Duration.seconds(1))   // 1m2s
```

An `int` of nanoseconds holds it, so it reaches about 292 years each way.

`Instant` reads the monotonic clock, which only goes forward: setting the
computer's clock doesn't change it. Use it to time things and for deadlines:

```
const started = Instant.now()
Time.sleep(Duration.milliseconds(20))
Console.write_line("took \{started.elapsed()}")

const deadline = Instant.now() + Duration.seconds(5)
while Instant.now() < deadline {
    Time.sleep(Duration.seconds(1))
}
```

`Time.sleep` rounds up to a whole millisecond. In task code use
`Task.sleep(length)!` (see [The Task Handle](#the-task-handle)). `Time.now_ms`,
`now_ns` and `now_unix` read the wall clock as a plain number since the Unix
epoch, and `Time.sleep_ms` takes milliseconds.

A `DateTime` is a moment with the offset from UTC it is read in, which is zero
unless you ask for another:

```
const now = DateTime.now()                     // in UTC
const launch = DateTime.from_parts(2026, 12, 25, hour = 9) ?? now
Console.write_line("\{launch}")                // 2026-12-25T09:00:00Z

const year = launch.year()                     // 2026
const weekday = launch.weekday()               // Weekday.friday, printed as "Friday"
const wait = launch - now                      // a Duration
const reminder = launch.add_days(-1) + Duration.hours(3)
const passed = now > launch
```

- `from_parts` gives `null` when there is no such time, such as 30 February.
  `from_unix`, `from_unix_ms` and `from_unix_ns` count from the start of 1970, and
  `to_unix`, `to_unix_ms` and `to_unix_ns` go back.
- The parts are `year`, `month`, `day`, `hour`, `minute`, `second`, `nanosecond`,
  `weekday` and `day_of_year`. A `Weekday` is an enum, and its `number()` is 1 for
  Monday to 7 for Sunday.
- `add_months` and `add_years` keep the day of the month, or take the month's last
  day when it is too short: a month after 31 January is 28 February, or 29 in a
  leap year.
- Two are equal, and compare, by their moment, whatever their offsets.
- `start_of_day` is its midnight. There is no type for a date alone: use a
  midnight in UTC.
- The calendar is today's (Gregorian) for every year.

`to_string` writes RFC 3339 (ISO 8601), and `parse_or_null` reads it. It also
takes a space for the `T`, no seconds, or a date alone, and reads a time without
an offset as UTC. For any other form, give `format` and `parse_or_null` a pattern:

```
const a = DateTime.parse_or_null("2026-12-25T09:30:00+02:00")   // RFC 3339
const b = DateTime.parse_or_null("2026-02-30")                  // null: no such day
const c = DateTime.parse_or_null("25/12/2026", "dd/MM/yyyy")

const t = a ?? DateTime()
const iso = t.to_string()                                  // "2026-12-25T09:30:00+02:00"
const label = t.format("dddd d MMMM 'at' h:mm tt")         // "Friday 25 December at 9:30 AM"
const header = t.to_utc().format("ddd, dd MMM yyyy HH:mm:ss 'GMT'")
```

Patterns are C#'s. Doubled letters keep a leading zero, and single ones drop it:

| Pattern               | Stands for                                          |
| --------------------- | --------------------------------------------------- |
| `yyyy` `yy`           | year, or its last two digits (read as 1969 to 2068) |
| `MMMM` `MMM` `MM` `M` | month: `January`, `Jan`, `01`, `1`                  |
| `dddd` `ddd`          | weekday: `Monday`, `Mon`                            |
| `dd` `d`              | day of the month                                    |
| `HH` `H`              | hour, 0 to 23                                       |
| `hh` `h` `tt`         | hour, 1 to 12, and `AM` or `PM`                     |
| `mm` `m` `ss` `s`     | minute, second                                      |
| `f` … `fffffffff`     | that many digits of the second's fraction           |
| `zzz` `K`             | offset: `+02:00`; `K` writes `Z` for UTC            |

Everything else stands for itself. Put text that has any of these letters in
single quotes, and write a quote as two. Names are in English. In reading, parts
the pattern leaves out are those of the start of 1970, and a weekday that doesn't
fit the date gives `null`.

`to_local`, `now_local` and `from_local_parts` use the computer's time zone, with
the offset in force at that moment, daylight saving included:

```
const here = DateTime.now_local()
const offset = here.offset()                   // such as 2h0m0s
const alarm = DateTime.from_local_parts(2026, 7, 1, hour = 7) ?? here
const utc = alarm.to_utc()
const tokyo = utc.to_offset(Duration.hours(9))
```

The result has a fixed offset, not a time zone, so moving it across a daylight
saving change keeps the old one: call `to_local` again after `add_days`. A local
time that the clocks skip becomes as much later as they skip, and one that comes
twice is the first. Named time zones, such as `Europe/Paris`, aren't supported.

### Json (compile-time serde)

`json_decode_into` and `json_encode` convert JSON directly to and from **typed
structs**. Compile-time reflection generates the code for each field (see
"Compile-Time Reflection"), so there is no document tree and no runtime map from
keys to fields.

Supported fields are strings, ints, floats, bools, nested value structs, and
lists: `List<T>`, `StableList<T>` and `Array<T>`. A list can hold scalars, structs,
strings, arrays or more lists, all decoded recursively, and encoding writes the
matching objects and arrays. Two shapes don't compile: arrays nested three deep
(`Array<Array<Array<T>>>`; use lists inside), and a fixed-size `T[N]` field.

```
mv struct Email {
    pub var mv string subject
    pub mv Array<string> to
}

func body = (out string) {
    var email = Email(subject = "Hello", to = ["a@b.com", "c@d.com"])
    return json_encode(ref email)    // {"subject":"Hello","to":["a@b.com","c@d.com"]}
}
```

Decoding into a list replaces what it held and reuses its storage. An array is
replaced by a new one.

A field's JSON key is its name. `@rename` uses a different key, and `@skip`
leaves the field out in both directions. A missing key keeps the field's
default, and an unknown key is skipped. So is a value the field can't hold
(`null`, or a number for a string field), which also leaves the default. Decoding
takes a single pass and builds no intermediate tree.

```
mv struct Account {
    @rename("user")
    mv id = ""
    var active = true
    @skip
    mv cache = ""
}

func round_trip = (string text, out string) {
    var a = Account()
    json_decode_into(text, ref a)
    return json_encode(ref a)
}
```

`json_decode_into(text, ref value)` takes the struct type from the `ref`
argument and fills in the value through the pointer. `json_encode(ref value)`
takes the type from the value.

A float field is written as the shortest text that round-trips (`0.1`, `1e-07`,
the same as `float.to_string`), so decoding it gives back exactly the same
value. Infinities and NaN are written as `null`.

`@rename` and `@skip` are read only from fields. An attribute with either name
on a struct has no effect on the JSON.

### Task

A `Task` is a handle to work started with `Thread` or `Coroutine`. `Task` is generic:
`Thread(...).start()` infers the type parameter from the function's return type.

```
async {
    var t = Thread(compute(42)).start()
    const r = t.result() !! 0
}
```

`wait()` blocks the caller until the task finishes. Calling it twice is safe. It
does nothing if the task was never spawned or has already been joined.

```
async {
    var t = Thread(compute(42)).start()
    t.wait()
}
```

`is_done()` returns whether the task has finished, without waiting. An event
loop can use it to notice completion without parking the caller (`demos/async`
does). `result()` waits and moves the value out, so call it only once. It
returns `T ! Cancelled`: the task's value, or `.cancelled` if the task calling
`result()` is cancelled before the awaited task finishes. See Fallible Tasks for
how a fallible task's errors combine with `Cancelled`.

### Mutex

`Mutex` is a pthread-backed lock for shared mutable state. Nomen's default is no
shared mutable state: tasks communicate by moving Sendable values, directly or
through a `Channel`. Use `Mutex` when you really do need shared mutability:

```
var mu = Mutex()

func worker = (Mutex m) {
    m.lock()
    // critical section
    m.unlock()
}

async {
    Thread(worker(mu)).start()
}
```

`Mutex` is an **mv struct** whose only field is an opaque handle. The value
moves, and `#destroy` releases the pthread resource automatically at the end of
its scope.

Sharing a `Mutex` across tasks uses checked region borrows. The example above
passes `mu` bare inside the `async` block, and the join at the end of the block
limits how long the borrow lasts. `lock` and `unlock` change the lock itself,
never your variable.

A `with` block holds the lock while its body runs and releases it however you
leave: reaching the end, `return`, `break`, `continue` or a propagated error.

```
func worker = (Mutex m) {
    with(m) {
        // critical section
    }
}
```

### Locked

`Locked<T>` is a lock that holds the value it protects, so you can only reach
the value while you hold the lock. Construct it around the value, and get at the
value with a `with` block that binds it:

```
const jobs = Locked(List<int>())

func worker = (Locked<List<int>> jobs) {
    with(jobs) (ref q) {
        q.push(1)
    }
}

async {
    Thread(worker(jobs)).start()
    Coroutine(worker(jobs)).start()
}

with(jobs) (ref q) {
    Console.write_line("\{q.length}")
}
```

The binding is a `ref` to the value inside the lock, not a copy, so it works for
any `T`: a number, a `string` or an owning struct such as a `List`. Its type is
`T`, and you can write it: `with(jobs) (ref List<int> q)`.

Inside the block, change the value through the binding. You can call its
methods, set its fields or assign a new value. Assigning replaces the value
inside the lock and destroys the old one. You can't move the binding out,
because that would leave the lock empty:

```
with(jobs) (ref q) {
    q = List<int>()      // replaces the locked list
    var stolen = mv q
    // Error: 'q' is a ref — mv the owner instead
}
```

`Locked<T>` is an **mv struct**, and you share it across tasks the same way as a
`Mutex`. A struct can hold one as a field and lock it from its methods
(`with(self.balance) (ref b) { … }`). The target of `with` must be a variable or
a field.

Two mistakes are caught for you:

- Taking a lock that an enclosing `with` already holds is a compile error,
  because it would deadlock. So is calling a function that takes it, directly or
  through the functions it calls, and waiting for a task that does (one started in
  an `async` block inside the `with`, or by a function called there).
- Waiting inside a `with` body (a channel `receive`, a task's `result` or
  `wait`, or a `sleep_ms`) is a warning. The lock stays held while the task
  waits, so every other task that needs it waits too.

Anything that points into the value must stay inside the block. That includes
the binding, an element borrowed from it and a `view` of its text. You can't
return it from a function that returns a `ref` or `view`, keep it in a `view`
declared outside the block, or capture it in a closure. Copy what you need out
instead (`kept = q.at(0).copy()`).

### Channel

`Channel<T>` is a typed, thread-safe, first-in first-out queue for passing
values between tasks. `send` and `receive` are checked against `T`, so a channel
carries one kind of message.

`receive()` blocks the caller until a value is available. Inside a `Coroutine`,
a `receive()` on an empty channel **parks** instead, which frees its worker.
`send` wakes the parked receivers.

`receive()` returns `T ! ChannelError`: the message, `.closed` once the channel
is closed and drained, or `.cancelled` if the waiting task is cancelled. Handle
it like any result: `!!` supplies a fallback, `!` passes the error up and
`match` tells the cases apart.

```
var ch = Channel<int>()

func producer = (Channel<int> c) {
    c.send(101)
    c.send(202)
}

async {
    Coroutine(producer(ch)).start()
}

var v = ch.receive() !! 0   // blocks until ready; v is an int
```

`Channel` is an **mv struct**. Its fields are all opaque handles and counters.
The value moves, and `#destroy` drains the queue and releases the mutex and
condition variable.

Sharing a channel across tasks uses checked region borrows. The example passes
`ch` bare inside the `async` block, and the join limits how long the borrow
lasts. For a channel that lives as long as the app, use a global. Transferring a
channel (`mv ch`) hands the whole queue to the receiver.

`T` can be a number type, `bool`, `char`, an enum, `string`, a struct, an array,
a nullable or a `Box<T>`. What happens on `send` depends on the type:

- A plain struct or an enum is copied into the queue whole, so the sender keeps
  its own value.
- A `mv` struct (a `List`, a `Map`, or a struct that owns one) or a `Box` moves
  in with `send(mv x)` and moves out to the receiver.
- A trait type is a compile error. Send an index or id and keep the value
  elsewhere.

```
struct Reading {
    var int sensor
    var float value
}

var readings = Channel<Reading>()

func sample = (Channel<Reading> c) {
    c.send(Reading(1, 0.5))
}

async {
    Thread(sample(readings)).start()
}

var r = readings.receive() !! Reading(0, 0.0)   // a copy: r.sensor, r.value
```

A `mv` struct moves through the channel. You give it to `send` with `mv`, and the
sender gives it up. `receive` hands ownership to the receiver. A message that is
never received is destroyed with the channel.

```
mv struct Job {
    mv string label
    var int cost
}

var jobs = Channel<Job>()
var job = Job("resize", 3)
jobs.send(mv job)              // job is moved; using it now is an error
jobs.send(Job("crop", 1))      // a temporary needs no `mv`

var next = jobs.receive() !! Job("", 0)   // the receiver owns next.label
```

A `mv enum` owns its payloads, so when you send a named one, you say what happens
to it, as with a `mv` struct: `mv` moves it in, and `.copy()` sends a copy and
keeps the original. Its payloads must be copyable, or the channel is a compile
error. A `mv` struct payload needs a `copy`.

```
mv enum Event {
    case log(string line)
    case tick(int n)
}

var events = Channel<Event>()
var hello = Event.log("hello")
events.send(hello.copy())      // a copy goes in; hello is still usable
events.send(mv hello)          // hello is moved
events.send(Event.tick(1))     // a temporary needs no `mv`

var first = events.receive() !! Event.tick(0)   // the receiver owns its own "hello"
```

A `string` moves through the channel like a `mv` struct. When you send a named
one, `mv` moves it in, and `.copy()` sends a copy and keeps the original. A
literal or temporary needs neither, as with `List.push`. The receiver gets an
owned value, so the message outlives the sender's scope with its full length
intact. Messages that are never received are freed when the channel is
destroyed.

```
var ch = Channel<string>()

func producer = (Channel<string> c) {
    c.send("hello")                // a literal needs no `mv`
    var name = "wor" + "ld"
    c.send(name.copy())            // a copy goes in; name is still usable
    c.send(mv name)                // name is moved
}

async {
    Coroutine(producer(ch)).start()
}

var s = ch.receive() !! ""   // blocks until ready; s is an owned string
```

`close()` says that no more messages are coming:

- Messages already queued are still received.
- After that, `receive()` returns `.closed`.
- Every task waiting on an empty channel wakes with `.closed`.
- Closing twice is harmless.
- Sending on a closed channel aborts.

`for v of ch` receives until the channel is closed or the waiting task is
cancelled, so a consumer keeps draining until the producer is done. The body can
use `break`, `continue` and an update clause, like any loop. `for ref` is an
error. So is a function call in place of the channel, because it would run on
every pass.

```
func total = (Channel<int> c, out int) {
    var sum = 0
    for n of c {
        sum += n
    }
    return sum
}

var nums = Channel<int>()
async {
    var t = Coroutine(total(nums)).start()
    nums.send(1)
    nums.send(2)
    nums.close()
    Console.write_line("\{t.result() !! 0}")   // 3
}
```

`Channel<T>()` is unbounded, so `send` never waits. `Channel<T>(capacity)` holds
at most `capacity` messages, which must be at least 1 or it panics. A `send` to
a full channel waits until a receive makes room. A coroutine parks, and a thread
blocks. This stops a fast producer from running ahead of its consumer.

If a full channel is closed while a sender is waiting on it, the sender aborts,
like any send on a closed channel. A sender that is cancelled while waiting
stops waiting and queues its message anyway.

```
func produce = (Channel<int> c) {
    for i of 0..100 {
        c.send(i)            // waits while 8 are queued
    }
    c.close()
}

var jobs = Channel<int>(8)
async {
    Coroutine(produce(jobs)).start()
    var total = 0
    for j of jobs {
        total += j
    }
    Console.write_line("\{total}")   // 4950
}
```

```
var ch = Channel<int>()
ch.send("hello")   // error: type mismatch (expected int)
```

### ChannelSet

A `ChannelSet` waits on several channels at once, even if their element types
differ.

- `ch.add_to(set)` or `set.add(ch)` adds a channel and returns its index. The
  first is 0.
- `set.wait()` waits until one of the channels holds a message and returns that
  channel's index as an `int ! ChannelError`. You then receive from it.
- Channels that are ready at the same time take turns, so a busy one can't starve
  the others.
- A closed, drained channel is skipped. Once every channel is closed and
  drained, `wait` returns `.closed`.
- A cancelled waiter gets `.cancelled`.
- Inside a `Coroutine`, `wait` parks instead of blocking.

```
func count_up = (Channel<int> c) {
    c.send(1)
    c.send(2)
    c.close()
}

func greet = (Channel<string> c) {
    c.send("hi")
    c.close()
}

var nums = Channel<int>()
var words = Channel<string>()
async {
    Coroutine(count_up(nums)).start()
    Coroutine(greet(words)).start()
    var ready = ChannelSet()
    const from_nums = nums.add_to(ready)
    const from_words = words.add_to(ready)
    while true {
        const i = ready.wait() !! break   // every channel closed: done
        if i == from_nums {
            Console.write_line("number \{nums.receive() !! 0}")
        }
        if i == from_words {
            Console.write_line("word \{words.receive() !! ""}")
        }
    }
}
```

`wait` only tells you that a message was ready. If other tasks receive from the
same channel, the message may be gone by the time you receive, and your receive
then waits.

`set.wait_for(ms)` is `wait` with a deadline. It returns
`int ! ChannelTimeoutError`, whose cases are `timeout` (no message within `ms`
milliseconds), `closed` and `cancelled`. A negative `ms` checks once without
waiting.

```
var jobs = Channel<int>()
var ready = ChannelSet()
const from_jobs = jobs.add_to(ready)
match ready.wait_for(50) {
    case .ok(i) -> Console.write_line("job \{jobs.receive() !! 0}")
    case .fail(e) -> Console.write_line("nothing yet")
}
```

For a single channel, `ch.receive_for(ms)` is `receive` with the same kind of
deadline. It returns `T ! ChannelTimeoutError`.

```
var jobs = Channel<int>()
match jobs.receive_for(50) {
    case .ok(job) -> Console.write_line("job \{job}")
    case .fail(e) -> Console.write_line("nothing yet")
}
```

### Process

`Process` runs other programs. You pass arguments as a list that goes straight to
the program. No shell parses them, so you never need to quote them and there is
no risk of injection. The program is looked up on `PATH` unless its name contains
a `/`.

```
match Process.run("git", ["status", "--short"]) {
    case .ok(res) -> Console.write(res.stdout)
    case .fail(e) -> Console.write_line("could not start git")
}
```

`run` waits for the program and returns `ProcessOutput ! ProcessError`. A
`ProcessOutput` holds `exit_code`, `stdout` and `stderr`, and `success()` means
`exit_code == 0`.

A program that starts and then fails is still `.ok`, with a non-zero exit code.
If a signal ends it, the exit code is 128 plus the signal number (137 for a
kill). `.fail` means the operation itself failed, for example because the program
couldn't be started or a wait was cancelled. The `ProcessError` cases are:

- `not_found`
- `access_denied`
- `invalid_directory`: a bad `cwd`
- `closed`: a pipe that is already closed
- `not_running`: a child you have already waited on
- `unsupported`: this target has no processes
- `cancelled`: the waiting task was cancelled
- `other(code)`: any other error, with the OS error number

To set the working directory or environment, build a `Process` first, with
`Process(program, args)` or `Process(program)` for no arguments, then start it.
`output` waits and captures stdout and stderr. Its `output(input)` overload feeds
`input` to stdin. `status` waits while the child shares this program's terminal.

```
var p = Process("make", ["test"])
p.arg("--quiet")
p.cwd = "build"
p.set_env("CI", "1")
p.remove_env("DEBUG")

const res = p.output() !! ProcessOutput()
const code = p.status() !! -1
const sorted = Process("sort").output("pear\napple\n") !! ProcessOutput()
```

A child inherits this program's environment, with your `set_env` and
`remove_env` changes. `clear_env()` starts the child with an empty environment
instead.

`spawn` starts the child with pipes on its stdin, stdout and stderr, and returns
a `ChildProcess` while the child runs. On it:

- `write` sends input.
- `close_stdin` ends the input.
- `read_stdout` and `read_stderr` return the next chunk of output, or `""` once
  the stream ends.
- `wait` returns the exit code.
- `is_running` checks without blocking.
- `kill` stops the child.
- `wait_output` closes stdin, reads both streams until the child exits and
  returns its `ProcessOutput`.

If the child writes a lot, use `wait_output` rather than `wait`. A child blocked
on a full pipe never exits.

```
match Process("cat").spawn() {
    case .ok(started) {
        var child = mv started
        var _ = child.write("hello\n")
        const echoed = child.read_stdout() !! ""
        const rest = child.wait_output() !! ProcessOutput()
        Console.write(echoed + rest.stdout)
    }
    case .fail(e) -> Console.write_line("could not start cat")
}
```

`Process.shell(command)` runs `command` with `/bin/sh -c`, which gives you pipes,
globs and redirection. The shell interprets all of `command`, so never build it
from untrusted text. `run` is the safe choice.

```
const count = Process.shell("ls *.nm | wc -l") !! ProcessOutput()
```

Inside a `Coroutine`, writes, reads and waits park the coroutine instead of
blocking its worker, so many coroutines can each run a child at once. On a
thread, they block. If the task is cancelled while waiting, the call fails with
`cancelled`. `output` and `status` kill and reap their child first, but a child
started with `spawn` keeps running.

On the JS backend, processes run through Node's `child_process`. A child runs
when you first need its output or exit code, and everything written to it up to
then becomes its stdin. Writing and then reading works, but a back-and-forth
conversation does not. In a browser, every start fails with `unsupported`.

### Files

`import System::IO` for `File`, `FileInfo`, `FileLock`, `Directory` and `Path`.
Anything that can fail returns a `Result` with a `FileError` or a
`DirectoryError`: `not_found`, `access_denied`, `already_exists`, `other`, and
`not_open` for a `File` or `not_empty` for a `Directory`.

`File`'s static functions do a whole job in one call:

```
const wrote = File.write_all("notes.txt", "first line\n")   // replaces the file
const added = File.append_all("notes.txt", "second line\n")
const text = File.read_all("notes.txt") !! ""

const copied = File.copy("notes.txt", "notes.bak")          // contents and mode
const moved = File.rename("notes.bak", "old.txt")           // atomic on one file system
const deleted = File.delete("old.txt")
const there = File.exists("old.txt")                        // false
```

To go through a file piece by piece, open a `File` with a C mode string (`"r"`,
`"w"`, `"a"`, …). It has `read_all`, `read_line`, `read_chunk`, `write_all`,
`write_line` and `write_chunk`, which work from the current position, and it
closes when it goes out of scope. Call `close` yourself after writing, to find
out whether the last of it reached the disk:

```
var file = File()
match file.open("notes.txt", "r") {
    case .ok(opened) {
        while !file.eof {
            Console.write_line(file.read_line() !! "")
        }
    }
    case .fail(e) -> Console.write_line("no notes")
}
```

`File.info` describes what is at a path: its `size` in bytes, when it was
`modified` (a `DateTime`), its `mode` (Unix permission bits, as `File.set_mode` takes) and
whether it `is_file()` or `is_directory()`. It looks through symlinks;
`File.link_info` looks at the link itself, and is the one that can answer
`is_symlink()`:

```
match File.info("notes.txt") {
    case .ok(info) {
        const age = DateTime.now() - info.modified
        Console.write_line("\{info.size} bytes, changed \{age.to_minutes()} minutes ago")
        const secret = info.is_file() && info.mode == 0o600
    }
    case .fail(e) -> Console.write_line("no notes")
}
```

`Directory` works with folders:

```
const made = Directory.create_all("build/cache/objects")   // and the folders above
const names = Directory.list("build") !! List<string>()    // ["cache"]: sorted names

const paths = Directory.walk("src") !! List<string>()      // everything under src
for path of paths {
    if Path.extension(path) == ".nm" {
        Console.write_line(path)
    }
}

const gone = Directory.remove_all("build")                 // and everything in it
```

- `create_all` succeeds when the directory is already there. `create` makes one
  directory, and fails with `already_exists`.
- `walk` gives paths that start with the one you passed, each folder before its
  contents. It lists a symlink but doesn't follow it, so links can't send it in
  circles.
- `remove_all` never follows symlinks: it removes the link and leaves what it
  points to alone. It succeeds when nothing is there, and refuses a file. `remove`
  removes an empty directory, and fails with `not_empty`.

`Path` takes paths apart and joins them. It works on the text alone and never
looks at the disk:

```
const path = Path.join("src/lib", "main.nm")   // "src/lib/main.nm"
const folder = Path.parent(path)               // "src/lib"
const name = Path.file_name(path)              // "main.nm"
const stem = Path.stem(path)                   // "main"
const extension = Path.extension(path)         // ".nm"
const absolute = Path.is_absolute(path)        // false
const short = Path.normalize("a/./b//../c/")   // "a/c"
```

`stem` and `extension` split at the last dot, so `"a.tar.gz"` gives `"a.tar"` and
`".gz"`; a name like `".gitignore"` has no extension. `parent` gives `"."` for a
single name. `join` puts the second path under the first even when it starts with
`/`. `normalize` can't see symlinks, so `"link/.."` becomes `"."` wherever the
link leads.

The JS backend has `Path`, but no files or directories: it skips those calls with
a warning.

### Uuid

A `Uuid` is a 128-bit identifier (RFC 9562) that you can make anywhere without asking
for the next number. `v4` is random; `v7` starts with the time, so ones made later sort
later, which suits database keys:

```
const id = Uuid.v4()
const row = Uuid.v7()
Console.write_line("\{id}")                  // 0b8f3c2e-5a1d-4e0b-9c77-3f2d1a6b8e90

const known = Uuid.parse_or_null("f81d4fae-7dec-11d0-a765-00a0c91e6bf6") ?? Uuid()
const made_by = known.version()              // 1
const bytes = known.to_bytes()               // the 16 bytes; from_bytes_or_null reads them
const none = Uuid().is_nil()                 // true: Uuid() is all zeros
```

The random bits come from `Crypto::SecureRandom`. A `v7` shows when it was made to
anyone who sees it. UUIDs compare with `==` and `<`, and can be `Map` keys.

### Logger

A `Logger` writes one line for each call, with the time and any named values:

```
var log = Logger()
log.info("listening", ["port", "8080"])
// 2026-12-25T09:30:00.125Z INFO listening port=8080

const request = log.with(["id", "7f3a"])       // these go on every line it writes
request.warning("slow reply", ["took", "1.5s"])

log.level = LogLevel.debug                     // debug lines too; `off` writes nothing
log.json = true                                // a JSON object for each line
log.path = "server.log"                        // to a file, not standard error
```

The methods are `debug`, `info`, `warning` and `error`, and a logger leaves out lines
below its `level`, which starts at `info`. The arguments are still worked out, so when
one is slow to make, ask first with `log.writes(LogLevel.debug)`.

Line breaks and control characters in a message or value are escaped, so text from
outside can't forge a line. A logger from `with` has its own settings: it starts with a
copy of the first one's, and changing either leaves the other alone. On JS, `path` has
no effect.

### Csv

`Csv` (`import System::Text`) reads and writes comma-separated values (RFC 4180), the
plain-text form of a spreadsheet. A row is a `List<string>`:

```
const rows = Csv.parse("name,note\nann,\"tea, cake\"\n") !! List<List<string>>()
for row of rows {
    Console.write_line(row.at_or(1, ""))       // note, then tea, cake
}

const text = Csv.to_text(rows)                 // quotes the fields that need it
const line = Csv.to_line(rows.at_or_panic(1))   // ann,"tea, cake"
const tabbed = Csv.parse("a\tb", separator = '\t')
```

Empty lines are skipped, spaces are kept, and rows needn't be the same length. `parse`
fails with `unclosed_quote(line)` or `unexpected_quote(line)`.

### Compression

`Gzip`, `Zlib` and `Deflate` (`import System::IO`) each have `compress` and
`decompress`. The three hold the same compressed data (RFC 1951) with different
wrapping: `Gzip` is for `.gz` files and the web, `Zlib` is inside other formats such as
PNG, and `Deflate` is the data alone.

```
const text = "the cat sat on the mat. ".repeat(100)
const packed = Gzip.compress(text)
const again = Gzip.decompress(packed) !! ""

match Gzip.decompress(packed, limit = 1000) {
    case .ok(data) -> Console.write_line("\{data.length} bytes")
    case .fail(e) {
        match e {
            case .too_large -> Console.write_line("more than 1000 bytes")
            case _ -> Console.write_line("not gzip, or damaged")
        }
    }
}
```

A few bytes can hold gigabytes, so give a `limit` when the data comes from someone
else. `Gzip` and `Zlib` carry a checksum and fail with `bad_checksum` when the data was
damaged; `Deflate` has none. The other failures are `invalid` and `truncated`. The whole
input and output are in memory; there is no streaming yet.

### Url

`Url` (`import System::Net`) takes a URL apart (RFC 3986). Change a part, and
`to_string` puts it back together:

```
var url = Url.parse_or_null("https://example.com:8080/a/b?q=tea#top") ?? Url()
Console.write_line("\{url.host} \{url.path}")       // example.com /a/b
const port = url.port_or_default() ?? 0             // 8080; 443 if it weren't there
const q = url.query_value("q") ?? ""                // tea
const next = url.resolve_or_null("../c") ?? Url()   // https://example.com:8080/c

var params = QueryParams()
params.add("q", "tea & cake")
url.query = params.to_string()                      // q=tea+%26+cake
```

The parts are `scheme`, `user_info`, `host`, `port`, `path`, `query` and `fragment`,
and one that isn't there is `""` (`null` for `port`). They are kept as a URL writes
them: `Url.encode` makes any text safe to put in one, and `Url.decode_or_null` reads it
back. `parse_or_null` takes relative URLs too, and gives `null` for text with spaces,
control characters or `\`. It doesn't convert international host names.

## Concurrency

Nomen uses **structured concurrency** built on nurseries: every concurrent
split must rejoin before its lexical scope exits. See
[ASYNC.md](docs/ASYNC.md) for the full design and rationale.

**Choosing a spawn.** Use `Coroutine(...)` for work that waits on I/O, channels,
locks or other tasks. A waiting coroutine parks and frees its worker, so you can
have thousands of them cheaply. Use `Thread(...)` for long CPU-bound work, or
for a call that blocks without parking, such as a foreign function or a blocking
system call. It runs on the same worker pool as coroutines and holds its worker
until it finishes. The pool adds workers when all are busy, up to 64. Past that,
long or blocking calls can delay coroutines. See [Worker pool](#worker-pool).
Both take the same deferred call and return the same `Task<T>`.

### Sendable

`Sendable` is a marker trait for types whose values are safe to move across a
task boundary:

```
pub trait Sendable {
}
```

- Primitives (`int`, `uint`, `float`, `bool`, `char`, `string`, etc.) are
  always Sendable.
- A struct is Sendable if all its fields are Sendable (derived automatically,
  recursively), or if you mark it `: Sendable`.

```
pub struct Point {          // auto-Sendable: two int fields
    var int x
    var int y
}

pub struct Stamp : Sendable {   // explicit marker
    var int x
}
```

What crosses a task boundary:

- **Moved** arguments. A `mv T` capture or argument takes exclusive ownership. A
  mv struct moves and the original is invalidated: the caller gives up its
  access. As with every transfer, you always write `mv` to hand over ownership.
- **Copied** arguments. This is the default for value types. Primitives,
  strings and plain-data (non-mv) structs passed bare are copied at the
  boundary, so the task and the caller hold independent values. A `mv s`
  argument to a `mv string` parameter transfers instead.
- **Borrowed** arguments. This is the default for owning types: the same
  read-only borrow an ordinary call takes. A mv struct passed bare inside an
  `async` block, or a `view`-typed argument, aliases the original, and the
  lifetime rules below limit that alias. You write it the same way as in any
  call. What differs for a task is how long the borrow lasts: until the block's
  join. The original is frozen (read-only) until the block exits, and a
  conflicting write reports which spawn borrowed it.
- **Trait handles cannot cross.** A trait-typed value is not Sendable. Move the
  concrete struct instead, or share it through `Mutex`, `Channel` or
  `Atomic<T>`.

The same rules apply to a lambda's captures, since every capture is an argument
evaluated immediately.

Sendable controls what may cross a boundary, not how long an alias stays valid.
Four lifetime rules apply on top of it:

- **Inside an `async` block, a borrowed argument must outlive the join.** Two
  argument shapes borrow: a mv struct passed bare (the task gets a pointer to
  the original, with no deep copy), and a `view`-typed argument. The root
  variable of either must be declared in the block's own scope or outside it. A
  local declared in a nested block, such as an `if` body or a loop iteration,
  dies before the join and leaves the task with a dangling alias. A fresh
  temporary (a call result) must be constructed in the block's own scope. Moved
  and copied arguments are exempt, because an owned value has no borrow to
  outlive.
- **Outside a nursery, a mv struct cannot cross bare.** There is no join to
  limit a borrow, and the task cannot safely deep-copy the struct, so passing it
  bare is a compile error. Spawn inside an `async` block (a borrowed read), or
  move it in. The exception is a global: it lives for the whole process, so
  nothing can dangle. This is how you share an app-lifetime `Channel` or
  `Mutex`.
- **The freeze: a borrowed root is const until the block exits.** From the
  construction to the closing brace of the `async` block, you cannot write the
  original, move it out, pass it as mutable or mutate it through a `ref self`
  method, because the task is reading it. `Task` handles are exempt: sharing a
  handle and then cancelling it is how you coordinate.
- **A `ref` argument belongs to one task until the block exits.** The task writes
  through it while it runs, so nothing else may use that root before the
  closing brace: no other task (by `ref` or as a borrow), and not the code in the
  block, which can neither read it, write it nor pass it on. A loop inside the
  block can't lend the same root on every pass either. Different fields of one
  struct can go to different tasks. Types that synchronise themselves (`Atomic`,
  `Locked`, `Mutex`, `Channel`, `Task`, `Nursery`, and structs made only of them)
  can be lent to any number of tasks.
- **Two tasks writing the same global is a warning.** A global isn't passed to a
  task, so no lend stops this. The compiler follows the functions each task calls
  and warns when two that can run at once write the same global, or when a loop
  starts several that do. Writes in a `with`, or after a `Mutex` is locked, don't
  count, and neither do types that synchronise themselves. It doesn't report one
  task reading what another writes.
- **Detach owns its captures.** A detached daemon is never joined, so
  `.detach()` rejects every shared (non-`mv`) capture. To share app-lifetime
  state, declare it at the root scope. Globals are exempt because they live as
  long as the process.

Moved and copied arguments (scalars, strings, `mv T`) are exempt from the
freeze, because nothing is borrowed.

```
func fill = (ref List<int> items, int n) {
    items.push(n)
}

var evens = List<int>()
var odds = List<int>()
async {
    Thread(fill(ref evens, 2)).start()
    Thread(fill(ref odds, 1)).start()     // fine: a different list
    // Thread(fill(ref evens, 4)).start() // error: 'evens' is lent by `ref`
}
async {
    Thread(fill(ref evens, 4)).start()    // fine: the first task has finished
}
```

Structs, numbers, `bool`, `char`, plain enums and arrays can be lent by `ref`. A
number or array needs an `async` block to be lent in, unless it is a global. A
`ref string`, a `ref` nullable and a `ref` enum with a payload can't cross to a
task: return the new value instead, or share it through a `Locked<T>`.

### WeakHandle

`WeakHandle<T>` is a checked handle to an object that may be gone. Use it for
back-pointers that would otherwise form mv cycles, such as child to parent, an
object retained by the OS, or a delegate. There are no reference counts. A
process-wide table holds (pointer, generation) slots. The tracked type's
`#destroy` invalidates every slot holding its pointer, and `get` compares
generations and returns the live pointer or `null`.

```
mv struct Widget {
    var int id
}

var child = Box<Widget>(Widget(2))
var h = WeakHandle<Box<Widget>>(child)

var Box<Widget>? live = h.get()
if live != null {
    Console.write_line("still here")
}
```

- **Creating the handle registers the object.** `WeakHandle<T>(obj)` adds `obj`
  to the registry, and nothing can alias it without one. The tracked type must
  be a heap-resident instance (`Box<T>`, or any `mv struct`). The object must be
  owned elsewhere: a fresh temporary is rejected, because a handle owns nothing
  and the instance needs a real owner.
- **A handle binds once, at its declaration.** You cannot re-point it, the same
  const-pointer rule as `ref`.
- **`.get()` makes you check for nil where you use the value.** The owner may
  have destroyed the object at any time, so only a runtime check can be correct.
  Bind the result to `T?` and check it.
- Moves never invalidate a handle, since handles own nothing.

### Atomic

`Atomic<T>` is a lock-free protected slot for 64-bit integer state shared
across tasks. A task can mutate something it borrowed from another worker only
if the mutated slot is protected. An `Atomic<T>` field is such a slot, and you
mutate it through its methods. The freeze on borrowed roots deliberately exempts
them.

```
var counter = Atomic<int>()

func work = (ref Atomic<int> c) {
    c.fetch_add(1)
}

async {
    var t = Thread(work(ref counter)).start()
    t.wait()
}
Console.write_line("\{counter.load()}")
```

- `load()`, `store(v)`, `fetch_add(v)` (returns the previous value) and
  `swap(v)` are all sequentially consistent.
- `T` must be a 64-bit integer type, because the slot is one machine word.
- A `ref Atomic<T>` argument inside an `async` block is a mutable borrow, checked
  against the block's lifetime. The task's mutations reach the original, and the
  original cannot replace the atomic while it is borrowed (the freeze).

### Thread

`Thread(fn(args))` constructs a deferred call: the arguments are evaluated
immediately and packed into the task. `.start()` runs it on the worker pool.
You can use `.start()` as a statement (the block waits for it) or as an
expression (to capture the resulting `Task`). A task belongs to the `async`
block it starts in (see [AsyncScoped](#asyncscoped)), so `.start()` needs one.
`main` is not implicitly async:

```
func bg = (uint64 arg) {
    Console.write_line("from task")
}

async {
    Thread(bg(0)).start()             // statement form

    var t = Thread(bg(0)).start()     // expression form
    t.wait()
}
```

The construction is a **special form keyed on `Spawnable<T>` conformance**. A
type that conforms to `Spawnable<T>` and writes no `#init` of its own is
constructed this way.

- `Thread` and `Coroutine` conform to `Spawnable<T>`. The compiler treats
  `X(...)` on a conforming type as the deferred-call construction. A type that
  only shares the name does not get it. A conformer that writes an `#init` (a
  wrapper around a `Thread`, say) is constructed the ordinary way.
- `Thread` and `Coroutine` are **mv structs**: every field is an opaque handle
  (uint64/bool). The construction yields an inline value that moves, and
  `#destroy` enforces must-start.
- Any mv struct that conforms to `Spawnable<T>` uses the same special form: the
  construction yields the inline value, with the handle fields written directly.
- The construction takes a single argument: a deferred call or a zero-argument
  function value. Anything else is an error reported at the argument.

Because the construction is a real value, you can store it and start it later.
The arguments are bound at construction, and the call happens at `start()`:

```
var job = Thread(bg(0))
// ...anything may happen here...
async {
    job.start()
}
```

A construction can also take a zero-argument function value. This is a lambda
whose captures are the arguments, evaluated immediately. Every capture must be
Sendable, and mv captures move into the task. If you pass a func-typed binding
to a construction, it is moved: the task owns and frees the closure, and using
the binding afterwards is a use-after-move error. `.detach()` and a nursery's
`.start(...)` accept this form too:

```
var uint64 base = 20
async {
    var t = Thread(() => bg(base)).start()
    t.wait()
}
```

**Must-start**: destroying a `Thread` or `Coroutine` value that was never
started is a programming error. Its `#destroy` reports it and aborts. Every
construction must reach `.start()`, `.detach()` or a nursery's `.start(...)`.

`start()` returns a `Task` handle. You can wait on it more than once, and the
task is only joined once. The nursery's implicit join at block exit shares the
same result, so you can wait on a `Task` explicitly and the nursery's join then
just sees that it is already done:

```
async {
    var t = Thread(fetch(1)).start()   // usable handle, even inside a nursery
    t.wait()                           // explicit join
    // nursery joins t again at block exit — a no-op
}
```

The nursery's join runs before block-scoped locals are destroyed, so a running
task can safely hold pointers to values declared in the nursery, such as a
`Channel`.

Arguments to a spawned call must be `Sendable`. To cross the thread boundary,
they are type-erased to `uint64` and cast back at the call site: primitives by
value, pointers by pointer.

### Coroutine

`Coroutine(fn(args)).start()` is the lightweight version of
`Thread(...).start()`. It has the same call shape and returns the same `Task<T>`
handle, but a `Coroutine` is not an OS thread. The call runs on a _stackful
coroutine_: a heap-allocated stack that shares the worker pool. A coroutine that
waits (`Task.result`, `Task.wait`, `Channel.receive`) **parks**. It frees its
worker to run other coroutines instead of blocking the thread, so thousands of
waiting coroutines cost stacks, not threads.

The stack has a fixed size: 1 MB by default, and only the pages a coroutine
touches use memory. `Coroutine.set_stack_size(kb)`, called before the first
coroutine starts, changes it for every coroutine (it returns 0 once one has
run). Very deep recursion still belongs on a `Thread`.

A coroutine that overflows its stack stops the program with "coroutine stack
overflow". A guard region below each stack makes the overflow fault at once. On
Linux, each guard costs a kernel mapping and `vm.max_map_count` caps them, so
coroutines beyond roughly 28,000 run without one. Their overflow is caught the
next time the coroutine waits or finishes. The environment variable
`NOMEN_GUARDED_STACKS` sets how many stacks get a guard.

Like `Thread`, the construction is a value you can store, and destroying an
unstarted one aborts (must-start).

```
import System

func compute = (uint64 n, out uint64) {
    return n + 1
}

pub func main = () {
    async {
        var f = Coroutine(compute(41)).start()
        const r = f.result() !! 0    // parks, not blocks
        Console.write_line("\{r}")
    }
}
```

`Coroutine.yield()` hands the worker to the next runnable coroutine.
`Coroutine.is_coroutine()` reports whether the calling code is running inside a
coroutine:

```
import System

func step = (Channel<uint64> ch, uint64 id) {
    ch.send(id)
    Coroutine.yield()
    ch.send(id)
}

pub func main = () {
    var ch = Channel<uint64>()
    async {
        var a = Coroutine(step(ch, 1)).start()
        var b = Coroutine(step(ch, 2)).start()
        a.wait()
        b.wait()
    }
    Coroutine.yield()                       // no-op on the main thread
    if Coroutine.is_coroutine() {
        Console.write_line("in a coroutine")
    }
}
```

The spawns here are inside an `async` block, so `ch` can cross as a checked
borrow: the join at the closing brace limits it. The block joins both coroutines
before `main` continues.

Call `Coroutine.set_cooperative(true)` before the first coroutine spawn to run
coroutines on the calling thread with no worker threads. Coroutines then execute
when the main thread would block on a task, such as at an `async` block's join.
This is the single-threaded, bare-metal mode. A coroutine parked on an event that
only another thread could fire never resumes:

```
import System

func background = (uint64 n) {
    Console.write_line("ran")
}

pub func main = () {
    Coroutine.set_cooperative(true)
    async {
        Coroutine(background(0)).start()
        // runs at the block's join, the next would-block wait
    }
}
```

As with any spawned call, every argument to `Coroutine(...)` must be `Sendable`,
and a `Coroutine` used inside an `async` block is joined at block exit.

### async block (nursery)

`async { ... }` defines a nursery: a scope that limits the lifetime of the tasks
started inside it. The block cannot exit until all of them have finished (an
implicit join at scope exit). This is the basic building block of structured
concurrency.

```
func fetch = (uint64 id) {
    // ...
}

async {
    Coroutine(fetch(1)).start()
    Coroutine(fetch(2)).start()
    Thread(fetch(3)).start()
    // block does not exit until all three fetches finish
}
```

If you leave the block early, with `return`, a propagating `!`, or a `break` or
`continue` to a loop outside the block, the tasks still running in it are
cancelled, along with every task they started. The block then waits for them to
finish. Only falling off the end waits for every task to complete. For a
fail-fast group, use `!` inside the block.

```
func load = (out int ! FetchError, Cancelled) {
    async {
        Coroutine(warm_cache()).start()
        var page = Coroutine(fetch_page()).start()
        // a failing fetch_page returns here; warm_cache is cancelled
        return page.result()!
    }
}
```

The join is unconditional, so code after the closing brace of an `async` block
cannot help a task inside it finish. A task that waits for a channel message, a
lock release or a task result that only code after the block would provide
results in a deadlock. Receive inside the block instead, or pass the consumer
in.

A nursery can have a timeout: `async(timeout = N) { ... }`, where `N` is in
milliseconds. The deadline is computed before the nursery body runs. When it
expires, the remaining tasks are cancelled cooperatively, along with every task
they started, and the nursery waits for them to see the cancellation and finish.
The deadline applies to the block's own code too: a `result()` or `wait()` it is
blocked in stops waiting (`result()` fails with `Cancelled.cancelled`), as does
`Task.sleep_ms`.

```
async(timeout = 500) {
    Thread(long_running(0)).start()
    // if long_running doesn't finish within 500ms, it is cancelled
}
```

### async value

When you use `async` as a value, it yields with `let`, like a branch (see
[Branch Values](#branch-values)). The block ends in `let`, `return` or `panic`,
and `return` leaves the enclosing function. `let` of a task waits for it inside
the block and yields its result. Any other value is yielded as is. The value's
type is `T ! Cancelled` (a fallible task's errors come along), so a timeout, or
cancellation of the block itself, makes it fail:

```
const page = async(timeout = 500) {
    let Thread(fetch_from_cache(key)).start()
} !! ""
```

The block is still a nursery: falling off the `let` waits for its other tasks,
and the timeout cancels everything. `Task.race`, `Task.any` and `Task.all`
combine started tasks into one task that you can `let`:

```
const page = async(timeout = 500) {
    let Task.race(
        Thread(fetch_from_cache(key)).start(),
        Thread(fetch_from_db(key)).start(),
    )
} !! ""
```

A plain value runs inline, so the timeout can't interrupt it. A final `if`,
`match` or `switch` yields its branch's value. Without `let`, `async` is the
statement described above.

### Nursery (escape hatch)

A spawn normally goes into the lexically enclosing `async` block. A function that
needs to spawn into its _caller's_ nursery takes that nursery explicitly. This is
the escape hatch from Trio. It is a _capability_, not a required parameter: most
functions just compute and return, and never need it.

You can name the nursery of an `async` block. The name binds a variable of type
`Nursery` in the block's scope. You can pass it to functions (with `ref`) and
call `.start` on it:

```
func handle_connection = (uint64 conn, ref Nursery pool) {
    pool.start(Thread(parse(conn)))
    pool.start(Thread(respond(conn)))
}

async pool {
    handle_connection(conn, ref pool)
    // block does not exit until parse and respond finish
}
```

`name.start(Thread(fn(args)))` spawns `fn(args)` into that nursery, using the
same `Thread(...)` construction as a direct spawn. The arguments must be
`Sendable`, just like a direct spawn. You can use it as a statement (the nursery
waits for it) or as an expression that yields a `Task<T>`:

```
func compute = (uint64 n) => n + 1

func spawn_one = (uint64 n, ref Nursery pool) {
    var t = pool.start(Thread(compute(n)))
    const r = t.result() !! 0
    Console.write("\{r}")
}

pub func main = () {
    async pool {
        spawn_one(41, ref pool)
    }
}
```

The name can be anything you like:

```text
async nursery { … }
async pool { … }
```

You can configure a named nursery with `= Nursery(...)`:

```
async pool = Nursery(timeout = 2000) {
    pool.start(Thread(fetch_from_cache(key)))
    pool.start(Thread(fetch_from_db(key)))
}
```

`Nursery` is a `Sendable` struct that holds the block's per-invocation task
tracking state. It is only valid for the lifetime of its `async` block. The block
cannot exit until every task spawned through a passed `Nursery` has finished, so
a running task can safely hold the `Nursery` and pointers into the nursery's
local values.

An unnamed `async { }` block supports only lexical `Thread(...).start()`, with no
escape hatch. You need a name to refer to the nursery.

### AsyncScoped

A started `Task` belongs to the `async` block it was started in: the block waits
for it, or cancels it on an early exit or a timeout. `AsyncScoped` is the marker
trait for such values. `Task<T>` declares it, a struct with an `AsyncScoped`
field is `AsyncScoped` too, and your types can opt in with `: AsyncScoped`. An
`AsyncScoped` value can't outlive its block:

- `.start()` needs an enclosing `async` block, or a passed nursery
  (`pool.start(...)`). `main` is not implicitly async. `.detach()` is the only
  way to launch outside one, and it returns nothing.
- It can't be assigned to a variable declared outside the block, moved into one
  by a method (`outer.push(t)`, a field's `outer.tasks.push(t)`, a `ref`
  parameter's `list.push(t)`) or by a function through a `ref` argument that can
  hold it (`stash(ref outer, mv t)`), or returned out of it. The signature
  decides, whatever the body does: a function that only reads the container
  should take it without `ref` (`peek(outer, mv t)`), which is fine.
- A closure that captures a task follows the same rules, and so does a variable
  bound to one. A function may return a task that started in its caller's block,
  as `pool.start(...)` and `Task.race` do.
- It is never `Sendable`, and a detached task can't take or capture one, even
  with `mv`.
- `let` of a task in an `async` value waits for it and yields its result.

```
func compute = (uint64 n, out uint64) {
    return n + 1
}

pub func main = () {
    var Task<uint64>? kept = null
    async {
        var t = Thread(compute(1)).start()
        kept = mv t        // Error: 'kept' outlives the 'async' block
    }
}
```

### The Task Handle

This is the handle returned by `Thread(...).start()`. It is generic: `T` is
inferred from the spawned function's return type. It is an **mv struct** whose
fields are opaque handles, so it moves, and its `#destroy` releases the future
reference it holds:

```
pub mv struct Task<T> : Awaitable {
    func wait = (self)
    func result = (ref self, mv out T ! Cancelled)
    func cancel = (ref self)
    func current_cancelled = (out bool)   // static
    func check_cancelled = (out ! Cancelled)   // static
    func sleep_ms = (uint64 ms, out ! Cancelled)   // static
}
```

- `wait()` blocks until the task finishes. You can call it more than once.
- `result()` blocks, then moves the spawned function's return value out as `T`,
  or fails with `Cancelled.cancelled` if the caller is cancelled first. The value
  transfers to the caller (`mv out`), so call it once: a second call gets the
  zero value. The result slot is sized to the full type, so a fat `string` result
  arrives intact, and a result you never take is freed when the handle's
  `#destroy` runs.
- `result_uint64()` is deprecated (a warning): `result()` returns the task's own
  type, `uint64` included.
- `cancel()` requests cooperative cancellation: it sets a flag that the task
  sees at its own checkpoints.
- `current_cancelled()` (static) returns whether the running task has been asked
  to cancel. It returns `false` outside any spawned task, such as on the main
  thread.
- `check_cancelled()` (static) fails with `Cancelled.cancelled` when the running
  task has been asked to cancel, and succeeds otherwise (always, outside any
  task).
- `sleep(length)` and `sleep_ms(ms)` (static) pause like `Time.sleep` and
  `Time.sleep_ms`, then fail with `Cancelled.cancelled` if the running task has
  been asked to cancel.
- `Task.race(tasks...)` (static) takes started tasks of one type and returns a
  task that finishes with whichever finishes first, with its result or its
  error, and cancels the rest. Cancelling the race cancels them all.
- `Task.any(tasks...)` (static) is `Task.race` that waits for a success: the
  first input to succeed wins and the rest are cancelled. If every input fails,
  it fails with the last failure. Over results that can't fail it is
  `Task.race`.
- `Task.all(a, b)` and `Task.all(a, b, c)` (static) return a task that finishes
  once every input has, with a tuple of their results, errors included: a failed
  input doesn't stop the others. Cancelling it cancels them all.

```
async {
    var both = Task.all(Thread(load_user(id)).start(), Thread(load_orders(id)).start())
    const [user, orders] = both.result() !! ["", 0]
}
```

Cancelling a task also cancels every task it started, and every task those
started: `current_cancelled()` is true inside all of them. A cancelled task that
is waiting on a task's `result()` or `wait()` stops waiting. `result()` fails
with `Cancelled.cancelled`, so the waiter has to handle the early return, but its
nurseries still wait for their own tasks to finish before the block exits.
`Time.sleep` and `Time.sleep_ms` in a cancelled task return early without saying
so. `Task.sleep` and `Task.sleep_ms` return early and fail, so a polling loop
stops:

```
func watch = (out ! Cancelled) {
    while true {
        Console.write_line("tick")
        Task.sleep_ms(100)!
    }
}
```

Cancellation is cooperative: the runtime never preempts a task. Long-running
tasks check at their own checkpoints. `Task.check_cancelled()!` leaves through an
ordinary early return (running `#destroy` like any other), and the caller sees
`Cancelled` in the function's error set:

```
func crunch = (int n, out int ! Cancelled) {
    var total = 0
    for i of 0..n {
        Task.check_cancelled()!
        total += i
    }
    return total
}
```

A task with nothing to report can poll `current_cancelled()` instead:

```
func long_running = (uint64 arg) {
    var i = 0
    while i < 1000000 {
        if Task.current_cancelled() {
            return
        }
        i = i + 1
    }
}

async {
    var t = Thread(long_running(0)).start()
    t.cancel()
    t.wait()
}
```

The compiler warns about a `while` loop that can run in a task (a spawned
function, or anything it calls) when nothing inside the loop checks for
cancellation, directly or through a function it calls.

A call checks when its result can fail with a cancellation: its error is
`Cancelled`, an error with a `cancelled` case (`ChannelError`, `ProcessError`,
...), or a set that includes one. That covers `check_cancelled()`,
`Task.sleep_ms`, `result()`, `receive()` and your own `! Cancelled` functions.
`current_cancelled()` counts too.

The failure has to be acted on: with `!`, a `match`, or `!! break` /
`!! return`. A check that is thrown away (`var _ = …`), or swallowed by a `!!`
fallback value or `!! continue`, lets the loop go round again, so it doesn't
count. I/O reports cancellation the same way: `Tcp.accept` and
`HttpServer.accept` fail with `Cancelled.cancelled`, and
`HttpConnection.read_request` with `.cancelled` (`Tcp`'s `send`/`recv` set
`last_error` to 9). `wait()` and `Time.sleep_ms` don't count: they return early
in a cancelled task without saying so, and the loop goes round again, so poll
`current_cancelled()` around them. When the loop sleeps with `Time.sleep_ms`, the
warning suggests `Task.sleep_ms(ms)!` (and `Task.sleep` for `Time.sleep`).

Only the outermost such loop of a nest is reported, and a counted
`while cond; update` loop is treated like a `for` loop and skipped.

A cancelled task that never checks would keep whatever waits for it (its
nursery's join, or a `wait()` after `cancel()`) waiting forever. Instead, once
something has waited on a cancelled task for 10 seconds without it stopping, the
program stops with an error naming the task. The `NOMEN_CANCEL_GRACE_MS`
environment variable sets that wait in milliseconds. `0` turns the check off.

### Fallible Tasks

A spawned function can be fallible (`out T ! E` or `out ! E`). Its errors become
the task's errors, joined with `Cancelled`: a task running
`out int ! FetchError` has `result()` returning `int ! FetchError, Cancelled`,
and one running `out ! SaveError` returns `! SaveError, Cancelled`. You handle
the result where you wait, like any other `Result`. Errors do not propagate
across the nursery boundary:

```
error FetchError {
    case notfound
}

func fetch = (int id, out int ! FetchError) {
    if id == 0 {
        return .notfound
    }
    return id * 10
}

func load = (int id, out int ! FetchError, Cancelled) {
    async {
        var t = Coroutine(fetch(id)).start()
        return t.result()!
    }
}
```

Dropping that `Result` unseen is the checked-discard error, just as for a direct
call. A statement `.start()` (including one inside an `async` block), a statement
`pool.start(...)` and `.detach()` on a fallible call are all compile errors. Keep
the `Task` and handle `result()`, or discard it deliberately:

```
error SaveError {
    case full
}

func save = (int n, out ! SaveError) {
    if n == 0 {
        return .full
    }
}

pub func main = () {
    async {
        Thread(save(0)).start()           // Error: the task's result is discarded
        var _ = Thread(save(1)).start()   // deliberate discard
    }
}
```

If you keep the `Task` and never read its error, this is caught when the program
runs. If the task failed, the last release of its `Task` stops the program with
an error saying the error was never read. A task that succeeded, or was
cancelled, is never reported. Read `result()`, or call `discard()` on the `Task`
to ignore the error. `var _ = ...start()` calls it for you.

### Worker pool

Spawned tasks run on a fixed-size thread pool (default: 4 workers). The pool
grows on demand when every worker is busy, up to a cap of 64. Because it starts
an extra worker, a worker blocked joining its own spawned children can't starve
the queue. This prevents deadlocks from nested spawns.

```
Task.set_pool_size(8)  // must be called before the first Thread(...).start()
```

The pool shuts down automatically when the process exits: every queued task is
drained and joined first. `Task.shutdown_pool()` does this explicitly. When it
returns, every task queued on the pool has completed. The pool starts up again on
the next spawn.

## Calling Conventions

### C Backend

- Standard C calling convention
- Values are returned in registers, or on the stack for structs

### AArch64 Backend

- Parameters: x0-x7 (instance methods pass `self` in x0, parameters start at x1)
- Return value: x0
- Static methods: params in x0, x1, x2, ...
- Instance methods: self in x0, params in x1, x2, ...

## Code Style

`nomen format` rewrites your source in the standard style: tab indentation, a
100-character line width, sorted imports (parent directories first, then local),
trailing commas, and no redundant type annotations. Prefer inference
(`const p = Point(2, 3)`, not `const Point p = Point(2, 3)`).
