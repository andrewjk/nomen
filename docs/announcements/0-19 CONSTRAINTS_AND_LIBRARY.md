# Nomen 0.19: constraints you can rely on, and a much bigger library

0.19 is about trust. A constraint such as `int pos: pos >= 0` is now proved
at every write, so the compiler can rely on it at every read. You can name
one (`type Month = uint8: self >= 1 && self <= 12`), and far more index code
is proved without a guard. The borrow checker closes the holes we could find.

The standard library grows a lot: dates and times, CSV, compression, URLs,
UUIDs, logging, file trees, queues and sorted maps. New tools show where a
program spends its time, step through it in a debugger, and fix simple
errors for you.

There are about 45 breaking changes. Most reject code that could go wrong:
an index that wasn't really proved, a borrow that outlived its source, or a
value that was never set. The migration notes at the end show what to write
instead.

## Headline features

### Constraints that hold

Constraints on variables, fields, `ref` parameters, `self` and results are
now proved everywhere. Because every write is checked, a field's constraint
is a fact wherever you read the field:

```nomen
struct Cursor {
    var int pos: pos >= 0 = 0
}

func current = (Cursor c, int[] xs, out int) {
    if c.pos < xs.length {
        return xs.at(c.pos)    // no `pos >= 0` check needed
    }
    return 0
}
```

`type` gives a constraint a name. `check` turns a value you can't prove into
a nullable, and a `match` that covers the range needs no `case _`:

```nomen
type Month = uint8: self >= 1 && self <= 12

func quarter = (Month m, out string) {
    return match m {
        case 1..=3 -> "Q1"
        case 4..=6 -> "Q2"
        case 7..=9 -> "Q3"
        case 10..=12 -> "Q4"
    }
}

func show = (int input) {
    const m = Month.check(input) ?? return
    Console.write_line(quarter(m))
}
```

Named types also work as elements: `List<Month>` proves each value as it
goes in.

### More index code is proved

These now compile without an extra guard:

- binary search, and loops that count down
- grids: `px.at(y * w + x)`
- wrapping: `i = (i + 1) % xs.length`
- an index kept from a loop (`found = i`), or a counter used after its loop
- early exits: `if xs.length < 3 { return }` proves `xs.at(2)`

### Values that must be finished

`mv self` methods consume the value they are called on, and a `final func`
is a deliberate ending. A type with finishers and no `#destroy` has to be
finished on every path, or the program doesn't compile:

```nomen
mv struct Transaction {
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

`mv x.field` moves one field out of an owned value and frees the rest.
`_ = expr` discards a value, and destroys it straight away.

### Loops and views without copies

`split` and the new `lines` give views of the string as the loop asks for
them, so this copies nothing:

```nomen
const csv = "ada,36\nalan,41"
for line of csv.lines() {
    for field of line.split(",") {
        Console.write("[\{field}]")    // [ada][36][alan][41]
    }
}
```

- Your own types can do the same by conforming to `Iterable<T>`.
- `for [key, value] of map`, `for x of set`, and `for [a, b] of pairs`.
- `for mv x of list` takes a list's elements one by one.
- `view t = page.title` borrows a whole string from a field or variable.
- Structs with `view` fields can be passed to functions, and returned when
  they borrow from the arguments.
- Numbers parse straight from a `view string`.

### Tools

- **`--trace`** times each function and counts its allocations. It prints a
  summary, or writes a file for Perfetto or a flame graph.
- **`nomen debug`** steps through Nomen source in lldb, or in Node for the
  JS backend. `nomen test --debug` builds tests the same way.
- **`nomen check --json`** prints diagnostics for other tools, and
  **`--fix`** applies the fixes that are safe.
- **`t.equal(actual, expected)`** in tests shows both values when they
  differ.

## Language

- `extend` works on every library type, and can name type parameters:
  `extend struct List<T>`.
- A generic call infers a type from a lambda's result, as in
  `map_all(sizes, (n) => n * 2)`. Generic functions can return a nullable or
  an array that way too.
- A constraint on a trait's field is a fact when you read it through the
  trait.
- `#for` over a struct's fields gains `field.accepts(obj, value)`,
  `.is_constrained` and `.copy(obj)`.
- A GUI event handler can be a method: `btn.on_click(self.clicked)`.
- File-scope strings, enums, arrays and structs can be computed by calls.
- The compiler warns when two tasks may write the same global at the same
  time, and when a `ref` parameter is only read.

## Library

