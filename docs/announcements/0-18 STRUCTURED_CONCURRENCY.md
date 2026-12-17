# Nomen 0.18: structured concurrency, channels, and a faster backend

0.18 is about tasks. A started task now belongs to the `async` block it
was started in. The block waits for it, cancels it on an early exit or a
timeout, and passes the cancellation on to every task it started. An
`async` block can produce a value, and `Task.race`, `Task.any` and
`Task.all` combine tasks into one. Channels can be closed, bounded and
looped over, and `ChannelSet` waits on several at once. `Fiber` is now
`Coroutine`. Underneath that are about 150 correctness fixes and a lot
of performance work.

There are 23 breaking changes. Thirteen are in the concurrency API, and
most of them come down to handling a result that can now fail with
`Cancelled`. The rest tighten the language: a signed value needs `as` to
become unsigned, operators refuse a value that may be null, and a string
read from a container is a borrow. Each error names the fix, and the
migration notes at the end show each change before and after.

## Headline features

### Tasks belong to their `async` block

`.start()` needs an enclosing `async` block, or a nursery passed in with
`ref Nursery pool`. The block waits for its tasks when it ends. Leaving it
early with `return`, a propagating `!`, or a `break` or `continue` to an
outer loop cancels the tasks still running, then waits for them to stop:

```nomen
func load = (int id, out string ! FetchError, Cancelled) {
    async {
        Coroutine(warm_cache()).start()
        var page = Coroutine(fetch_page(id)).start()
        // a failing fetch_page returns here, and warm_cache is cancelled
        return page.result()!
    }
}
```

- **Cancellation reaches every task a task started.** Their nurseries
  still wait for their own tasks before they exit.
- **`result()` returns `T ! Cancelled`.** A waiting task that is cancelled
  stops waiting. A fallible task's errors join `Cancelled`, so a task
  running `out int ! FetchError` gives `int ! FetchError, Cancelled`.
- **A task can't escape its block.** Storing it in an outer variable,
  pushing it into an outer list, or returning it is an error.
  `.detach()` launches a task that nothing waits for.
- **Stopping loops.** `Task.check_cancelled()!` and `Task.sleep_ms(ms)!`
  leave a loop when the task is cancelled. The compiler warns about a
  `while` loop in a task that never checks.
- **A cancelled task that never stops is reported.** After 10 seconds the
  program stops with an error naming the task, instead of hanging
  whatever waits for it.

### `async` values, `Task.race`, `Task.any` and `Task.all`

An `async` block used as a value yields with `let`, like a branch. Its
type is `T ! Cancelled`, so a timeout fails it:

```nomen
const page = async(timeout = 500) {
    let Task.race(
        Thread(from_cache(key)).start(),
        Thread(from_db(key)).start(),
    )
} !! "timed out"
```

- `Task.race` finishes with whichever task finishes first and cancels the
  rest.
- `Task.any` waits for the first success. If every task fails, it fails
  with the last failure.
- `Task.all` waits for every task and gives a tuple of their results:

```nomen
var both = Task.all(Thread(load_user(id)).start(), Thread(load_orders(id)).start())
const [user, orders] = both.result() !! ["", 0]
```

A nursery's timeout now stops the block's own waits too.

### Channels

`receive()` returns `T ! ChannelError`, which fails with `.closed` once
the channel is closed and drained, or with `.cancelled`. `close()` ends
the stream, and `for v of ch` receives until then. `Channel<T>(n)` holds
at most `n` messages, so a fast producer waits for its consumer:

```nomen
func produce = (Channel<int> c) {
    for i of 0..100 {
        c.send(i)            // waits while 8 are queued
    }
    c.close()
}

pub func main = () {
    const jobs = Channel<int>(8)
    async {
        Coroutine(produce(jobs)).start()
        var total = 0
        for j of jobs {
            total += j
        }
        Console.write_line("\{total}")   // 4950
    }
}
```

- `ChannelSet` waits on several channels, whatever their element types,
  and returns the index of one that is ready. `wait_for(ms)` adds a
  deadline, and so does `Channel.receive_for(ms)`.
- `Channel<Box<T>>` works, and a channel of tuples keeps their strings
  alive.
- A send and receive in step allocate nothing, since the channel reuses
  its last queue node.

### `Locked<T>` and `with`

`Locked<T>` is a lock that holds the value it guards, so the value can
only be reached while the lock is held:

```nomen
func worker = (Locked<List<int>> jobs, int n) {
    with(jobs) (ref q) {
        q.push(n)
    }
}
```

`with(mu) { … }` holds a `Mutex` for its body and releases it on every
exit. Taking a lock an enclosing `with` already holds is a compile error,
and waiting inside a `with` body is a warning.

### Coroutines

`Fiber` is renamed `Coroutine`, so it reads apart from `Thread`.

- Stacks are 1 MB, and only the pages a coroutine touches use memory.
  `Coroutine.set_stack_size(kb)` changes it.
- A coroutine that overflows its stack stops with an error instead of
  corrupting memory.
- Linux's cap of about 32,000 live coroutines is gone.
- `Time.sleep_ms` and `Process` waits park a coroutine instead of
  blocking its worker, and end early when it is cancelled.
- Switching is faster. On the C backend a switch no longer makes a
  syscall on arm64, so handoffs are up to 2× faster. A thread waiting on a
  channel or task runs queued coroutines itself, cutting handoffs up to 3×.

## Language

- Named arguments: `describe("pens", unit = "box")`. Nursery options use
  them too: `async(timeout = 500)`.
- `for x of` loops over any `Enumerable<T>`, including `LinkedList`,
  `Tree` and `Graph`. `for ref x of` borrows each element of a `List`,
  `StableList`, `LinkedList`, `Tree` or `Graph` in place.
- `ref out T` returns a borrow, and plain `out T` always returns an owned
  value. The container accessors (`at`, `get`, `first`, …) are `ref out`.
- A signed and an unsigned integer compare by value, with no `as`:
  `-1 < size` is true.
- Integer overflow, shifts, `MIN / -1` and mixed-sign division give the
  same results on the C and aarch64 backends.
- `out` contracts declare length effects (`out: self.length += 1`), so
  callers keep their bounds facts across a call. More index patterns are
  proven: `x % n`, `x & m`, midpoints, reverse indexes and named lengths.
- A function body can declare its own types, generics, enums and
  lambdas, like file-scope ones.
- Error messages name the Nomen form when you write another language's
  `fn`, `let x =`, `? :`, `++`, `:=`, C-style `for`, `nil` or `this`.
  An error inside a generic body names the call that instantiated it.
- New marker traits replace older special cases: `Copyable`,
  `Indexable<T>`, `Spawnable`, `WeakReferable` and `BoxReferable`.

## Library

- **Crypto:** `ChaCha20Poly1305` and `XChaCha20Poly1305` encryption,
  `Scrypt`, `PBKDF2` and `SecureRandom`. `Console.read_password` reads
  without echoing.
- **Terminals:** `Process.spawn_pty`, `System::Term`, and `TerminalView`,
  `Canvas`, `Font` and `Clipboard` for GUI programs.
- `Map.get_or_insert(k, () => v)` looks a key up in one probe and builds
  the value only on a miss.
- `Regex.compile` returns a reusable `CompiledRegex`. Searches jump to a
  required literal or a rare byte.
- `JsonTree.get_member`, and number values (`get_number`, `get_int`).
  `json_encode` writes floats as their shortest round-trip text.
- `BigInt.pow_to` and `BigInt.to_string`.
- `Tree<T>` holds any element type.

## Tooling

- Type checking is about 30% faster, and compiles skip System library
  code a program never names.
- Importing a System namespace links only the types a program uses.
- macOS builds link with dead-stripping, which halves binary size.
- The C backend builds for Windows.

## Performance

- **aarch64:** loops over Arrays and fixed-size arrays are vectorized with
  NEON. Release builds use `csel`, `cinc`, `madd` and shift-adds, divide by
  a constant with a multiply, and keep more values in registers.
  Self-recursive sums like `fib(n - 1) + fib(n - 2)` become a loop with
  one call. nbody is about 8% faster and spectral-norm 30–40%.
- **BigInt:** carrying four limbs a pass makes pidigits about 1.4× faster,
  and skipping normalization for an equal-length divisor about 1.5×.
- **Numbers:** `float.to_string` is about 20× faster and always gives the
  shortest round-trip digits. `float.parse` uses an exact fast parser.
  Sized-number `to_string` is about 4× faster, and `int.to_string` up to
  30%.
- **Strings:** `index_of`, `contains`, `split` and `replace` are up to 7×
  faster. A `+` chain or an interpolation allocates once.
