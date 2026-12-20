# The Nomen Programming Language

Nomen is a statically-typed, memory managed language that compiles to C, AArch64 assembly (macOS only for now), and JavaScript (run with Node).

It's intended to make memory safe programming easier than it has traditionally been by making it explicit where ownership moves (and must move) and guiding you with informative error messages.

Most types of memory corruption (use before initialization, use after free, double free) are caught at compile time without garbage collection or reference counting, and there's a simple constraints system to ensure that array bounds are checked before their items are accessed.

<!-- site:hide -->

Try it in your browser at [nomenlang.dev](https://nomenlang.dev) — no install needed.
<!-- /site:hide -->

## Features

- **Typed Values** - bools, ints, strings and so forth
- **Structs** — value types with methods and auto-generated constructors
- **Traits** — interface-based polymorphism
- **Automatic Memory Management** — `#init` functions to allocate resources, `#destroy` functions to clear them at scope exit
- **Ownership** — `mv` moves an instance to a new owner, and `ref` shares it
- **Borrowed Slices** — `view` instances are zero-copy slices that can't outlive their source
- **Enums & Bitsets** — sum types with associated data, plus composable bit flag sets
- **Pattern Matching** — `match` with exhaustiveness checking, binding the data a case carries
- **Null Safety** — nullable `T?` types with compile-time null tracking, `?.` chaining, and `??` coalescing
- **Error Handling** — `error` enums, `out T ! E` result declarations, `!` propagation, `!!` coalescing, and `try … catch` at the call
- **Generics** — type-safe generic structs, enums and functions with compile-time checking
- **Constraints** — compile-time assertions on parameters, fields, and variables
- **Higher-Order Functions** — first-class functions, lambdas, and closures
- **Structured Concurrency** — nurseries, OS threads, and lightweight coroutines, with channels and cooperative cancellation
- **Operator Overloading** — custom behavior for arithmetic operators
- **Compile-Time Metaprogramming** — `#if` conditionals, `#for` reflection over structs and enums, `@attributes`, generated declarations, and type introspection
- **Compile-Time JSON** — typed serialization and deserialization from and to structs with `@rename` and `@skip` attributes
- **FFI** — body-less `foreign func` declarations call C functions directly
- **Core System Library** - small but growing, with data structures that remove the need for you to fight with the borrow checker
- **GUI System** - a top-down/bottom-up layout system and a few different native controls (WIP)
- **Editor Support** - a language server (`nomen lsp`) for any LSP editor, plus a VS Code extension with syntax highlighting for `.nm` files

## Quick Start

### Installation

Install the Nomen CLI using npm (or your preferred package manager):

```bash
npm i -g nomen-lang
```

There is also a VS Code extension that you can install by searching for `Nomen`. It requires that you have the CLI installed first. Other editors (Neovim, Helix, Zed, …) can use the CLI's built-in language server, `nomen lsp` — see [docs/EDITORS.md](docs/EDITORS.md).

### Run a Program

```bash
cd my_program
nomen run

# or
nomen run --in path/to/program.nm
```

Target a specific backend:

```bash
nomen run --arch c         # emit C
nomen run --arch aarch64   # emit AArch64 assembly (default)
nomen run --arch js        # emit a JavaScript module and run it with Node
```

### Hello, World!

```nomen
import System

pub func main = () {
    Console.write_line("Hello, World!")
}
```

## Command-Line Interface

The `nomen` CLI has several commands: `init`, `run`, `build`, `check`, `format`, `test`, `docs`, `install`, `update` and `lib-path`.

| Command       | Description                                                                                          |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| `init <name>` | creates a new project folder for a program with the supplied name                                    |
| `run`         | runs the program that is in the current folder, or the `.nm` file specified with `--in`              |
| `build`       | builds the program into an executable file                                                           |
| `check`       | parses and compiles the program and reports warnings and errors                                      |
| `format`      | formats the code (defaults to tabs, 100 chars wide, sorted imports, implicit types, trailing commas) |
| `test`        | runs any `.test.nm` files in the current folder                                                      |
| `docs`        | generates a folder of documentation from code comments                                               |
| `install`     | fetches the project's dependencies at their locked commits                                           |
| `update`      | moves dependencies to the latest commit of their branch                                              |
| `lib-path`    | prints the path to the bundled `System` library                                                      |

Options:

| Option            | Alias | Description                                                                          |
| ----------------- | ----- | ------------------------------------------------------------------------------------ |
| `--in <path>`     | `-i`  | Input `.nm` file or folder (auto-discovered if omitted).                             |
| `--out <path>`    | `-o`  | Declared but currently unused; output goes to `<root>/build/`.                       |
| `--config <path>` | `-c`  | Path to a JSON build config file.                                                    |
| `--watch`         | `-w`  | Re-run the pipeline on file changes.                                                 |
| `--arch <a>`      | `-a`  | Backend: `aarch64` (default), `c`, or `js`.                                          |
| `--platform <p>`  | `-p`  | Target: `macos`, `ios`, `linux`, `android`, `windows`, `web` (host-derived default). |
| `--lib <path>`    | `-l`  | Path to the `System` library directory.                                              |
| `--audit`         |       | Enable memory auditing of the generated program.                                     |
| `--audit-runtime` |       | Path to `audit_runtime.c` (used with `--audit`).                                     |
| `--release`       | `-r`  | Build with optimizations (also affects `test` benchmark numbers).                    |
| `--fast-math`     |       | Opt in to floating-point reassociation and FMA contraction (native backends).        |
| `--check`         |       | `format` dry-run: report changes without writing.                                    |

See [CLI.md](docs/CLI.md) for the full reference (input resolution, build output, config files, and examples).

## Language Overview

See [SPEC.md](SPEC.md) for the full language specification. The snippets in
this section build on each other — a later example may use a name declared by
an earlier one.

### Value Types

```text
bool
int     // and int8, int16, int32 and int64
uint    // and uint8, uint16, uint32 and uint64
float   // and float32 and float64
string
char
null
```

### Variables

Variables can be `const` or `var`, and variable types can be nullable:

```nomen
const name = "Alice"
var age = 30
var uint count = 10
var int? maybe = null
```

### Strings

```nomen
const greeting = "Hello, " + name
const dashes = "-" * 10
Console.write("You are \{age} years old.")

const multiline =
    "Multiline strings start
    "with a double quote
    "on each line

// slice(start, end) returns a non-mv view string over [start, end)
if greeting.length >= 5 {
    view hi = greeting.slice(0, 5)
    Console.write(hi.to_string())   // "Hello"
}
```

### Functions

Note the `out` syntax for return types, which can be omitted when using the arrow form:

```nomen
func add = (int a, int b, out int) {
    return a + b
}

pub func double = (int x) => x * 2

Console.write("\{add(1, 2)}")
```

Default parameters are supported, and arguments can be named:

```nomen
func greet = (string name = "world", string greeting = "Hello") {
    Console.write("\{greeting}, \{name}!")
}
greet()                  // "Hello, world!"
greet("Alice")           // "Hello, Alice!"
greet(greeting = "Hi")   // "Hi, world!"
```

As are variadic parameters:

```nomen
func sum = (...int numbers, out int) {
    var total = 0
    for i of 0..numbers.length {
        total += numbers.at(i)
    }
    return total
}
sum(1, 2, 3)    // 6
```

### Higher-Order Functions

Functions are values. A parameter can be a function type — spelled
`func (params)` — and a lambda is written with `=>` for an expression body or
the `func` keyword for a block body:

```nomen
func apply = (func (int, out int) mapper, int value, out int) {
    return mapper(value)
}

var func (int, out int) doubler = (x, out int) => x * 2

Console.write("\{apply(doubler, 21)}")   // 42
```

A lambda captures the locals around it. Scalars are copied at capture time;
owning values (strings, `mv` structs) move in and the donor is invalidated:

```nomen
const base = 10
var func (int, out int) add_base = (x) => x + base
Console.write("\{add_base(1)} \{add_base(2)}")   // 11 12
```

### Control Flow

`if` and `else`:

```nomen
const x = 5
if x > 0 {
    Console.write("positive")
} else {
    Console.write("zero")
}
```

There is no `else if`, use a `switch` instead:

```nomen
const x = 5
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

`while` loops run while a condition is true and can take a post-condition that is run at the end of each loop:

```nomen
var x = 0
while x < 10 {
    Console.write("\{x}")
}

var y = 0
while y < 10; y += 1 {
    Console.write("\{y}")
}
```

`for` loops run over a set of items and can also take a post-condition:

```nomen
const numbers = [1, 2, 3]

for num of numbers {
    Console.write("\{num}")
}

var i = 1
for num of numbers; i += 1 {
    Console.write("\{i}: \{num}")
}
```

Inside a loop, `break` can be used to stop the loop and `continue` can be used to move to the next loop iteration.

You can use `let` or `->` to return a value from any control flow statement (analogous to `return` or `=>`):

```nomen
const x = 12

const y = if x > 100 -> "big"
          else -> "small"

const z = switch {
    case x > 100 -> "big"
    case x > 10 -> "medium"
    case _ -> "small"
}
```

There is also a `match` statement that we'll see a bit further down.

### Structs

Structs are value types — assignment copies the fields. Construction calls a
struct's auto-generated `#init`:

```nomen
pub struct Point {
    pub var int x
    pub var int y

    pub func translate = (ref self, int dx, int dy) {
        self.x = self.x + dx
        self.y = self.y + dy
    }

    pub func distance_from_origin = (self, out int) {
        return self.x * self.x + self.y * self.y
    }
}

var p = Point(3, 4)
p.translate(1, 1)
const d = p.distance_from_origin()
```

### Owning Structs

A bare `struct` is copyable — assigning it copies the fields. `mv struct`
is the single-owner form: bindings move instead of copy, and the type owns
its heap resources until scope exit. Methods use `ref self` for mutable
access:

```nomen
mv struct Counter {
    var count = 0

    func increment = (ref self) {
        self.count = self.count + 1
    }
}

var c = Counter()
mv c2 = c
c2.increment()
```

### Traits

Traits declare method signatures that implementing structs provide. A concrete
struct assigned to a trait-typed variable is callable through the trait's interface:

```nomen
pub trait Printable {
    func to_string = (self, out string)
}

pub struct Point: Printable {
    pub var int x
    pub var int y

    pub func to_string = (self, out string) {
        return "Point(\{self.x}, \{self.y})"
    }
}

const Printable p = Point(1, 2)
const s = p.to_string()
```

### Extension Methods

Add methods to an existing struct with an `extend` block; only methods may be
added:

```nomen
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

Extended methods behave exactly like methods declared in the body — same
dispatch, visibility, and overloading. `extend` blocks may sit before or after
the type, and may target types from another module.

An `extend` may also make an existing type conform to one or more traits out
of line by listing them after `:`. The required trait methods can live in the
same extend, another extend, or the body:

```nomen
trait Describable {
    func to_string = (self, out string)
}

struct Circle {
    var int radius
}

extend struct Circle: Describable {
    func to_string = (self, out string) {
        return "Circle"
    }
}

const Describable s = Circle(5)
```

### Auto-Derived Methods

Conforming to `Stringable`, `Equatable`, or `Hashable` auto-generates the
matching method — the same way a struct gets an auto-generated `#init`. A
hand-written method always wins, and the derivation only fires when every field
is itself derivable:

```nomen
pub struct Point: Equatable, Stringable {
    pub var int x
    pub var int y
}

const a = Point(1, 2)
const b = Point(1, 2)
const same = a == b                 // true  — derived #op_eq
const diff = a != b                 // false — derived from #op_eq
const s = a.to_string()             // "Point(x=1, y=2)" — derived to_string
```

### Readonly Fields

A `readonly` field is readable wherever the struct is visible, but assignable
only from the declaring struct's own methods:

```nomen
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

A method that changes a `readonly` field declares it (`out: self.count += 1`),
so callers know from the signature which calls leave it alone. Writing a
`readonly` field from outside the struct is a compile error; a `const` field
is immutable everywhere, even inside the struct.

### Enums

Enums are sum types. Cases can carry associated data, and shorthand `.case`
syntax works where the type is known:

```nomen
pub enum Direction {
    case north
    case south
    case east
    case west
}

var Direction dir = .east

pub enum Shape {
    case circle(int radius)
    case rect(int width, int height)
}

const shape = Shape.rect(10, 20)
```

A plain `enum` is a value type — assignment copies. An `mv enum` owns its
payloads: bindings move instead of copy, and a transfer is spelled `mv` on
the value:

```nomen
mv enum Connection {
    case open(string url)
    case closed
}

var c = Connection.open("example.com")
var c2 = mv c   // c is invalid afterwards
```

### Pattern Matching

`match` compares a value against cases and can bind the data a case carries. A
match on an enum is checked for exhaustiveness — cover every case, or add an
`else`:

```nomen
const message = match shape {
    case .circle(r) -> "radius \{r}"
    case .rect(w, h) -> "\{w}x\{h}"
}
```

A guard after `&&` refines an arm — when it fails, the next arm is tried:

```nomen
const label = match shape {
    case .rect(w, h) && w == h -> "square"
    case .rect(w, h) -> "\{w}x\{h}"
    case .circle(r) -> "radius \{r}"
}
```

Alternatives separated by `,` share one arm, as long as they bind the same names
(patterns also nest — `case .full(.circle(r))`, `case [x = 0, y]` — and
`case 0..10` and `case 1..=9` match half-open and closed ranges):

```nomen
const side = match shape {
    case .circle(n), .rect(n, _) -> n
}
```

### Null Safety

Any type can be nullable with `?`, and the compiler tracks null state —
assigning `null` to a non-nullable type is rejected, and using a variable known
to be null is a compile error:

```nomen
var int? maybe = null        // any type can be nullable

var int? x = 5
const y = x + 1              // OK — the compiler knows x is not null

var int? n = null
const bad = n + 1            // Error: Variable 'n' may be null
```

`?.` chains read a member only when the target holds a value, and `??` picks a
fallback — evaluated lazily, exactly once:

```nomen
struct Profile {
    var int score
}

func find = (int id, out Profile?) {
    if id == 1 {
        return Profile(7)
    }
    return null
}

func score_or = (int id, out int) {
    var p = find(id)
    return p?.score ?? 0     // the fallback runs only when p is null
}
```

Either coalesce can exit instead of falling back — `return`, `break`,
`continue` or `panic("…")` in place of the value — so the rest of the scope
sees the value directly:

```nomen
func score_of = (int id, out int) {
    const p = find(id) ?? return -1   // non-null from here on
    return p.score
}
```

`== null` / `!= null` test the whole chain. The spellings mirror the error-side
operators below — `?.` and `??` handle absent values, `!` and `!!` handle
failures.

### Error Handling

Functions that can fail declare a result type with `!` — `out T ! E` is sugar
for `Result<T, E>`. The `E` side is an `error` enum: like a plain enum, but
always checked (discarding one is a compile error) and the only type allowed
after `!`:

```nomen
error FetchError {
    case notfound
}

func fetch = (string url, out int ! FetchError) {
    if url == "" {
        return .notfound     // lifts to Result.fail
    }
    return 7                 // lifts to Result.ok
}
```

Bare returns lift automatically — a `T` value becomes `.ok`, an error `.case`
becomes `.fail`. Handle the error side at the point of encounter with
`try expr catch`; the success value flows through as the expression's value:

```nomen
func describe = (string url, out int) {
    return try fetch(url) catch {
        case .notfound -> -1
    }
}
```

`match` inspects both sides explicitly, postfix `!` propagates a failure to the
caller, and `!!` supplies a fallback:

```nomen
var result = fetch("u")
match result {
    case .ok(value) -> Console.write("\{value}")
    case .fail(err) -> Console.write("failed")
}

const body = fetch("example.com") !! 0   // the value, or 0 on failure

func reload = (string url, out int ! FetchError) {
    return fetch(url)!                   // propagate to the caller
}
```

### Bitsets

A `bitset` defines flags meant to be combined with bitwise operators:

```nomen
pub bitset Permissions {
    case read
    case write
    case execute
}

var flags = Permissions.read | Permissions.write
const can_write = flags & Permissions.write == Permissions.write
flags = flags ^ Permissions.execute
```

Bitwise operators bind tighter than comparisons, so
`flags & Permissions.write == Permissions.write` reads as
`(flags & Permissions.write) == Permissions.write` — no parentheses needed.

### Operator Overloading

Structs define custom operator behavior with `#`-prefixed function names:

```nomen
struct Vec2 {
    var int x
    var int y

    func #op_add = (self, Vec2 other, out Vec2) {
        return Vec2(self.x + other.x, self.y + other.y)
    }
}

const sum = Vec2(1, 2) + Vec2(3, 4)
```

`#op_cmp` returns a negative, zero or positive `int` and gives a struct all four
ordering operators (`<`, `<=`, `>`, `>=`):

```nomen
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

const newer = Version(1, 10) > Version(1, 2)   // true
```

### Generics

Structs, enums, and free functions can declare type parameters. Instantiate
a generic by passing concrete type arguments in angle brackets:

```nomen
struct Slot<T> {
    var T value
}

const b = Slot<int>(42)
Console.write("\{b.value}")
```

Type parameters may carry trait bounds (`<T: Named>`, multiple with `+`);
each concrete type argument must conform to its bound:

```nomen
trait Named {
    func id = (self, out int)
}

struct Holder<T: Named> {
    var T item
}
```

Generic free functions infer their type arguments from the call site, so `T`
is never written explicitly:

```nomen
func unwrap<T> = (Slot<T> slot, out T) {
    return slot.value
}

const b = Slot<int>(42)
const v = unwrap(b)   // T inferred as int
```

Methods can declare their own type parameters too — the call binds them,
here from the lambda's return type:

```nomen
mv struct Pair<T> {
    var T first
    var T second

    pub func map<U> = (self, func (T, out U) f, out Pair<U>) {
        return Pair<U>(f(self.first), f(self.second))
    }
}

const sizes = Pair<int>(3, 4).map((int n, out int) => n * 10)
```

Each concrete instantiation is monomorphized — the compiler emits one
specialized copy (`Slot<int>` → `Slot_int`) — and every value occupies a
uniform 8-byte slot on aarch64, so `T` exists only for compile-time checking.
See [GENERICS.md](docs/GENERICS.md) for the full design.

A free function can also take a type itself as a parameter — spelled `type T`.
The argument is the bare type name, the parameter has no runtime slot, and the
whole reflection surface (`META.info(T)`, `#for`) composes with it:

```nomen
struct Point {
    var x = 0
    var y = 0
}

func field_names = (type T, out string) {
    var s = META.info(T).name + ": "
    #for field of META.info(T).fields {
        s = s + field.name + " "
    }
    return s
}

Console.write_line(field_names(Point))   // "Point: x y "
```

See [COMPTIME.md](docs/COMPTIME.md) for the full compile-time surface
(`#if`, `#for`, `#error`, attributes, generated declarations) and
[COMPTIME_COMPARISON.md](docs/COMPTIME_COMPARISON.md) for how it compares
to other languages' compile-time facilities.

### Box

`Box<T>` is a single-owner pointer to a heap value — the shape for graphs,
trees, and anything that needs a stable address or breaks an inline cycle.
Boxing moves the value in, and field access through the box is transparent:

```nomen
mv struct Node {
    var int value
    mv Box<Node>? next   // a nullable Box is the sanctioned cycle-breaker
}

var n = Node(1, null)
var b = Box<Node>(mv n)   // boxing moves: n is invalid after
Console.write_line("\{b.value}")          // 1 — access through the box
Console.write_line("\{b.next == null}")   // true (the pointee's next slot)
```

### Compile-Time Metaprogramming

Code can run at compile time. `#if` selects code per compile target before
any checking happens (`META.arch` is `"c"`, `"aarch64"` or `"js"`):

```nomen
#if META.arch == "c" {
    Console.write_line("portable path")
} else {
    Console.write_line("not c")
}
```

Attributes attach compile-time metadata to structs and fields, and `#for`
unrolls code over them — the basis for derive-style and serialization code:

```nomen
@sql_table("users")
pub mv struct User {
    @rename("user_name")
    mv string name
    var int age
}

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

Console.write_line(keys(User("jane", 31)))   // "users: user_name,age,"
```

### Compile-Time JSON

Typed structs serialize to and from JSON directly — no DOM, no runtime
key→field map. Field keys default to the field name; `@rename` maps a
different JSON key and `@skip` omits a field in both directions:

```nomen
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

### Constraints

Constraints are compile-time assertions on parameters, fields, and variables.
A compile-time constant is checked against the constraint at compile time; a
runtime value must be provable — the compiler reports `Parameter constraint
cannot be verified` unless a guard or initializer proves it:

```nomen
func restricted = (int x: x > 5) {
    Console.write("\{x}")
}

restricted(10)   // OK
restricted(2)    // Error: Parameter constraint not satisfied
```

Indexes within a range are considered safe. A bounds read that can't be
proven is an error, so split the unproven read out on purpose:

```nomen
func sum = (...int nums, out int) {
    // ok, because we make sure we are in bounds:
    const second = if nums.length > 2 -> nums.at(1)
                   else -> -1

    // ok, because we know we are in bounds in each iteration:
    var result = 0
    for i of 0..nums.length {
        result += nums.at(i)
    }
    return result
}
```

```nomen
func first = (...int nums, out int) {
    // not ok, because we don't know how many items are in nums:
    return nums.at(0)
    // Error: Parameter constraint cannot be verified
}
```

A guard's facts hold in both arms — the `else` sees the condition false,
each `||` disjunct negated — and after an arm that always exits
(`if a == null || n <= 0 { return }` leaves `a` non-null and `n > 0`).

Indices no guard proves have runtime-checked forms — `nums.at_or(0, -1)`
(the fallback), `nums.at_or_null(0)` (a nullable `T?`), and
`nums.at_or_panic(0)` (trap). See the
[spec](SPEC.md#how-constraints-are-evaluated) for the full provable fact
set.

### Arrays

```nomen
var numbers = [1, 2, 3, 4, 5]
const first = numbers.at(0)
numbers.set(1, 99)

const combined = [1, 2] + [3, 4]
const repeated = [1, 2] * 3
```

### Tuples

Tuples are anonymous structs with positional fields `_0`, `_1`, etc and that support
destructuring:

```nomen
const things = [1, "first"]
Console.write("\{things._0} \{things._1}")

func get_person = (int id, out [string, int]) {
    return ["Andrew", id + 100]
}

var [name2, age2] = get_person(12)
```

### Anonymous Structs

An inline `[ field = value, ... ]` literal is an anonymous struct — a temporary collection of named values. Used as a value it is inferred as a struct, so its fields can be read and destructured:

```nomen
const p = [ name = "C", x = 25, y = 70 ]
Console.write("\{p.name} \{p.x} \{p.y}")
var [x, y] = p   // destructures by field name
```

To build a _named_ struct, call its constructor. Seed a literal from it with `..` to override fields that have declared defaults, applied after construction:

```nomen
mv struct Circle {
    mv string name
    var int center_x
    var int center_y
    var int radius
}

func print_circle = (Circle c) {
    Console.write("\{c.center_x},\{c.center_y},\{c.radius}")
}

print_circle(Circle("C", 25, 70, 15))

struct Layout {
    var grow = 0
    var shrink = 0
}

const Layout big = [ .. Layout(), grow = 2, shrink = 3 ]
```

The anonymous-struct type is inferred and has no source-level name, so it can only be used where its type can be inferred. Overrides may only target fields with a declared default; required fields are set positionally by the constructor call.

### Destructuring

The `var [ ... ] = expr` form binds names by pulling values out of the
right-hand side. Tuples, arrays, and structs are all supported — the
kind of value determines how the brackets are read:

```nomen
// Tuples — bind positionally
func get_person = (int id, out [string, int]) {
    return ["Andrew", id + 100]
}
var [pname, page] = get_person(12)
var [a, b] = [11, "hello"]

// Arrays — bind positionally by index
const nums = [1, 2, 3]
var [first, second, third] = nums

// Structs — bind by field name (bare name or `field = name`)
struct Point {
    var int x
    var int y
}
const p = Point(3, 4)
var [x, y] = p
var [x = px, y = py] = p
```

### Imports and Visibility

`import` pulls in a namespace — a directory of the library. A path names
namespaces, never module files (`import System::Controls::Geometry` is a
compile error):

```nomen
import System
import System::Controls

const size = Controls::Size()
```

A declaration is `pub` (usable wherever its namespace is reachable),
`internal` (the same, but only from inside its own package), or unmarked
(only within its own namespace and its descendants). Child namespaces use
their parents' names without an import. `import System` grants `System`'s
own names only — reaching `Controls` names requires `import System::Controls`.
Struct members default to `pub`; see the [spec](SPEC.md#visibility-modifiers)
for the full rules.

### Dependencies

A project can use Nomen packages from git repositories. Declare them in `package.jsonc` — the key is the name you import:

```jsonc
{
	"name": "App",
	"entry": "src/main.nm",
	"dependencies": {
		"Allmark": { "url": "https://github.com/andrewjk/allmark", "folder": "nomen" },
	},
}
```

Then `import Allmark` in your code. `folder` (for monorepos) is optional, as is `branch` (default `main`, falling back to `master`); `tag` or `commit` pin a version. `nomen run`/`build`/`check`/`test` fetch missing dependencies into `.nomen/packages/` and record their commits in `package.lock.jsonc`; `nomen update` moves them forward. See [CLI.md](docs/CLI.md#dependencies) for details.

### FFI

Body-less `foreign func` declarations map a Nomen function onto a C library
symbol. Parameters and returns are scalars or `string`; a plain `out string`
result is copied, `mv out string` takes over a heap string the C function
allocated:

```nomen
import System

foreign func getenv = (string name, out string)

pub func main = () {
    Console.write_line(getenv("HOME"))
}
```

## Standard Library

The standard `System` library is imported with `import System`.

### Console

```nomen
Console.write("no newline")
Console.write_line("with newline")

const line = Console.read_line()
const c = Console.read_char()
const p = Console.platform()
```

### Processes

```nomen
match Process.run("git", ["status", "--short"]) {
    case .ok(res) -> Console.write(res.stdout)
    case .fail(e) -> Console.write_line("could not start git")
}

var p = Process("make", ["test"])
p.cwd = "build"
p.set_env("CI", "1")
const code = p.status() !! -1
```

Arguments go to the program as a list, never through a shell, so there is
nothing to quote and nothing to inject. `spawn()` returns a `ChildProcess`
with pipes you can write to, read from, wait on and kill; `spawn_pty(cols,
rows)` starts it on a pseudo-terminal instead, for shells and editors —
`System::Term` makes sense of what it writes and the `TerminalView` control
shows it. See [SPEC.md](SPEC.md#process).

## Concurrency

Nomen uses **structured concurrency via nurseries**: every concurrent split
rejoins before its lexical scope exits. Functions are uncolored — you choose to
run a call concurrently at the call site, so there is no `async`/`await` on
function signatures.

```nomen
func fetch = (uint64 id) {
    Console.write_line("fetching \{id}")
}

pub func main = () {
    async {
        Coroutine(fetch(1)).start()
        Coroutine(fetch(2)).start()
        Coroutine(fetch(3)).start()
        // block does not exit until all three fetches finish
    }
}
```

`Coroutine(...)` runs a call on a lightweight coroutine — the right choice for
work that waits on I/O, channels or other tasks. A coroutine **parks** while it
waits instead of blocking its worker, so thousands of waiting tasks cost stacks,
not threads. `.start()` returns a `Task<T>` handle for waiting on, reading, or
cancelling the call:

```nomen
func compute = (uint64 n, out uint64) {
    return n + 1
}

pub func main = () {
    async {
        var f = Coroutine(compute(41)).start()
        const r = f.result() !! 0          // parks, not blocks
        Console.write("\{r}")
    }
}
```

For long CPU-bound work, or a call that blocks without parking (a foreign
function, a blocking system call), use `Thread(...)`: the same call shape and
`Task<T>` handle, on its own OS thread, so it never holds up the coroutines:

```nomen
func compute = (uint64 n) => n + 1

pub func main = () {
    async {
        var t = Thread(compute(41)).start()
        t.wait()
        const r = t.result() !! 0
        Console.write("\{r}")
    }
}
```

Nurseries can take a `timeout` (milliseconds). Used as a value, `async` yields
with `let`: `const page = async(timeout = 500) { let Task.race(a.start(), b.start()) } !! ""`
waits for the first of two tasks, or gives up after 500ms. Tasks communicate by moving `Sendable`
values, directly or through a typed `Channel<T>`, and respond to cancellation with
`Task.check_cancelled()!` at their checkpoints:

```
func produce = (Channel<string> ch) {
    ch.send("ping")
}

pub func main = () {
    var ch = Channel<string>()
    async {
        Coroutine(produce(ch)).start()
    }
    Console.write_line(ch.receive() !! "")   // "ping"
}
```

See [ASYNC.md](docs/ASYNC.md) for the full design.

## Memory Management

Nomen cleans up automatically at scope exit — no garbage collector, no reference
counting. The compiler inserts the frees for you. Two hooks let types
participate:

```nomen
mv struct Transaction {
    var int handle

    func #init = (ref self, int handle) {
        self.handle = handle
    }

    func #destroy = (self) {
        // runs automatically when the owned Transaction goes out of scope
    }
}
```

- `#init` customizes construction (an auto-generated one exists otherwise)
- `#destroy` runs at scope exit for values that own resources — a destructor
  requires `mv struct` (single-owner): copies are move errors and it runs
  exactly once