- **Time:** `Duration`, `Instant` and `DateTime`, with formatting, parsing
  and local time. `Time.sleep` takes a `Duration`.
- **Files:** `Path`, `File.info`, `File.copy` and `File.append_all`, and
  `Directory.create_all`, `remove_all` and `walk`.
- **Data:** `Csv`; `Gzip`, `Zlib` and `Deflate`; `Uuid`, random (`v4`) or in
  time order (`v7`).
- **Net:** `Url` and `QueryParams`. `Http` sends queries, logins and IPv6
  hosts correctly.
- **Collections:** `Queue`, `PriorityQueue` and `SortedMap`. `List` gains
  `sort`, `sort_by`, `reverse`, `insert`, `index_of` and `clear`. `Map` gains
  `keys` and `values`, and `Set` gains `to_list`.
- **Numbers:** `Math` gains rounding, trigonometry, `pow`, `clamp` and more.
  Every number type has `parse` and `parse_or_null`. `BigInt` has `+`, `-`,
  `*`, `/`, `%`, `==` and `!=`.
- **Programs:** `Logger` writes text or JSON lines. `Console.write_error`
  writes to stderr. `init.argv` holds every argument, not just the first 16.

## Platforms

- arm64 builds for Linux: `--arch aarch64 --platform linux`, with `NOMEN_CC`
  naming the compiler for a cross build.
- The JS backend catches up in about ten places, such as default trait
  methods, `BigInt` past 64 bits, and panics on a bad list index.

## Performance

- **arm64:** fewer bounds checks, small structs copied inline, faster `% 2^k`
  and faster loops over strings and fixed-size arrays.
- **Maps and sets** check 8 slots at a time, in one allocation per table.
- **Text:** `\{x:.2}` is 2 to 4 times faster, and interpolating into a
  `StringBuilder` builds no string first.
- **JSON:** typed decoding is up to twice as fast.
- **Start-up:** macOS console programs no longer load AppKit, so small ones
  launch about twice as fast.
- **Builds** are faster, GUI programs most of all, because unused library
  functions are dropped early. The editor only re-checks the files a change
  can affect.

## Fixes

There are about 100 more fixes. The ones most worth knowing about:

- **Panics.** On C, a `%` in the message could crash the program, and the
  message went to stdout instead of stderr. On arm64, a panic could print
  another panic's message, or the wrong number of bytes.
- **Memory.** A growing `Map` could destroy the boxes it held. Removing a
  struct key on arm64 could clear memory past its slot. `a = b.add(a)` on an
  owning type could free `a` before reading it.
- **String lengths.** An escape such as `\n` counted as two bytes, so `at`
  could read past a string's end.
- **Tasks.** Rare crashes with cancelled and late-started tasks are gone, and
  a busy machine no longer makes a waiting program exit as deadlocked.
- **Linux.** Coroutines that wait on sockets or processes, and tasks on
  arm64, no longer crash.
- **C builds.** `if` and `match` arms and `&&` operands run left to right,
  and names such as `div`, `stat` and `errno` compile.

## Known issues

- **A constraint between two fields can still be broken.** With
  `var int hi: hi >= lo`, writing `lo` doesn't check `hi` again. The compiler
  doesn't rely on such a constraint, so no index is wrongly proved.
- **The task race warning misses some races.** It covers two tasks writing
  one global, not a task that reads what another writes.
- **Linux has had limited testing.** The networking, file, process and
  coroutine tests pass on Debian 13 on arm64. x86-64 has only been compiled,
  and musl doesn't link.

## Migrating from 0.18

Each error says what to write instead where it can, and links to a page about
it. Start with the import, since the rest of a file may depend on it.

### The library

#### `System::Stream` is now `System::IO` and `System::Net`

```nomen
// 0.18
import System::Stream
// Error: System::Stream was split into System::IO and System::Net

// 0.19
import System::IO     // File, FileLock, Directory, Path, Gzip
import System::Net    // Tcp, Tls, Http, HttpServer, Url
```

#### `File`'s methods are snake_case

`readAll`, `writeAll`, `readLine`, `writeLine`, `readChunk` and `writeChunk`
are `read_all`, `write_all`, and so on. On an open `File`, `read_all` now
reads on from the current position, not from the start.

```nomen
// 0.18
const text = File.readAll("notes.txt") !! ""
// Error: Function not found: File.readAll --> use 'read_all'

// 0.19
const text = File.read_all("notes.txt") !! ""
```

#### `Directory.list` returns a list