- **Calls:** a capturing lambda passed straight to a call no longer
  allocates, which makes such calls up to 11× faster.
- **Coroutines:** spawns reuse stacks and wakes steal work.

## Fixes

About 150 correctness fixes, mostly:

- aarch64: sign extension of narrow integers, float registers, string
  returns, vectorized loops, `ref` parameters in loops
- ownership: leaks and double frees around tuples, task results, `!!`
  fallbacks, moved arrays and `mv` parameters
- `&&` and `||` no longer run the right side's calls when the left side
  decides the result (C, aarch64)
- the JS backend: overloads, `break` inside value arms, `out ! E`
  functions
- bounds facts after an `if` or a loop that changes a length

## Known issues

- **One Tcp test crashes now and then.** About 1 run in 100 of a
  64-connection coroutine echo test segfaults on the C backend. It
  predates this release and is being looked into.
- **Linux networking has had little testing.** The OpenSSL server path
  has only been built for Linux on macOS, against Homebrew's libssl. `Tcp`
  is now written in Nomen, and its Linux socket constants haven't run on a
  real Linux machine yet either.

## Migrating from 0.17

### `Fiber` is now `Coroutine`

`Fiber(f(x)).start()`, `Fiber.yield()` and `Fiber.is_fiber()` are
`Coroutine(f(x)).start()`, `Coroutine.yield()` and
`Coroutine.is_coroutine()`.

```nomen
// 0.17
var t = Fiber(compute(41)).start()
// Error: Function not found: Fiber

// 0.18
var t = Coroutine(compute(41)).start()
```

### `.start()` needs an `async` block

A task started outside an `async` block, top-level code in `main`
included, is an error. Wrap it in `async { … }`, pass in a nursery, or use
`.detach()` for a task nothing waits for:

```nomen
// 0.17
pub func main = () {
    var t = Coroutine(compute(41)).start()
    t.wait()
}
// Error: '.start()' needs an enclosing 'async' block, which waits for the
//   task — wrap it in 'async { ... }', take a 'ref Nursery pool' and call
//   'pool.start(...)', or use '.detach()' for a task nothing waits for

// 0.18
pub func main = () {
    async {
        var t = Coroutine(compute(41)).start()
        t.wait()
    }
    Thread(note("done")).detach()
}
```

### `result()` can fail with `Cancelled`

`Task.result()` returns `T ! Cancelled`. Handle it like any result:

```nomen
// 0.17
const r = t.result()
Console.write_line("\{r + 1}")
// Error: Type mismatch in operation: int (expected Result_int_Cancelled)

// 0.18
const r = t.result() !! 0
Console.write_line("\{r + 1}")
```

In a function that can fail with `Cancelled`, `t.result()!` passes the
cancellation on.

### Leaving an `async` block early cancels its tasks

A `return`, `!`, `break` or `continue` out of an `async` block used to
wait for the tasks still running. Now it cancels them. If you need a
task's result, read it before leaving:

```nomen
async {
    var report = Coroutine(build_report()).start()
    if quick {
        return         // 0.17: waited for build_report; 0.18: cancels it
    }
    save(report.result() !! "")
}
```

### A fallible task's result must be handled

Starting a fallible call as a statement drops its error unseen, which is
now an error, as it is for a direct call. That covers `.start()`,
`pool.start(...)` and `.detach()`. Keep the task and handle its result:

```nomen
// 0.17
async {
    Coroutine(save(0)).start()
}
// Error: The task's UnitResult<SaveError> result is discarded; keep the
//   Task and handle `.result()` (or `var _ = …` to ignore it)

// 0.18
async {
    var t = Coroutine(save(0)).start()
    match t.result() {
        case .ok -> Console.write_line("saved")
        case .fail(e) -> Console.write_line("not saved")
    }
}
```

### Nursery options use `=`, and race mode is gone

Nursery options are named arguments now, spelled with `=`. The race mode
is replaced by `Task.race`:

```nomen
// 0.17
async(timeout: 500) {
    Thread(work(1)).start()
}
// Error: Name a nursery option with '=': 'timeout = …'

async(mode: race) {
    Thread(from_cache(key)).start()
    Thread(from_db(key)).start()
}
// Error: A nursery has no 'mode' — race started tasks with
//   'Task.race(...)' instead

// 0.18
async(timeout = 500) {
    Thread(work(1)).start()
}

const page = async {
    let Task.race(Thread(from_cache(key)).start(), Thread(from_db(key)).start())
} !! ""
```