- Heap strings and owned values are freed automatically

See [MEMORY.md](docs/MEMORY.md) for the full model.

## Ownership & Borrows

As shown above, a `mv struct` is the single-owner form and a bare `struct` is
copyable. `string` is mv too: copying one binding to another requires `mv`
(transfer) or `.copy()` (deep copy), and `.copy()` on a struct field or
`return self.name` is the spelled deep copy. `view string` remains the cheap
non-mv borrow.

```nomen
mv struct Crate {
    var int value
}

// a mv field — owning slots spell `mv`: stores transfer
mv struct Holder {
    mv Crate content
}

// a mv parameter — the caller gives up access with `mv`
func take = (mv Crate c) {
    Console.write("\{c.value}")
}

const h = Holder(mv Crate(7))
var c = Crate(42)
take(mv c)   // c is invalid after this
```

- `mv` transfers ownership — the source is invalid afterwards.
- `ref` passes a value by reference so the callee can mutate it; the caller must
  write `ref` at the call site, and a `const` value can't be borrowed mutably.
- Plain parameters are read-only — take them by value and make a local `var`
  copy if you need a mutable scratch value the caller never sees.
- `swap` atomically moves a value out and replaces it with a fresh one

The same borrow machinery backs **non-mv slices**. `string.slice(start, end)`
returns a `view string` — an O(1) `(ptr, len)` borrow of the source's buffer.
The checker guarantees a view can't outlive its source and is invalidated once
the source is reassigned (which frees the buffer it points into):