It gives a sorted `List<string>`, not one string with a name per line:

```nomen
// 0.18
const names = Directory.list("src") !! ""
// Error: the '!!' fallback must be the result's success type
//   ('List_string') — got 'string'

// 0.19
const names = Directory.list("src") !! List<string>()
```

#### `split` returns views, not a list

A `for` loop needs no change. To index the parts or keep them, add
`.to_list()`:

```nomen
// 0.18
const parts = "a,b".split(",")
Console.write_line(parts.at_or(0, ""))
// Error: Function not found: TextSplit.at_or

// 0.19
const parts = "a,b".split(",").to_list()
Console.write_line(parts.at_or(0, ""))
```

#### A container's `length` can't be set

`xs.length = 0` could let an index out of bounds. Use `clear`, `pop` or
`push`:

```nomen
// 0.18
var xs = List<int>()
xs.length = 0
// Error: Cannot assign to readonly field 'length' from outside List

// 0.19
var xs = List<int>()
xs.clear()
```

### Constraints and proofs

#### Every write to a constrained value is proved

This covers variables, fields, `ref` parameters and results. Guard a value
the compiler can't know:

```nomen
// 0.18
struct Meter {
    var int level: level >= 0 = 0
}

func set_level = (ref Meter m, int n) {
    m.level = n
}
// Error: Constraint cannot be verified: level

// 0.19
struct Meter {
    var int level: level >= 0 = 0
}

func set_level = (ref Meter m, int n) {
    if n >= 0 {
        m.level = n
    }
}
```

- A constrained variable passed by `ref` needs a parameter with the same
  constraint, or a stricter one.
- A constraint can't use `%`, a call or `null`.
- You can't call a method on a constrained struct field if it may break the
  constraint. Call it on a copy, check the copy, and store it back.
- A trait has to declare the constraints its types put on its `var` fields,
  and the types have to declare the trait's.

#### Your own `length` may be negative

The compiler used to assume that a field named `length`, `count`, `cap` or
`size` was never negative. Say so:

```nomen
// 0.18
struct Stack {
    var int count = 0
}

func top = (Stack s, int[] xs, out int) {
    if s.count < xs.length {
        return xs.at(s.count)
    }
    return 0
}
// Error: Parameter constraint cannot be verified: index

// 0.19
struct Stack {
    var int count: count >= 0 = 0
}

func top = (Stack s, int[] xs, out int) {
    if s.count < xs.length {
        return xs.at(s.count)
    }
    return 0
}
```

#### Calls prove constraints on `self`, and between lengths

`first()` on an array, `LinkedList`, `Tree` or `Graph` needs a value that isn't
empty. A constraint such as `b.length == a.length` was never checked, and
now is:

```nomen
// 0.18
func dot = (int[] a, int[] b: b.length == a.length, out int) {
    var total = 0
    for i of 0..a.length {
        total += a.at(i) * b.at(i)
    }
    return total
}

func score = (int[] xs, int[] ys, out int) {
    return dot(xs, ys)
}
// Error: Parameter constraint cannot be verified: b

// 0.19
func dot = (int[] a, int[] b: b.length == a.length, out int) {
    var total = 0
    for i of 0..a.length {
        total += a.at(i) * b.at(i)
    }
    return total
}

func score = (int[] xs, int[] ys, out int) {
    if ys.length == xs.length {
        return dot(xs, ys)
    }
    return 0
}
```

#### Some guards no longer prove an index

These were accepted, but could be wrong:

| Code                       | Why it isn't safe                    | Write                                   |
| -------------------------- | ------------------------------------ | --------------------------------------- |
| `i + j < n`                | the sum can wrap to a negative       | `i < n - j`, or guard `const k = i + j` |
| `lo + (hi - lo) / 2`       | `lo` may be negative                 | check `lo >= 0` too                     |
| `xs.at(5 - i)`             | `i` in range says nothing of `5 - i` | guard `const j = 5 - i`                 |
| `a % n`                    | negative when `a` is                 | check `a >= 0`                          |
| `if x < 0.0 { return }`    | `x` may be NaN                       | `if !(x >= 0.0) { return }`             |
| `if q.a < 10`, then `f(p)` | it checks another value              | check the field the constraint names    |

Guard again after anything that may undo a check: a branch that changes the
list, a call that may change a `var` global, or a call that declares an
effect on another field.

A later argument can undo one too. Make the change first:

```nomen
// 0.18
func pick = (List<int> xs, int i: i >= 0 && i < xs.length, int n, out int) => xs.at(i) + n

func empty = (ref List<int> xs, out int) {
    xs.clear()
    return 1
}

func run = (out int) {
    var xs = List<int>()
    xs.push(1)
    return pick(xs, 0, empty(ref xs))
}
// Error: Parameter constraint cannot be verified: i

// 0.19
func pick = (List<int> xs, int i: i >= 0 && i < xs.length, int n, out int) => xs.at(i) + n

func empty = (ref List<int> xs, out int) {
    xs.clear()
    return 1
}

func run = (out int) {
    var xs = List<int>()
    xs.push(1)
    const n = empty(ref xs)
    if xs.length > 0 {
        return pick(xs, 0, n)
    }
    return n
}
```

#### Constraints can't be lost through a trait or a function value

`at` and `set` can't be called through `Indexable` or `Enumerable`, so take
a `List<T>` instead. Wrap a constrained function in one that checks:

```nomen
// 0.18
func above = (int x: x > 0) {
    Console.write_line("\{x}")
}

func run = (func (int) f) {
    f(-1)
}

func go = () {
    run(above)
}
// Error: 'above' constrains 'x' (x > 0), but a function type can't carry
//   that, so calls through it wouldn't be checked --> wrap it in a lambda
//   that checks the value first

// 0.19
func above = (int x: x > 0) {
    Console.write_line("\{x}")
}

func run = (func (int) f) {
    f(-1)
}

func go = () {
    run(func (x) {
        if x > 0 {
            above(x)
        }
    })
}
```

### Values that were never set

- A function with a result has to return on every path.
- `#init` has to assign each field that has no default, on every path and
  before it is read.
- Make a struct with its constructor, not one field at a time.
- A global can't be used before it is set, even through a call. Declare it
  above the code that needs it.

```nomen
// 0.18
struct Point {
    var int x
    var int y
}

func make = (out Point) {
    var Point p
    p.x = 1
    p.y = 2
    return p
}
// Error: Variable 'p' is not initialized: setting one field leaves the
//   others with no value --> make it with 'Point(…)'

// 0.19
struct Point {
    var int x
    var int y
}

func make = (out Point) => Point(1, 2)
```

### Borrows and moves

#### Plain parameters and loop items are read-only

A plain parameter, plain `self`, a `const` local and a plain loop item can't
be changed, through their fields or otherwise. Declare it `ref`:

```nomen
// 0.18
struct Counter {
    var int n
}

func bump = (Counter c) {
    c.n += 1
}
// Error: Assignment to const: c

// 0.19
struct Counter {
    var int n
}

func bump = (ref Counter c) {
    c.n += 1
}
```

Likewise, `for x of xs { x = … }` is now `for ref x of xs`. A `ref` can't
alias a number field: `var ref x = r.pos` used to make a copy silently, so
write `r.pos = 1`, or drop the `ref`.

#### A borrowed value can't be moved

A parameter you didn't take with `mv`, and a string read from a container,
still belong to someone else. Copy it, or declare the parameter `mv`:

```nomen
// 0.18
func keep_first = (ref List<string> kept, List<string> names) {
    if names.length > 0 {
        const s = names.at(0)
        kept.push(mv s)
    }
}
// Error: 's' is borrowed from 'names', which still owns it, so it cannot be
//   moved --> use 's.copy()'

// 0.19
func keep_first = (ref List<string> kept, List<string> names) {
    if names.length > 0 {
        const s = names.at(0)
        kept.push(s.copy())
    }
}
```

A closure can't capture such a string either, and a `mv enum` can't be used
after `f(mv p)`. Pass a copy.

#### A borrow ends when its source changes

Read the borrow before the change, or borrow again after it. That now
includes:

- a method that changes `self`, for anything borrowed from `self`
- replacing a box, or moving a field out with `mv … swap`
- moving a view's source, or changing any variable it may come from
- replacing a matched variable, for the payload of its `match`

A string, slice or element can't be passed beside a `ref` to what holds it:

```nomen
// 0.18
func add = (ref List<string> names, string name) {
    names.push(name.copy())
}

func repeat_first = (ref List<string> names) {
    if names.length > 0 {
        add(ref names, names.at(0))
    }
}
// Error: Aliasing: 'name' points into 'names', which 'names' may change or
//   free --> pass a copy, or make the call without it

// 0.19
func add = (ref List<string> names, string name) {
    names.push(name.copy())
}

func repeat_first = (ref List<string> names) {
    if names.length > 0 {
        add(ref names, names.at(0).copy())
    }
}
```