For tasks that return nothing, use `Task.race(...).wait()`.

### `start_on` is gone

`Coroutine(...).start_on(buf)` ran on a heap stack anyway. Use
`.start()`:

```nomen
// 0.17
var t = Coroutine(compute(41)).start_on(stack)
// Error: 'start_on' was removed — a coroutine always runs on its own
//   stack; use '.start()'

// 0.18
var t = Coroutine(compute(41)).start()
```

### `receive()` can fail

`Channel.receive()` returns `T ! ChannelError`:

```nomen
// 0.17
const v = ch.receive()
Console.write_line("\{v + 1}")
// Error: Type mismatch in operation: int (expected Result_int_ChannelError)

// 0.18
const v = ch.receive() !! 0
Console.write_line("\{v + 1}")
```

### Sending a string variable spells `mv`

A `Channel<string>` takes ownership of what it sends, like `List.push`. A
named string needs `mv` to move it in, or `.copy()` to keep it. A literal
needs neither:

```nomen
// 0.17
ch.send(name)
// Error: Missing 'mv' keyword for mv parameter 'value'

// 0.18
ch.send(name.copy())    // name is still usable
ch.send(mv name)        // name is moved
ch.send("literal")
```

### `accept()` can fail with `Cancelled`

`Tcp.accept` and `HttpServer.accept` return `… ! Cancelled`, so an accept
loop stops when its task is cancelled:

```nomen
// 0.17
var conn = server.accept()
if !conn.is_open() {
    break
}
// Error: Function not found: Result_HttpConnection_Cancelled.is_open

// 0.18
var conn = server.accept() !! break
if !conn.is_open() {
    break
}
```

### New error cases

A `match` that covers every case of one of these needs the new ones (or a
`case _`):

- `ProcessError.cancelled`
- `HttpRequestError.cancelled`
- `CryptoError.invalid_argument` and `CryptoError.not_authentic`

```nomen
// 0.17
return match e {
    case .not_found -> "no such program"
    ...
}
// Error: Non-exhaustive match: missing cases cancelled

// 0.18
return match e {
    case .not_found -> "no such program"
    ...
    case .cancelled -> "cancelled"
}
```

### `TaskRuntime`

`Task.pool_submit`, `Task.future_wait`, `future_result_uint64`,
`future_set_refs` and `future_release` are now `TaskRuntime.*`, with the
same signatures. `result_uint64()` is deprecated: `result()` returns the
task's own type.

### A signed value needs `as` to become unsigned

A signed value no longer converts to an unsigned type implicitly.
Literals and all-literal constants that fit still convert. Comparisons
need no `as`, because they compare values:

```nomen
// 0.17
func add = (uint64 total, int count, out uint64) {
    return total + count
}
// Error: Type mismatch in operation: cannot implicitly convert signed int
//   to unsigned uint64; use 'as uint64'

// 0.18
func add = (uint64 total, int count, out uint64) {
    return total + count as uint64
}
```

### Shifts wrap and float casts saturate

Two results change, now that both backends agree:

- A shift count is taken modulo the left operand's width: `(1 as int32)
  << 32` is `1` (it was `0`).
- A float-to-integer cast saturates at the target's range:
  `300.7 as uint8` is `255` (it was `44`), and `-5.5 as uint8` is `0`.

`const int c = 1 << 63` is negative, so `c` no longer converts to
`uint64`.

### Operators need a value

A call that returns `T?`, or a `?.` chain, may be null. Arithmetic,
ordering, negation and `!` on one are errors. Coalesce it first. `==`
and `!=` still work:

```nomen
// 0.17
const next = find(names, "ann") + 1
// Error: '+' needs a value, but the call may be null --> coalesce it first
//   with '??'

// 0.18
const next = (find(names, "ann") ?? 0) + 1
```

### A string read from a container is a borrow

The container accessors (`at`, `at_or`, `get`, `get_or_panic`, …) lend
the element instead of copying it. Changing the container invalidates
the borrow, so `.copy()` an element you need to keep:

```nomen
// 0.17
const first = names.at_or(0, "none")
names.push("more")
return first
// Error: Borrow 'first' was invalidated by a mutation of its owner of
//   'names'; re-fetch it after the mutation

