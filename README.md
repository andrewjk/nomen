# The Nomen Programming Language

Nomen is a statically typed, memory-managed language that compiles to C, AArch64 assembly (macOS, with experimental Linux support), and JavaScript (run with Node).

The goal is to make memory-safe programming easier. Ownership moves only where you can see it, and the compiler's error messages tell you what to do when it has to.

Use before initialization, use after free, double free and most other memory corruption are caught at compile time, with no garbage collector and no reference counting. A small constraint system makes sure array bounds are checked before items are read.

<!-- site:hide -->

Try it in your browser at [nomenlang.dev](https://nomenlang.dev) — no install needed.
<!-- /site:hide -->

## Features

- **Typed values**: booleans, integers, floats, strings and characters
- **Structs**: value types with methods and generated constructors
- **Traits**: interface-based polymorphism
- **Automatic memory management**: `#init` acquires resources and `#destroy` releases them at scope exit
- **Ownership**: `mv` hands a value to a new owner, and `ref` lends it out
- **Borrowed slices**: a `view` is a zero-copy slice that can't outlive its source
- **Enums and bitsets**: sum types that carry data, and combinable flag sets
- **Pattern matching**: an exhaustive `match` that binds the data a case carries
- **Null safety**: nullable `T?` types tracked at compile time, with `?.` and `??`
- **Error handling**: `error` enums, `out T ! E` results, `!` to propagate, `!!` to fall back and `try … catch` to handle
- **Generics**: type-checked generic structs, enums and functions
- **Constraints**: compile-time assertions on parameters, fields and variables
- **Higher-order functions**: first-class functions, lambdas and closures
- **Structured concurrency**: nurseries, OS threads and coroutines, with channels and cooperative cancellation
- **Operator overloading**: your own behavior for arithmetic and comparison operators
- **Compile-time metaprogramming**: `#if`, `#for` reflection over structs and enums, attributes, generated declarations and type introspection
- **Compile-time JSON**: typed encoding and decoding of structs, controlled with `@rename` and `@skip`
- **FFI**: call C functions directly with `foreign func`
- **Standard library**: small but growing, with data structures that save you from fighting the borrow checker
- **GUI**: a constraint-based layout system and a handful of native controls (work in progress)
- **Editor support**: a language server (`nomen lsp`) for any LSP editor, and a VS Code extension

## Quick Start

### Installation

Install the Nomen CLI with npm or your preferred package manager:

```bash
npm i -g nomen-lang
```

For VS Code, also install the `Nomen` extension, which uses the CLI you just installed. Neovim, Helix, Zed and other editors can use the CLI's language server, `nomen lsp`; see [docs/EDITORS.md](docs/EDITORS.md).

### Run a Program

```bash
cd my_program
nomen run

# or
nomen run --in path/to/program.nm
```

Pick a backend with `--arch`:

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

The `nomen` CLI creates, runs, checks, formats, tests and documents projects.

| Command       | Description                                                                                          |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| `init <name>` | creates a new project folder for a program with the supplied name                                    |
| `run`         | runs the program that is in the current folder, or the `.nm` file specified with `--in`              |
| `build`       | builds the program into an executable file                                                           |
| `check`       | parses and compiles the program and reports warnings and errors                                      |
| `debug`       | builds the program with debug info and launches `lldb` on it (see [DEBUGGING.md](docs/DEBUGGING.md)) |
| `format`      | formats the code (defaults to tabs, 100 chars wide, sorted imports, implicit types, trailing commas) |
| `test`        | runs any `.test.nm` files in the current folder                                                      |
| `docs`        | generates a folder of documentation from code comments                                               |
| `install`     | fetches the project's dependencies at their locked commits                                           |
| `update`      | moves dependencies to the latest commit of their branch                                              |
| `lib-path`    | prints the path to the bundled `System` library                                                      |

Options:

| Option               | Alias | Description                                                                          |
| -------------------- | ----- | ------------------------------------------------------------------------------------ |
| `--in <path>`        | `-i`  | Input `.nm` file or folder (auto-discovered if omitted).                             |
| `--out <path>`       | `-o`  | Where to write the executable (default: `<root>/build/`).                            |
| `--config <path>`    | `-c`  | Path to a JSON build config file.                                                    |
| `--watch`            | `-w`  | Re-run the pipeline on file changes.                                                 |
| `--arch <a>`         | `-a`  | Backend: `aarch64` (default), `c`, or `js`.                                          |
| `--platform <p>`     | `-p`  | Target: `macos`, `ios`, `linux`, `android`, `windows`, `web` (host-derived default). |
| `--lib <path>`       | `-l`  | Path to the `System` library directory.                                              |
| `--audit`            |       | Enable memory auditing of the generated program.                                     |
| `--audit-runtime`    |       | Path to `audit_runtime.c` (used with `--audit`).                                     |
| `--trace[=<report>]` |       | Time each function and count its allocations (see `docs/CLI.md`).                    |
| `--release`          | `-r`  | Build with optimizations (also affects `test` benchmark numbers).                    |
| `--debug`            | `-g`  | Emit source-level debug info (on unless `--release`; `--no-debug` turns it off).     |
| `--fast-math`        |       | Opt in to floating-point reassociation and FMA contraction (native backends).        |
| `--check`            |       | `format` dry-run: report changes without writing.                                    |
| `--filter <re>`      | `-f`  | `test`: only run files whose path matches.                                           |
| `--jobs <n>`         | `-j`  | `test`: how many files to run at once.                                               |

See [CLI.md](docs/CLI.md) for the full reference (input resolution, build output, config files, and examples).

## Language Overview

This is a tour of the language. [SPEC.md](SPEC.md) is the full specification.
The snippets build on each other, so a later one may use a name declared
earlier.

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

Declare variables with `const` or `var`. Add `?` to a type to make it nullable:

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

`out` declares the return type. The arrow form can leave it out:

```nomen
func add = (int a, int b, out int) {
    return a + b
}

pub func double = (int x) => x * 2

Console.write("\{add(1, 2)}")
```

Parameters can have defaults, and arguments can be passed by name:

```nomen
func greet = (string name = "world", string greeting = "Hello") {
    Console.write("\{greeting}, \{name}!")
}
greet()                  // "Hello, world!"
greet("Alice")           // "Hello, Alice!"
greet(greeting = "Hi")   // "Hi, world!"
```

A `...` parameter takes any number of arguments:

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

Functions are values. A function type is written `func (params)`. A lambda uses
`=>` for an expression body, or the `func` keyword for a block body:

```nomen
func apply = (func (int, out int) mapper, int value, out int) {
    return mapper(value)
}

var func (int, out int) doubler = (x, out int) => x * 2

Console.write("\{apply(doubler, 21)}")   // 42
```

Lambdas capture the locals around them. Scalars are copied when the lambda is
created. Owned values (strings, `mv` structs) move into it, and the original
can no longer be used:

```nomen
const base = 10
var func (int, out int) add_base = (x) => x + base
Console.write("\{add_base(1)} \{add_base(2)}")   // 11 12
```

### Control Flow

`if` and `else` work as you'd expect:

```nomen
const x = 5
if x > 0 {
    Console.write("positive")
} else {
    Console.write("zero")
}
```

There is no `else if`. Use a `switch`:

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

A `while` loop runs while its condition holds. It can take a step statement that runs at the end of each iteration:

```nomen
var x = 0
while x < 10 {
    Console.write("\{x}")
    x += 1
}

var y = 0
while y < 10; y += 1 {
    Console.write("\{y}")
}
```

A `for` loop visits each item in turn, and takes the same optional step statement:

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

`break` leaves a loop and `continue` skips to the next iteration.

Control flow statements can produce values. Use `->`, or `let` inside a block (the counterparts of `=>` and `return`):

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

There is also `match`, covered below.

### Structs

Structs are value types, so assignment copies the fields. You construct one by
calling it by name, which runs its generated `#init`:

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

A plain `struct` is copyable. An `mv struct` has a single owner: assigning it
moves it, and it releases its resources when its owner goes out of scope.
Methods that change it take `ref self`:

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

A trait lists method signatures that implementing structs must provide. A
struct stored in a trait-typed variable is used through the trait:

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

An `extend` block adds methods to an existing struct. It can't add anything
else:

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

These behave like methods declared in the struct body, with the same dispatch,
visibility and overloading. An `extend` block can come before or after the
type, and can extend a type from another module.

List traits after `:` to make an existing type conform to them. The required
methods can be in that block, another `extend`, or the body:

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

Declare `Stringable`, `Equatable` or `Hashable` and the matching method is
generated for you, as long as every field supports it. A method you write
yourself always takes precedence:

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

A `readonly` field can be read wherever the struct is visible, but only the
struct's own methods can assign it:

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

A method that changes a `readonly` field says so in its signature
(`out: self.count += 1`), so callers can tell which calls leave the field
alone. A `const` field, by contrast, can't be changed by anyone.

### Enums

Enums are sum types: each case can carry data. Where the type is already known,
you can write just `.case`:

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

A plain `enum` is copied on assignment. An `mv enum` owns its payloads, so it
moves, and you write `mv` on the value you're giving up:

```nomen
mv enum Connection {
    case open(string url)
    case closed
}

var c = Connection.open("example.com")
var c2 = mv c   // c is invalid afterwards
```

### Pattern Matching

`match` tests a value against cases and binds the data they carry. Matching an
enum must be exhaustive: cover every case or add an `else`.

```nomen
const message = match shape {
    case .circle(r) -> "radius \{r}"
    case .rect(w, h) -> "\{w}x\{h}"
}
```

A guard after `&&` narrows an arm. If it fails, the next arm is tried:

```nomen
const label = match shape {
    case .rect(w, h) && w == h -> "square"
    case .rect(w, h) -> "\{w}x\{h}"
    case .circle(r) -> "radius \{r}"
}
```

Separate alternatives with `,` to share an arm; they must bind the same names.
Patterns nest (`case .full(.circle(r))`, `case [x = 0, y]`), and ranges work
too: `case 0..10` excludes 10, `case 1..=9` includes 9.

```nomen
const side = match shape {
    case .circle(n), .rect(n, _) -> n
}
```

### Null Safety

Add `?` to make any type nullable. The compiler tracks which values might be
`null`: you can't assign `null` to a non-nullable type, or use a value that
could be `null`:

```nomen
var int? maybe = null        // any type can be nullable

var int? x = 5
const y = x + 1              // OK — the compiler knows x is not null

var int? n = null
const bad = n + 1            // Error: Variable 'n' may be null
```

`?.` reads a member only if there is a value, and `??` supplies a fallback,
which is evaluated only when needed:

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

Instead of a fallback value, `??` can leave the scope with `return`, `break`,
`continue` or `panic("…")`. Afterwards the value is known to be there:

```nomen
func score_of = (int id, out int) {
    const p = find(id) ?? return -1   // non-null from here on
    return p.score
}
```

`== null` and `!= null` test a whole `?.` chain. These operators mirror the
ones for errors: `?.` and `??` deal with missing values, `!` and `!!` with
failures.

### Error Handling

A function that can fail returns `out T ! E`, short for `Result<T, E>`. `E`
must be an `error` enum: an enum whose values can't be silently discarded.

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

Return a `T` for success or an error `.case` for failure; there's no need to
wrap either one. `try … catch` handles the error where the call is made, and the
success value is the value of the expression:

```nomen
func describe = (string url, out int) {
    return try fetch(url) catch {
        case .notfound -> -1
    }
}
```

You can also `match` both sides, pass a failure up to your caller with a postfix
`!`, or supply a fallback with `!!`:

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

A `bitset` is a set of flags you can combine with bitwise operators:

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

Bitwise operators bind more tightly than comparisons, so
`flags & Permissions.write == Permissions.write` needs no parentheses.

### Operator Overloading

Define an operator by giving a method its `#` name:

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

`#op_cmp` returns a negative, zero or positive `int`, and provides all of `<`,
`<=`, `>` and `>=`:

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

Structs, enums and functions can take type parameters. Pass the types in angle
brackets:

```nomen
struct Slot<T> {
    var T value
}

const b = Slot<int>(42)
Console.write("\{b.value}")
```

A type parameter can require traits (`<T: Named>`, joined with `+` for more
than one):

```nomen
trait Named {
    func id = (self, out int)
}

struct Holder<T: Named> {
    var T item
}
```

Functions can require them too, and then the body can only use what the traits
provide:

```nomen
func same<T: Equatable> = (T a, T b, out bool) {
    return a == b
}
```

A generic function infers its type arguments from the call, so you don't write them:

```nomen
func unwrap<T> = (Slot<T> slot, out T) {
    return slot.value
}

const b = Slot<int>(42)
const v = unwrap(b)   // T inferred as int
```

Methods can have type parameters of their own. Here the lambda's return type
decides `U`:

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

Generics are monomorphized: the compiler emits a separate copy for each set of
types (`Slot<int>` becomes `Slot_int`). See [GENERICS.md](docs/GENERICS.md) for
the design.

A function can also take a type as a parameter, written `type T`. You pass the
type's name, nothing is passed at run time, and you can reflect on it:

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

See [COMPTIME.md](docs/COMPTIME.md) for everything that works at compile time,
and [COMPTIME_COMPARISON.md](docs/COMPTIME_COMPARISON.md) for how it compares
with other languages.

### Box

`Box<T>` is a single-owner pointer to a value on the heap. Use it for trees,
graphs and anything else that needs a stable address or a type that contains
itself. Boxing moves the value in, and you access its fields through the box:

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

`#if` chooses code for the target before anything is type checked. `META.arch`
is `"c"`, `"aarch64"` or `"js"`:

```nomen
#if META.arch == "c" {
    Console.write_line("portable path")
} else {
    Console.write_line("not c")
}
```

Attributes attach metadata to structs and fields, and `#for` unrolls code over
the fields. Together they cover most derive and serialization needs:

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

Structs encode to and decode from JSON directly, without building an
intermediate tree or looking up keys at run time. Keys default to field names.
`@rename` changes a key, and `@skip` leaves a field out both ways:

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

A constraint is a compile-time assertion on a parameter, field or variable. A
constant is checked against it directly. A run-time value must be provably
within it, through a guard or its initializer, or you get `Parameter constraint
cannot be verified`:

```nomen
func restricted = (int x: x > 5) {
    Console.write("\{x}")
}

restricted(10)   // OK
restricted(2)    // Error: Parameter constraint not satisfied
```

The same rule makes indexing safe: a read the compiler can't prove is in bounds
is an error.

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

What a guard proves holds in both branches, since the `else` knows the condition
was false. It also holds after a branch that always exits: following
`if a == null || n <= 0 { return }`, `a` is non-null and `n > 0`.

When you can't prove an index, use a form that checks at run time:
`nums.at_or(0, -1)` returns a fallback, `nums.at_or_null(0)` returns a `T?`, and
`nums.at_or_panic(0)` traps. The
[spec](SPEC.md#how-constraints-are-evaluated) lists everything the compiler can
prove.

### Arrays

```nomen
var numbers = [1, 2, 3, 4, 5]
const first = numbers.at(0)
numbers.set(1, 99)

const combined = [1, 2] + [3, 4]
const repeated = [1, 2] * 3
```

### Tuples

Tuples are anonymous structs with fields `_0`, `_1` and so on, and can be destructured:

```nomen
const things = [1, "first"]
Console.write("\{things._0} \{things._1}")

func get_person = (int id, out [string, int]) {
    return ["Andrew", id + 100]
}

var [name2, age2] = get_person(12)
```

### Anonymous Structs

`[ field = value, ... ]` creates an anonymous struct, a temporary group of named values. You can read its fields or destructure it:

```nomen
const p = [ name = "C", x = 25, y = 70 ]
Console.write("\{p.name} \{p.x} \{p.y}")
var [x, y] = p   // destructures by field name
```

To build a named struct, call its constructor. To also override fields that have defaults, spread the constructed value with `..` and list the overrides after it:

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

An anonymous struct's type has no name, so it can only be used where it can be inferred. Only fields with a declared default can be overridden; pass the required ones to the constructor.

### Destructuring

`var [ ... ] = expr` unpacks a value into separate names. How the names match up
depends on what's on the right:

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

`import` brings in a namespace, which is a directory in a library. You import
namespaces, not files (`import System::Controls::Geometry` is an error):

```nomen
import System
import System::Controls

const size = Controls::Size()
```

A `pub` declaration can be used wherever its namespace can be reached.
`internal` is the same, but only within its own package. With neither, it's
visible only in its own namespace and the namespaces below it, which also see
their parents' names without an import. `import System` brings in only
`System`'s own names; `Controls` needs `import System::Controls`. Struct members
are `pub` by default. The [spec](SPEC.md#visibility-modifiers) has the full
rules.

### Dependencies

A project can depend on Nomen packages in git repositories. List them in `package.jsonc`, keyed by the name you'll import:

```jsonc
{
	"name": "App",
	"entry": "src/main.nm",
	"dependencies": {
		"Allmark": { "url": "https://github.com/andrewjk/allmark", "folder": "nomen" },
	},
}
```

Then `import Allmark`. `folder` (for monorepos) and `branch` are optional; the branch defaults to `main`, then `master`. Use `tag` or `commit` to pin a version. `nomen run`, `build`, `check` and `test` fetch anything missing into `.nomen/packages/` and record the commit in `package.lock.jsonc`; `nomen update` moves to newer commits. See [CLI.md](docs/CLI.md#dependencies).

### FFI

A `foreign func` has no body and binds to a C library function of the same name.
It can take and return scalars and strings. A plain `out string` result is
copied; `mv out string` takes ownership of a string the C function allocated:

```nomen
import System

foreign func getenv = (string name, out string)

pub func main = () {
    Console.write_line(getenv("HOME"))
}
```

## Standard Library

`import System` brings in the standard library.

### Console

```nomen
Console.write("no newline")
Console.write_line("with newline")

const line = Console.read_line()
const c = Console.read_char()
const p = Console.platform()
```

### Collections

```nomen
var ages = Map<string, int>()
ages.set("Ada", 36)
ages.set("Alan", 41)
for [name, age] of ages {
    Console.write_line("\{name} is \{age}")
}

var names = ages.keys()     // a List<string>
names.sort()
names.sort_by((a, b) => a.length < b.length)
const n = int.parse_or_null("42") ?? 0
```

`List`, `Map`, `Set`, `Math` and number parsing are described in
[SPEC.md](SPEC.md#list), and so are dates, durations and timing
([Time](SPEC.md#time)).

### Files

`import System::IO` for files, and `import System::Net` for HTTP, TCP and TLS.

```nomen
const path = Path.join("notes", "today.txt")
const made = Directory.create_all("notes")
const wrote = File.write_all(path, "Buy milk\n")
const text = File.read_all(path) !! ""

match File.info(path) {
    case .ok(info) -> Console.write_line("\{info.size} bytes")
    case .fail(e) -> Console.write_line("could not find \{path}")
}

const found = Directory.walk("notes") !! List<string>()
for entry of found {
    Console.write_line(entry)
}
```

See [SPEC.md](SPEC.md#files).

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

Arguments are passed as a list and never go through a shell, so there's no
quoting to get right and no shell injection. `spawn()` returns a `ChildProcess`
with pipes to write to and read from, which you can wait on or kill.
`spawn_pty(cols, rows)` runs it on a pseudo-terminal instead, as shells and
editors need; `System::Term` interprets the output and the `TerminalView`
control displays it. See [SPEC.md](SPEC.md#process).

## Concurrency

Nomen's concurrency is structured: everything started inside a nursery (an
`async` block) finishes before the block does. There is no function colouring.
You decide at the call site whether a call runs concurrently, so signatures
never say `async`.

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

`Coroutine(...)` runs a call on a coroutine, which suits work that waits on I/O,
channels or other tasks. A waiting coroutine is parked rather than blocking its
thread, so thousands of them cost only their stacks. `.start()` returns a
`Task<T>` for waiting on the call, reading its result or cancelling it:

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

For long CPU-bound work, or calls that block without parking (foreign functions,
blocking system calls), use `Thread(...)`. It looks the same and returns the
same `Task<T>`, but runs as an ordinary job on the worker pool, which grows when
all its threads are busy (up to 64):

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

A nursery can take a `timeout` in milliseconds. `async` can also produce a
value: `const page = async(timeout = 500) { let Task.race(a.start(), b.start()) } !! ""`
takes whichever task finishes first, or `""` after 500ms. Tasks communicate by
moving `Sendable` values, directly or through a `Channel<T>`, and check for
cancellation with `Task.check_cancelled()!`:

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

Nomen frees memory at scope exit. The compiler inserts the frees, with no
garbage collector or reference counting. Types can hook into construction and
cleanup:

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

- `#init` customizes construction; without it, one is generated
- `#destroy` runs once, when the value's owner goes out of scope. It requires an
  `mv struct`, since copying would run it twice
- Heap strings and other owned values are freed for you

See [MEMORY.md](docs/MEMORY.md) for the full model.

## Ownership & Borrows

An `mv struct` has one owner, and a plain `struct` is copied. Strings are owned
too: to pass one to a second binding, either move it with `mv` or duplicate it
with `.copy()` (including when you `return self.name.copy()`). To borrow without
copying, use a `view string`.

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

- `mv` transfers ownership. The source can't be used afterwards.
- `ref` lets the callee change a value. You write `ref` at the call site too,
  and can't do this with a `const`.
- Other parameters are read-only. For a scratch value the caller won't see, copy
  it into a local `var`.
- `swap` moves a value out and puts a new one in its place in a single step.

Slices are borrows too. `string.slice(start, end)` returns a `view string`,
which points into the original without copying. The compiler won't let a view
outlive its source, and rejects it once the source is reassigned, because that
frees the memory it points to:

```nomen
var s = "hello world"
view v = s.slice(0, 5)               // borrows from s
Console.write(v.to_string())         // "hello" — materializes an owned copy
s = "changed"                        // frees s's old buffer → v dangles
Console.write("\{v.length}")         // Error: borrow invalidated
```

See [BORROW.md](docs/BORROW.md) for the rules.

## GUI

`System::Controls` provides native windows, text, buttons and checkboxes, with a
layout engine and compositor. [`demos/todo`](./demos/todo) is a small todo app
built with it.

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

Layout works as in Flutter and SwiftUI: constraints go down and sizes come up. A
parent gives each child a size range, the child reports the size it wants, and
the engine turns that into pixel frames. See [GUI.md](docs/GUI.md).

## Website and REPL

The website in [`site/`](./site) is a [Torpor](https://torpor.dev) app on
Cloudflare Workers. Its REPL compiles your code to JavaScript in the Worker,
using this repository's compiler and a bundled copy of the standard library,
then runs it in your browser. To start it:

```bash
pnpm install
cd site
pnpm dev     # workerd (Cloudflare's local runtime)
pnpm deploy  # build + wrangler deploy
```

## Questions

**Why create a new language?** I'm looking for the sweet spot between the ease
of garbage-collected languages and the power of manual memory management, which
I don't think anyone has found yet.

**Was AI used to build it?** Yes. At the start of 2026, Nomen was a much smaller
hand-written language with a half-finished C backend. Since then it has gained
complete C and AArch64 backends and many features, all produced by AI under
human guidance.

## Benchmarks

These are adapted from [Programming Language Benchmarks](https://github.com/hanabi1224/Programming-Language-Benchmarks), with fibonacci, loops and levenshtein from [bddicken/languages](https://github.com/bddicken/languages). Each figure is the mean of 10 runs of `bench/benchmark.sh` on my laptop. Any mistakes in the adaptations are mine.

The Compare column divides the slower of Nomen's two backends by each of the other languages, ordered slowest language first. Above 1.0 means Nomen is behind; below 1.0 means it's ahead.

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
| mandelbrot        |    57ms |    49ms |  393ms |   47ms |   46ms | 0.1 1.2 1.2 |
| edigits           |    11ms |    10ms |    9ms |   85ms |   11ms | 0.1 1.0 1.1 |
| components        |   283ms |   180ms |  217ms |  137ms |  162ms | 1.3 1.7 2.1 |
| particles         |   423ms |   150ms |  373ms |  620ms |  207ms | 0.7 1.1 2.0 |
| fibonacci         |   448ms |   446ms |  684ms |  463ms |  448ms | 0.7 1.0 1.0 |
| loops             |   603ms |   584ms | 1930ms |  599ms |  586ms | 0.3 1.0 1.0 |
| levenshtein       |   447ms |   394ms | 1084ms |  508ms |  516ms | 0.4 0.9 0.9 |
| fannkuch-redux-mt |   213ms |   211ms |  222ms |  214ms |  217ms | 1.0 1.0 1.0 |
| binarytrees-mt    |   909ms |   849ms |  886ms |  707ms |  909ms | 1.0 1.0 1.3 |
| mandelbrot-mt     |   683ms |   576ms | 4149ms |  570ms |  626ms | 0.2 1.1 1.2 |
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
| mandelbrot        |     2.2 |     2.2 |  4.4 |  2.2 |  2.2 | 0.5 1.0 1.0 |
| edigits           |     3.5 |     3.2 |  8.2 |  2.8 |  3.0 | 0.4 1.2 1.2 |
| components        |    37.8 |    37.9 | 71.3 | 31.2 | 29.8 | 0.5 1.2 1.3 |
| particles         |     7.3 |     7.3 | 11.8 |  6.6 |  6.7 | 0.6 1.1 1.1 |
| fibonacci         |     1.6 |     1.6 |  3.7 |  1.7 |  1.7 | 0.4 0.9 1.0 |
| loops             |     1.6 |     1.6 |  3.8 |  1.7 |  1.7 | 0.4 0.9 1.0 |
| levenshtein       |     2.2 |     2.7 |  8.7 |  1.9 |  2.3 | 0.3 1.2 1.4 |
| fannkuch-redux-mt |     2.3 |     2.3 |  4.8 |  1.9 |  2.1 | 0.5 1.1 1.2 |
| binarytrees-mt    |    66.2 |    66.2 | 86.4 | 66.2 | 34.2 | 0.8 1.0 1.9 |
| mandelbrot-mt     |    13.7 |    12.4 | 36.0 | 32.5 | 32.7 | 0.4 0.4 0.4 |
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
| mandelbrot        |  1364ms |   826ms | 138ms | 5330ms | 2657ms |  0.3 0.5 9.9 |
| edigits           |  2183ms |  1116ms | 260ms | 5138ms | 2447ms |  0.4 0.9 8.4 |
| components        |   787ms |   550ms | 116ms | 4691ms | 1964ms |  0.2 0.4 6.8 |
| particles         |   810ms |   577ms | 114ms | 4668ms | 1943ms |  0.2 0.4 7.1 |
| fibonacci         |   595ms |   476ms |  92ms | 4654ms | 2022ms |  0.1 0.3 6.5 |
| loops             |   807ms |   574ms | 217ms | 4874ms | 2342ms |  0.2 0.3 3.7 |
| levenshtein       |  1160ms |   764ms |  94ms | 4739ms | 2036ms | 0.2 0.6 12.4 |
| fannkuch-redux-mt |  1138ms |   808ms | 128ms | 4681ms | 3376ms |  0.2 0.3 8.9 |
| binarytrees-mt    |  1263ms |   825ms | 225ms | 4761ms | 2452ms |  0.3 0.5 5.6 |
| mandelbrot-mt     |  1647ms |  1216ms | 156ms | 5095ms | 2978ms | 0.3 0.6 10.5 |
| spectral-norm-mt  |  1417ms |   830ms | 132ms | 4830ms | 2691ms | 0.3 0.5 10.7 |