#### Views can't outlive what they point into

- A method can't keep a `view` it was passed in `self`. Set the field where
  its source is.
- A closure can't capture a struct with `view` fields. Capture an owned copy
  of the text.
- `#destroy` can't read a `view` field. Keep an owned copy of what it needs.

#### Changing a `match` payload changes the matched value

A struct or enum payload is bound in place, not copied. To change the
payload of an element, bind the element first:

```nomen
// 0.19
struct Tab {
    var int visits
}

enum Pane {
    case tab(Tab tab)
    case blank
}

func visit = (ref List<Pane> panes) {
    if panes.length > 0 {
        ref pane = panes.at(0)
        match pane {
            case .tab(tab) {
                tab.visits += 1
            }
            case .blank {
            }
        }
    }
}
```

#### Only `ref self` declares a field set

`nomen format` removes the others. To keep borrows of other fields alive
across a call, make the function a method:

```nomen
// 0.18
mv struct Page {
    mv string title
}

func rename = (ref Page page { title }) {
    page.title = "new"
}
// Error: only a method's 'ref self' can declare a field set — remove it
//   from 'page' ('nomen format' does this), or make the function a method

// 0.19
mv struct Page {
    mv string title

    func rename = (ref self { title }) {
        self.title = "new"
    }
}
```

### Tasks

A variable lent to a task by `ref` is that task's alone until the `async`
block ends. Use a second block, or share a `Locked<T>`:

```nomen
// 0.18
func add = (ref int total, int n) {
    total += n
}

func run = () {
    var total = 0
    async {
        Thread(add(ref total, 1)).start()
        Thread(add(ref total, 2)).start()
    }
}
// Error: 'total' is lent by `ref` to the 'add' spawn until this 'async'
//   block exits — nothing else can use it before then

// 0.19
func add = (ref int total, int n) {
    total += n
}

func run = () {
    var total = 0
    async {
        Thread(add(ref total, 1)).start()
    }
    async {
        Thread(add(ref total, 2)).start()
    }
}
```

A helper that takes a lock its caller already holds is an error too.

### `#switch` uses `case _`

```nomen
// 0.18
#switch {
    case META.arch == "c" {
        const backend = "C"
    }
} else {
    const backend = "other"
}
// Error: 'else' is not a #switch arm — the catch-all is 'case _ { ... }',
//   last inside the braces

// 0.19
#switch {
    case META.arch == "c" {
        const backend = "C"
    }
    case _ {
        const backend = "other"
    }
}
```

### Tests

`nomen test` used to skip a test function it couldn't run. Now that is an
error. In a `*.test.nm` file, rename a `pub test_…` helper that isn't a
test, or drop its `pub`.

## The short version

Three tweets plus a code sample.

**1.**

> Nomen 0.19: constraints you can rely on. `var int pos: pos >= 0` is proved
> at every write, so it's a fact at every read. Name one with
> `type Month = uint8: self >= 1 && self <= 12`, and a `match` on it knows
> when you've covered every month.

**2.**

> The standard library grows up: DateTime and Duration, CSV, gzip, URLs,
> UUIDs, logging, file trees, queues and sorted maps. `split` and `lines`
> loop over a string without copying it.

**3.**

> New tools too: `--trace` shows where time and allocations go,
> `nomen debug` steps through your source, and `nomen check --fix` applies
> the safe fixes. Plus arm64 Linux builds and about 100 fixes. About 45
> breaking changes, most of them bugs the compiler now catches.

**The one code sample:**

```nomen
import System

type Month = uint8: self >= 1 && self <= 12

func season = (Month m, out string) {
    return match m {
        case 3..=5 -> "spring"
        case 6..=8 -> "summer"
        case 9..=11 -> "autumn"
        case 12, 1..=2 -> "winter"
    }
}

pub func main = () {
    const births = "Ada,12\nAlan,6\nGrace,13"
    var counts = SortedMap<string, int>()
    for line of births.lines() {
        const fields = line.split(",").to_list()
        const number = int.parse_or_null(fields.at_or(1, "")) ?? 0
        const month = Month.check(number)
        if month == null {
            Console.write_line("\{fields.at_or(0, "")}: no such month")
        } else {
            counts.add(season(month), 1)
        }
    }
    for [name, count] of counts {
        Console.write_line("\{name}: \{count}")
    }
}
```