// 0.18
const first = names.at_or(0, "none").copy()
names.push("more")
return first
```

### `T[]` fields need an `mv struct`

A `T[]` field with no length is a dynamic array that owns its buffer, so
it needs an `mv struct`. Spell `T[N]` for inline fixed-size storage:

```nomen
// 0.17
struct Samples {
    var int[] values
}
// Error: 'Samples' cannot be copyable — field 'values' owns heap memory
//   --> mark the struct `mv struct Samples`, or remove the field

// 0.18
mv struct Samples {
    var int[] values
}

struct Pixel {
    var uint8[4] rgba
}
```

### A hand-written `copy()` declares `Copyable`

An `mv struct` that writes its own `copy()` declares `: Copyable`, so the
compiler calls it when it copies the struct itself, as `Array.copy()`
does:

```nomen
// 0.17
mv struct Label {
    mv string text

    func copy = (self, out Label) {
        return Label(self.text.copy())
    }
}
// Error: 'Label' writes its own copy() but doesn't declare 'Copyable', so
//   copies the compiler makes (like Array.copy()) wouldn't call it -->
//   declare it 'mv struct Label: Copyable'

// 0.18
mv struct Label: Copyable {
    mv string text

    func copy = (self, out Label) {
        return Label(self.text.copy())
    }
}
```

### `Enumerable` takes an element type

`Enumerable` is `Enumerable<T>`, and its `at` bounds `i` by one of the
conformer's fields and lends the element:

```nomen
// 0.17
mv struct Shelf: Enumerable {
    ...
}
// Error: Trait 'Enumerable' expects 1 type argument(s) <T>, got none

// 0.18
mv struct Shelf: Enumerable<string> {
    mv List<string> books

    func at = (self, int i: i >= 0 && i < self.books.length, ref out string) {
        return self.books.at(i)
    }
}
```

### Changing a `readonly` field is declared

A function that changes a `readonly` field of `ref self` or of a `ref`
parameter says so in its `out` contract:

```nomen
// 0.17
pub func grow = (ref self) {
    self.size += 1
}
// Error: 'grow' changes readonly field 'self.size' without declaring it
//   --> add 'out: self.size = …' (or '+= k' / '-= k') to its signature

// 0.18
pub func grow = (ref self {}, out: self.size += 1) {
    self.size += 1
}
```

### System's marker trait names are reserved

A program can't declare a trait, struct or enum named like one of the
traits the compiler gives a meaning to: `Copyable`, `Enumerable`,
`Indexable`, `Hashable`, `Sendable` and the others listed in SPEC,
"Reserved Words". Rename it, or conform to System's trait:

```nomen
// 0.17
trait Copyable {
    func copy = (self, out #self)
}
// Error: 'Copyable' is reserved for System's 'Copyable' trait, which the
//   compiler gives a meaning — choose another name
```

## The short version

Three tweets plus a code sample.

**1.**

> Nomen 0.18 makes tasks structured: a started task belongs to its
> `async` block, which waits for it, or cancels it on an early exit or a
> timeout, along with every task it started. `async` blocks yield values,
> and `Task.race`, `Task.any` and `Task.all` combine tasks.

**2.**

> Channels grow up: `close()`, `for v of ch`, bounded `Channel<T>(n)`
> with back-pressure, and `ChannelSet` to wait on several at once.
> `Locked<T>` guards a value you reach only through `with(x) (ref v)`.
> And `Fiber` is now `Coroutine`, with 1 MB stacks that cost only the
> pages they touch.

**3.**

> 23 breaking changes, most of them a result you now handle because it
> can fail with `Cancelled`. Plus named arguments, encryption in
> `Crypto`, terminals, about 150 correctness fixes, and a faster backend:
> NEON loops, 20× faster float printing, and 7× faster string search.

**The one code sample:**

```nomen
import System

func from_cache = (string key, out string) => "cached \{key}"

func from_db = (string key, out string) {
    Time.sleep_ms(50)
    return "fresh \{key}"
}

func fetch_all = (Channel<string> pages) {
    for key of ["home", "about", "blog"] {
        const page = async(timeout = 500) {
            let Task.race(
                Thread(from_cache(key)).start(),
                Thread(from_db(key)).start(),
            )
        } !! "timed out"
        pages.send(mv page)
    }
    pages.close()
}

pub func main = () {
    const pages = Channel<string>(2)
    async {
        Coroutine(fetch_all(pages)).start()
        for page of pages {
            Console.write_line(page)
        }
    }
}
```
