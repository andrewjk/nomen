# AGENTS.md

This is a [Nomen](https://github.com/andrewjk/nomen) project. This file is a
guide for coding agents working in it.

## Commands

```bash
nomen run                 # build + run src/main.nm
nomen build               # build only (no run); emits build/
nomen check               # parse + type-check only (fastest verification)
nomen check --fix         # apply the compiler's safe fixes, then check again
nomen check --json        # diagnostics as JSON, with positions and suggested edits
nomen test                # discover and run every *.test.nm
nomen format              # reformat every .nm file in place
nomen docs                # generate markdown docs into docs/
```

Useful flags:

- `--in <path>` use a different entry file or folder
- `--arch c` make the program through C (always so on x64)
- `--arch js` make a JavaScript module and run it with Node
- `--platform macos|linux` say which system the program is for
- `--watch` rebuild on change
- `--trace` print the slowest and most allocating functions after a `run`
- `-f <regex>` run only test files whose project-relative path matches

## Review Checklist

- [ ] `nomen check` passes (fast; catches parse and type errors)
- [ ] `nomen test` passes
- [ ] `nomen format` produces no diffs (run it, then `check` again)

Every error and warning ends with a `See:` link to its entry on
<https://nomenlang.dev/errors>, named by a stable code (`#unknown_variable`).
The entry lists the forms the message takes.

## Language Directives

Newcomers and LLMs often get these wrong. Follow them.

### Prefer implicit types

Don't write a type that Nomen can infer from an initializer or return value,
unless inference would get it wrong or the annotation helps readers of a public
API. This includes generic types: `list_words(text)` already says
`List<string>`.

```nomen
const x = 5                         // good — inferred int
const int y = 5                     // avoid
const words = list_words(text)      // good — inferred List<string>
const List<string> more = list_words(text)  // avoid
const msg = "hi"                   // good
const items = [1, 2, 3]              // good — int[]
```

Annotate when you need a wider type (`int64` rather than `int`), when there is
no initializer, or on a `pub` API where the type is the contract.

### Signed never converts to unsigned implicitly

Use `as` to turn a signed value (`int`, `int32`, …) into an unsigned one. This
applies to assignments, arguments, returns, and arithmetic and bitwise
operands. Comparisons are the exception: `i < size` with `int i` and
`uint64 size` compares the values without `as` (a negative `i` is below every
size). Literals and
all-literal constant expressions (`1 << 40`, `4294967295 - 1000`) convert
wherever their value fits. `var n = 0` is an `int`: declare `var uint64 n = 0`
for an unsigned counter. A shift count may be any integer type.

### Loop updates go in the header

`for` and `while` take a post-statement after the condition, as in a C `for`.
Put the update there, not at the end of the body.

```nomen
while i < n; i += 1 {   // good — update in the header
	total += i
}
while i < n {           // avoid
	total += i
	i += 1
}
```

Move only updates that run on every iteration. If a `continue` (or an early
`return` that shouldn't advance) must skip the update, keep it in the body.

### No `else if` — use `switch`

Nomen forbids `else if` and `else { if { … } }` chains. Don't write consecutive
`if`s on mutually exclusive conditions either, or a `did_x` flag set only to
gate the next `if`. Use a `switch`, which tries cases in order and runs the
first true one.

```nomen
switch {
	case moved {
		y += 1
	}
	case is_ins {
		x += 1
	}
	case _ {
		x += 1
		y += 1
	}
}
```

Keep independent conditions that can all fire as separate `if`s.

### Constraints are compile-time assertions

Write `name: <bool expr>` after a parameter, field or variable. The compiler
checks a compile-time constant against it. You must prove a runtime value (with
an `if` guard or a provable initializer), or the compiler reports
`Parameter constraint cannot be verified`, followed by what it knows and values that
would break the rule. Field constraints carry over to the
parameters of the auto-generated `#init`. A constrained variable, field or `ref`
parameter is checked again at every write: assignments, `+=` (on the result),
swaps, and each arm of an `if`/`switch`/`match` value. It can only be passed by
`ref` to a parameter that has the same constraint, or a stricter one. In return, a
comparison with a number is a fact wherever the field is read: with `var int pos: pos >= 0`,
`if r.pos < xs.length { xs.at(r.pos) }` needs no lower guard. A field can constrain a
part of itself (`mv List<int> xs: xs.length > 0` makes `r.xs.at(0)` fine) or name another
field (`var int hi: hi >= lo`), which is a fact too: `if r.hi < xs.length { xs.at(r.lo) }`
needs nothing more for an `lo` that is at least 0. Writing `lo` checks that too, so change both in an order
that stays valid, or replace the value: `r = Range(a, b)`.

A constraint can use comparisons, `&&`, `||`, `!`, parentheses, `+ - * /` and
fields. Calls and `null` tests are errors in one. `%` and `&` are allowed, but only a
known number can be passed then.

```nomen
func div = (int a, int b: b != 0, out int) => a / b
func safe = (string[] s, int i: i >= 0 && i < s.length, out string) {
	return s.at(i)
}
```

A constraint on `out` (`out int: out >= 0 && out < xs.length`) is checked at
every `return`. `out <= xs.length` isn't an index; use `<` for that. Sums can
wrap, so `i + j < n` doesn't prove `i + j >= 0`: write `i < n - j`, or bind
`const k = i + j` and guard `k`. `px.at(y * w + x)` needs `px.length == w * h`,
`x` and `y` in range, and numeric limits on `w` and `h` (`w <= 10000`).

Name a constraint you repeat with `type`; `self` is the value. A named type is its
base type plus the constraint, so it passes as a plain `uint8`, and arithmetic on it
gives a `uint8`:

```nomen
type Month = uint8: self >= 1 && self <= 12

func show = (Month m) {
	Console.write("\{m}")
}
func from_input = (int n) {
	const m = Month.check(n) ?? return // Month?, null if n is out of range
	show(m)
}
```

There is no `Month(n)` or `n as Month`. `List<Month>` proves each value put in; it isn't
a `List<uint8>`, and its elements can't be borrowed to write to (use `set`). A `match`
whose arms cover every value of a `Month` needs no `case _`.

A function with a result must `return` on every path, and `#init` must set every field
that has no default. Make a struct with its constructor, never one field at a time.
For floats, `x < 0.0` being false proves nothing (NaN): write `if !(x >= 0.0) { return }`.

A function with a constrained parameter can't be used as a function value, and a
method can't constrain a parameter more than its trait does: a call through
either wouldn't check it. A call that may write a global drops what you proved
about that global; copy it to a `const` first, or guard again after the call. So does
a call that waits (a yield, a sleep, a lock, a channel or a task), when another task
can write the global.

### Memory modifiers

| Modifier | Meaning                                               |
| -------- | ----------------------------------------------------- |
| `ref T`  | mutable borrow; caller must also write `ref`          |
| `view T` | read-only slice of `T` elements (a plain `T` borrows) |
| `mv T`   | transfer ownership; caller writes `mv`                |
| `out T`  | the return slot (written last in the parameter list)  |

A plain `T` parameter is a read-only borrow: the callee can't change it, and
the caller keeps it. `view T` takes a slice (`xs.slice(a, b)`) or an array of
`T`, never a single `T`. The exception is `view string`, which borrows one
string's chars. You can't pass a `const` to `ref`; declare it with `var`.

On a local binding, these keywords say how it relates to its initializer:

- `const b = a` of a value that owns memory (a `string`, list, array, `mv struct`) is another
  name for it. You can't use `b` once `a` changes, moves or ends.
- `var b = a` of one is an error: write `mv`, `.copy()`, or `ref` to change `a` through `b`.
- `.copy()` is the last resort, not the first fix: a deep copy allocates. Pass `xs`
  to a plain parameter as it is, bind a list or map element with `ref e = xs.at(i)`,
  or hand the value over with `mv`. `nomen check` warns about a copy that is only
  read, and `--fix` drops the ones in arguments and loops.
- `mv` transfers ownership.
- `view` is a slice.

Setting a `ref` name sets what it names (`e = Item()` replaces the element). The one
exception is a `ref` to a `Box`, which then names the new box instead. Changing
something through a `ref` needs a `var` source, and you can't move anything through it.

### Return types are `out` at the end

Write the return type as a final, unnamed `out T` parameter:

```nomen
func add = (int a, int b, out int) => a + b
func greet = (string name) { Console.write("hi \{name}\n") }
```

A function without a result has no `out`.

The return slot says who owns the result:

- `out T` gives the caller an owned value (a returned field or parameter is
  copied).
- `mv out T` moves one out.
- `ref out T` lends a borrow of `self` or a parameter. The container accessors
  `at`, `at_or`, `first`, `get`, … are `ref out`.

Mutating the owner invalidates a `ref out` result; `.copy()` it to keep it.
Passing the owner to a `ref` parameter counts as mutating all of it. A method
can narrow that with the fields it may replace: `ref self { items }`, or
`ref self {}` for none. No other parameter can have such a set.

### Nullable tracking is static

`T?` is nullable. The compiler tracks nullness through your code: using a
variable that is currently `null` is a **compile error**, not a runtime one.

```nomen
var int? x = null
const y = x + 1     // Error: Variable 'x' may be null
```

A nullable value returned by a call (or `?.`) may be null too. Before using
it, test it with `!= null` or read it through `??` / `?.`. Only `==`, `!=` and
`??` take one directly: write `(find(k) ?? 0) + 1`, not `find(k) + 1`. Arrays
may hold nullable elements (`int?[]`, `Array<string?>`), and reading one gives
a nullable.

### Visibility

`pub` exports. Visibility follows **namespaces** and **packages** (your
program, the System library, or one dependency):

- A name is reachable from its own namespace, from descendants (children use
  their parents' names without an import), and from files that import its
  namespace. `import System` grants only `System`'s own names; `Controls` names
  need `import System::Controls`.
- `pub`: usable wherever reachable, from any package.
- `internal`: usable wherever reachable inside the declaring package (siblings
  share internals by import). Other packages see only `pub`.
- unmarked: usable only from its own namespace and descendants, not from
  parents, siblings or imports. There is no `private`.
- Each namespace has its own names, so different namespaces may declare the
  same type or function name. A bare name resolves nearest-first (own
  namespace, parents, imports); `Neon::Pair` picks `Neon`'s. Qualify a name
  that two imports both declare, or it is ambiguous. Shadowing a System name
  never changes System's own code.

Struct members default to `pub`; trait members are exported with their trait.

`readonly` limits writes, not visibility: the field reads at its declared
visibility, but only its declaring struct (and its `extend`s in the same package) can assign it.
`extend struct List<T> { ... }` adds methods to a library type.
`const` fields are immutable everywhere.

### Imports

```nomen
import System                  // standard library
import System::Test            // submodule
import System::IO              // File, Directory, Path
import System::Net             // Http, HttpServer, Tcp, Tls
import System::Controls        // a namespace (module files are invisible)
```

You import a namespace (a library directory), never a module file, so
`import System::Controls::Geometry` is a compile error. So is a mistyped path
(`import System::Contrls`).

Files in the same folder are one module and already see each other's
declarations, so never import a sibling. Only references across namespaces
(subfolders, libraries) need an import.

### No exceptions

Nothing is thrown. Report failures through return values: a nullable result, or
`out T ! E` with an `error` enum `E`. At the call, `f()!` passes the error on, `f() !! x`
replaces it, and `try f() catch { case .e -> … }` handles it.

`Result<T, E>` is declared `checked`: you must bind or match the value of a
call that returns it. A bare `f.close()` statement is a compile error; write
`_ = f.close()` to discard the result on purpose. Any enum or bitset can opt
in with the `checked` modifier.

### Collections

`List`, `Map` and `Set`, plus three for when order matters:

```nomen
var jobs = Queue<string>()                // push at the back, pop from the front
jobs.push("wash")                         // also push_front, pop_back
while jobs.length > 0 {
	const job = jobs.pop()                // or pop_or_null() without the check
}
var due = PriorityQueue<string, int>()    // pop takes the smallest priority
due.push("cook", 10)
var prices = SortedMap([25, "medium"], [10, "small"])   // loops in key order
const next = prices.key_after(10)         // int?; also first_key, last_key, key_from, …
```

Don't use a `List` as a queue: `remove_at_or_panic(0)` moves every other element.

### Files

`import System::IO`. Everything that can fail returns a `Result`.

```nomen
const text = File.read_all("a.txt") !! ""       // whole file; write_all, append_all
var _ = File.copy("a.txt", "b.txt")             // also rename, delete, exists, info
var _ = Directory.create_all("out/logs")        // and the folders above
const names = Directory.list("out") !! List<string>()   // sorted names
const paths = Directory.walk("out") !! List<string>()   // paths of the whole tree
var _ = Directory.remove_all("out")             // the whole tree
const path = Path.join("out", "a.txt")          // parent, file_name, stem, extension
```

### Time

Lengths of time are `Duration`s, elapsed time is measured with `Instant` (never by
subtracting `Time.now_ms()`), and dates are `DateTime`s, in UTC unless you ask.

```nomen
const started = Instant.now()
Time.sleep(Duration.milliseconds(50))              // Task.sleep(…)! in task code
Console.write_line("took \{started.elapsed()}")     // took 51.2ms
const now = DateTime.now()                         // now_local() for local time
const due = DateTime.from_parts(2026, 12, 25, hour = 9) ?? now   // null: no such time
const left = due - now                             // a Duration
const later = due.add_months(1) + Duration.hours(2)
const day = DateTime.parse_or_null("2026-12-25") ?? now   // RFC 3339; \{day} writes it
const label = day.format("ddd d MMM yyyy, HH:mm")  // C#'s pattern letters
```

### Identifiers, logs, CSV, compression, URLs

```nomen
const id = Uuid.v4()                               // v7 sorts by when it was made
const known = Uuid.parse_or_null(text) ?? id
var log = Logger()                                 // to stderr; level info and above
log.info("listening", ["port", "\{port}"])         // named values, not text glued on
const rows = Csv.parse(text) !! List<List<string>>()        // System::Text; to_text
const packed = Gzip.compress(text)                          // System::IO; Zlib, Deflate
const data = Gzip.decompress(upload, limit = 10000000) !! ""   // limit: untrusted data
const url = Url.parse_or_null(link) ?? Url()                // System::Net; host, path, …
const next = url.resolve_or_null("../c") ?? url.copy()
```

Print errors and progress with `Console.write_error_line`, not `write_line`.

## Tests

A test is any `pub func <name> = (ref Tester t)` in a `*.test.nm` file. Assert
with `t.equal(actual, expected)`, which shows both when they differ, or
`t.expect(cond, "msg")`. A test that runs no check fails. Call
`t.expect_panic("message")` before code that should panic, and
`t.expect_error("code", "part of the error")` for code that shouldn't compile. Benchmark with `t.bench("label", fn)`. A `test_…`
function there with any other signature is an error; a helper needs another
name, or no `pub`.

```nomen
import System
import System::Test

func add = (int a, int b, out int) => a + b

func add_once = () {
	const r = add(1, 1)
}

pub func test_add = (ref Tester t) {
	t.equal(add(1, 1), 2)
}

pub func bench_add = (ref Tester t) {
	t.bench("add", add_once)
}
```

## Quick Syntax Reference

### Declarations

```nomen
const x = 5                          // immutable
var y = 10                           // mutable
const nums = [1, 2, 3]
var int? maybe = null                // nullable — annotation required (null infers nothing)
ref n = y                            // another name for y, to change it by
```

You can't use a keyword (`out`, `match`, `if`, `of`, `as`, `swap`, …) to name a
variable, parameter, field or case payload parameter. Functions, types and
cases may use one, since the `func`, type keyword or `case` before the name
removes the ambiguity (e.g. `Regex.match`, `struct view`, `case todo`).

### Functions

```nomen
func add = (int a, int b, out int) => a + b   // expression body
func greet = (string name) {                  // block body; out void omitted
	Console.write("hi \{name}\n")
}
func pad = (string s, int width = 8, char fill = ' ', out string) {
	return s + "\{fill}".repeat(width)
}
func dots = (out string) => pad("x", fill = '.')  // named args: after positional ones, any order

pub func main = (Init init) {                 // program entry point
	greet(dots())
}
```

`main` may fail (`pub func main = (Init init, out ! E)`): an error is printed, and the
program exits with 1.

Special function names are `#init` (constructor), `#destroy` (auto-raii
destructor) and the operator functions `#op_add` (`+`), `#op_sub`, `#op_mul`,
`#op_div`, `#op_mod`, `#op_eq` (`==`), `#op_ne` and `#op_cmp`. `#op_cmp` is a
three-way compare returning a negative, zero or positive `int`; it gives a
struct all of `<`, `<=`, `>` and `>=`, in generic code too.

A type parameter can require traits: `func same<T: Equatable> = (T a, T b, out
bool)`, or `<T: Hashable + Equatable>`. The body may then use only what those
traits provide. `Comparable` (for `<`) is met by any type with an order, and
`Copyable` by any that can be copied; the others must be declared. `T` can be an
`mv struct`: to return or store a parameter, take `mv T a`, or add `+ Copyable`
and write `a.copy()`. Prefer a bound on a `pub` generic: callers see what it needs.

A method can take its own type parameters. Each call binds them from the
arguments, the expected type, or types you write (`p.map<string>(f)`):

```nomen
mv struct Pair<T> {
	var T first
	var T second

	pub func map<U> = (self, func (T, out U) f, out Pair<U>) {
		return Pair<U>(f(self.first), f(self.second))
	}
}
```

### Control flow

```nomen
if cond {}
switch {
	case x == 0 {}
	case x == 1 {}
	case _ {}                // catch-all (there is no `else` arm)
}
for i of 0 .. 10 {}        // exclusive range
for item of array {}       // item is const
for ref item of array {}   // writes to item change the element
for mv item of list {}     // takes the list (or array); the body owns each item
for x of set {}            // a Set's values, in no set order
for [key, value] of map {} // `_` skips one; `for x of map` is an error
while cond {}
while i < n; i += 1 {}     // with an update after each turn
```

`match` compares one value against patterns, top to bottom. `->` gives a
one-line arm's value; `{ }` makes a block arm. A match on an enum or `bool`
must cover every case. On anything else, a match used as a value needs a
`case _` arm.

```nomen
enum Shape {
	case circle(int radius)
	case rect(int w, int h)
	case dot
}

struct Point {
	var int x
	var int y
}

func describe = (Shape s, out string) {
	return match s {
		case .rect(w, h) && w == h -> "square"    // guard: the arm needs it to hold
		case .circle(r), .rect(r, _) -> "size \{r}"  // or-pattern: same names in each
		case .dot -> "dot"
	}
}

func grade = (int score, out string) {
	return match score {
		case 90..=100 -> "A"                     // `..=` includes the end (patterns only)
		case 80..90 -> "B"                       // `..` excludes it
		case _ -> "C"
	}
}

func where = (Point p, out string) {
	return match p {
		case [x = 0, y = 0] -> "origin"          // struct pattern: test fields by name
		case [x = 0, y] -> "on the y axis at \{y}"  // a bare field name binds it
		case _ -> "elsewhere"
	}
}
```

`??` (on a nullable) and `!!` (on a `T ! E` result) can take an exit instead of
a fallback value: `return`, `break`, `continue`, `panic("…")` or `todo("…")`.
The binding gets the value, and the exit runs when there is none:

```nomen
func find = (int id, out int?) {
	if id == 1 {
		return 10
	}
	return null
}

func doubled = (int id, out int) {
	const n = find(id) ?? return -1     // n is non-null from here on
	return n * 2
}
```

### Structs

```nomen
pub struct Point {              // copyable value type
	pub var int x
	pub var int y
	pub func add = (self, Point other, out Point) {
		return Point(self.x + other.x, self.y + other.y)
	}
}

mv struct Node {            // single-owner, move-only (bindings mv)
	var int value
}
```

Construct a value by calling the type name: `Point(1, 2)`. A `struct` with a
field that can't be copied is a compile error; mark it `mv struct`. `#destroy`
also requires `mv struct`, because a type with a destructor can't be copyable:
the copyable form is rejected, and copying the mv struct is a move error.
To destroy a value early, discard it: `_ = list.remove_at_or_panic(i)` or
`_ = mv x` runs its `#destroy` right after the statement.

A method taking `mv self` consumes its receiver (`b.into_text()` moves `b`).
`final func commit = (self)` is a finisher: it ends the value and `#destroy`
doesn't run after it. A type with finishers and no `#destroy` must reach a
finisher (or be moved on, e.g. `_ = mv t`) on every path — forgetting is an
error. It can be a field only of a struct whose finishers move it out and
finish it (`const tx = mv self.tx`), or an element of a `List`, which must then
be emptied (`for mv t of open { t.commit() }`, with no early `break`/`return`).
Keep it in a variable before reading it: `begin().name` would drop it unfinished.
It can't be an array element, nullable or a closure capture yet.

`mv x.field` moves one field out of an owned value (a partial move) in the
block that declares `x`, for types without a `#destroy` (or in a finisher).

To share a mv instance, say how: `ref` (alias), `Box<T>` (owned heap slot) or
`WeakHandle<T>` (checked back-pointer: what `get()` gives is only lent, so check it for
`null` and use it there).

### Strings

```nomen
const name = "world"
Console.write("hello \{name}\n")   // interpolation with \{...}
Console.write_line("with newline")
```

`string` is **mv**, so copies are explicit:

- `const b = a` is another name for it; `var b = a` needs `mv` or `.copy()`.
- `const s = obj.field` borrows the field, as `view s = obj.field` does. To keep it, `.copy()`.
- `return self.field` from an `out string` function copies it for you.
- Storing a bare `string` parameter in a string field needs `.copy()`.
- `xs.push(s)` / `m.set(k, v)` need `mv` or `.copy()`, and so does a constructor's field
  (`Config(mv name)`).

A lambda that is kept takes what it uses along: a `string` or list moves in, and can't be used
outside afterwards. One that is only called by the function you pass it to borrows.

Literals are fresh values. `view string` is the cheap read-only borrow.

A slot that owns what moves into it is declared `mv`: a `string`, `Box` or
mv-struct field (`mv string name`). Write `mv` on the store too
(`self.name = mv owned`), but never on a fresh initializer
(`self.name = "literal"`, `item = Item()`). `const` and `view` slots own or
borrow without `mv`, since nothing moves into them. Type-parameter fields
(`var T value`) stay implicit.

### Traits

```nomen
trait Drawable {
	pub func draw = (ref self)
}

pub struct Circle {
	pub var int radius
	pub func draw = (ref self) { /* ... */ }
}
```

### Arrays

```nomen
var nums = [1, 2, 3]
const count = nums.length      // 3
const first = nums.at(0)       // 1
nums.set(0, 99)                // (a `const` array can't be changed)
const typed = Array<int>(1, 2, 3)
for n of nums { Console.write("\{n}\n") }
```

### Channels

`Channel<T>` is a typed, thread-safe FIFO queue for passing values between
tasks. `send` and `receive` are checked against `T`, and `receive()` blocks
until a value arrives (inside a `Coroutine` it parks instead). `T` can be a
number, `bool`, `char`, enum, `string`, struct (`mv` ones move in), array,
nullable or `Box<T>`.

```nomen
var ch = Channel<int>()

func producer = (Channel<int> c) {
	c.send(101)
}

async {
	Coroutine(producer(ch)).start()
}

const v = ch.receive() !! 0   // an int; .closed / .cancelled fall back
```

Use `Coroutine(...)` for work that waits (I/O, channels, other tasks): it parks
instead of blocking, so thousands are cheap. Use `Thread(...)` for long
CPU-bound work, or calls that block without parking (foreign functions).

`receive()` returns `T ! ChannelError`. The sender calls `close()` when done;
queued values still arrive, then `.closed`. `for v of ch { … }` drains until
closed. `Channel<T>(n)` is bounded: `send` waits while `n` messages are queued.

To wait on several channels, make `var set = ChannelSet()` and add each with
`const i = ch.add_to(set)` (or `set.add(ch)`). `set.wait()` then returns the
index of one holding a message (`int ! ChannelError`, `.closed` once all are
closed and drained).

### Shared state: Locked and with

Prefer moving values and using channels. When tasks must share a mutable value,
wrap it in `Locked<T>` and reach it only inside a `with` block. The block holds
the lock and releases it on every exit (`return`, `break`, errors). The binding
is a `ref` to the value in place, so it works for owning types:

```nomen
const jobs = Locked(List<int>())

func worker = (Locked<List<int>> jobs) {
	with(jobs) (ref q) {
		q.push(1)                 // change it through methods/fields
	}
}
```

Assigning to the binding (`q = List<int>()`) replaces the value inside the
lock; moving it out (`mv q`) is an error. `with(mu) { … }` locks a bare `Mutex`
with no value. Don't nest a `with` on a lock you already hold, and don't wait
(channel `receive`, task `result`, `sleep_ms`) inside one. Nothing that points
into the value (the binding, or a `ref`/`view` of part of it) may leave the
block: don't return it, store it in an outer `view` or capture it in a closure.
`.copy()` what you need out.

### Tasks and cancellation

`Thread(f(x)).start()` / `Coroutine(f(x)).start()` return a `Task<T>`.
`.start()` needs an enclosing `async { }` block (`main` isn't implicitly
async). The block waits for its tasks; an early exit or a `timeout` cancels
them. A task can't leave its block, so don't store it in an outer variable or
return it. A variable passed to a task by `ref` is that task's until the block
exits: don't read it, write it or give it to another task before then (lend
other fields or variables, use a second `async` block, or share a `Locked<T>`,
`Atomic` or `Channel`). To get one value with a timeout, `let` it from an `async` value,
which waits for the task:

```nomen
const page = async(timeout = 500) {
	let Task.race(Coroutine(from_cache(key)).start(), Coroutine(from_db(key)).start())
} !! ""   // Task.race: the first to finish wins; Task.any: the first to succeed; Task.all(a, b) waits for both
```

`t.result()` returns `T ! Cancelled` (a fallible task's errors join `Cancelled`
in one set), so handle it like any result: `t.result() !! 0`, `t.result()!`, or
a `match`. `t.cancel()` asks a task to stop. Cancellation is cooperative, so
task loops must check:

```nomen
func crunch_all = (int n, out int ! Cancelled) {
	var total = 0
	for i of 0..n {
		Task.check_cancelled()!   // fails with .cancelled once cancelled
		total += i
	}
	return total
}

func watch = (out ! Cancelled) {
	while true {
		Console.write_line("tick")
		Task.sleep_ms(100)!   // sleeps, then fails if the task was cancelled
	}
}
```

- In task code, sleep with `Task.sleep_ms(ms)!` (or `Task.sleep(duration)!`), not
  `Time.sleep_ms(ms)`. Both return early on cancel, but only `Task`'s tell you.
- `Task.current_cancelled()` is a plain `bool` poll, for a task with nothing to
  report, or around waits that don't report cancellation, like I/O.
- The compiler warns on a `while` loop in task code that never checks. Fix it
  with one of the above; don't silence it.

### Compile-time embedding

```nomen
const corpus = #embed_file("bench/full-markdown.md")   // string literal of the
                                                        // file's contents; path
                                                        // resolves from the
                                                        // package root
```

## Reference

- Full language spec: [SPEC.md](https://github.com/andrewjk/nomen/blob/main/SPEC.md)
- Memory model: [MEMORY.md](https://github.com/andrewjk/nomen/blob/main/MEMORY.md)
