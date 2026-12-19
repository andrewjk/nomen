# AGENTS.md

This is a [Nomen](https://github.com/andrewjk/nomen) project. This file orients
coding agents working in this codebase.

## Commands

```bash
nomen run                 # build + run src/main.nm
nomen build               # build only (no run); emits build/
nomen check               # parse + type-check only (fastest verification)
nomen test                # discover and run every *.test.nm
nomen format              # reformat every .nm file in place
nomen docs                # generate markdown docs into docs/
```

Flags worth knowing:

- `--in <path>` override the entry file/folder
- `--arch c` emit C instead of AArch64 assembly
- `--arch js` emit a JavaScript module and run it with Node
- `--platform macos|ios|linux|android|windows|web` target platform
- `--watch` rebuild on change
- `-f <regex>` filter which test files run (matched against the project-relative path)

## Review Checklist

- [ ] `nomen check` passes (fast; catches parse + type errors)
- [ ] `nomen test` passes
- [ ] `nomen format` produces no diffs (run it, then re-`check`)

Every error and warning ends with a `See:` link to its entry on
<https://nomenlang.dev/errors>, named by a stable code (`#unknown_variable`).
The entry lists the forms the message takes.

## Language Directives

The rules below trip up newcomers and LLMs. Follow them.

### Prefer implicit types

Nomen infers types from initializers and return values. Don't spell them out
unless the inference would be wrong or the annotation materially aids a public
API. This includes generic instantiations — an initializer like
`split_lines(text)` already says `List<Line>`.

```nomen
const x = 5                        // good — inferred int
const int x = 5                    // avoid
const lines = split_lines(text)     // good — inferred List<Line>
const List<Line> lines = split_lines(text)  // avoid
const msg = "hi"                   // good
const items = [1, 2, 3]              // good — int[]
```

Annotate when you need a wider type (`int64` rather than `int`), when there is
no initializer, or on a `pub` API where the type is the contract.

### Signed never converts to unsigned implicitly

A signed value (`int`, `int32`, …) needs `as` to become unsigned, in
assignments, arguments, returns and arithmetic/bitwise operands alike.
Comparisons are the exception: `i < size` with `int i` and `uint64 size`
compares the values (a negative `i` is below every size), no `as` needed —
unless both sides are calls, which needs a variable or an `as`. Literals and all-literal
constant expressions (`1 << 40`, `4294967295 - 1000`) convert wherever their
value fits. `var n = 0` is an `int`: declare `var uint64 n = 0` for an
unsigned counter. A shift count may be any integer type.

### Loop updates go in the header

`for` and `while` take a post-statement after the condition, C-`for` style.
Don't bury the update as the last statement of the body.

```nomen
while i < n; i += 1 { ... }   // good — update in the header
while i < n { ...; i += 1 }   // avoid
```

Only hoist an update that runs on every iteration — if a `continue` (or early
`return` that isn't meant to advance) must skip it, keep it in the body.

### No `else if` — use `switch`

Nomen forbids `else if` and `else { if { … } }` chains. Consecutive sibling
`if`s on mutually exclusive conditions are the same smell (and a `did_x` flag
set only to gate the next `if` is a giveaway): fold them into a `switch`,
which evaluates cases in order and runs the first true one.

```nomen
switch {
	case moved { ... }
	case is_ins { ... }
	case _ { ... }
}
```

Independent conditions that can all fire stay as separate `if`s.

### Constraints are compile-time assertions

`name: <bool expr>` after a parameter, field, or variable. A compile-time
constant is checked against the constraint at compile time; a runtime value
must be proven (an `if` guard or a provable initializer) or the compiler
reports `Parameter constraint cannot be verified`. Constraints on fields
propagate to the auto-generated `#init` parameters.

```nomen
func div = (int a, int b: b != 0, out int) => a / b
func safe = (string[] s, int i: i >= 0 && i < s.length, out string) {
	return s.at(i)
}
```

### Memory modifiers

| Modifier | Meaning                                               |
| -------- | ----------------------------------------------------- |
| `ref T`  | mutable borrow; caller must also write `ref`          |
| `view T` | read-only slice of `T` elements (a plain `T` borrows) |
| `mv T`   | transfer ownership; caller writes `mv`                |
| `out T`  | the return slot (written last in the parameter list)  |

A plain `T` parameter is the read-only borrow: the callee can't change it and
the caller keeps it. `view T` takes a slice (`xs.slice(a, b)`) or an array of
`T`, never a single `T`, except for `view string`, which borrows one string's chars.
`const` values cannot be passed to `ref` — rebind the caller as `var` first.
At local bindings the same keywords spell the binding's relationship to its
initializer: `ref Box q = p` is a mv-struct ALIAS (a plain `var Box q = p`
copy of a mv value — including a `string` — is an error: say `ref`, `mv`,
or `.copy()`), `mv` transfers, `view` is a slice. Reassigning a `ref` alias
re-points it (it stops aliasing and adopts the new value); mutation through
it needs a `var` source, and nothing moves through it.

### Return types are `out` at the end

A function's return type is written as a final, unnamed `out T` parameter:

```nomen
func add = (int a, int b, out int) => a + b
func greet = (string name, out void) { Console.write("hi \{name}\n") }
```

`out void` may be omitted.

The return slot says who owns the result: `out T` hands the caller an owned
value (a returned field or parameter is copied), `mv out T` moves one out,
and `ref out T` lends a borrow of `self` or a parameter (the container
accessors `at`, `at_or`, `first`, `get`, … are `ref out`). A `ref out`
result is invalidated by a mutation of its owner: `.copy()` it to keep it.

### Nullable tracking is static

`T?` is nullable. The compiler tracks nullness flow; using a variable that is
currently `null` is a **compile error**, not a runtime one.

```nomen
var int? x = null
const y = x + 1     // Error: 'x' is null
```

A nullable value returned by a call (or `?.`) may be null too: test it with
`!= null`, or read it through `??` / `?.`, before using it. Only `==`, `!=`
and `??` take one directly: `(find(k) ?? 0) + 1`, not `find(k) + 1`. Arrays may hold
nullable elements (`int?[]`, `Array<string?>`); their reads are nullable.

### Visibility

`pub` exports. Visibility tracks **namespaces** and **packages** (the
program, the System library, or one dependency):

- A name is reachable from its own namespace, from any descendant (children
  use their parents' names without an import), and from files that
  import its namespace. `import System` grants only `System`'s own names —
  `Controls` names need `import System::Controls`.
- `pub` — usable wherever it's reachable, from any package.
- `internal` — usable wherever it's reachable inside the declaring package
  (siblings share internals by import); other packages see only `pub`.
- unmarked — usable from its own namespace and its descendants only; not
  from parents, siblings or imports. `private` retired as a keyword: writing
  it is an error pointing at the unmarked form.
- Each namespace has its own names: the same type or function name may be
  declared in different namespaces. A bare name resolves nearest-first (own
  namespace, parents, imports); `Neon::Pair` picks `Neon`'s. A name two
  imports both declare must be qualified (ambiguous otherwise). Shadowing a
  System name never changes System's own code.

Struct members default `pub`; trait members are exported with their contract.

`readonly` is a field-write modifier, not a visibility: the field reads at its
declared visibility but can only be assigned inside its declaring struct (and
its `extend`s). `const` fields are immutable everywhere.

### Imports

```nomen
import System                  // standard library
import System::Test            // submodule
import System::Controls        // a namespace (module files are invisible)
```

An import names a namespace (a library directory) — module files are
invisible to imports, so `import System::Controls::Geometry` is a compile
error. A typo'd path (`import System::Contrls`) is too.

Files in the same folder are one module — they already see each other's
declarations, so never import a sibling. Only cross-namespace references
(subfolders, libraries) need an import.

### No exceptions

Failures are signalled via return values — nullable results, status structs,
or boolean + out-parameter pairs. There is no `throw`/`try`/`catch`.

`Result<T, E>` is declared `checked`: a call returning it must bind or match
the value (`var _ = f.close()` to discard deliberately; a bare `f.close()`
statement is a compile error). Any enum or bitset can opt into this with the
`checked` modifier.

## Tests

A test is any `pub func <name> = (ref Tester t)` in a `*.test.nm` file.
Use `t.expect(cond, "msg")` for assertions and `t.bench("label", fn)` for
benchmarks.

```nomen
import System
import System::Test

func add = (int a, int b, out int) => a + b

func add_once = () {
	const r = add(1, 1)
}

pub func test_add = (ref Tester t) {
	t.expect(add(1, 1) == 2, "1 + 1 should be 2")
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
const int[10] buf = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]  // fixed-length — annotation is load-bearing
var int? maybe = null                // nullable — annotation required (null infers nothing)
ref Box q = p                        // mv-struct alias — must be spelled (no plain copies)
```

Keywords (`out`, `match`, `if`, `of`, `as`, `swap`, …) are reserved and
cannot be used as variable, parameter, field, or case-payload-parameter
names. Function, type, and case names are exempt — the name after `func`, a
type keyword, or `case` is unambiguous (e.g. `Regex.match`, `struct view`,
`case todo`).

### Functions

```nomen
func add = (int a, int b, out int) => a + b   // expression body
func greet = (string name) {                  // block body; out void omitted
	Console.write("hi \{name}\n")
}
func pad = (string s, int width = 8, char fill = ' ', out string) { ... }
pad("x", fill = '.')                          // named args: after positional ones, any order

pub func main = (Init init) { ... }           // program entry point
```

Special function names: `#init` (constructor), `#destroy` (auto-raii destructor),
and the operator functions `#op_add` (`+`), `#op_sub`, `#op_mul`, `#op_div`,
`#op_mod`, `#op_eq` (`==`), `#op_ne` and `#op_cmp` — a three-way compare
returning a negative, zero or positive `int`, which gives a struct all of `<`,
`<=`, `>` and `>=` (in generic code too).

A method can take its own type parameters, bound per call from the
arguments, the expected type, or written ones (`p.map<string>(f)`):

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
if cond { ... }
switch {
	case x == 0 { ... }
	case x == 1 { ... }
	case _ { ... }              // catch-all (there is no `else` arm)
}
for i of 0 .. 10 { ... }       // exclusive range
for item of array { ... }
while cond { ... }
while cond; update { ... }     // post-statement (e.g. while i < n; i += 1)
```

`match` compares one value against patterns, top to bottom. `->` gives a
one-line arm's value; `{ }` is a block arm. A match on an enum or `bool` must
cover every case; on anything else, a `case _` arm is needed when the match
is a value.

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

`??` (nullable) and `!!` (a `T ! E` result) can take an exit instead of a
fallback value — `return`, `break`, `continue`, `panic("…")` or
`todo("…")`. The binding gets the value; the exit runs when there is none:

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
		Point(self.x + other.x, self.y + other.y)
	}
}

mv struct Node {            // single-owner, move-only (bindings mv)
	var int value
}
```

Construct by calling the type name as a function: `Point(1, 2)`. A `struct`
whose fields are not all copyable is a compile error — mark it
`mv struct`. Declaring `#destroy` requires the single-owner form (`mv
struct`): a destructor cannot be copyable — the copyable spelling is
rejected, and on the mv struct copies are move errors.
Sharing a mv instance is spelled: `ref` (alias), `Box<T>` (owned heap slot),
`WeakHandle<T>` (checked back-pointer).

### Strings

```nomen
const name = "world"
Console.write("hello \{name}\n")   // interpolation with \{...}
Console.write_line("with newline")
```

`string` is **mv**: `var b = a` (two string variables) needs `mv b = a`
or `a.copy()`; `return self.field` and `var s = obj.field` need `.copy()`;
storing a bare `string` parameter into a string field needs `.copy()`;
`xs.push(s)` / `m.set(k, v)` need `mv`/`.copy()`. Literals are fresh values.
`view string` is the cheap read-only borrow.

Owning slots that receive moves spell `mv`: a field of `string`/`Box`/
mv-struct type is declared `mv` (`mv string name`), a transfer into it is
spelled on the store (`self.name = mv owned`), and fresh initializers never
take `mv` (`self.name = "literal"`, `item = Item()`). Ownership is the
type's business — `const` and `view` slots own or borrow without spelling
`mv`, because no move lands in them. Type-param fields (`var T value`) stay
implicit.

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
const nums = [1, 2, 3]
nums.length                    // 3
nums.at(0)                     // 1
nums.set(0, 99)
const typed = Array<int>(1, 2, 3)
for n of nums { Console.write("\{n}\n") }
```

### Channels

`Channel<T>` is a typed, thread-safe FIFO queue for passing values between
tasks: `send` and `receive` are checked against `T`, and `receive()` blocks
until a value arrives (inside a `Coroutine` it parks instead). `T` is a number,
`bool`, `char`, enum, `string`, struct (`mv` ones move in), array, nullable or
`Box<T>`.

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

Spawn waiting work (I/O, channels, other tasks) with `Coroutine(...)`: it parks
instead of blocking, so thousands are cheap. Use `Thread(...)` for long
CPU-bound work or calls that block without parking (foreign functions).

`receive()` returns `T ! ChannelError`. The sender calls `close()` when done;
queued values still arrive, then `.closed`. `for v of ch { … }` drains until
closed. `Channel<T>(n)` is bounded: `send` waits while `n` messages are queued.
To wait on several channels: `var set = ChannelSet()`, `const i = ch.add_to(set)`
(or `set.add(ch)`) per channel, then `set.wait()` returns the index of one holding a message
(`int ! ChannelError`, `.closed` once all are closed and drained).

### Shared state: Locked and with

Prefer moving values and channels. When tasks must share a mutable value,
wrap it in `Locked<T>` and reach it only inside a `with` block, which holds
the lock and releases it on every exit (`return`, `break`, errors). The
binding is a `ref` to the value in place, so it works for owning types:

```nomen
const jobs = Locked(List<int>())

func worker = (Locked<List<int>> jobs) {
	with(jobs) (ref q) {
		q.push(1)                 // change it through methods/fields
	}
}
```

Assigning to the binding (`q = List<int>()`) replaces the value inside the
lock; moving it out (`mv q`) is an error. `with(mu) { … }` locks a bare
`Mutex` with no value. Don't nest a `with` on a lock you already hold, and
don't wait (channel `receive`, task `result`, `sleep_ms`) inside one.
Nothing that points into the value (the binding, a `ref`/`view` of part of
it) may leave the block — no returning it, storing it in an outer `view`,
or capturing it in a closure; `.copy()` what you need out.

### Tasks and cancellation

`Thread(f(x)).start()` / `Coroutine(f(x)).start()` return a `Task<T>`.
`.start()` needs an enclosing `async { }` block (`main` isn't implicitly
async), which waits for its tasks; an early exit or a `timeout` cancels them.
A task can't leave its block: don't store it in an outer variable or return
it out of the block. To get one value with a timeout, `let` it from an
`async` value, which waits for the task:

```nomen
const page = async(timeout = 500) {
	let Task.race(Coroutine(from_cache(key)).start(), Coroutine(from_db(key)).start())
} !! ""   // Task.race: the first to finish wins; Task.any: the first to succeed; Task.all(a, b) waits for both
```

`t.result()` returns `T ! Cancelled` (a fallible task's errors join
`Cancelled` in one set), so handle it like any result: `t.result() !! 0`,
`t.result()!`, or a `match`. `t.cancel()` asks a task to stop; cancellation
is cooperative, so task loops check:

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

- In task code, sleep with `Task.sleep_ms(ms)!`, not `Time.sleep_ms(ms)`:
  both return early on cancel, but only `Task.sleep_ms` says so.
- `Task.current_cancelled()` is the plain `bool` poll, for a task with
  nothing to report (or around waits that don't report, like I/O).
- The compiler warns on a `while` loop in task code that never checks —
  fix it with one of the above, don't silence it.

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