```nomen
var s = "hello world"
view v = s.slice(0, 5)               // borrows from s
Console.write(v.to_string())         // "hello" — materializes an owned copy
s = "changed"                        // frees s's old buffer → v dangles
Console.write("\{v.length}")         // Error: borrow invalidated
```

See [BORROW.md](docs/BORROW.md) for the rules and the borrow-invalidation checks.

## GUI

Nomen ships a native UI layer in `System::Controls`: windows, text,
buttons, checkboxes, and a layout engine + compositor. The example app in
`app/` is a small todo-list GUI built with it.

```nomen
import System
import System::Controls

pub func main = () {
    const win = Window("Nomen", 400, 300)
    const title = Text(win)
    title.set_text("Hello")
    win.show()
}
```

The layout engine is constraints-down, sizes-up (like Flutter/SwiftUI): parents
hand each child a size range, children report their intrinsic size, and the
engine resolves it into pixel frames. See [GUI.md](docs/GUI.md) for the full
layout and compositor design.

## Website and REPL

The website lives in [`site/`](./site). It is a [Torpor](https://torpor.dev)
app deployed to Cloudflare Workers: the REPL compiles Nomen in the Worker with
this repository's compiler (the JavaScript backend, with the System library
embedded at build time) and runs the emitted program in the browser. Start it
with:

```bash
pnpm install
cd site
pnpm dev     # workerd (Cloudflare's local runtime)
pnpm deploy  # build + wrangler deploy
```

## Questions

**Why create a new language?** I'm hoping to find the sweet spot between the ease of use of garbage collected languages and the power of manual memory allocated languages, which I don't think anyone has found yet.

**Was AI used in the development of this programming language?** Yes, at the start of 2026 this was a much smaller hand-developed language with a half implemented C backend. Since then it has gained a fully implemented C backend, fully implemented AArch64 backend, and many features, all produced by AI under human guidance.

## Benchmarks

Adapted from [Programming Language Benchmarks](https://github.com/hanabi1224/Programming-Language-Benchmarks), plus fibonacci, loops and levenshtein from [bddicken/languages](https://github.com/bddicken/languages). Run with `bench/benchmark.sh` (mean of 10 runs) on my laptop. Any errors in adaptation are my fault.

Compare is the slower of Nomen's two backends divided by each other language, slowest language first: above 1.0 Nomen is behind it, below 1.0 ahead of it.

### Run times

| Benchmark         | Nomen/A | Nomen/C |     Go |    Zig |   Rust |     Compare |
| ----------------- | ------: | ------: | -----: | -----: | -----: | ----------: |
| pidigits          |    88ms |    98ms |  176ms |  559ms |  311ms | 0.2 0.3 0.6 |
| helloworld        |     1ms |     1ms |    2ms |    2ms |    2ms | 0.7 0.8 0.9 |
| fannkuch-redux    |  1275ms |  1229ms | 1268ms | 1305ms | 1296ms | 1.0 1.0 1.0 |
| binarytrees       |  1354ms |  1312ms | 1780ms | 1338ms | 1329ms | 0.8 1.0 1.0 |
| merkletrees       |   652ms |   646ms | 1350ms |  653ms |  633ms | 0.5 1.0 1.0 |
| nsieve            |   294ms |   285ms |  282ms |  280ms |  286ms | 1.0 1.0 1.1 |
| lru               |  1220ms |   900ms | 1771ms |  837ms | 1074ms | 0.7 1.1 1.5 |
| knucleotide       |     6ms |     6ms |   12ms |    6ms |    6ms | 0.6 1.0 1.2 |
| json-serde        |    87ms |    71ms |  298ms |  124ms |   71ms | 0.3 0.7 1.2 |
| json-serde-typed  |    57ms |    46ms |  240ms |   78ms |   47ms | 0.2 0.7 1.2 |
| regex-redux       |     2ms |     2ms |   14ms |   17ms |    3ms | 0.1 0.2 0.8 |
| nbody             |   145ms |   128ms |  327ms |  178ms |  124ms | 0.4 0.8 1.2 |
| spectral-norm     |    43ms |    34ms |   81ms |   81ms |   59ms | 0.5 0.5 0.7 |
| mandelbrot        |    55ms |    46ms |  370ms |   46ms |   45ms | 0.1 1.2 1.2 |
| edigits           |    11ms |    10ms |    9ms |   85ms |   11ms | 0.1 1.0 1.1 |
| components        |   283ms |   180ms |  217ms |  137ms |  162ms | 1.3 1.7 2.1 |
| particles         |   423ms |   150ms |  373ms |  620ms |  207ms | 0.7 1.1 2.0 |
| fibonacci         |   448ms |   446ms |  684ms |  463ms |  448ms | 0.7 1.0 1.0 |
| loops             |   603ms |   584ms | 1930ms |  599ms |  586ms | 0.3 1.0 1.0 |
| levenshtein       |   447ms |   394ms | 1084ms |  508ms |  516ms | 0.4 0.9 0.9 |
| fannkuch-redux-mt |   213ms |   211ms |  222ms |  214ms |  217ms | 1.0 1.0 1.0 |
| binarytrees-mt    |   909ms |   849ms |  886ms |  707ms |  909ms | 1.0 1.0 1.3 |
| mandelbrot-mt     |   615ms |   567ms | 3853ms |  542ms |  601ms | 0.2 1.0 1.1 |
| spectral-norm-mt  |   267ms |   197ms |  412ms |  400ms |  327ms | 0.6 0.7 0.8 |

### Peak memory (MB)

| Benchmark         | Nomen/A | Nomen/C |   Go |  Zig | Rust |     Compare |
| ----------------- | ------: | ------: | ---: | ---: | ---: | ----------: |
| pidigits          |     2.3 |     2.3 | 10.9 |  4.2 |  5.9 | 0.2 0.4 0.6 |
| helloworld        |     1.6 |     1.6 |  3.8 |  1.7 |  1.7 | 0.4 1.0 1.0 |
| fannkuch-redux    |     1.6 |     1.6 |  3.8 |  1.7 |  1.7 | 0.4 0.9 1.0 |
| binarytrees       |    33.8 |    33.8 | 60.0 | 33.8 | 17.8 | 0.6 1.0 1.9 |
| merkletrees       |    25.8 |    25.8 | 43.5 | 33.9 | 25.9 | 0.6 0.8 1.0 |
| nsieve            |    50.5 |    50.5 | 72.7 | 70.1 | 70.1 | 0.7 0.7 0.7 |
| lru               |     1.8 |     1.8 |  3.9 |  2.2 |  1.9 | 0.5 0.8 0.9 |
| knucleotide       |     4.3 |     4.3 |  5.4 |  2.5 |  2.1 | 0.8 1.7 2.1 |
| json-serde        |     1.8 |     1.8 |  9.4 |  2.0 |  1.9 | 0.2 0.9 0.9 |
| json-serde-typed  |     2.0 |     2.1 |  9.4 |  2.0 |  2.0 | 0.2 1.0 1.1 |
| regex-redux       |     2.1 |     2.1 |  4.9 |  2.2 |  3.9 | 0.4 0.5 0.9 |
| nbody             |     1.6 |     1.6 |  3.8 |  1.7 |  1.7 | 0.4 0.9 1.0 |
| spectral-norm     |     1.6 |     1.6 |  4.1 |  1.8 |  1.7 | 0.4 0.9 1.0 |
| mandelbrot        |     2.1 |     2.1 |  4.4 |  2.2 |  2.2 | 0.5 1.0 1.0 |
| edigits           |     3.5 |     3.2 |  8.2 |  2.8 |  3.0 | 0.4 1.2 1.2 |
| components        |    37.8 |    37.9 | 71.3 | 31.2 | 29.8 | 0.5 1.2 1.3 |
| particles         |     7.3 |     7.3 | 11.8 |  6.6 |  6.7 | 0.6 1.1 1.1 |
| fibonacci         |     1.6 |     1.6 |  3.7 |  1.7 |  1.7 | 0.4 0.9 1.0 |
| loops             |     1.6 |     1.6 |  3.8 |  1.7 |  1.7 | 0.4 0.9 1.0 |
| levenshtein       |     2.2 |     2.7 |  8.7 |  1.9 |  2.3 | 0.3 1.2 1.4 |
| fannkuch-redux-mt |     2.3 |     2.3 |  4.8 |  1.9 |  2.1 | 0.5 1.1 1.2 |
| binarytrees-mt    |    66.2 |    66.2 | 86.4 | 66.2 | 34.2 | 0.8 1.0 1.9 |
| mandelbrot-mt     |    10.8 |    10.6 | 36.0 | 32.5 | 32.8 | 0.3 0.3 0.3 |
| spectral-norm-mt  |     2.4 |     2.4 |  7.3 |  2.1 |  2.3 | 0.3 1.0 1.1 |

### Compile times

| Benchmark         | Nomen/A | Nomen/C |    Go |    Zig |   Rust |      Compare |
| ----------------- | ------: | ------: | ----: | -----: | -----: | -----------: |
| pidigits          |  1995ms |   984ms | 124ms | 5263ms | 2389ms | 0.4 0.8 16.1 |
| helloworld        |   551ms |   473ms | 111ms | 4602ms | 1903ms |  0.1 0.3 5.0 |
| fannkuch-redux    |   709ms |   641ms | 129ms | 5036ms | 1947ms |  0.1 0.4 5.5 |
| binarytrees       |   687ms |   543ms | 114ms | 4780ms | 1920ms |  0.1 0.4 6.1 |
| merkletrees       |   681ms |   622ms | 160ms | 5782ms | 2259ms |  0.1 0.3 4.3 |
| nsieve            |   819ms |   487ms | 114ms | 4725ms | 1955ms |  0.2 0.4 7.2 |
| lru               |  1105ms |   725ms | 116ms | 4959ms | 2089ms |  0.2 0.5 9.5 |
| knucleotide       |  1325ms |   907ms | 131ms | 5357ms | 2424ms | 0.2 0.5 10.1 |
| json-serde        |  2323ms |  1159ms | 283ms | 5742ms | 2563ms |  0.4 0.9 8.2 |
| json-serde-typed  |  2960ms |  1756ms | 398ms | 5823ms | 3318ms |  0.5 0.9 7.4 |
| regex-redux       |  3205ms |  1679ms | 384ms | 5449ms | 7162ms |  0.4 0.6 8.3 |
| nbody             |   952ms |   571ms | 367ms | 4812ms | 2194ms |  0.2 0.4 2.6 |
| spectral-norm     |   718ms |   535ms | 118ms | 4786ms | 2255ms |  0.1 0.3 6.1 |
| mandelbrot        |   828ms |   561ms | 148ms | 4730ms | 2066ms |  0.2 0.4 5.6 |
| edigits           |  2183ms |  1116ms | 260ms | 5138ms | 2447ms |  0.4 0.9 8.4 |
| components        |   787ms |   550ms | 116ms | 4691ms | 1964ms |  0.2 0.4 6.8 |
| particles         |   810ms |   577ms | 114ms | 4668ms | 1943ms |  0.2 0.4 7.1 |
| fibonacci         |   595ms |   476ms |  92ms | 4654ms | 2022ms |  0.1 0.3 6.5 |
| loops             |   807ms |   574ms | 217ms | 4874ms | 2342ms |  0.2 0.3 3.7 |
| levenshtein       |  1160ms |   764ms |  94ms | 4739ms | 2036ms | 0.2 0.6 12.4 |
| fannkuch-redux-mt |  1138ms |   808ms | 128ms | 4681ms | 3376ms |  0.2 0.3 8.9 |
| binarytrees-mt    |  1263ms |   825ms | 225ms | 4761ms | 2452ms |  0.3 0.5 5.6 |
| mandelbrot-mt     |  1210ms |   816ms | 147ms | 4952ms | 2481ms |  0.2 0.5 8.2 |
| spectral-norm-mt  |  1417ms |   830ms | 132ms | 4830ms | 2691ms | 0.3 0.5 10.7 |
