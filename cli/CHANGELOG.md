# Changelog











































## 0.19.1
<sub>2026-12-31</sub>

-  *(patch)*
  Fix: a function's signature alone decides whether it can keep a task
  BREAKING: passing a task and an outer `ref` container to a function that doesn't store it is an error; drop the `ref` if it only reads
-  *(patch)* - Feat: trait bounds on functions and methods, `func same<T: Equatable>`
-  *(patch)*
  Feat: `Comparable`, a bound met by every type that `<` orders
  BREAKING: `Comparable` is a reserved type name; rename a type of your own that uses it
-  *(patch)* - Fix: `xs.at(i) < xs.at(i - 1)` on structs with `#op_cmp` proves its indexes
-  *(patch)* - Feat: warn when a `pub` generic compares an unbounded `T` with `<`
-  *(patch)* - Feat: a `Copyable` bound is met by every type that can be copied
-  *(patch)* - Feat: `<T: Hashable, Equatable>` is told to join its bounds with `+`
-  *(patch)* - Fix: strings destructured from a method's tuple are freed
-  *(patch)*
  Fix: tuples holding a copied string were misread or freed twice
  BREAKING: destructuring an owning tuple read from a list or map is an error; use `xs.at(i).copy()` or `ref e = xs.at(i)`
-  *(patch)* - Fix: on JS, casting an enum value to a case it isn't panics
-  *(patch)* - Fix: a panic on Linux arm64 prints its message
-  *(patch)* - Feat: panics print their file and line, or their caller's for a library panic
-  *(patch)* - Feat: a failed constraint says what is known and gives values that would break it
-  *(patch)*
  Feat: tests can expect a panic or a compile error, and one that checks nothing fails

  BREAKING: a test that runs no check now fails; add a `t.expect` or `t.equal` to it
-  *(patch)* - Feat: warn about a `.copy()` that is only read; `nomen check --fix` can drop it
-  *(patch)* - Fix: errors suggest borrowing or moving a value before copying it
-  *(patch)*
  Fix: a view of a global, or a check on it, ends at a wait where another task can change it
  BREAKING: code that kept one across a wait is an error; copy it before, or check again after
-  *(patch)*
  Fix: a generic can't empty its caller's variable by passing on a plain `T`
  BREAKING: such a generic used with an `mv struct` is an error; declare it `mv T x` and pass `mv x`
-  *(patch)*
  Fix: `begin().name` can't drop a value that must be finished
  BREAKING: reading or lending one where a call makes it is an error; keep it in a variable first
-  *(patch)*
  Fix: a written `#init`'s parameter isn't taken for the field of the same name
  BREAKING: a check that relied on it is an error; check the field after construction instead
-  *(patch)* - Feat: a field's constraint on a part of it (`xs: xs.length > 0`) is a fact where it is read
-  *(patch)*
  Fix: writing a field checks the constraints of the fields that name it (`hi: hi >= lo`)
  BREAKING: `r.lo = n` needs a guard; keep each write valid, or replace the value: `r = Range(a, b)`
  BREAKING: a trait must declare the same constraint to expose a `var` field that it names
  BREAKING: a call that shrinks a list a field is compared with (`self.xs.pop()`) needs a guard
-  *(patch)* - Fix: `!` works with `HttpError`, `FileError` and `DirectoryError`
-  *(patch)* - Feat: `main` can fail: `out ! E` prints the error and exits with status 1
-  *(patch)* - Feat: constraints look inside a value being made: `Pin(Point(3, 1))` for `at: at.x >= 0`
-  *(patch)* - Feat: a constraint between two fields (`hi: hi >= lo`) is a fact where they are read
-  *(patch)* - Fix: an `error` can have the name of a library type, like `Text`
-  *(patch)* - Fix: `return E.case` works when the error set has a `mv error`
-  *(patch)* - Fix: an error named `E` can be a task's error
-  *(patch)* - Feat: `!` passes a set of errors on into a larger set
-  *(patch)*
  Fix: `main` can't return a value
  BREAKING: `pub func main = (out int)` is an error; end with `Process.exit(code)` instead
-  *(patch)* - Fix: a check on one field (`p.i >= 1`) can't prove a read that uses another (`xs.at(p.j - 1)`)
-  *(patch)*
  Feat: `#init` can set the fields that a constraint compares in either order
  BREAKING: `#init` can't call a method that uses one of them before it has set both
-  *(patch)* - Feat: `i <= n` with `i != n` gives `i < n`, as after `if i == n { return }`
-  *(patch)* - Fix: passing an `Array<bool>` or `Array<int32>` field no longer crashes on arm64
-  *(patch)* - Fix: a generic call takes its type from an array element: `show(xs.at(i))`
-  *(patch)* - Fix: a `ref` parameter can follow a `type` parameter
-  *(patch)* - Fix: a struct field's default can be an array of structs on arm64
-  *(patch)* - Feat: JSON encodes and decodes `List<T>` and `Array<T>` fields, including nested ones
-  *(patch)* - Fix: elements of an array of owning structs are no longer freed twice
-  *(patch)* - Feat: `if p.i == 3` bounds the field `p.i`, as it does a variable
-  *(patch)* - Fix: a generic function's `List<T>` or `T[][]` parameter accepts lists of arrays and nested arrays
-  *(patch)* - Fix: on JS, a library generic can build a struct declared in a function
-  *(patch)* - Fix: arrays of same-named structs declared in two functions compile
-  *(patch)* - Fix: a `for` loop can go over a nested array returned by a call
-  *(patch)* - Fix: on arm64, `.length` of a row of structs in a nested array field is right
-  *(patch)* - Fix: a struct field can default to a nested array on arm64 and C
-  *(patch)* - Feat: `if p.i + 1 < xs.length` bounds the field `p.i`, as it does a variable
-  *(patch)* - Feat: a guard with room to spare (`i < xs.length - 1`) still proves `xs.at(i)` after a `pop`
-  *(patch)* - Feat: an `mv struct` with only plain fields has a `copy()`

## 0.19.0
<sub>2026-12-28</sub>

-  *(minor)* - Feat: source-level debugging (#line, DWARF, source maps, nomen debug, nomen test --debug)
-  *(minor)* - Feat: event handlers can be methods (btn.on_click(self.clicked)), registered anywhere
-  *(minor)* - Feat: `_ = expr` discards a value; discarded owned values are destroyed right after the statement
-  *(minor)* - Feat: `mv self` methods, `final func` finishers, and partial moves (`mv x.field`) of owned values
-  *(minor)*
  Fix: reject moving a borrowed value into an `mv` parameter; C no longer leaks a swapped-out field

  BREAKING: such a move no longer compiles; declare the source parameter `mv`, or pass `x.copy()`.
  BREAKING: a string from `xs.at(i)` can't be moved or captured by a closure; use `s.copy()`
  BREAKING: a method that changes `self` ends what it borrowed from `self`; read it before
-  *(minor)* - Feat: Math gains abs, min, max, clamp, rounding, trigonometry, pow, is_nan and more
-  *(minor)* - Feat: for [a, b] of pairs destructures each element
-  *(minor)* - Feat: List gains sort, sort_by, reverse, insert, index_of and clear
-  *(minor)* - Feat: for [key, value] of map, for x of set, and Map.keys, Map.values and Set.to_list
-  *(minor)* - Feat: `parse` and `parse_or_null` on every number type; null unless it is all one number
-  *(minor)*
  Fix: assigning to a plain loop item is an error for strings and structs too, as it was for ints
  BREAKING: `for x of xs { x = … }` no longer replaces a string or struct element; write `for ref x of xs`
-  *(minor)* - Feat: AArch64 builds for Linux (--arch aarch64 --platform linux, NOMEN_CC for cross builds)
-  *(minor)* - Feat: `--trace` times each function and counts its allocations, with Perfetto and flame graph output
-  *(minor)* - Feat: `init.argv` holds every program argument, not just the first 16
-  *(minor)*
  !Feat: System::Stream is split into System::IO (files) and System::Net (HTTP, TCP, TLS)
  BREAKING: replace `import System::Stream` with `import System::IO`, `import System::Net` or both
-  *(minor)*
  !Feat: Path, File.info/copy/append_all, Directory.create_all/remove_all/walk
  BREAKING: `Directory.list` returns a sorted `List<string>`, not one string with a name per line
-  *(minor)*
  !Fix: File's methods are snake_case, and report failed writes and reads of directories
  BREAKING: rename readAll, writeAll, readLine, writeLine, readChunk, writeChunk to read_all, write_all, …
  BREAKING: `read_all` on an open File reads on from the current position, not from the start
-  *(minor)*
  Fix: constraints on `out` are checked at each return, and `<=` bounds or wrapping sums prove no index
  BREAKING: `i + j < n` no longer proves `i + j >= 0`; write `i < n - j`, or guard `const k = i + j`
-  *(minor)*
  Fix: reject `#destroy` reading a `view` field, and a helper that relocks a lock its caller holds
  BREAKING: keep an owned copy of anything `#destroy` reads from a `view` field
-  *(minor)*
  Fix: constraints can't be lost by calling through a function value or a trait
  BREAKING: wrap a constrained function in one that checks; put a method's constraint on its trait
  BREAKING: `at` and `set` can't be called through `Indexable` or `Enumerable`: take a `List<T>`
-  *(minor)*
  Fix: catch borrows a loop invalidates, slices beside a `ref`, and stale facts about globals
  BREAKING: guard a `var` global again after a call that may change it, or copy it to a `const`
  BREAKING: a string, slice or element can't be passed beside a `ref` to what holds it; pass a copy
  BREAKING: moving a view's source, or changing any variable or field it may come from, ends it
  BREAKING: a method can't keep a `view` it was passed in `self`; set the field where its source is
  BREAKING: a closure can't capture a struct with `view` fields; capture an owned copy of the text
-  *(minor)* - Feat: generic calls infer a type from a lambda's result, as in map_all(sizes, (n) => n * 2)
-  *(minor)* - Feat: Duration, Instant and DateTime, with formatting, parsing, local time and Time.sleep
-  *(minor)* - Feat: warn when a `ref` parameter is only read and could be a plain one
-  *(minor)* - Feat: Queue, PriorityQueue and SortedMap
-  *(minor)*
  Fix: plain parameters, plain `self` and `const` locals can no longer be changed through their fields
  BREAKING: declare a parameter `ref` (or a method `ref self`) if it changes what it was passed
-  *(minor)* - Feat: `Gzip`, `Zlib` and `Deflate`
-  *(minor)* - Feat: `Csv` reads and writes comma-separated values
-  *(minor)* - Feat: `Logger`, and `Console.write_error` for standard error
-  *(minor)* - Feat: `Url` and `QueryParams`; `Http` sends queries, logins and IPv6 hosts correctly
-  *(minor)* - Feat: `Uuid`, random (`v4`) or in time order (`v7`)
-  *(minor)*
  Fix: constraints on variables, fields and `ref` parameters are proved at every write
  BREAKING: guard unknown values, match constraints across `ref`; no `%`, calls or `null` in them
  BREAKING: a trait has to declare the constraints its types put on its `var` fields
  BREAKING: a method can't be called on a field if it may break the field's constraint: use a copy
-  *(minor)*
  Fix: `nomen test` runs every test, and reports a test function it can't run
  BREAKING: in a `*.test.nm` file, rename a `pub test_…` helper that isn't a test, or drop its `pub`
-  *(minor)*
  Fix: a variable lent to a task by `ref` is that task's alone, and `ref int` tasks compile
  BREAKING: a second task or the block using it is rejected; use another `async` block or `Locked<T>`
-  *(minor)*
  Fix: changing a struct or enum `match` payload changes the matched value
  BREAKING: to change the payload of an element, bind it first (`ref x = xs.at(i)`), then match `x`
  BREAKING: read a payload before you replace the matched variable, not after
-  *(minor)*
  Feat: pass structs with `view` fields to functions, and return ones that borrow from arguments
  BREAKING: a method can't store a `view` it was passed in `self`; set the field at the call site
-  *(minor)*
  Feat: loop over your own `Iterable` types; `split` and the new `lines` give views without copying
  BREAKING: `split` returns a `TextSplit` of views, not a list; add `.to_list()` to index or keep it
-  *(minor)*
  Feat: parse numbers from a `view string`, look one up, or count it with `Map.add`
  Fix: a `view` field now works when its struct is declared after its use
-  *(minor)*
  Fix: a `mv enum` can't be used after `f(mv p)`
  BREAKING: pass `p.copy()` to keep using the enum after the call
-  *(minor)* - Feat: generic functions can return a nullable or an array through a function argument
-  *(minor)*
  Fix: a constraint on `self` is checked at every call
  BREAKING: guard calls such as `list.first()`, or use `at_or`, when the value may be empty
-  *(minor)*
  Fix: a call must prove a constraint like `b.length == a.length`, which was never checked
  BREAKING: guard such a call with `if b.length == a.length`, or put the constraint on the caller too
-  *(minor)*
  Fix: `at(xs, 0, drop(ref xs))` is rejected: a later argument may undo what a constraint relied on
  BREAKING: call the function that changes the list first, then check the index and pass the result
-  *(minor)* - Feat: `nomen check --json` for tools, and `--fix` to apply the fixes that are safe
-  *(minor)*
  Feat: binary search, loops that count down and `px.at(y * w + x)` now prove their indexes
  Feat: an index stored in a loop (`found = i`) keeps its bounds after the loop
  Feat: `i = (i + 1) % xs.length`, and a counter used after its loop, now prove as indexes
  BREAKING: `lo + (hi - lo) / 2` is only known to be below `hi` if `lo >= 0`; guard that too
-  *(minor)* - Feat: `t.equal(actual, expected)` in tests, showing both values when they differ
-  *(minor)*
  Feat: a field's constraint is known wherever it is read, so `var int pos: pos >= 0` proves an index
  BREAKING: your own `length`, `count`, `cap` or `size` may be negative: declare it with `>= 0`
-  *(minor)*
  Fix: reject reading a borrow of a box after it is replaced, or of a field after `mv … swap`
  BREAKING: read the borrow before the change, or borrow again after it
-  *(minor)* - Feat: `for mv x of list` takes a list's elements; lists can hold values that must be finished
-  *(minor)*
  Fix: check constrained fields in generic constructors, `#init` and `json_decode_into`
  Feat: add `field.accepts(obj, value)`, `.is_constrained` and `.copy(obj)` to `#for` over fields
  BREAKING: `#init` has to assign a field with no default on every path, before it is read
-  *(minor)*
  Fix: a container's `length` or `count` can't be set from outside, which let indexes out of bounds
  BREAKING: `xs.length = 0` is an error: use `clear`, `pop` or `push`
-  *(minor)* - Feat: `extend` works on every library type, and can name type parameters (`extend struct List<T>`)
-  *(minor)*
  Feat: only `ref self` can declare the fields it may replace, and `nomen format` removes other sets
  BREAKING: a `ref` parameter can't have a field set; make the function a method to keep borrows alive
-  *(minor)* - Feat: `BigInt` has `+`, `-`, `*`, `/`, `%`, `==` and `!=`
-  *(minor)* - Feat: named constrained types, `type Month = uint8: self >= 1 && self <= 12`, and `List<Month>`
-  *(minor)* - Feat: a `match` that covers a constrained integer's range needs no `case _`
-  *(minor)*
  Fix: no value is left unset: not a result, a struct made field by field, or a field in `#init`
  BREAKING: a function with a result must return on every path
  BREAKING: make a struct with its constructor, not `var P p` and then one field at a time
-  *(minor)* - Feat: warn when two tasks may write the same global at the same time
-  *(minor)*
  Fix: `#switch` takes `case _` as its catch-all, like `switch` and `match`
  BREAKING: `#switch { ... } else { ... }` is an error; write the `else` as a last `case _ { ... }`
-  *(minor)*
  Fix: a global can't be used before it is set

  BREAKING: a call that runs before a global it uses is set is an error; declare the global above it
-  *(minor)*
  Feat: a constraint on a trait's field is a fact when the field is read through the trait
  BREAKING: a type's field needs the constraint that its trait gives the field
-  *(minor)* - Feat: `view t = page.title` borrows a whole string from a field or variable, with no copy
-  *(patch)* - Fix: aarch64 foreign calls pass several or mixed float arguments in float registers
-  *(patch)* - Fix: aarch64 returns a computed float? intact, and f() ?? x reads a bool? right
-  *(patch)* - Fix: a lambda body starting with a parenthesis, like (a) => (a + 1) * 2, parses whole
-  *(patch)* - Fix: macOS console programs no longer load AppKit, so small ones launch about twice as fast
-  *(patch)* - Fix: the C backend can call a `foreign func` that no header it includes declares
-  *(patch)*
  Fix: `if xs.length < 3 { return }` and `i == 0 || xs.at(i - 1)` now prove the index is in range
  Fix: `if start < i` also proves `i > start`, so `text.slice(start, i)` needs no second check
-  *(patch)* - Fix: C builds for Linux that use files or processes compile
-  *(patch)* - Fix: reading a `Box` through a plain parameter no longer makes it read-only everywhere else
-  *(patch)* - Fix: reading a field from a type, like Circle.sides, is a clear error, not a failed build
-  *(patch)* - Fix: faster loops over strings and fixed-size arrays, on both native backends
-  *(patch)* - Fix: C builds can call a method on an operator's result, as in (a + b).length()
-  *(patch)* - Fix: JS runs `!self.method()` in generic structs, and reads LinkedList and Tree loop items
-  *(patch)* - Fix: `map.set` with a struct key and a value built in the call compiles in C
-  *(patch)* - Fix: chained string calls on a loop item compile in C
-  *(patch)* - Fix: a private function inside a file-scope `#if` can be called from its own file
-  *(patch)* - Fix: JS runs `char.is_digit` and the like, and `Map([key, value])` with pairs
-  *(patch)* - Fix: `Map(["key", "value"])` with one pair works out its types
-  *(patch)* - Fix: aarch64 compiles methods with variadic parameters, and keeps both halves of a pair
-  *(patch)* - Fix: a variadic call leaves the strings you pass usable and frees the ones it builds
-  *(patch)* - Fix: names can match C's (`div`, `puts`, `stat`, `errno`) or start with `_nomen_`
-  *(patch)* - Fix: file-scope strings, enums, arrays and structs can be computed by calls and branches
-  *(patch)* - Fix: `if` values work in compound assignments in C and as arguments of overloaded functions
-  *(patch)* - Fix: `nomen docs` lists the methods of an enum with it
-  *(patch)* - Fix: JS `List.set_or_panic` and `remove_at_or_panic` panic on a bad index
-  *(patch)* - Fix: `for x of result !! fallback` compiles
-  *(patch)* - Fix: a lambda inside a lambda can capture numbers, strings and plain structs from outside both
-  *(patch)* - Fix: aarch64 programs keep buffered output when they panic
-  *(patch)* - Fix: names `unix` and `linux` compile in C on Linux
-  *(patch)* - Fix: C builds of a `view string` variable that starts as a literal, or as one in a branch
-  *(patch)* - Fix: programs build faster, GUI ones most of all, as unused library functions are dropped early
-  *(patch)* - Fix: a GUI program can have types named like the ones in Apple's headers (`Point`, `Marker`)
-  *(patch)* - Fix: format a float to fixed decimals (`\{x:.2}`) 2 to 4 times faster
-  *(patch)* - Fix: values of `if`/`match` arms and `&&`/`||` operands run left to right in C builds
-  *(patch)* - Fix: append interpolated text to a `StringBuilder` without building a string first
-  *(patch)* - Fix: faster `&&`/`||` values, methods returning structs and register use on ARM
-  *(patch)* - Fix: `char_code_at_or_panic` works on the JS backend
-  *(patch)* - Fix: negative `int8`/`int16`/`int32` array elements keep their sign in arm64 builds
-  *(patch)* - Fix: aarch64: a tuple built from a call, as in `[take(), 4]`, no longer frees its result twice
-  *(patch)* - Fix: faster `Map` and `Set`: 8 slots checked at a time, and one allocation per table
-  *(patch)* - Fix: `remove` on a map or set of structs could clear memory past the slot on ARM
-  *(patch)* - Fix: `const x = x.next()` in an inner scope reads the outer `x`, not the new one
-  *(patch)* - Fix: C: an Array and a List can share a name in sibling scopes
-  *(patch)* - Fix: aarch64: a global can be named like an instruction (`b`, `add`, `ret`)
-  *(patch)* - Fix: the editor grammar accepts variables named `checked`
-  *(patch)* - Fix: aarch64: constructing a struct from two `mv enum` values no longer crashes
-  *(patch)* - Fix: C: calls of function parameters and arrow lambdas compile as statements
-  *(patch)* - Fix: C: a `ref` argument's change is seen by later arguments in the same expression
-  *(patch)* - Fix: destructuring a returned tuple no longer runs an extra `#destroy`
-  *(patch)*
  Fix: `xs.at(5 - i)` is no longer accepted because `i` is in range
  BREAKING: guard the result itself, such as `const j = 5 - i`, then `if j >= 0 && j < xs.length`
-  *(patch)*
  Fix: a guard on one field no longer proves a constraint on another
  BREAKING: check the field the constraint names: `if q.a < 10` before a call that needs `p.a < 10`
-  *(patch)* - Fix: out-of-range nodes and edges in `Graph`, `Tree` and `LinkedList` links panic
-  *(patch)* - Fix: `nomen test` runs files with tests in an unselected `#if` arm
-  *(patch)* - Fix: JS: left-aligned decimals, as in `\{x:<8.1}`, no longer throw
-  *(patch)*
  Fix: a list changed in one branch, or `a % n` of a negative `a`, no longer proves an index
  BREAKING: guard an index again after a branch that changes its list, and check `a >= 0` for `a % n`
-  *(patch)* - Fix: a growing map no longer destroys the `Box`, trait and `#destroy` values it holds
-  *(patch)* - Fix: the editor only re-checks files a change can affect, and checks them faster
-  *(patch)* - Fix: a generic call can infer its type from an enum case, as in `same(Color.red, c)`
-  *(patch)* - Fix: a rare crash when a coroutine waits for a cancelled task that is slow to stop
-  *(patch)* - Fix: a `view string` in an array literal: a C build error, and a bad free on aarch64
-  *(patch)* - Fix: `nomen docs` left out generic methods, and is much faster
-  *(patch)* - Fix: changes in an `if a >= 1 { ... }` body could be ignored, allowing an unchecked index
-  *(patch)* - Fix: reject waiting for a task that needs a lock the surrounding `with` holds
-  *(patch)* - Fix: a program with sleeping or waiting tasks no longer exits as deadlocked on a busy machine
-  *(patch)* - Fix: closing an HTTPS client connection frees it before returning, not some time after
-  *(patch)* - Fix: short StableLists use far less memory, and typed JSON decoding is up to twice as fast
-  *(patch)*
  Fix: a call that declares an effect on one field no longer keeps facts about the others
  BREAKING: guard again after such a call, declare the other effect, or make the field `readonly`
-  *(patch)* - Fix: dividing by a field needs a guard on that field, after any call that may change it
-  *(patch)* - Fix: faster arm64 programs: fewer bounds checks, structs copied inline, quicker `% 2^k`
-  *(patch)* - Fix: a failed guard bounds both of its sides, and setting one field keeps facts about the others
-  *(patch)* - Fix: arm64 programs no longer mix up float array values from one pass of a loop to the next
-  *(patch)* - Fix: arm64 vector loops no longer overwrite floats their function or its caller is keeping
-  *(patch)* - Fix: `swap` can't write a `const` or `readonly` field, and a generic struct can write its own
-  *(patch)* - Fix: on JS, `BigInt` could not compare numbers or compute past 64 bits
-  *(patch)* - Fix: `a = b.add(a)` on an owning type could free `a` before reading it; operators on them leaked
-  *(patch)* - Fix: `LinkedList.set_next` and `set_previous` panic on a node that does not exist
-  *(patch)* - Fix: an escape such as `\n` counted as two bytes, so `at` could read past a string's end
-  *(patch)* - Fix: a guard such as `x > 3` on a float no longer proves `x >= 4`
-  *(patch)* - Fix: a tuple's `view` is tied to its source, and one beside a number is built correctly
-  *(patch)* - Fix: `as` no longer turns a `List<uint8>` into a `List<int>`
-  *(patch)* - Fix: a struct with a field like `int?[3]` builds on the C backend
-  *(patch)* - Fix: `Map.get` and `Set.get` give a zero for a missing key on JS, as elsewhere
-  *(patch)* - Fix: a file-scope `var int[2] xs` without a value links when functions use it
-  *(patch)* - Fix: on aarch64, a variable named like an enum no longer reads as the enum
-  *(patch)* - Fix: on C, calling a function that a local variable hides now compiles
-  *(patch)* - Fix: on JS, a trait's default methods work, and so do library types that `extend` gives a trait
-  *(patch)* - Fix: a task started after a coroutine waited could get the wrong parent, or crash
-  *(patch)*
  Fix: `x < 0.0` being false no longer proves `x >= 0.0`, since `x` may be NaN
  BREAKING: a float guard that exits has to be written `if !(x >= 0.0) { return }`
-  *(patch)* - Fix: a borrow from a method that returns a field lasts while other fields change
-  *(patch)* - Fix: a new variable with the name of a moved one no longer counts as moved
-  *(patch)*
  Fix: `var ref x = r.pos` on a number is an error, not a silent copy
  BREAKING: write to the field itself (`r.pos = 1`), or drop the `ref` to keep a copy
-  *(patch)* - Fix: a slice end that is valid for some values is "cannot be verified", not "not satisfied"
-  *(patch)* - Fix: on Linux, coroutines that wait on sockets or processes, and tasks on aarch64, no longer crash
-  *(patch)* - Fix: C panics print to stderr, and a `%` in the message no longer crashes the program
-  *(patch)* - Fix: aarch64 panics could print another panic's message, or the wrong number of bytes

## 0.18.2
<sub>2026-12-24</sub>

-  *(patch)*
  Fix: a `mv T[]` parameter owns its array, like `mv Array<T>`, so it can be returned or moved on

  BREAKING: a fixed-size array of strings or owning structs can't be passed to one. Pass `xs.copy()`.
-  *(patch)* - Feat: struct fields can be trait-typed (`mv Speaker pet`); `List<Trait>` fields build on C
-  *(patch)* - Fix: aarch64 no longer frees an `mv` struct twice when moved into a task inside an `async` block
-  *(patch)* - Fix: `s.f?.m()` no longer errors "may be null" when the field `s.f` was set to `null`
-  *(patch)* - Fix: trait-declared fields read or written through a trait-typed value find the conformer's field
-  *(patch)* - Fix: index proofs follow `x < s.length` to `s.slice(x, x + 1)`, `x < E - d` and `x <= v < E`
-  *(patch)*
  Fix: index proofs no longer use a value a match arm, a skipped switch or a ref call replaced
  BREAKING: an index proved only by such a stale value is an error; guard the access
-  *(patch)*
  Fix: a loop body no longer trusts facts that only its first pass keeps
  BREAKING: an index proved by a variable's value before the loop is an error; bound it in the loop
-  *(patch)*
  Fix: a variable set to null in a branch, loop pass or nullable call may be null after it
  BREAKING: reading through it without a check is an error; test it for null, or use `?.` or `??`
-  *(patch)* - Fix: Keep float totals and small arrays in registers in loops, and work on x and y in pairs
-  *(patch)* - Fix: keep a field's default when the JSON value is of another kind
-  *(patch)* - Fix: crash when an async value's result, or a returned `r !! x` or match, holds an owning struct
-  *(patch)* - Fix: `#for`-generated types keep methods and field types, and `nomen format` keeps `#{x}_y` whole
-  *(patch)* - Feat: `#{...}` splices go anywhere a type can, so a `#for` can generate typed containers
-  *(patch)* - Fix: `nomen test` couldn't link a `foreign func` that System also declares
-  *(patch)* - Fix: `nomen test` couldn't link a library generic over a System struct (aarch64)
-  *(patch)*
  Fix: binding a returned `T[]` to a second name is an error, like any heap array

  BREAKING: `var q = make(); var w = q` no longer copies. Write `mv q` or `q.copy()`.
-  *(patch)* - Fix: function values take structs, traits and `ref` arguments, and return generic structs
-  *(patch)* - Fix: `META.types_with` handles same-named structs in different functions
-  *(patch)* - Feat: `Signal`, `FileLock`, `Process.exit`, `File.set_mode`, `Env.erase` and terminal checks
-  *(patch)* - Fix: `nomen test` could split a library variable in two when a call was inlined (aarch64)
-  *(patch)* - Fix: a function value called with a `ref string` and more arguments read them wrong (aarch64)
-  *(patch)*
  Fix: taking an owned value out of a named result no longer frees it twice

  BREAKING: `r !! x`, `r!` and a match arm that moves the value need `mv r` when the value is move-only.
-  *(patch)*
  Fix: function values take nullable and `mv` parameters, and return nullables, on every backend

  BREAKING: a function value must match its type in which parameters are nullable or `mv`.
-  *(patch)* - Fix: `+=` on a string field through a trait-typed value no longer leaks (C)
-  *(patch)* - Fix: a `foreign func` can take a `uint64` size as well as an address (C)
-  *(patch)* - Fix: a string replaced through a `ref` parameter is freed by every kind of call and store
-  *(patch)* - Fix: `List<T ! E>` takes results, and an error inside another enum is copied and freed with it
-  *(patch)* - Fix: `??` on a nullable struct variable no longer crashes; a `mv struct` one needs `mv`
-  *(patch)* - Fix: nullable struct variables and fields keep their null when returned or copied (aarch64)
-  *(patch)* - Fix: free a struct made only for a field read or a null test, as in `f() == null`.
-  *(patch)* - Fix: a file-scope `var` can be nullable, start from a call, be an `int8` or have a float `+=`
-  *(patch)* - Fix: an `if`/`switch`/`match` with a `null` arm gives a nullable value, not 0 or a type error
-  *(patch)* - Fix: a `mv struct` moved on only some paths is freed on the others.
-  *(patch)* - Fix: reassigning a struct in a function that returns one no longer overwrites the stack (aarch64)
-  *(patch)*
  Fix: giving a `ref T[]` parameter a whole new array is an error, not a silent no-op

  BREAKING: `s = [9]` on such a parameter no longer compiles; use `s.set(i, value)` or return the array.
-  *(patch)* - Fix: a `ref` argument of a constructor reaches the caller's variable (aarch64)
-  *(patch)* - Fix: `mv s swap x` works on `ref` parameters, `T?` values and enums, without leaks or double frees
-  *(patch)* - Fix: `(f() !! 3) ?? 7` compiles when `f` returns `int? ! E` (C)
-  *(patch)* - Fix: passing `null` for two parameters is no longer reported as aliasing
-  *(patch)* - Fix: `return mv x` from an `out T ! E` function no longer reads freed memory
-  *(patch)* - Fix: `return if`, `match` and `switch` work from an `out T ! E` function, number literals included
-  *(patch)*
  Fix: `null` stored through a `ref T?` parameter reaches the caller

  BREAKING: passing a variable not declared `T?` to one that may be set to null is an error.
-  *(patch)* - Fix: assigning an inline `if` to an `int8`-to-`int32` variable no longer writes past it (aarch64)
-  *(patch)* - Feat: `Window.close_pending` is public, so a hand-written event loop can handle the close button

## 0.18.1
<sub>2026-12-23</sub>

-  *(patch)* - Fix: AArch64 loop slot promotion handles interleaved large-frame staging moves
-  *(patch)* - Fix: float compound assignments build call-free RHS in d-register temps
-  *(patch)* - Fix: direct calls to narrow-result foreign functions on aarch64
-  *(patch)* - Fix: string literals stored in owning slots share bytes instead of copying
-  *(patch)* - Fix: drop the vtable word from non-owning nullable generic wrappers
-  *(patch)* - Fix: gate enclosing loops off vector pin pool
-  *(patch)* - Fix: zero array literals store xzr pairs
-  *(patch)* - Fix: a while loop with a break no longer proves its negated condition after the loop
-  *(patch)* - Feat: nomen test links one cached System object across files
-  *(patch)* - Feat: aarch64 stp peephole for adjacent stores
-  *(patch)* - Feat: every error and warning has a stable code, linked to its entry on nomenlang.dev/errors
-  *(patch)* - Fix: faster compiles: generic System types are instantiated once and only called methods checked
-  *(patch)* - Fix: on aarch64, Array.with fills a zeroed or one-byte array with one memset instead of a loop
-  *(patch)* - Fix: sb.append(i - k) and other arithmetic arguments pick the int overload, not char
-  *(patch)* - Fix: indexing an Array or string with [i] in safe code now says to use .at(i) or .at_or_panic(i)
-  *(patch)* - Fix: after while j < N; j += 1, the counter is known to be at most N, so it can index after the loop
-  *(patch)* - Fix: a Buffer every loop path re-allocates to the same size keeps its known capacity after the loop
-  *(patch)* - Fix: a task running a function named like a C library function (log, sqrt) links on aarch64
-  *(patch)* - Fix: a generic struct's ref out method can return an element or a parameter for an owning T
-  *(patch)* - Fix: a guard like if base + n > xs.length { return } proves xs.at(base + k) for k < n
-  *(patch)* - Feat: ChannelSet.add(ch), and generic methods on System structs link in split builds
-  *(patch)* - Fix: copying a StableList of Boxes or a Map of arrays gives independent elements, not shared ones
-  *(patch)* - Fix: Map.get for a missing key returns a zero struct on aarch64 instead of garbage
-  *(patch)* - Fix: an undeclared type argument, as in List<Nope>(), is an error
-  *(patch)* - Fix: binding a nullable enum with payloads without a ?? fallback is an error, not a broken build
-  *(patch)*
  Fix: f(ref a, a) and f(ref b, b.items) are errors when the call could free what it borrows
  BREAKING: such calls used to compile; pass a copy, or declare the fields the ref parameter displaces
-  *(patch)* - Feat: inline `List.set` and load float elements directly on aarch64
-  *(patch)* - Fix: tasks can return arrays and nullables, and an unread List or array result is freed
-  *(patch)* - Feat: faster `uint32` arithmetic and rotates on aarch64 (MD5 runs 1.8x as fast)
-  *(patch)* - Fix: a detached task no longer writes its result to freed memory
-  *(patch)* - Fix: calls inside `switch` expressions and range bounds could fail to build or lose a variable
-  *(patch)* - Fix: wrong results from some 32-bit arithmetic with literals or reassigned `int32` variables
-  *(patch)* - Fix: reading a nested array from a field or through `!!` no longer crashes on aarch64
-  *(patch)* - Fix: `x + f(ref x)` and `g(x, f(ref x))` read `x` before the call, as left to right requires
-  *(patch)* - Fix: `s + "x"` used the old value of a string changed inside a block or through `ref`
-  *(patch)* - Fix: wrong values on aarch64 after a string was freed or a nested `f(g(ref x))` wrote `x`
-  *(patch)* - Fix: a `const` assigned after its declaration crashed on the JS target
-  *(patch)* - Fix: a `switch` ran the calls in later cases before testing the earlier ones
-  *(patch)* - Fix: a C build leaked the string in `return [word(), make_struct()]`
-  *(patch)* - Fix: aarch64 leaked a string used by a nested `if` inside an arm, as in `-> 1 + (if …)`
-  *(patch)* - Fix: `x as uint8` of a wider variable could keep its high bits on aarch64
-  *(patch)* - Fix: `-> (a + b) * c` ended the arm at the closing parenthesis
-  *(patch)* - Fix: named arguments run in the order written
-  *(patch)* - Fix: `[ .. variable, x = y ]` gave `undefined` on the JS target
-  *(patch)* - Fix: a C build crashed after `[ .. mv a, x = y ]` by freeing `a` twice
-  *(patch)* - Fix: the base of `[ .. base, x = y ]` runs before the overrides
-  *(patch)* - Fix: struct values made in a `while` condition no longer leak or fail to build
-  *(patch)* - Fix: a method's receiver runs before its arguments
-  *(patch)* - Fix: a loop update's arguments (`while c; x = f(x + 1)`) are read after the body
-  *(patch)* - Fix: aarch64 loops over several lists up to 2.5x faster (one bounds test, fewer loads)
-  *(patch)* - Fix: aarch64 loops compute array addresses and constants once (edit distance 15% faster)
-  *(patch)* - Fix: a `Box` made in a `while` condition no longer leaks
-  *(patch)* - Fix: the operands `?.`, `??`, `&&` and `||` skip no longer run their arguments or receivers
-  *(patch)* - Fix: C builds test a loop's several list bounds as one (graph walks 14% faster)
-  *(patch)* - Fix: aarch64 list pushes with room to spare skip the stack frame
-  *(patch)* - Fix: aarch64 functions that make no calls save fewer registers (float to text 9% faster)
-  *(patch)* - Fix: parsing and writing a JsonTree is 10% faster, and small StableLists skip clearing unused slots
-  *(patch)* - Fix: leaks from an array `??` fallback, and from an array call compared with `null`
-  *(patch)* - Fix: a string made by an `if`, `match` or `switch` inside an expression leaking
-  *(patch)* - Fix: arrays made in a `while` condition leaking, or (in C) built only once
-  *(patch)* - Fix: aarch64 builds drop frame slots that nothing reads
-  *(patch)* - Fix: aarch64 loops keep vector arrays they carry in registers and splat invariant scalars once
-  *(patch)* - Fix: builds skip the weak-handle check on destroy when a program makes no weak handles
-  *(patch)* - Fix: `break` and `continue` leaking a loop body's arrays, tuples and closures
-  *(patch)* - Fix: a `string?` from an `if` or `match` arm leaking, or not compiling in C
-  *(patch)* - Fix: leaks and crashes in arrays from `if`/`match` arms, and reassigning a `string[]` call result
-  *(patch)* - Fix: C builds failing on a loop statement mixing call arguments with `||`, `if` or `match`
-  *(patch)* - Fix: C builds failing on an unparenthesised `if`, `match` or `switch` used as an operand
-  *(patch)* - Fix: tuples can hold arrays, and `Task.all` takes tasks that return arrays or nullables
-  *(patch)* - Fix: generic functions take array and call-result arguments, and can use an array's methods
-  *(patch)* - Fix: `Task.all` works on the JS backend
-  *(patch)* - Fix: aarch64 builds divide by power-of-two and `const` divisors with shifts and multiplies
-  *(patch)* - Fix: aarch64 range loops keep their counter and bound in registers, calls or not
-  *(patch)* - Fix: aarch64 builds copy 24- to 48-byte list elements without calling memcpy
-  *(patch)* - Fix: aarch64 builds divide values known to be non-negative with the cheaper unsigned shifts
-  *(patch)* - Fix: Map and Set lookups and removals do less work per slot, about 5% faster in C lru
-  *(patch)* - Fix: aarch64 loops that skip their body on many iterations take one jump each, not two
-  *(patch)* - Fix: aarch64 float copies between containers skip a stack round trip
-  *(patch)* - Fix: aarch64 functions that end by freeing jump to the free instead of calling it
-  *(patch)* - Fix: aarch64 integer array loops that read a temporary twice could store wrong values
-  *(patch)* - Fix: aarch64 vectorises loops over five arrays, and with up to eight temporaries
-  *(patch)* - Fix: aarch64 loops that push to a list keep its length and buffer in registers
-  *(patch)* - Fix: aarch64 list and array loops run several elements at a time, with `if`s and integer totals
-  *(patch)* - Fix: aarch64 loops add up the unchanging part of an integer sum once
-  *(patch)* - Fix: aarch64 vector loops keep variables that are read after the loop
-  *(patch)* - Fix: C builds accept a string comparison after `&&` within `||`, as in `a || b && x.s < y.s`
-  *(patch)* - Fix: string `==`, `hash`, `to_lowercase` and `to_uppercase` are faster, most of all on short text
-  *(patch)* - Fix: pushing a new or moved string onto a list no longer copies it, so `split` is faster too
-  *(patch)* - Fix: pushing a call's result through a `ref` binding no longer crashes or fails to build
-  *(patch)* - Fix: aarch64 keeps strings and results in registers across calls in more loops
-  *(patch)* - Fix: aarch64 functions save fewer registers, even across calls to small ones, and use less stack
-  *(patch)* - Fix: index_of and split are faster with a one-byte needle, most of all when matches are close
-  *(patch)* - Fix: aarch64 loops no longer slow down where they cross a 4 KB boundary
-  *(patch)* - Fix: parse_int reads all 64 bits on the C backend, and is faster
-  *(patch)* - Fix: split sizes its list up front, up to 12% faster on CSV text
-  *(patch)* - Fix: char fields with a default value build on aarch64
-  *(patch)* - Fix: Console.write is about twice as fast
-  *(patch)* - Fix: string `hash` spreads similar keys better; its values differ from earlier releases
-  *(patch)* - Fix: programs that make many strings are faster on macOS, and by the same amount in every build
-  *(patch)* - Fix: aarch64 locals no longer get lost when a `return` or a loop condition calls functions

## 0.18.0
<sub>2026-12-17</sub>

-  *(minor)*
  !Feat: rename Fiber to Coroutine, so the lightweight spawn reads apart from Thread
  BREAKING: Fiber is now Coroutine (Coroutine(f(x)).start(), Coroutine.yield(), is_coroutine())
-  *(minor)*
  !Feat: fallible tasks build on aarch64; dropping or never reading a task's error is an error
  BREAKING: a statement .start(), pool.start(...) or .detach() of a fallible call is now an error
-  *(minor)*
  !Feat: Channel.close(), for-of over a Channel, and receive() returns T ! ChannelError

  BREAKING: Channel.receive() returns T ! ChannelError — handle it with `!! fallback`, `!` or `match`
-  *(minor)* - Feat: Channel<T>(capacity) bounds a channel, and send waits while it is full
-  *(minor)* - Feat: ChannelSet waits on several channels (set.wait, set.wait_for); Channel.receive_for(ms)
-  *(minor)*
  !Feat: Task's runtime hooks move to TaskRuntime, and result_uint64 is deprecated

  BREAKING: Task.pool_submit / Task.future_wait / future_result_uint64 / future_set_refs / future_release are now TaskRuntime.* (same signatures)
-  *(minor)*
  !Feat: Coroutine.start_on(buf) is removed — it ran on a heap stack anyway

  BREAKING: Coroutine(...).start_on(buf) is now an error; use Coroutine(...).start()
-  *(minor)* - Feat: a coroutine that overflows its stack stops with an error instead of corrupting memory
-  *(minor)*
  !Feat: named arguments in calls (f(1, unit = "box")); nursery options are named with '=' too

  BREAKING: `async(timeout: 500)` and `Nursery(timeout: …)` are now spelled with `=`: `async(timeout = 500)`
-  *(minor)* - Feat: Time.sleep_ms parks a coroutine instead of blocking its worker, and ends early when cancelled
-  *(minor)* - Feat: coroutine stacks are 1 MB, using memory only for touched pages; Coroutine.set_stack_size(kb)
-  *(minor)*
  !Feat: Process waits park coroutines; a cancelled wait kills output/status children
  BREAKING: ProcessError has a new `cancelled` case — an exhaustive match on it needs one too
-  *(minor)* - Feat: lift Linux's ~32k live-coroutine cap; stacks past the guard budget come from slabs
-  *(minor)*
  Feat: declare length effects in `out` contracts (`out: self.length += 1`) to keep callers' bounds

  BREAKING: a function that changes a readonly field of `ref self` or a `ref` parameter must declare it (`out: self.count += 1`)
-  *(minor)* - Feat: Regex.compile/compile_ci return a reusable CompiledRegex; anchored patterns try position 0 only
-  *(minor)* - Feat: Channel<Box<T>>; fix `!!` on a fallible Box (aarch64) and `id` constructor params (C)
-  *(minor)* - Feat: a cancelled task that never stops is reported by name instead of hanging what waits for it
-  *(minor)*
  !Feat: Task.result() returns T ! Cancelled; Task.check_cancelled()! and Task.sleep_ms()! stop loops
  BREAKING: handle result() like any Result: `t.result() !! fallback`, `t.result()!`, or a match
-  *(minor)* - Feat: warn about while loops in tasks that never check for cancellation
-  *(minor)* - Feat: errors inside a generic body add a note naming the call that instantiated it (`T = Cat`)
-  *(minor)*
  !Feat: `ref out T` lends a result; plain `out T` is always owned, whatever the method is named

  BREAKING: string element reads (`at`, `get`, `get_or_panic`, …) are borrows invalidated by a mutation of their container: `.copy()` one to keep it
-  *(minor)*
  !Fix: operators need a value: a nullable call or `?.` chain must be coalesced first

  BREAKING: `find(k) + 1`, `a?.n > 1`, `-a?.n` and `!a?.ok` are errors: write `(find(k) ?? 0) + 1`; `==`/`!=` still work
-  *(minor)*
  !Fix: a `T[]` struct field is a dynamic `Array<T>`, and its literal default builds an owned buffer

  BREAKING: a `T[]` field (no length) needs an `mv struct`; spell `T[N]` for inline fixed-size storage
-  *(minor)* - Feat: an `out.length == …` contract over its arguments' lengths gives a call's result a known length
-  *(minor)*
  !Feat: `for x of` iterates elements of any `Enumerable<T>`, like LinkedList, Tree, Graph

  BREAKING: `Enumerable` is `Enumerable<T>` and needs `at(self, int i: i < self.count, ref out T)`
-  *(minor)*
  !Fix: `Channel<string>.send` takes an owned string variable with `mv`, like `List.push`

  BREAKING: sending an owned string variable needs `send(mv s)`, or `send(s.copy())` to keep it
-  *(minor)* - Feat: `out int: out == self.count` makes a call like `ll.length()` prove bounds on that field
-  *(minor)*
  !Feat: `Copyable` trait marks the `copy()` the compiler calls for an `mv struct`'s deep copies

  BREAKING: an `mv struct` that writes its own `copy()` must declare `: Copyable`
-  *(minor)* - Feat: `Indexable<T>` trait (`at`, `set`, `set_or_panic`), and `StableList.set_or_panic`
-  *(minor)* - Feat: terminals — Process.spawn_pty, System::Term, TerminalView, Canvas, Font, Clipboard, watch_fd
-  *(minor)* - Feat: `for ref x of` a List, StableList, LinkedList, Tree or Graph borrows each element in place
-  *(minor)*
  !Feat: Tcp.accept and HttpServer.accept fail with Cancelled; read_request gains .cancelled
  BREAKING: handle accept()'s result (`server.accept() !! break`) and add `.cancelled` to exhaustive HttpRequestError matches
-  *(minor)* - Feat: a `StableList` of self-handling rows dispatches GUI events to each row, like a `List`
-  *(minor)* - Feat: `Map.get_or_insert(k, () => v)` looks up a key in one probe, building the value only on a miss
-  *(minor)* - Feat: bounds proofs for `x % n`, `x & m`, `n / 2`, midpoints, reverse indexes and equal-length guards
-  *(minor)* - Feat: Locked<T> guards a value, reached with `with(x) (ref v) { … }`; `with(mu) { … }` locks a Mutex
-  *(minor)*
  !Feat: Crypto adds (X)ChaCha20Poly1305, Scrypt, PBKDF2 and SecureRandom; Console.read_password

  BREAKING: CryptoError gains `invalid_argument` and `not_authentic`; add them to exhaustive matches
-  *(minor)* - Feat: add BigInt.pow_to and BigInt.to_string (divide-and-conquer decimal conversion)
-  *(minor)*
  !Fix: signed values no longer convert to unsigned implicitly; shift counts take any integer type

  BREAKING: a signed value needs `as` to become unsigned (`total + count as uint64`), comparisons included; literals and all-literal constants that fit still convert
-  *(minor)*
  !Fix: shift counts wrap at the operand's width; float-to-int casts saturate at the target range

  BREAKING: `int32 << 32` is now unchanged (was 0) and `300.7 as uint8` is 255 (was 44); `const int c = 1 << 63` is negative, so `c` no longer converts to `uint64`
-  *(minor)* - Feat: a signed and an unsigned integer compare by value, with no `as` (`-1 < size` is true)
-  *(minor)*
  !Feat: leaving an `async` block early (`return`, `!`, `break`, `continue`) cancels its tasks

  BREAKING: a task still running when the block is left early is cancelled instead of awaited; read its result first
-  *(minor)* - Feat: errors name the Nomen form for fn, let x =, ? :, ++, :=, C-style for, nil and this
-  *(minor)* - Feat: `Task.race` yields the first task to finish, `Task.any` the first success, `Task.all` them all
-  *(minor)* - Feat: `async` yields a value with `let`, typed `T ! Cancelled`; its timeout stops the block's waits
-  *(minor)*
  !Feat: remove the nursery's race mode in favour of `Task.race`

  BREAKING: `async(mode: race) { a.start(); b.start() }` is gone; write `const v = async { let Task.race(a.start(), b.start()) } !! fallback`, or `Task.race(...).wait()` for void tasks
-  *(minor)*
  !Feat: a started task belongs to its `async` block (`AsyncScoped`): `.start()` needs one

  BREAKING: `.start()` outside an `async` block (top-level `main` code too) no longer compiles; wrap it in `async { ... }`, take a `ref Nursery pool`, or use `.detach()`
-  *(minor)* - Feat: JsonTree reads number values (get_number, get_int, is_integer); stringify writes values back
-  *(minor)* - Feat: JsonTree.get_member looks up an object's value by key
-  *(minor)* - Feat: a nested function or struct field default reads its enclosing function's literal consts
-  *(minor)*
  !Feat: System's compiler-known trait names (`Copyable`, `Enumerable`, …) are reserved

  BREAKING: a user trait, struct or enum named like one no longer compiles; rename it (SPEC, "Reserved Words")
-  *(patch)* - Fix: generic functions and literal or array returns lift into their `T ! E` result
-  *(patch)* - Fix: a string interpolation assigned to a field inside #init compiles and frees its temps on C
-  *(patch)* - Fix: a positional call picks an overload whose trailing parameters have defaults
-  *(patch)* - Fix: overloaded struct methods and operators work on the JS backend
-  *(patch)* - Fix: cancelling a task also cancels the tasks it started; its nurseries still join them
-  *(patch)* - Fix: faster coroutine spawns (stack reuse) and wakes (work stealing); no false deadlock reports
-  *(patch)* - Fix: a Mutex held across a coroutine park no longer crashes release C or unlocks on another thread
-  *(patch)* - Fix: smaller aarch64 code (only loops of 8 or fewer iterations are fully unrolled)
-  *(patch)* - Fix: StableList.truncate and other shrinking calls no longer leave a stale length check in force
-  *(patch)* - Fix: a value `try/catch` whose arms all `return` no longer fails with "Type mismatch in return"
-  *(patch)* - Fix: aarch64 no longer frees an unset binding on a `return`/`break` from inside its own initializer
-  *(patch)* - Fix: on JS, an `out ! E` function's success path returns `.ok` instead of crashing its caller
-  *(patch)* - Fix: on JS, `break`/`continue` inside a value `if`/`match`/`switch` arm leaves the loop
-  *(patch)* - Fix: on C, `break` inside a `match` arm leaves the loop instead of only the match
-  *(patch)* - Fix: a field's length check no longer survives a branch or loop that shrinks it
-  *(patch)* - Fix: a nested call's return contract no longer counts as a fact about the declared variable
-  *(patch)* - Fix: storing an empty string into an owning slot no longer allocates (C and aarch64)
-  *(patch)* - Fix: `Array.with` infers its element type from an operator seed (`"a" + b`, `n * 2`, `x ?? 0`)
-  *(patch)* - Fix: aarch64 no longer crashes at scope exit after a string array local is moved out with `mv`
-  *(patch)* - Fix: a `return` inside a kept `#if` arm followed by another `return` now builds on C
-  *(patch)* - Fix: interpolating a method without `()` (`"\{sb.length}"`) is a compile error, not a link failure
-  *(patch)* - Fix: C release builds on Linux no longer read a stale errno after a socket wait moves the coroutine
-  *(patch)* - Fix: aarch64 `--fast-math` no longer flips the sign of `a*b - c` and `c - a*b`
-  *(patch)* - Fix: aarch64 no longer crashes when a loop calls `fetch_add` or `swap` on a `ref Atomic` parameter
-  *(patch)* - Fix: a `match` or `try/catch` value whose arms yield arrays builds on C and reads correctly on aarch64
-  *(patch)* - Fix: `for x of f(Pick.one)` builds on C when the call takes an enum case argument
-  *(patch)* - Fix: a method call after a `?.` chain (`a?.items.contains(x)`) now builds, guarded by the chain
-  *(patch)* - Fix: a bound `a?.b.c` read is nullable, and a chain on a call builds as a reassignment or return
-  *(patch)* - Fix: on aarch64, `==` between a nullable call or `?.` chain and a value compares the value
-  *(patch)* - Fix: a user type's `at`/`copy` is an ordinary call, never lowered as a library slot borrow or copy
-  *(patch)* - Fix: a function returning a string literal no longer allocates a copy on each call
-  *(patch)* - Fix: an `out string` function can return a string field: the result is a copy
-  *(patch)* - Fix: an mv struct's `string[N]` field owns its elements, and a whole `string[N]` assignment builds
-  *(patch)* - Fix: returning a string payload from a match on a call through a `T ! E` return no longer leaks it
-  *(patch)* - Fix: a C backend build for Windows compiles, with `size_t` allocation sizes and a 64-bit `int`
-  *(patch)* - Fix: an `Array<T>` returned by any function frees its owning elements, not just `copy`/`to_array`'s
-  *(patch)* - Fix: `a + b` and `a * n` reject array elements with no copy story, like `copy()` does
-  *(patch)* - Fix: `xs + xs` on an `int[]` parameter, or passing one to an `Array<int>`, no longer reads garbage
-  *(patch)* - Fix: `StableList.copy()` rejects elements with no copy story, like `List.copy()` does
-  *(patch)* - Fix: C backend compiles a zero-argument static method that returns a nullable struct
-  *(patch)* - Fix: float to_string is about 20x faster and always gives the shortest round-trip digits
-  *(patch)* - Fix: String index_of, contains, split and replace search with memchr + memcmp (up to 7x faster)
-  *(patch)* - Fix: many coroutines finishing at once no longer slow down quadratically
-  *(patch)* - Fix: "\a" and "\v" string escapes build on aarch64 and mean bell / vertical tab under JS
-  *(patch)* - Fix: while conditions re-evaluate call arguments each pass in methods and after && (C)
-  *(patch)* - Fix: int to_string and int interpolation render two digits per step (up to 30% faster)
-  *(patch)* - Fix: C backend builds a #init that passes a field read to a static call
-  *(patch)* - Fix: aarch64 methods returning a float computed from fields return the right value when inlined
-  *(patch)* - Fix: hex, binary and octal struct field defaults build on aarch64
-  *(patch)* - Fix: `Tree<T>` holds any element type; a `Tree<string>` or `Tree<Point>` no longer fails to compile
-  *(patch)* - Fix: aarch64 methods read the right value from a float parameter used several times
-  *(patch)* - Fix: aarch64 raw("c") functions taking floats before string or int params get the right values
-  *(patch)* - Fix: Window key and mouse modifiers report Shift, Control and Option
-  *(patch)* - Fix: `Map.copy()` is an error when a key or value can't be deep-copied, instead of a double free
-  *(patch)* - Fix: a folder with its own package.jsonc no longer compiles the .nm files in the folder above it
-  *(patch)* - Fix: nomen format no longer indents the statement after a multi-line string that starts below its =
-  *(patch)* - Fix: calling a func parameter in a generic method (library generics, or one declared after use)
-  *(patch)* - Fix: a ref argument inside an if or switch arm in a loop no longer loses its write (aarch64)
-  *(patch)* - Fix: arithmetic on a ref int parameter passed as an argument now compiles (C)
-  *(patch)* - Fix: a struct with its own `set` and `slot_ptr` methods no longer has its `set` call skipped
-  *(patch)* - Fix: a file-scope const Array<T> initialized from a literal now builds on aarch64 and C
-  *(patch)* - Fix: a string returned by a call in a while condition is no longer leaked on every check (aarch64)
-  *(patch)* - Fix: calling a func value that returns a struct crashed on aarch64
-  *(patch)* - Fix: a borrowed string from a call with a string lambda argument was freed on aarch64
-  *(patch)* - Fix: a lambda inside a loop failed to link on aarch64
-  *(patch)* - Fix: a zero-argument func parameter now shadows a function with the same name
-  *(patch)* - Fix: an if, switch or match expression used as a condition now works on C and aarch64
-  *(patch)* - Fix: in a && b or a || b, calls in b no longer run when a decides the result (C, aarch64)
-  *(patch)* - Fix: two functions with a same-named local const array or range now assemble (aarch64)
-  *(patch)* - Fix: range `for` loops on aarch64 test their exit once per iteration, at the bottom
-  *(patch)* - Fix: aarch64 release builds use cinc, madd/msub, ubfx and shift-adds for common loop shapes
-  *(patch)* - Fix: Regex searches jump to a required literal or a rare byte, and past a line after a failed `.*`
-  *(patch)* - Fix: passing an owned array to a `mv` parameter without `mv` is an error (it was freed twice)
-  *(patch)* - Fix: small array literals passed to a borrowed `Array<T>` parameter no longer allocate
-  *(patch)* - Fix: a `??` result over an array no longer crashes when its function returns (aarch64)
-  *(patch)* - Fix: a local `const Array<T>` literal of constants that is only read is no longer allocated per call
-  *(patch)* - Fix: assigning a struct through `ref v = xs.at(i)` replaces the element instead of leaking it
-  *(patch)* - Fix: an overloaded method called in a generic struct's own methods picks the overload that matches
-  *(patch)* - Fix: on aarch64, `const s = f()!` keeps an enum-with-data value instead of storing its address
-  *(patch)* - Fix: aarch64 no longer crashes on a `uint32[N]`, `uint8[N]`, `int16[N]` or `float32[N]` parameter
-  *(patch)* - Fix: float arguments and results of Thread and Coroutine tasks on aarch64
-  *(patch)* - Fix: coroutines on aarch64 keep their float registers when they switch
-  *(patch)* - Fix: a thread waiting on a channel or task runs queued coroutines itself, cutting handoffs up to 3×
-  *(patch)* - Fix: coroutines on the C backend switch without a syscall on arm64, making handoffs up to 2× faster
-  *(patch)* - Fix: a Channel reuses its last received queue node, so a send and receive in step allocate nothing
-  *(patch)* - Fix: a capturing lambda passed straight to a call no longer allocates, making such calls up to 11× faster
-  *(patch)* - Fix: swapping two arrays, lists or strings through a `mv` temporary no longer double-frees
-  *(patch)*
  Fix: index proofs follow a named length (`const len = m + 1`) and length equalities, and `x + 1 <= n` no longer over-proves
-  *(patch)* - Fix: aarch64 release builds keep a value pushed and popped on a straight line in registers
-  *(patch)* - Fix: aarch64 release builds turn a branch around one register move into csel
-  *(patch)* - Fix: aarch64 loops reading the element the previous iteration stored keep it in a register
-  *(patch)* - Fix: type checking is about 30% faster (warnings and tree walks skip the System library)
-  *(patch)* - Fix: importing a System namespace links only the types a program uses, not the whole namespace
-  *(patch)* - Fix: BigInt division by an equal-length divisor skips normalization (pidigits 1.5x faster)
-  *(patch)* - Fix: Map and Set mix key hashes, so keys like multiples of 4096 no longer pile into a few slots
-  *(patch)* - Fix: faster JSON: JsonTree keeps node texts in one reused arena, and json_encode presizes its output
-  *(patch)* - Fix: C backend keeps clang from interleaving variable-stride loops (nsieve 15-25% fewer cycles)
-  *(patch)* - Fix: macOS builds link with dead-stripping, halving binary size and trimming process startup
-  *(patch)* - Fix: aarch64 no longer reads a reused register when re-emitting a single-use int temp
-  *(patch)* - Fix: aarch64 inline methods with an mv T param at a scalar T no longer crash reading it
-  *(patch)* - Fix: aarch64 loops apply a chain of min/max updates with the loop-carried candidate last
-  *(patch)* - Fix: aarch64 builds run early returns that need no stack frame before the function prologue
-  *(patch)* - Fix: BigInt add, subtract, multiply-by-limb and division carry four limbs a pass (pidigits ~1.4x)
-  *(patch)* - Fix: release builds re-root loop-carried int add chains (spectral-norm 30-40% faster)
-  *(patch)* - Fix: on aarch64, casts to int32/int16/int8 sign-extend and float casts narrow, fixing /, % and <
-  *(patch)* - Fix: aarch64 folds `i >= 0 && i < buf.cap` into one compare; Buffer.alloc panics on a negative size
-  *(patch)* - Fix: aarch64 functions with a large stack array keep their scalar locals in short-offset slots
-  *(patch)* - Fix: aarch64 reloads of a just-stored int32/int16/int8 temp sign-extend the register instead
-  *(patch)* - Fix: aarch64 int32 locals and argument temps in call-free loops stay in registers
-  *(patch)* - Fix: aarch64 loops that update one array element keep it in a register for the whole loop
-  *(patch)* - Fix: outside its type, a readonly field can't be passed by ref, assigned into or mutated by a method
-  *(patch)* - Fix: Map and Set inserts on aarch64 save fewer registers (the first allocation goes through rehash)
-  *(patch)* - Fix: aarch64 calls pass-through foreign funcs (memcpy, realloc, free, ...) directly
-  *(patch)* - Fix: a Buffer's first growth takes zeroed storage from calloc instead of realloc plus memset
-  *(patch)* - Fix: aarch64 vectorized `if acc > x { acc = x }` loops computed the maximum instead of the minimum
-  *(patch)* - Fix: aarch64 float code no longer drops a reload into a register that was reused for another value
-  *(patch)* - Fix: aarch64 zeroes destroyed Buffer slots of up to 64 bytes with stores instead of calling memset
-  *(patch)* - Fix: a Box<T> allocation is the size of T (the wrapper's unused header word is gone)
-  *(patch)* - Fix: float.parse and JSON float decoding use a fast exact parser (Eisel-Lemire) instead of strtod
-  *(patch)* - Fix: json_encode writes floats as their shortest round-trip text, not a lossy 6 fixed decimals
-  *(patch)* - Fix: aarch64 turns self-recursive int sums like fib(n - 1) + fib(n - 2) into a loop with one call
-  *(patch)* - Fix: a StableList truncated below slabs it once filled frees those slabs when destroyed
-  *(patch)* - Fix: a struct's destroy frees its Box children with a plain free (no empty-string/literal checks)
-  *(patch)* - Fix: StableList.truncate zeroes elements that own nothing a chunk at a time, not slot by slot
-  *(patch)* - Fix: integer overflow, shifts, MIN / -1 and mixed-sign division agree on the C and aarch64 backends
-  *(patch)* - Fix: aarch64 spliced constructors keep one copy of a repeated constant and pair their word stores
-  *(patch)* - Fix: aarch64 List and StableList pushes take the slot inline when no growth is needed
-  *(patch)* - Fix: aarch64 functions that call drop a local stack area nothing addresses
-  *(patch)* - Fix: aarch64 containers keep the sign of int8, int16 and int32 elements
-  *(patch)* - Fix: constant range bounds divide toward zero, so `(-7 / 2)..0` starts at -3, not -4
-  *(patch)* - Fix: aarch64 functions named with a leading `L` assemble on macOS and get symbols (`struct LRU`)
-  *(patch)* - Fix: C backend destroys a reassigned instance at once, so its WeakHandle reads null
-  *(patch)* - Fix: `int` coerces as a 64-bit type: a `uint32` fits in it, and `int64` and `int` interchange
-  *(patch)* - Fix: inferred locals in generic struct methods keep their C type
-  *(patch)* - Fix: `Directory.exists` is false for a file, and `File.exists` is false for a directory
-  *(patch)* - Fix: aarch64 loops keep a same-named local from a sibling loop instead of reading a stale copy
-  *(patch)* - Fix: aarch64 loops store the right value for a loop-invariant sum assigned under an if
-  *(patch)* - Fix: the CLI keeps System library scans in the temp dir, about 0.1 s off every compile
-  *(patch)* - Fix: functions sharing local names (string folds, tuples, nested enums) no longer miscompile
-  *(patch)* - Fix: destructuring a call's string out of a tuple literal no longer leaks on aarch64
-  *(patch)* - Fix: a `foreign func` declared inside a function no longer cuts that function short on aarch64
-  *(patch)* - Fix: GUI programs on the C backend can use `Directory.list` and `StableList` again
-  *(patch)* - Fix: aarch64 clamps on a zero-initialized local (`var n = 0; if n < 1 { n = 1 }`) read garbage
-  *(patch)* - Fix: copy() shared a nested struct field when sibling functions declared structs of the same name
-  *(patch)* - Fix: compiles skip System library code the program never names, up to 0.1 s faster
-  *(patch)* - Fix: m.get_or_panic(k).push(x) and l.at(i).push(x) dropped the write on native backends
-  *(patch)* - Fix: generic struct methods are checked per instantiation (T ! E returns, match, composed errors)
-  *(patch)* - Fix: aarch64 functions nesting a struct returned strings with a garbage length
-  *(patch)* - Fix: C backend freed a borrowed string from structs nested in functions named with a leading _
-  *(patch)* - Fix: a call in a !! fallback ran even when the result was ok; try/catch also accepts case _
-  *(patch)* - Fix: aarch64 Box locals joined from match arms, and try/match inside string interpolation
-  *(patch)* - Fix: string + chains and interpolation build their result with one allocation
-  *(patch)* - Fix: generic type args, trait and owning variadics, ref Trait value args, and mv param leaks
-  *(patch)* - Fix: aarch64 int32 math drops dead sign-extensions and copies, and merges small-value tests
-  *(patch)* - Fix: aarch64 vector code reuses just-stored values instead of reloading, and skips unused FP saves
-  *(patch)* - Fix: aarch64 float code reuses stored values from registers instead of reloading them (nbody ~8%)
-  *(patch)* - Fix: aarch64 early returns run their own copy of the epilogue instead of jumping to it (fibonacci ~4%)
-  *(patch)* - Fix: `!!` no longer leaks an `mv error` payload when it falls back to the default
-  *(patch)* - Fix: unread task results and tuples of strings, nested ones too, no longer leak or read freed memory
-  *(patch)* - Fix: a channel of tuples holding strings keeps the sent strings alive instead of reading freed memory
-  *(patch)* - Fix: C build fails when two functions spawn same-named nested helpers with different parameters
-  *(patch)* - Fix: two functions declaring a same-named local trait now build and dispatch to their own trait
-  *(patch)* - Fix: same-named lambdas or array locals in two functions no longer fail to assemble or compile
-  *(patch)* - Fix: enums, derives, reflection and #for declarations inside a function body now build
-  *(patch)* - Fix: tuples can hold a `Result` (`[int, string ! E]`); a struct's `Result` field works on aarch64
-  *(patch)* - Fix: a function's own types, generics, enums and lambdas work like file-scope ones
-  *(patch)* - Fix: an owning error widened out of a nested `match` into a larger error set is freed only once
-  *(patch)* - Fix: the field-set warning spells out the declaration (`'ref Item item {}'`), not a bare `'{}'`
-  *(patch)* - Fix: a `Task` (or other value struct) moved into a function that only reads it is freed there
-  *(patch)* - Fix: faster aarch64 Buffer load/set and Array at/set/length in loops; C spawn taking an Array
-  *(patch)* - Fix: a `?.` in a trait default (Hashable over a `T?` field) reads each conformer's own field
-  *(patch)* - Fix: `xs.at(i) = v` and `buf.load(i) += v` store through `set`; `ref xs.at(i)` is an error
-  *(patch)* - Fix: a foreign func's `int32`, `uint8` or `bool` result reads correctly on aarch64, also in loops
-  *(patch)* - Feat: aarch64 vectorizes `at`/`set` loops over Arrays and fixed-size arrays with NEON
-  *(patch)* - Fix: aarch64 vectorized sums that start from a non-zero value no longer count the start twice
-  *(patch)* - Fix: aarch64 runs short vectorized min/max and integer-sum loops straight-line, with no loop
-  *(patch)* - Fix: aarch64 divides by an integer literal with a multiply, and loads loop constants once
-  *(patch)* - Fix: assigning a parenthesized `switch`/`if`/`match` could keep the old value (aarch64)
-  *(patch)* - Fix: a call with several `switch` arguments could fail to link on aarch64 (undefined `_param_N`)
-  *(patch)* - Fix: a `switch`, `if` or `match` value inside parentheses now compiles on the C backend
-  *(patch)* - Fix: `int.parse` reads the full 64-bit range on C, and follows `atoll` on JS instead of panicking
-  *(patch)* - Fix: `uint.to_string` prints values past 2^63 correctly, and sized number `to_string` is 4x faster
-  *(patch)* - Fix: on aarch64, a returned array literal keeps the lengths of string rows built by calls
-  *(patch)* - Fix: a Buffer's known capacity no longer survives reassignment, branches, loops or shadowing
-  *(patch)* - Fix: bounds checks after an `if` with no `else` now account for the path where the arm did not run

## 0.17.4
<sub>2026-12-07</sub>

-  *(patch)* - Feat: arrays can hold nullable elements (`int?[]`, `Array<string?>`, `Color?[4]`)
-  *(patch)* - Feat: faster aarch64 code (stack stores that are never read back are dropped)
-  *(patch)* - Feat: faster Json.parse, serialization and json_decode_into (loops, fewer copies, in-place lists)
-  *(patch)* - Fix: `var c = p` over a `ref` param copies instead of aliasing (owning structs need `.copy()`)
-  *(patch)* - Fix: a Result-returning arm of an if, switch or match expression no longer counts as discarded
-  *(patch)* - Feat: `Http.default_content_type = false` sends a request body without a Content-Type
-  *(patch)* - Fix: pushing a call that returns a string literal no longer double-frees on aarch64
-  *(patch)* - Feat: faster aarch64 code (small string methods such as append_string_view and slice are inlined)
-  *(patch)* - Feat: faster C-backend code (loops with a small fixed count, like `while i < 5`, are unrolled)
-  *(patch)* - Fix: `h?.p` of a nullable struct field (aarch64 crash) and `.set` leak on struct arrays (C)
-  *(patch)* - Feat: faster BigInt multiply and divide (two-row multiply-add, in-place products, fused division)
-  *(patch)* - Feat: much faster Regex.count and replace_all for literal patterns like `ag[act]gt|tac[agt]t` or `cat|horse`
-  *(patch)* - Feat: faster aarch64 inlined method calls (fewer stack saves around the spliced body)
-  *(patch)* - Feat: faster Map.set and Set.add, and aarch64 add/sub/cmp with small literals use immediates
-  *(patch)* - Fix: StableList<float> reads past index 255 are correct on aarch64, and tail reads are faster
-  *(patch)* - Feat: faster aarch64 code (address arithmetic folds into loads and stores; fewer frame reloads)
-  *(patch)* - Fix: `h?.p` on an owning struct field is rejected (use `?.copy()`) instead of double-freeing
-  *(patch)* - Fix: `x = (a + b) % m` assigns the modulo on aarch64 (the sum was stored and the `%` dropped)
-  *(patch)* - Feat: range tests like `c >= 48 && c <= 57` compile to a single compare on aarch64
-  *(patch)* - Fix: `"ab" * n` with a negative `n` gives `""` instead of crashing
-  *(patch)* - Feat: aarch64 functions that call keep read-only parameters and loop locals in callee-saved registers
-  *(patch)* - Fix: `nomen run/build/check` exit non-zero on compile errors, link failures and crashes
-  *(patch)* - Fix: JSON decode reads fractions and exponents whole (`2e3`, `0.3`) and keeps the later keys
-  *(patch)* - Fix: JSON encodes `inf`/`nan` as `null` and floats past the int range in exponent form
-  *(patch)* - Fix: `x as bool` is `x != 0` on native backends, so true values compare equal and match
-  *(patch)* - Fix: JS `as` casts to sized or unsigned ints wrap like the native backends
-  *(patch)* - Fix: `uint as float` converts as unsigned on aarch64
-  *(patch)* - Fix: float to int casts saturate the same way on every backend (NaN is 0)
-  *(patch)* - Fix: sized integer arithmetic wraps before a comparison on the native backends
-  *(patch)* - Fix: sized integers wrap in a loop update clause on aarch64 and JS
-  *(patch)* - Fix: interpolating a `bool[]` builds on aarch64
-  *(patch)* - Fix: an exponent float literal (`1e20`) inside an interpolation builds on aarch64
-  *(patch)* - Fix: interpolating a computed, copied or nested array (and float[] method results on aarch64)
-  *(patch)* - Fix: an array literal read in place, as in "\{[1.5, 2.5]}" or [1, 2].length (native)
-  *(patch)* - Fix: `p?.nick ?? "none"` takes the fallback when the final nullable field is null (native)
-  *(patch)* - Fix: a fixed array bound by `mv` keeps its length (C) and its elements (aarch64)
-  *(patch)* - Fix: `f(a)(b)` is an error instead of silently dropping the first call
-  *(patch)* - Feat: aarch64 builds drop dead moves, loads and arithmetic across whole functions, not just in loops
-  *(patch)* - Fix: returning `xs.at_or(i, d)` on a string array from a function no longer leaks (native)
-  *(patch)* - Fix: `continue` in a `for … of` loop runs its `; update` clause on the C and JS backends
-  *(patch)* - Fix: a local reassigned after `mv` destroys each value exactly once (and owning tuples, on C)
-  *(patch)* - Fix: returning one owning struct local from a branch still destroys the others (C)
-  *(patch)* - Fix: a nullable `mv struct` local runs `#destroy` on `= null` and frees once on reassign (aarch64)
-  *(patch)* - Fix: a `var` array reassigned to a value of another length takes the new length (native)
-  *(patch)* - Fix: minimum-value literals (`-128` as int8) and the full `uint` range are accepted
-  *(patch)* - Fix: `s?.length` on a `string?` (and on a nullable string field) type-checks
-  *(patch)* - Fix: a func variable can be reassigned from a call, and frees the closure it held
-  *(patch)* - Fix: a generic T[] parameter infers T from a named array, not just a literal
-  *(patch)* - Fix: List<[int, string]> and other generics accept a tuple type argument
-  *(patch)* - Fix: JS float format rounding and padding, substring and replace now match native
-  *(patch)* - Fix: a func type as a generic argument reports one clear error where it is written
-  *(patch)* - Fix: clearer errors for closure captures, returned lambdas, stray braces, toolchain failures
-  *(patch)* - Feat: aarch64 builds branch through `&&`/`||`/`!` used as values instead of materializing each term
-  *(patch)* - Feat: faster integer formatting on aarch64 (StringBuilder appends, int.to_string)
-  *(patch)*
  Fix: a mv inside an if, switch, match arm or loop body is tracked; later uses are rejected
  BREAKING: using a variable after an if/switch/match arm moved it, or moving one in a loop body without re-initializing it, is now an error; re-initialize it or move it once.
-  *(patch)*
  Fix: changing a List element through at() is rejected; array at(i).method() works on C
  BREAKING: `list.at(i).field = x` and `list.at(i).mutate()` on a value-struct element are now errors (they changed a copy); borrow with `ref T item = list.at(i)`.
-  *(patch)* - Feat: aarch64 functions save and restore callee-saved registers in pairs
-  *(patch)* - Fix: an array literal of enums with payloads reads the right values on aarch64
-  *(patch)* - Feat: aarch64 tests against zero and single bits branch with cbz/tbz, without a separate compare
-  *(patch)*
  Fix: inferred func locals own their closures like annotated ones; JS no longer crashes copying one
  BREAKING: `const k = g` for an inferred closure local `g` now moves it; a later use of `g` is an error.
-  *(patch)*
  Fix: reject passing a heap array and a fixed-length array to the same raw `T[]` parameter
  BREAKING: one raw `T[]` parameter can no longer take both; declare it `Array<T>` instead.
-  *(patch)* - Fix: C no longer leaks the strings of an array local named after a C keyword (e.g. `long`)
-  *(patch)* - Feat: aarch64 folds copies through x0 into their neighbours and reuses repeated loads
-  *(patch)* - Feat: faster aarch64 code (the dead cleanup after returning a moved local is dropped)
-  *(patch)* - Feat: faster aarch64 code (reloads across loops and branches reuse a register holding the value)
-  *(patch)* - Feat: faster C release builds (program functions are static, so clang can inline them)
-  *(patch)* - Feat: faster Map.add and lookups (one tag load per probed slot; a present key updates with no call)
-  *(patch)* - Feat: faster Json.parse (each node is created in one call, and whitespace skips stay in registers)
-  *(patch)* - Fix: a closure local reassigned after a move (in a block, a loop, after a branch) no longer leaks
-  *(patch)* - Feat: faster aarch64 code (tail calls, and call-free functions run without a stack frame)
-  *(patch)* - Fix: a self-typed lambda local (`const d = (int x, out int) => x * 2`) is now callable
-  *(patch)* - Fix: `json_decode_into` stops at an unreadable list element (`[1 x]`) instead of hanging
-  *(patch)* - Fix: a `var` holding a capture-free lambda can be reassigned (was "Unknown variable")
-  *(patch)* - Feat: faster aarch64 code (copies carry across loops, small fixed loops unroll, fewer reloads)
-  *(patch)* - Feat: faster aarch64 fixed-width vector kernels (no loop setup or lane copies)
-  *(patch)* - Fix: different instantiations of a generic (Box<float> vs Box<int>) no longer pass for each other
-  *(patch)* - Fix: much faster aarch64 compiles (library functions a program never calls are skipped)

## 0.17.3
<sub>2026-12-05</sub>

-  *(patch)* - Feat: fewer redundant reloads in aarch64 output (a reload after a store reuses the register)
-  *(patch)* - Feat: faster aarch64 loops (the loop test moves to the bottom: one branch per iteration, not two)
-  *(patch)* - Fix: passing one struct to a `view T` parameter now explains that a view is a slice
-  *(patch)* - Fix: an int literal on the left of sized-int arithmetic (`3 * x` with `x` an `int64`) adapts
-  *(patch)* - Feat: `??` chains group right and may end in an early exit; a `??` fallback that may be null errors
-  *(patch)* - Fix: a `ref string` (or other non-struct) parameter no longer gets field-set advice it cannot follow
-  *(patch)* - Fix: `Http` sends the port in the `Host` header when it is not the scheme default
-  *(patch)* - Feat: `List.contains(value)` searches with `==`; `List.to_array()` copies a list into an array
-  *(patch)* - Fix: a `List` (or other container) of a plain enum or bitset compiles on the C backend
-  *(patch)* - Fix: aarch64: a nullable local reassigned in a loop body no longer reads a stale value
-  *(patch)* - Fix: C: `const s = mv c` frees the moved string at scope exit
-  *(patch)* - Feat: `List.copy()` works for string, nullable, array and copyable struct elements
-  *(patch)* - Fix: aarch64 crash calling `split` (or another struct-returning method) on a temporary string
-  *(patch)* - Feat: `string.repeat(count)` writes a string `count` times in a row
-  *(patch)* - Feat: `float.parse(text)` reads a decimal number, like C's `strtod`
-  *(patch)* - Feat: `Http.response_header_list()` lists every header of the last response as `HttpHeader`s
-  *(patch)* - Feat: tighter aarch64 branches (parenthesised conditions branch directly; jump chains are threaded)
-  *(patch)* - Fix: returning a fixed-array local bound from a call (`var o = make()`) on C and aarch64
-  *(patch)* - Fix: passing a `ref T[N]` parameter on to a by-value `T[N]` parameter on C and aarch64
-  *(patch)* - Feat: `Crypto::Ed25519` signs and verifies Ed25519 (RFC 8032) on every target
-  *(patch)* - Feat: `Crypto::Sha512` SHA-512 digests, one-shot or incremental
-  *(patch)* - Fix: assigning a whole array to a `ref T[N]` parameter copies it into the caller's array
-  *(patch)* - Feat: faster aarch64 loops (more loop values stay in registers instead of reloading from the stack)

## 0.17.2
<sub>2026-12-04</sub>

-  *(patch)*
  Feat: Http.set_header sends custom headers, and post honours a caller-set Content-Type
  BREAKING: Http is now an mv struct; move it (`mv h`) where you copied it before
-  *(patch)* - Feat: programs can declare foreign funcs; Process.id() and Process.parent_id() return the process ids
-  *(patch)* - Feat: File.rename moves a file, replacing any file at the destination atomically
-  *(patch)*
  Feat: floats print as their shortest round-trip text (0.1, 3.0, 1e-05), not six fixed decimals
  BREAKING: float.to_string and float interpolation are no longer %f; use \{x:.6} for six decimals
-  *(patch)* - Feat: Http.send/put/patch/delete, response_header, and chunked response decoding
-  *(patch)* - Feat: Env.get/has/set/remove read and change this program's environment variables
-  *(patch)*
  Feat: timeout_ms on Tcp, Tls and Http, and Tcp/Tls.connect(host, port, timeout_ms)
  BREAKING: HttpError has a new timeout case; exhaustive matches on HttpError need a case for it
-  *(patch)* - Feat: string.last_index_of and last_index_of_from
-  *(patch)* - Feat: System::Crypto EcdsaP256 — ES256 sign/verify with PEM keys, via the platform's crypto
-  *(patch)* - Feat: float/float64/float32 `to_bits()` and `from_bits(bits)` for IEEE 754 bit patterns
-  *(patch)* - Feat: `string.split(separator)` returns the pieces between separators as a `List<string>`
-  *(patch)* - Fix: comparing a fresh nullable string with null (`find(x) != null`) no longer leaks it
-  *(patch)* - Fix: faster compiles of large programs; `nomen test` compiles test files in parallel

## 0.17.1
<sub>2026-12-04</sub>

-  *(patch)* - Fix: aarch64 no longer reuses a variable's register when one statement reads and writes it
-  *(patch)* - Fix: aarch64 returning from a match arm no longer double-frees a struct payload
-  *(patch)* - Fix: a returned struct local used in a match arm or switch case no longer fails to link on aarch64
-  *(patch)* - Fix: a function may share its name with an unexported System helper (`hex_digit`, `json_skip_value`)
-  *(patch)* - Fix: a file whose strings or comments mention `func main` is no longer dropped from its module
-  *(patch)* - Fix: an escaped quote directly before an interpolation (`"a\"\{x}"`) now parses
-  *(patch)* - Fix: `!!` no longer rejects a result type whose first use was inside an `if` (`Process.run`)
-  *(patch)* - Fix: a string missing its closing quote at a line break is now an error at the literal
-  *(patch)* - Feat: faster aarch64 loops (more loop variables in registers, constant-index array addressing, fewer branches)
-  *(patch)* - Fix: a fiber that yields or parks no longer crashes now and then when another worker resumes it
-  *(patch)* - Fix: a local no longer loses its value across a string declaration or reassignment on aarch64
-  *(patch)* - Fix: `Box<Trait>` fields and constructions are now "not supported yet" errors, not miscompiles
-  *(patch)* - Fix: a name bound with `ref` in a loop and declared again after it no longer miscompiles
-  *(patch)* - Fix: a function returning `List<S>` of a struct with inferred list fields no longer undersizes slots
-  *(patch)* - Fix: a function named like a condition code (`hi`, `eq`, `lo`, ...) now builds on aarch64
-  *(patch)* - Fix: an mv field named `error` (or another keyword) now reports the reserved word
-  *(patch)* - Fix: overloaded calls like `sb.append(v.text)` pick the right overload for field and call arguments
-  *(patch)* - Fix: `ref x = list.at_or_panic(i)` now suggests `.at(i)` instead of the Box<T> advice
-  *(patch)* - Fix: a value a loop updates no longer proves a constraint from its pre-loop value after the loop
-  *(patch)* - Fix: an mv struct holding a List of itself no longer overflows the compiler stack
-  *(patch)* - Fix: a field defaulted by a static factory call (`Value.object()`) is typed before use
-  *(patch)* - Fix: a custom `#init` with a `ref` struct param reads it through the reference (aarch64, JS)
-  *(patch)* - Fix: a test file can `import` the program's own `src/` namespaces
-  *(patch)* - Fix: `import A::B` also loads namespace `A`'s own files, and a child namespace can import its parent
-  *(patch)* - Fix: `nomen test` build errors name the source file and its line, not the joined program's
-  *(patch)* - Fix: `--arch c` emits an enum typedef before a hoisted struct that embeds it through another struct
-  *(patch)* - Fix: returning a nullable struct from a method or function call keeps a null result null
-  *(patch)* - Fix: `--arch c` makes a generic global (`pub var log = List<string>()`) visible to every function
-  *(patch)* - Fix: `<`, `<=`, `>` and `>=` on strings compare bytes (`string.#op_cmp`), not pointers
-  *(patch)* - Fix: `f(mv res)` of a `match` case binding is an error naming `res.copy()`, not a double free
-  *(patch)* - Fix: functions above a root `var` (or in child namespaces) see it, and aarch64 can assign it
-  *(patch)* - Fix: errors inside linked System library files name that file, not a line past the end of main.nm
-  *(patch)* - Fix: `nomen test -f <regex>` matches the project-relative path, not the folders above the project
-  *(patch)* - Fix: comparing an owned string temp to a view (`list.at_or_panic(i) == key`) no longer leaks it
-  *(patch)* - Fix: JS: a struct declared below its first use in a function no longer throws a ReferenceError
-  *(patch)* - Fix: storing a method result into an mv-struct field (`s.input = v.deep_copy()`) frees the old value
-  *(patch)* - Fix: C backend: user globals and functions named like libc symbols (`log`, `exp`, `dup`) compile
-  *(patch)* - Fix: a type named like a System one (`HttpRequest`) no longer breaks System code an import links in
-  *(patch)* - Feat: `internal` is package-wide and unmarked items are visible to child namespaces
-  *(patch)* - Feat: one type or function name may live in several namespaces; nearest wins, imported ties error
-  *(patch)* - Fix: root `var string` globals work on aarch64 and C, and free what they own
-  *(patch)* - Fix: a type named like a generic parameter (`struct T`) no longer breaks System generics
-  *(patch)* - Fix: leaks returning a copy of a nested list element, or calling a method named `first` or `at`
-  *(patch)* - Fix: concatenating a `view string` on the C backend no longer fails to compile
-  *(patch)* - Fix: calls inside a generic function body are now checked for access like any other call
-  *(patch)* - Fix: nomen format indents lines that continue an expression with a leading operator like `+`
-  *(patch)* - Fix: a block comment that never closes is an error at the stray `/*`, instead of swallowing the file
-  *(patch)* - Fix: exponent float literals (`1e300`, `1e-5`) build on aarch64 and tokenize without a decimal point
-  *(patch)* - Fix: Json escapes control characters, decodes `\u`/`\b`/`\f` escapes, and stringify escapes strings
-  *(patch)* - Fix: an inlined float-returning call no longer loses its result on aarch64

## 0.17.0
<sub>2026-12-03</sub>

-  *(minor)* - Feat: `nomen lsp` language server for any editor; the VS Code extension is now its LSP client
-  *(minor)* - Feat: package dependencies from git
-  *(minor)* - Feat: nomen docs --json writes api.json; doc comments attach past modifiers
-  *(minor)* - Feat: System::Crypto Sha256/HmacSha256 and System::Text Base64/Hex
-  *(minor)*
  !Fix: Array<T> struct fields are owned by an mv struct and freed with it
  BREAKING: a plain `struct` can no longer declare an `Array<T>` field — mark it `mv struct`; store fresh arrays or `mv` a local in
-  *(minor)* - Feat: Array.copy() returns an independent deep copy (nested arrays and struct elements included)
-  *(minor)*
  !Fix: mark System library internals `internal` so they leave the API reference

  BREAKING: about 180 storage fields and helpers documented as internal (e.g. `List.items`, `Map.used`, `Task.future`, `Channel.mu`, `File.raw_open`, `Container`'s layout buffers) can no longer be used outside `System`; use the public methods instead.
-  *(minor)* - Feat: a struct's synthesized copy() copies its Array<T> fields with Array.copy()
-  *(minor)* - Fix: array + and * return fresh owned copies on every backend, nested arrays included
-  *(minor)* - Feat: for ... of iterates views; fix string-array views reading as chars
-  *(minor)* - Fix: mv-struct array literals can be passed to Array<T> params, e.g. as a nested at_or fallback
-  *(minor)* - Feat: Array<T>? nullable arrays with ?. members; ?. chains now also work on the JS backend
-  *(minor)*
  !Feat: nullable call results must be null-checked before use
  BREAKING: a binding initialized from a call returning T? (or a ?. chain) may be null; reading it unchecked is now a compile error. Test it with != null, or read it through ?? or ?.
-  *(minor)*
  !Fix: binding a heap array is spelled (mv q / q.copy()); fix mv bindings and string-array literals
  BREAKING: const w = q on an Array<T> is an error (it shares the buffer); write mv q or q.copy()
-  *(minor)* - Feat: guards narrow the else arm, || disjuncts, ! negations and while conjuncts
-  *(minor)* - Feat: early exits — x ?? return, r !! return (or break/continue/panic/todo) in any expression
-  *(minor)* - Feat: match guards — case .rect(w, h) && w == h -> ...
-  *(minor)* - Feat: or-patterns in match arms — case .circle(n), .rect(n, _) -> n
-  *(minor)* - Feat: nested and struct match patterns — case .full(.circle(r)), case [x = 0, y]
-  *(minor)* - Feat: range match patterns — case 0..10 (half-open) and case 1..=9 (inclusive)
-  *(minor)* - Feat: generic methods — func map<U> = (self, func (T, out U) f, out Pair<U>)
-  *(minor)* - Feat: ordering overloading — #op_cmp gives a struct <, <=, > and >=
-  *(minor)*
  !Feat: typed Channel<T> for any element type (floats, structs, mv structs, payload enums)

  BREAKING: Channel() is now Channel<T>() (e.g. Channel<uint64>()); send_string/receive_string are gone — use a Channel<string> with send/receive
-  *(minor)* - Feat: nullable and array type arguments for generics (List<int?>, Set<int?>, Map<string?, V>)
-  *(minor)* - Feat: mv Array<T> params hand their buffer to fields, locals and calls; callees free the rest
-  *(minor)* - Feat: Array<E> of a data mv enum: with/set/copy/+/* deep-copy payloads, the buffer frees them
-  *(minor)* - Feat: Array<Box<T>> elements: with/set/copy/+/* clone each box, the buffer destroys them
-  *(minor)* - Feat: structs whose #init takes other parameters get a synthesized copy() (and Array copies)
-  *(minor)* - Fix: [ .. T(args) ] overrides with overloaded #inits; JS applies the overrides
-  *(minor)* - Feat: List<Box<T>>.copy() clones each box; structs with List<Box<T>> fields get copy()
-  *(minor)* - Fix: Box(…) infers its type argument from a container's element type (List<Box<int>>.push)
-  *(minor)* - Fix: free a Box call result used inline as a receiver or interpolated
-  *(minor)* - Fix: reject a Box<int> passed, declared, assigned or returned as an int (it passed the pointer)
-  *(minor)* - Fix: float array literals and `for v of [..]` on aarch64
-  *(minor)* - Fix: an uncalled function can loop over a raw array parameter
-  *(minor)* - Fix: Array methods and operators on an inline array field
-  *(minor)* - Fix: copying a Map of Box values clones each box
-  *(minor)* - Fix: arrays built from ranges (including runtime bounds) on JS, C and aarch64
-  *(minor)* - Fix: array literals of mv structs built from temporaries no longer double-free on aarch64
-  *(minor)* - Fix: `Array.with(x.to_string(), n)` uses the declared element type instead of a stray mono
-  *(minor)* - Fix: reads through a mv struct array element borrow it; copying one or a string param needs .copy()
-  *(minor)* - Fix: on JS, reading a mv struct out of a List or Map copies it; `m.get_or_panic(k).f` works
-  *(minor)* - Fix: on JS, Map and Set copies are deep and `ref v = m.get_or_panic(k)` writes reach the map
-  *(minor)* - Feat: spell element views as `view string[]` / `view Array<string>`
-  *(minor)* - Fix: `Map.copy()` of `mv` struct values no longer leaks the copies of empty slots
-  *(minor)* - Fix: generic-local field method calls and fifth struct params of methods now build on C and aarch64
-  *(minor)* - Fix: `a + b` and `a.add(b)` of fixed-size arrays keep the summed length
-  *(minor)* - Fix: `Array.with(call(), n)` with no declared type infers its element from the call result
-  *(minor)* - Fix: binding, assigning or passing a fixed-size array copies it (a length mismatch is an error)
-  *(minor)* - Feat: nested arrays: first, at_end, slice (a view of rows) and with return or copy whole rows
-  *(minor)* - Fix: nested arrays: at_or, set and literals copy rows instead of sharing them, on every backend
-  *(minor)* - Feat: Map.add(key, amount) adds to a number value in one lookup, inserting amount for a new key
-  *(minor)* - Feat: System.Process runs programs (argv, no shell), captures output, pipes stdin, spawns and kills
-  *(minor)* - Feat: enums declare methods and traits, and derive copy, to_string, hash and Equatable ==
-  *(minor)*
  !Fix: owning a List/Map element of a mv struct, or passing a mv enum to a mv param, is spelled
  BREAKING: list.at(0) of a mv struct needs .copy() or ref; a named mv enum arg needs mv or .copy()
-  *(minor)*
  !Fix: a for-of body can't change the List it iterates, and borrows its elements instead of copying
  BREAKING: changing the iterated List inside for-of (push, pop, set, ref pass, assign) is an error
-  *(minor)* - Feat: for-of loops over a List returned by a call (for v of make_list()), running the call once
-  *(minor)*
  !Feat: Http fetches https:// URLs over the platform TLS, with the new Tls connection type
  BREAKING: HttpError has a new tls case, so a match over every HttpError case needs it (or _)
-  *(minor)* - Feat: HttpServer for HTTP/1.1 servers (keep-alive, timeouts), with HTTPS from PEM files (listen_tls)
-  *(patch)* - Fix: mv struct args into Fiber/Thread no longer double-destroy; aarch64 inlined returns skip async joins
-  *(patch)* - Fix: doc comments for the System library and Controls APIs (shown by nomen docs and hovers)
-  *(patch)* - Fix: nomen docs shows enum case docs and whole first paragraphs of member docs
-  *(patch)* - Fix: native string copies keep NUL bytes instead of truncating at them
-  *(patch)* - Fix: fixed-length and Array<T> struct fields on C, aarch64 and JS
-  *(patch)* - Fix: bitset flags take doc comments; enum case and flag docs show in hovers
-  *(patch)* - Fix: free Array<T> fields of a nullable mv struct local on the C backend
-  *(patch)* - Fix: view T parameters of struct elements on C; reject using a view as a single struct
-  *(patch)* - Fix: reject passing a view of string elements to a view string parameter
-  *(patch)* - Fix: aarch64 links Slot.full(Shape.dot) — a payload-less case as an enum payload
-  *(patch)* - Fix: C builds an enum case whose payload is named r
-  *(patch)* - Fix: C copies an all-literal if/match join out on return instead of freeing rodata
-  *(patch)* - Fix: leaving a match arm early frees its payload and locals; return in a value branch returns
-  *(patch)* - Fix: aarch64 reads and writes generic struct fields (Pair<string>, Pair<bool>) at the mono layout
-  *(patch)* - Fix: C method calls on a struct rvalue receiver (Point(2, 5).sum()) compile
-  *(patch)* - Fix: JS emits a nested generic's specializations in its scope, reaching local structs' methods
-  *(patch)* - Fix: JS stubs a library function whose raw arms all fold away instead of returning undefined
-  *(patch)* - Fix: Channel<T> and trait-bound type errors point at the type argument, not the library declaration
-  *(patch)* - Fix: Array<Self> and struct-element Array fields compile; Array.with copies owning elements
-  *(patch)* - Fix: JS snapshots captured scalars and stores through ref string element borrows
-  *(patch)* - Fix: an Array moved into an owner on one branch is still freed on the other paths
-  *(patch)* - Fix: Array.set frees owning elements it replaces; Array<Self> runs user #destroy walks
-  *(patch)* - Fix: a float `<` switch case took the wrong arm on aarch64 (the peephole had no `mi` inverse)
-  *(patch)* - Feat: aarch64 struct methods get the branch peephole; pidigits, lru and edigits run 4-6% faster
-  *(patch)* - Feat: --release compiles the C backend at -O3 instead of -O2 (nbody 14% faster)
-  *(patch)* - Fix: C output compiles clean under clang -Wall (array refs, uint64 literals, parens, bool match)
-  *(patch)* - Fix: aarch64 fixed-array element writes and struct-array field layout
-  *(patch)* - Fix: `.set` on trait arrays, and fixed-size array params of trait default methods
-  *(patch)* - Fix: element field writes, mixed-name returned locals, and -Wextra-clean C output
-  *(patch)* - Fix: nomen docs documents a project's entry folder
-  *(patch)* - Fix: nomen test beside a src/ module
-  *(patch)* - Fix: report a missing import once per file, naming the type and the import to add
-  *(patch)* - Fix: no bool/mismatch errors on types an earlier error left unresolved
-  *(patch)* - Fix: nomen format drops a redundant type on a negative literal
-  *(patch)* - Fix: explain hyphenated folder and module-file imports with the fix
-  *(patch)* - Fix: no "never changed" warning for a var mutated through a field (q.m.set(...))
-  *(patch)* - Fix: reject a mutating call through a const value's fields (q.m.set(...)), like q.set(...)
-  *(patch)* - Fix: a const Box is const through its pointee: mutating calls are rejected, like field assignment
-  *(patch)* - Feat: faster aarch64 loops, carries, hashing, Maps, borrows, constructors, destroys and JSON scans
-  *(patch)* - Fix: List elements with a user #destroy no longer leak their fields on the C backend
-  *(patch)* - Fix: functions named like registers (b1, x2) now assemble on aarch64
-  *(patch)* - Fix: JS constructors fill required fields positionally and leave defaulted ones at their defaults
-  *(patch)* - Fix: string-literal match, array ctor overloads, at_or_null, string[] returns, postfix ! on JS
-  *(patch)* - Fix: const f = some_function takes the function's signature, so calls through f work
-  *(patch)* - Fix: reassigning a function binding to another function works on the JS backend
-  *(patch)* - Fix: for-of over fixed-array fields on aarch64, empty init.args slots, ref-lent mv params freed
-  *(patch)* - Fix: aarch64 loop variables passed by ref to a function went stale after the call
-  *(patch)* - Fix: a Thread or Fiber whose function returns a struct (generic or not) builds and returns it
-  *(patch)* - Fix: a range's end is read once before the loop on every backend, not re-read each pass on C/aarch64
-  *(patch)* - Fix: destructuring declarations work inside a bare `{ }` block and a `#if` arm
-  *(patch)* - Fix: a loop that adds two grouped sums to a variable on aarch64 no longer returns its initial value
-  *(patch)* - Fix: aarch64 destroys a block-local by its own type when the name is reused or shadows an outer one
-  *(patch)* - Fix: a local declared twice in the same scope is now an error
-  *(patch)* - Fix: aarch64 frees the strings in a tuple bound with `const` (a named tuple or a destructure)
-  *(patch)* - Feat: faster BigInt division for large operands (recursive Burnikel-Ziegler)
-  *(patch)* - Feat: Map and Set keep one control word per slot (one load per probe, one buffer fewer)
-  *(patch)* - Fix: aarch64 no longer rereads a float local from a stale register after storing to its slot
-  *(patch)* - Feat: aarch64 binaries keep internal labels out of the symbol table, so profilers name functions
-  *(patch)* - Feat: `Box<T>(make_t(...))` builds the call's result directly in the box, with no stack copy
-  *(patch)* - Fix: aarch64 float pairs no longer stall on an earlier sqrt or divide (nbody about 3% faster)
-  *(patch)* - Feat: aarch64 drops dead float values and frame stores (nbody about 14% faster)
-  *(patch)* - Fix: no stray debug output when #embed_file can't read its file
-  *(patch)* - Fix: a detached daemon still running when main returns no longer crashes on a freed global
-  *(patch)* - Fix: aarch64 string returns from a static method's match, and branch-reassigned literal locals
-  *(patch)* - Fix: C backend leaked (a ?? b) or (a + b) string receivers of a method call such as .to_lowercase()
-  *(patch)* - Fix: string `+=` and `*=` work (they built invalid code); `-`, `/`, `%` on strings are errors
-  *(patch)* - Fix: aarch64 break/continue no longer leaks a loop-local enum or result's payload

## 0.16.0
<sub>2026-11-25</sub>

-  *(minor)* - Feat: mv is legal only for owning types (fields, bindings, stores)
-  *(minor)* - Ownership spelling: mv required on owning fields and field stores; fresh initializers never take mv
-  *(minor)* - Ownership-spelling quick fixes on the three mv diagnostics (field requirement, store marker, fresh initializer)
-  *(minor)* - nomen format applies the ownership-spelling spellings (check-adjacent pass: field mv, store marker, fresh initializer)
-  *(minor)* - Retire the private keyword: visibility is pub/internal plus the implicit tight scope; trait members default pub
-  *(minor)* - Comptime string interpolation folds (and #error takes an interpolated comptime message)
-  *(minor)*
  Perf: value-level lane allocator — resident NEON kernels hold lane state in v-registers across the enclosing loop (mandelbrot -32/-33% aarch64); checker literal-bound discharge; vector-scratch register discipline
-  *(minor)*
  !Fix: let yields blocks, -> one-liners only
  BREAKING: `let` no longer introduces a one-line branch value (`if x let "yes"` → `if x -> "yes"`, match/switch arms already rejected it), and `->` no longer yields a block branch (`{ -> "yes" }` → `{ let "yes" }`) — one-line branches take `->`, block branches yield with `let`
-  *(minor)*
  Namespace-scoped visibility: pub/internal/unmarked resolve against file namespaces (docs/SCOPING.md); namespace imports grant their own names only
-  *(minor)*
  Language: panic and todo require parentheses around their message (panic("msg")) — the bare panic "msg" form is now a parse error
-  *(minor)*
  Language: match/switch catch-all arm moves inside the braces as 'case _' — the '} else' spelling is removed (catch-all must be the last arm, at most once)
-  *(minor)*
  Reserved-word reservation narrowed: enum and bitset case names join function and type names as exempt, so 'case todo'-style declarations are allowed
-  *(minor)*
  Reserved-word reservation narrowed: type names (struct/trait/enum/bitset/error) join function names as exempt, so `struct view`-style declarations are allowed
-  *(minor)*
  Constraint flow facts: early-return zero-guards, compound-guard conjuncts, and length non-negativity discharge index/divisor contracts; at_or_null(i) joins the runtime-checked access family
-  *(minor)*
  Copyable structs declaring #destroy are rejected with a named fix (declare it mv struct); destructors can no longer run per copy
-  *(minor)*
  Rename core/System/ClassBuffer.nm -> HandleBuffer.nm (ClassBuffer<T> -> HandleBuffer<T>), the last retired-class name in the tree
-  *(minor)*
  Method receivers: instance methods (and #destroy/#init) must declare self, ref self is required to write fields — including in #init — capital-S Self is rejected in favour of #self, and the static/instance call forms are enforced at call sites (no static keyword)
-  *(minor)*
  Value-struct ref self receivers derive the empty field set: every field a Copyable can declare is value storage, so wildcard receivers provably displace nothing — they compose with {}-narrowed ref params, the {} lint fires only on mv struct setters, and lifecycle receivers keep the permissive wildcard
-  *(minor)*
  !Fix: bitwise ops bind tighter than comparisons (the Go/Rust order)
  BREAKING: expressions mixing bitwise ops with comparisons without parentheses change meaning — `flags & mask == mask` now reads as `(flags & mask) == mask`; parenthesize the old grouping (`x == (a | b)`) to keep it
-  *(minor)*
  !Feat: for ref is a native element borrow
  BREAKING: the loop variable now aliases the element slot — writes land in the array immediately (an in-body read of the array sees them) instead of at the iteration's end; programs relying on the deferred write-back see the new value sooner
-  *(minor)*
  !Fix: retire the ufloat family — use float
  BREAKING: the `ufloat`, `ufloat32`, and `ufloat64` types no longer exist — they enforced nothing beyond their literals (a `ufloat` happily held `2.0 - 4.0` = `-2.0`). Use the signed `float` family; declarations get a named retirement diagnostic and recover
-  *(minor)*
  !Fix: => is lambda-only; branches use ->
  BREAKING: `=>` no longer substitutes for `return` in branch or statement positions (`if x => y`, `case .a => y`, `#switch` arms, a bare `=> expr`, and `return => expr`) — it is the lambda introducer only; use `->` for a one-line branch value or `return` for a function return
-  *(minor)* - Feat: string element borrows store through slots
-  *(patch)* - Fix: accept mv string parameters without the System library
-  *(patch)* - Fix: highlight the contextual 'type' keyword in the grammar
-  *(patch)*
  Perf: edigits divide-and-conquer radix conversion (byte-identical output, 1.41x aarch64 / 1.13x C at n=50000) + check_output argv pass-through for the split-path golden test
-  *(patch)*
  Perf: BigInt Knuth-D restructure — one product per quotient digit, per-target D4 shape (fused mul-sub on C, two-pass on aarch64/js); edigits 1.56x/1.62x at n=50000, pidigits -6%/-16%; new divrem invariant test
-  *(patch)*
  Perf: aarch64 duplicate-FPR-load CSE + float fcsel conversion — mandelbrot -9% (escape check ~25% -> ~14% of kernel); new asm_load_cse pass + tests
-  *(patch)*
  Lint fixes: for ref iterables and ref-alias sources no longer get the const recommendation, and a call counts as a read of its callee (called func-typed locals, type params constructed as T())
-  *(patch)*
  view-keyword fields (view T name) on plain structs are accepted: the Copyable verifier now honors the view keyword before the mv demand — a view member is a (ptr, len) borrow, never an owner
-  *(patch)* - Fix: statement switches warn when a -> arm value is discarded
-  *(patch)* - Fix: else if gets a dedicated diagnostic naming the switch fix
-  *(patch)* - Fix: Array.with resolves its mono per call site
-  *(patch)* - Fix: unique aarch64 string-array cleanup labels
-  *(patch)* - Fix: one Copyable-verifier error naming both fixes; SPEC copy/move/borrow table
-  *(patch)* - Fix: result/nullable diagnostics name the sibling operator
-  *(patch)* - Feat: format canonicalizes the T ! E result form
-  *(patch)* - Fix: 'in' in a for header names the 'of' fix
-  *(patch)*
  !Fix: retire T: type — spell type params type T
  BREAKING: the reversed `T: type` spelling no longer parses — declare comptime type parameters `type T` (the ordinary `Type name` order); existing declarations get a named retirement diagnostic and recover
-  *(patch)* - Fix: ref string element borrows name usable spellings

## 0.15.0
<sub>2026-11-20</sub>

-  *(minor)* - #if / #switch compile-time conditionals over META.arch / META.platform
-  *(minor)* - #for + META.info(T).fields compile-time field reflection
-  *(minor)*
  @-attributes (snake_case, one value each: string/int/float/bool) on structs and fields, consumed via META.attr / field.attr / has_attr
-  *(minor)*
  Standard library compile-time serde: json_decode_into<T> / json_encode<T> with @rename, @skip, nested structs and StableList containers (including nested), plus T() generic construction and META.name/is_struct/is_container type predicates
-  *(minor)*
  type parameters (`type T` / `T: type`) — pass a type as a function argument; comptime-only, erased from the specialization signature, composes with META.info / #for reflection
-  *(minor)*
  raw-block target selection moves into `#if META` — the in-band `#arch:`/`#platform:` tags are removed; a `#c` header line marks companion-C, unmarked blocks are the target default
-  *(minor)*
  raw blocks are now `#raw { ... }` directives — dialect/scope move onto the opener (`#raw("c")`, `#raw(…, "file")`); the triple-backtick fence and the in-band `#c`/`#scope:` lines are removed
-  *(minor)* - Generic instantiations as comptime type arguments
-  *(minor)* - Default construction for T()
-  *(minor)* - Target-independent ownership from folded destroy arms
-  *(minor)* - Zero-copy element encode in typed JSON
-  *(minor)* - Refill typed JSON decode in place, borrow the encode walk
-  *(minor)* - Comptime ints, #if arithmetic, #error
-  *(minor)* - Derives as #for trait defaults
-  *(minor)* - Struct-body pragmas and declaration generation
-  *(minor)* - Prefix splices on struct/trait names
-  *(minor)* - Braced suffix/middle name templates
-  *(minor)* - Type splices in generated members
-  *(minor)* - Brace-required name splices
-  *(minor)* - Comptime range iterables
-  *(minor)* - String-table iterables
-  *(minor)* - Enum cases iterable and case generation
-  *(minor)* - Attribute type-set iterables
-  *(minor)* - Generated extend: peer members on existing types
-  *(minor)* - Enum declaration name splices
-  *(minor)*
  Layout introspection: META.size_of / META.align_of / META.offset_of fold to comptime ints from the shared layout model (build_common/layout.ts)
-  *(minor)* - Nested #for: member loops inside generated type bodies expand against their own binding and compose with outer bindings
-  *(minor)* - Two-location diagnostics: errors on #for-generated code carry a spawned-at note pointing at the generating loop
-  *(minor)* - Deep payload splices: generated enum cases splice payload params from the case binding (c.params[i], c.param_count)
-  *(patch)* - Generic free functions specialize once across call sites (no duplicate definitions)
-  *(patch)* - Fix: nested container monos in the C emitter (in-place push splice lost the mono; META container classification)
-  *(patch)* - Fix: ref-param string assignment leaked the displaced pair (caller-side reclaim)
-  *(patch)* - Fix: nested StableList destroy leaks inner slabs (full idempotent mono destroy)
-  *(patch)* - Perf: json serde encode keys/values append in place, int decode cursor
-  *(patch)* - Fix: ref-param string displacement residuals (loop owns-flag, concat len half, may-store stale free)
-  *(patch)* - Fix: attribute names no longer drag library types into the link scan
-  *(patch)* - Fix: JS backend collects library enums (Controls module-load crash)
-  *(patch)* - type-arg forwarding through struct bodies
-  *(patch)* - Fix C-backend ref-string statement expression
-  *(patch)* - Reject Enumerable for-of that cannot lower
-  *(patch)* - raw_type_size rides the shared layout model (trait-field tails count in raw T_SIZE strides)
-  *(patch)* - #for diagnostics name the failing parameter and specialization site
-  *(patch)* - nomen format keeps the T ! E result-form spacing (the ! was squashed as a prefix operator)

## 0.14.0
<sub>2026-11-16</sub>

-  *(minor)* - Feat: try/catch handles the error side; match keeps .ok/.fail
-  *(minor)* - statement-position try handles unit results (out ! E)
-  *(minor)*
  Compiled-pattern regex engine (pattern compiled once to flat tables + bitmap classes + first-byte gates; ~2x on regex-heavy workloads on both backends) and an aarch64 store-clobber fix for compound-index Buffer stores
-  *(minor)* - BigInt: Toom-3 multiplication above Karatsuba (gate 600 limbs, measured crossover)
-  *(patch)* - Fix: !-lifting a payload-less case of a mixed error enum on aarch64
-  *(patch)* - Fix: assignment-position branching RHS (match/switch/if/try)
-  *(patch)* - Fix: branching RHS joins for struct/enum/field destinations
-  *(patch)* - C match temps reclaim nested enum-with-data payloads
-  *(patch)* - payload yields out of catch/match arms survive the match-end reclaim
-  *(patch)* - Fix: statement try on a value result is rejected by the discard rule
-  *(patch)* - Fix: guard-clause negation refines numeric ranges
-  *(patch)* - Perf: BigInt reciprocal single-limb division
-  *(patch)*
  Perf: mandelbrot 8-lane rewrite + NEON emitter operand-direct materialization, 4-buffer plans, multi-store loop bodies; edigits correct digit-buffer sizing + buffered single-write output
-  *(patch)* - NEON straight-line lane-group peel (mandelbrot aarch64 -16%)
-  *(patch)* - Fix: C backend leaks mv-owns flags across struct methods
-  *(patch)* - Fix: aarch64 nested main emitted a duplicate _main symbol
-  *(patch)* - Fix: C backend nested main redefined int main
-  *(patch)* - Fix: box trait-typed local branching joins
-  *(patch)* - Fix: join nullable-typed branching arms per-arm
-  *(patch)* - Fix: reclaim Box local in branching join
-  *(patch)* - Fix: join Box wrapper field branch stores
-  *(patch)* - Test: pin index-target branch stores
-  *(patch)*
  Compile-time tranche 1: asm pass pipeline table reuse, per-function-chunk drivers, memoized instruction parsing, bundled benchmark compiler runner
-  *(patch)*
  Perf: compile-time residuals (COMPILER_PERF tranche 1) — mask-based register liveness for the shared asm CFG passes, one-pass lift_functions, tsx→esbuild in ab.sh/leakcheck.sh, try_parse_generic_args lookahead gate

## 0.13.0
<sub>2026-11-12</sub>

-  *(minor)*
  Errors: the T ! E result form — error enums, bare-return lifting, the !! coalesce, postfix ! propagation, composed error sets (T ! E1, E2), and nullable chaining (a?.b)
-  *(minor)*
  Nullable chaining grows into a value: chains lower in declaration, assignment, return, and argument positions (flag-writing producer per backend), plus method-call hops (a?.m(args)), call bases (f()?.x) hoisted for single evaluation, and the final-nullable-member hop; spec + ERRORS_PLAN updated
-  *(patch)* - Fix: nullable `??` corners — call-left leak, `y.v` field spelling
-  *(patch)* - Fix: reject ?? on a non-nullable left

## 0.12.0
<sub>2026-11-12</sub>

-  *(minor)* - JavaScript backend
-  *(minor)* - Enums, match, switch in JS backend
-  *(minor)* - Generics and closures in JS backend
-  *(minor)* - Library containers in JS backend
-  *(minor)* - Option, Result, tuples, string methods in JS
-  *(minor)* - Format patterns in JS backend
-  *(minor)* - ref params and for-ref in JS backend
-  *(minor)* - Bitsets in JS backend
-  *(minor)* - Traits and dynamic dispatch in JS backend
-  *(minor)* - Set, Array.with, int lengths in JS backend
-  *(minor)* - Lower System library code on demand in JS
-  *(minor)* - int.parse, Random, Time in JS backend
-  *(minor)* - Casts, destructuring, function shapes in JS
-  *(minor)* - User and library #init constructors in JS
-  *(minor)* - Value-struct copy semantics in JS
-  *(minor)* - Array concat, Utf8 and misc ops in JS
-  *(minor)* - Views and array slices in JS backend
-  *(minor)* - nomen --arch js and JS backend docs
-  *(minor)* - Browser JS target and a Nomen REPL site
-  *(minor)* - JS backend supports Buffer-backed containers and skips unavailable library features
-  *(minor)* - JS backend: synchronous concurrency fallback
-  *(minor)*
  Warn on redundant type annotations: declarations whose annotation repeats what the initializer infers (constructor calls with fully-written generic args, self-describing literals) now warn under nomen check with a quick fix; nomen format already removes them
-  *(minor)*
  GUI lifetime follows the macOS convention: the process stays alive after the last window closes (Window.keep_alive); Window.quit() quits the app, Window.close() closes one window; manual-loop apps call Window.keep_alive
-  *(minor)*
  GUI app menu bar with Quit (⌘Q) and Dock-click reopen: the menu bar installs with every app, Quit unwinds main cleanly, and closing the last window then clicking the Dock reopens it
-  *(minor)*
  GUI apps default to the Nomen logo as their Dock icon (embedded from core/assets); Window.set_icon(png) replaces it app-wide; embed_file is binary-safe
-  *(patch)* - Fix enum printing, for-update, char arithmetic in JS
-  *(patch)* - 64-bit int wrapping in the JS backend
-  *(patch)* - Hoisted temps in condition-position calls (JS)
-  *(patch)* - List-of-struct iteration in the JS backend
-  *(patch)* - Primitive hash() in the JS backend
-  *(patch)* - Enum payload copy semantics in the JS backend
-  *(patch)* - Inline hoisted temps in the JS backend
-  *(patch)*
  mark_library_nodes walks every node, so declarations inside closures held by expressions (a lambda in a declaration value or a call argument) stamp as library — the GUI lint no longer false-positives on System code
-  *(patch)*
  Match and if/else arm clones no longer capture the scrutinee condition's hoisted argument temps, and nested if-expressions in branch values emit valid C
-  *(patch)* - Remove the orphaned emphasis tokenizer symbols (ziglings-era): nothing emits them
-  *(patch)*
  aarch64: stop emitting the tail branch-to-next before each return label — debug output matches release and the release text passes converge
-  *(patch)*
  Lay runtime Dock icons out on the macOS app-icon grid (824/1024 squircle) so any set_icon art is sized and shaped like native icons

## 0.11.0
<sub>2026-11-11</sub>

-  *(minor)* - Compile-time-checked format specs in string interpolation
-  *(minor)* - Grouping and exponential format specs
-  *(minor)* - Custom pattern format specs
-  *(patch)* - Fix displaced free on string reassignment
-  *(patch)* - Anchor inline call-result string args
-  *(patch)* - Isolate string ownership per struct method
-  *(patch)* - Preserve empty braces and comment gaps in formatter
-  *(patch)* - Show declared field sets in signatures

## 0.10.0
<sub>2026-11-10</sub>

-  *(minor)*
  Feat: declared field sets on ref params — `ref x { fields }` declares the fields a `ref` parameter may displace, enabling field-scoped borrow invalidation. Bodies are verified against the set, trait conformers must narrow it, and editor quick fixes add or extend it. Lints name the fields an un-annotated ref displaces, suggest `{}` for refs that displace nothing (so calls keep callers' borrows alive), suggest taking copyable non-mutating refs by value, and suggest bare `self` for un-mutated `ref self` receivers — each with a local quick fix where one exists. Trait method declarations carry the contract, generic-struct templates resolve their own fields, and the bundled System library declares a set on every concrete `ref` parameter, so calls into `core/System` invalidate precisely (trait receivers and primitive mutators stay conservative wildcards).
-  *(minor)*
  View-field staleness is per-field: mutating a view source poisons only the fields it sourced (declared-effects attribution); copies inherit staleness; unattributable merges keep the wholesale fallback
-  *(minor)*
  Place-scoped List element borrows: slot writes (set/set_or_panic) invalidate only the places they displace; i != j guard facts; sibling-slot borrows survive
-  *(minor)*
  Aliasing relaxation: two aliased ref params with disjoint declared field sets are accepted; wildcards and ownership params keep the rejection
-  *(minor)*
  Field-path bounds contracts discharge: guard facts consulted for path receivers (flipped literal + exact name), synthetic-self path keys, dotted-receiver shrink narrowing
-  *(minor)*
  Fix path-fact leak: comparison evaluator consults the base's shared bound arrays only for bare right sides; dotted paths use their path entry
-  *(minor)*
  LinkedList/Tree bounds discharge: Tree gains at_or/at_or_panic; count-keyed exact lengths (fresh=0, add=+1, setters preserve) with .count facts; param/return contracts forward exact lengths
-  *(patch)* - Guard Task result reads on empty handles; drop dead pthread_join fields
-  *(patch)*
  Fix containers zeroing non-owning value-struct arguments — `List.push`, `Buffer`, `Arena`, `Set`, `Map` and `LinkedList` now copy handle-like elements (a legal bare argument to a `mv` parameter) instead of taking and zeroing the caller's copy (`T_TAKES_OWNERSHIP`).
-  *(patch)*
  Fix symbol tokens carrying the preceding word's source offset — a word-adjacent symbol (e.g. the `)` after `nothing`) was anchored one token behind, shifting symbol-anchored error positions and editor offsets.
-  *(patch)*
  Fix the lint pass being suppressed by internal errors on synthesized nodes (`start: -1`) — warnings now run whenever the checker reports no user-addressable errors, so `nomen check` surfaces them for programs with string-field structs and auto-derived `copy` bodies. Also exempts the synthesized `copy` field store from the copy-out-of-a-field rejection (it strdups by design), and adds a `Use 'const'` quick fix to the var-never-changed warning.
-  *(patch)* - Fix first-check string-field copy errors
-  *(patch)* - Reject double start on Thread/Fiber (null-write guard)
-  *(patch)* - Reset the window close-forced latch after a forced close
-  *(patch)* - Copy missing checker stamps in clone_status/clone_node
-  *(patch)* - Maintain BigInt sign through arithmetic; sign-aware cmp
-  *(patch)* - Reconcile branch-local moves into the enclosing scope

## 0.9.0
<sub>2026-11-06</sub>

-  *(minor)* - Add StableList<T>: grow-only list whose element borrows survive push (checker exemption + for-of element iteration)
-  *(minor)*
  Swap JsonTree's raw slab for StableList (unsafe text lifecycle deleted); scope C-backend ref locals per body (JsonTree receipt); StableList raw calloc follows the audit-wrap convention
-  *(minor)*
  In-place construction for container pushes (GOOSE.md [#4](https://github.com/andrewjk/nomen/issues/4)): items.push(parse(x)) constructs the call result directly into the new slot in both backends — List.reserve split out of push, checker-stamped single-use argument, sret-into-slot lowering; no _param_N temp, no slot copy, no temp free.
-  *(minor)*
  Feat: in-place push for constructor arguments — push(Res(...)) constructs directly into the container's fresh slot on both backends; the temp home, the callee-side slot copy and the teardown disappear (shape micro-bench: C -55%, aarch64 -58%)
-  *(minor)*
  Feat: move-on-last-use for structs — a synthesized .copy() whose donor is provably dead rewrites to mv on both backends; the per-field deep copies (strdup per string field, fresh container per List field) and the donor teardown disappear (shape micro-bench, 2M iters: C -20%, aarch64 -29%)
-  *(minor)*
  Map.get_ptr value slot borrow + element-borrow rewrite (ref v = map.get_or_panic(k)); scalar element borrows fixed on both backends
-  *(minor)*
  JsonTree zero-copy ownership paths: take_text takes the builder's buffer (parse store) and get_text_view borrows the text (serialize read); json-serde -22% / -12%
-  *(minor)*
  In-place store for container sets (PERF_PLAN 6): lst.set(i, f(x)) / buf.set / map.set construct the call result straight into the destination slot — Map.set_slot_ptr probe-then-construct primitive, Buffer/ClassBuffer destroy_at displaced reclaim, both backends; no _param_N temp, no deep copy, no temp free
-  *(minor)*
  Enum payload in-place construction (PERF_PLAN 7): Result.ok(f(x)) constructs the payload straight into the payload slot — C Enum_case_init_take claims the produced buffer, aarch64 stores the raw pair or presets sret to the payload address; checker-stamped direct calls only, whole-site for string payloads
-  *(minor)*
  Perf: Regex/String O(n^2) accumulators (PERF_PLAN item 8) - bulk runs in match/replace_all, cursor memcpy array to_string, aarch64 string length-half fixes
-  *(minor)*
  Perf: Map/Set stored hash (PERF_PLAN item 9) - u32 per-slot hash words, hash short-circuit in probes, hash-free rehash, hash-move on backward shift; fixes OOB read in Map/Set copy
-  *(minor)* - Feat: devirtualize trait calls when the conformer is provably known (direct calls on both backends)
-  *(minor)* - Feat: StringBuilder numeric appends + overloads, single-pass int/float to_string and interpolation (PERF_PLAN item 10)
-  *(minor)* - Variable-mode enums: case-qualified types (Enum.case) store a value at its variant's size
-  *(minor)*
  Fix: declaring Map<K, UserStruct> no longer poisons UserStruct(...) ctor calls - the mv-destructure swap synthesizes zero-value constructor arguments, so struct-valued Maps work in-source on both backends
-  *(minor)*
  Fix: pairs-ctor structs with no synthesizable empty value swap in a zeroed slot - Map<K, Struct> declares for TVs whose required params (non-nullable Box/func/array) have no zero literal
-  *(minor)*
  Feat: exact List length facts + inclusive/negated/singleton/alias contract discharge; unguarded at(i) verifies after push/pop; pop narrows stale facts (closes an OOB-admitting hole)
-  *(minor)*
  Element-borrow read positions: for-of loop bindings and expression receiver temps alias the container slot (both backends); fix C slot-load alias emission with hoisted keys
-  *(minor)*
  mv string parameters transfer ownership (D3 argument position): callee owns and frees the pair, a consuming field store takes it raw; set_text takes mv string
-  *(minor)*
  add/alloc siblings: Buffer.store_take moves an owned value into the fresh slot (T_IS_VALUE_STRUCT), eliding the callee deep copy
-  *(minor)* - PERF_PLAN item 15: the aarch64 64-bit arithmetic folds (pooled constants, field forwarding, immediate shifts)
-  *(minor)*
  PERF_PLAN items 10/8: writer-form interpolation — numeric args render into the helper buffer (no per-argument to_string malloc)
-  *(minor)* - Feat: case types over generic enums (Option<int>.some) — mono-of-a-mono materialization + base tags
-  *(minor)* - Feat: case-to-base enum conversions at declaration+assignment sites
-  *(minor)* - checked case cast (r as Res.ok): enum base<->case conversions via as
-  *(minor)* - compound /= %= parse + operator-function dispatch (fixes %= on structs)
-  *(minor)* - integer / and % carry a compile-time divisor contract (zero rejection, guard discharge)
-  *(minor)*
  Tuple concatenation (+), arrays of tuples ([T1, T2][] / Array<[T1, T2]> with non-owning elements), base-spread base-type rejections, nested-raw-array errors, SPEC empty-array example fix
-  *(minor)*
  Nested arrays: int[][] / Array<Array<int>> / inferred [[...]], fixed-size outer of heap rows (scalar inner elements; locals and parameters)
-  *(minor)*
  Owning elements in arrays of tuples: heap-seeded constructor args via .copy(), element teardown ownership, plain-element destructure rejected
-  *(minor)* - Nested arrays: owning rows, 3+ levels, returns and struct fields
-  *(patch)* - Style: reformat Nomen sources across the repo with the current formatter
-  *(patch)* - Fix: audit-rewrite commented allocator calls in raw asm
-  *(patch)* - Fix: nested generics in generic struct bodies monomorphize (mono init params, clone body field retype)
-  *(patch)*
  Fix: close the Buffer_X/BigInt_X core-trust bounds bypass; cap facts record for ClassBuffer receivers; non-nullable references discharge != 0
-  *(patch)* - Fix: T_SIZE substitutes in unsafe-Nomen foreign-call args inside constant-if branches
-  *(patch)* - Fix: interpolate the type name in the box-copy rejection message (an escaped dollar sign emitted the raw template text)
-  *(patch)* - Fix: aarch64 backstops for malformed declare/if nodes; Init-main direct-build regression tests
-  *(patch)*
  Mark the slot-borrow primitives internal (Map.get_ptr, List/Buffer/StableList/ClassBuffer.slot_ptr) - user code reaches them only via the element-borrow rewrite
-  *(patch)*
  Fix: reassignment through ref trait params (boxed-handle slot write-back, displaced reclaim, ref mv-struct destroy deref)
-  *(patch)* - Fix: emit inline trait-conforming methods standalone; splice devirtualized inline calls (PERF_PLAN item 11 tail)
-  *(patch)* - Feat: devirtualize inherited trait default bodies (PERF_PLAN item 11 tail)
-  *(patch)* - Feat: Buffer word-pair slot copies for T_SIZE <= 16 (PERF_PLAN item 14)
-  *(patch)* - Feat: pack struct field layout order (PERF_PLAN item 12)
-  *(patch)* - Fix: List.remove_at_or_panic bulk tail move (Buffer/ClassBuffer move_range)
-  *(patch)* - Fix: StableList tail push stores into the chunk through a Buffer view
-  *(patch)* - Feat: Array.set in-place producer store (item 17c)
-  *(patch)* - Feat: JSON string/number scanners bulk-append runs (item 17d)
-  *(patch)* - Fix: Array<string> literal rows are heap-owned (set and for-ref writeback deep-copy)
-  *(patch)*
  Fix: for ref-of-strings item reassignment transfers the owned pair into the slot (was leaking one allocation per reassigned iteration)
-  *(patch)* - Fix: enum teardown frees struct payloads' heap fields; blob copies deep-copy owning payloads on both backends
-  *(patch)* - Fix: aarch64 leaf emitters terminate their own lines
-  *(patch)* - Fix: test compiles no longer inline stray parent .nm files
-  *(patch)* - Feat: in-place push through self.<field> receivers (PERF_PLAN item 2 remainder)
-  *(patch)* - Feat: complete the in-place push field-path tranche (PERF_PLAN item 2)
-  *(patch)* - Feat: last-use struct moves at transfer sites
-  *(patch)* - Fix: kept-copy struct field-store displaced leak
-  *(patch)* - Fix: synthesized copy seeds ctor args with owned copies
-  *(patch)*
  Feat: move-on-last-use for call args nested in larger expressions; pin Map.set two-argument stores (PERF_PLAN item 3 tail)
-  *(patch)*
  Fix: Map.get slot-borrow classification (carriers/bindings freed aliased strings); aarch64 methods free their mv-struct params' fields
-  *(patch)*
  Fix: aarch64 enum-with-data method-call sret temp undersized (match on call scrutinee SIGSEGV/SIGBUS); VN hoist refuses match-arm-scoped chain terms
-  *(patch)* - Element borrows: invalidate on ref-argument calls and container reassignment
-  *(patch)* - While loop: name the missing update clause when ';' dangles before the body
-  *(patch)* - JsonNode.text seeds null — the per-node seed strdup and its free are gone (PERF_PLAN item 5 remainder)
-  *(patch)*
  Fix: at_or joins the borrow-accessor family (no double free on its string field read); hoisted call args emit before their receiver temp
-  *(patch)* - Fix: Arena<T>.get classified as a slot borrow — value-struct payload test un-skipped
-  *(patch)*
  Fix: stack-balance false positive on a duplicated entry label — entry-candidate labels re-root at delta 0 in the aarch64 balance validator
-  *(patch)* - Fix: int64 constant folding beyond 2^53 — the aarch64 literal-op fold now runs on BigInt and wraps like the machine
-  *(patch)* - Fix: value-struct copy-assignment displaced order (self-assign UAF, displaced-copy leak)
-  *(patch)* - Fix: Map/Set.remove no-shift strand of owning entries
-  *(patch)*
  aarch64: normalize every string-returning function's return paths to heap-owned copies (matches C); fixes rodata freed by tuple/owned-field teardown
-  *(patch)* - Free owning struct/string array literal elements
-  *(patch)* - Keep float literal initializer stores across same-slot reloads
-  *(patch)* - Lower float remainder to fmod on both backends
-  *(patch)* - Fix struct-key operator operands on the C backend
-  *(patch)* - Fix aarch64 struct operator calls with call operands
-  *(patch)* - Accept var mv declarations; fix folded-arm generic decls

## 0.8.0
<sub>2026-10-23</sub>

-  *(minor)*
  Window.run: the App contract — the framework owns the event loop, resize relayout, and teardown (App trait + FrameEvents); Window.set_content/close; Container.set_document
-  *(minor)*
  Native click events: button-family controls arm target/action at construction and was_clicked drains the edge per control — no coordinates, no hit-testing, works inside Scrollables
-  *(minor)*
  Window.on_click/dispatch_clicks: registered click handlers over #handle view twins (ClickBinding list, per-frame drain before the app frame, gesture-recognizer arming for non-button views); fix use_c ctor companion dropping container-ctor field defaults and generic field member types (aarch64); fix a borrow copy's func-field dispose freeing a shared closure descriptor (both backends); seed the clicks list in the raw content_window fabricators
-  *(minor)*
  Handler desugar Stage 1: control .on_click closures hoist to hidden methods on the app and dispatch through a synthesized handle_clicks before frame — app-state handlers without captures; Window.on_click binding list retired
-  *(minor)*
  Handler desugar Stage 2: user composites the app owns are handler hosts — dispatch forwards down static field paths (children-first); Pagination self-drives via its own on_click arms, poll accessors retired
-  *(minor)*
  Handler desugar Stage 3: id up-calls — ref Trait params take conformer borrows, App gains the run_handler protocol, composites declare event APIs (on_page_change/tick; Pagination ships the first)
-  *(minor)*
  Handler desugar Stage 4: dynamic trees — List<MyRow> fields dispatch per element through the element borrow (ref T x = list.at(i) lowered to slot_ptr); ptr T returns are bare words in x0
-  *(minor)*
  Control events beyond clicks: on_focus / on_blur (first-responder snapshot edges) and on_input (per-text-change), each with its own synthesized dispatcher and App trait default

  Also: event-routing precedence — a declared event API (`on_<event>(id)` on the widget) wins over the builtin table on any receiver, so Control-conforming composites and non-GUI (voice-only) widgets define their own events without touching the compiler's event table.
-  *(minor)*
  Single event pump: all control events (click/focus/blur/input and future ones) dispatch through one App.handle_events slot — the App contract is fixed as events are added
-  *(minor)*
  Events are library-defined: on_<event> routes to the control's own take_<event> drain method (no compiler event table); window refreshes the focus snapshot per frame
-  *(minor)*
  on_right_click: window-level right-click handlers (Container.take_right_click drain, pump click-kind stamp); todo demo's right-click delete moves off App.frame
-  *(minor)*
  Mouse events: on_mouse_down (every button + click count + modifiers via win.mouse_button/mouse_click_count/mouse_modifiers), on_scroll (accumulated deltas via win.scroll_dx/scroll_dy), FrameEvents full mouse record; pump no longer drops other-mouse-downs
-  *(minor)*
  Keyboard events: on_key_down/on_key_up (keycode + modifiers + auto-repeat via win.key_code/key_modifiers/key_repeat/key_up_code), FrameEvents full input record; pump no longer drops other-mouse-downs or key events
-  *(minor)*
  Window lifecycle + move events: on_mouse_move (pointer position via win.mouse_x/mouse_y), on_resize (content rect via win.resize_width/resize_height), close_requested interception (win.close() forced bypass), FrameEvents pointer position + dt; run arms setAcceptsMouseMovedEvents
-  *(minor)*
  on_select on all seven selection-bearing controls (Select/Segmented/ComboBox/Tabs/ListView/Table/OutlineView — shared selection ring, take_select drains, payload via the existing selected_index/selected_row), and synthesized composite tick forwards (the desugar appends the per-frame owner forward to the app's dispatch pump)
-  *(minor)*
  SplitView holds divider positions across re-frames (a shared delegate) — set_position pins once and resizes stop re-dividing the panes
-  *(minor)*
  Menu/Toolbar on_item_select handlers — item picks dispatch as registered events (take_item_select drains + selected_item payload getter); clicked_item polls remain for manual loops
-  *(minor)*
  Registered pane roots (Container.set_pane + the Window.relayout pane pass) — tab/split pane grids re-lay with the run loop: apps register, the framework lays
-  *(minor)*
  on_double_click — the list-row "open" gesture as a registered event (the sugar over the mouse-down record: left button, click count 2; window-level broadcast, position via the dispatch window)
-  *(minor)*
  on_submit — Return-in-a-field as a registered event on TextBox/SecureField/SearchField (NSTextField target/action armed per constructor, a per-handle submit ring, committed text via the existing get_text)
-  *(patch)*
  Nested mv struct fields of container elements load as independent deep copies (the auto-derive copy gate now accepts Buffer/Map/Set fields)
-  *(patch)*
  Map/Set gain .copy(); container-element Map/Set fields load as independent deep copies; fixes the aarch64 deferred zero-arg variadic-init marshalling behind Map.copy
-  *(patch)* - Make structs with 'view' fields only usable in the current scope
-  *(patch)* - Always check declaration-level return types
-  *(patch)*
  Assigning to a ref alias re-points the alias itself: the assignment is adopted into the alias's own slot (an owning var, freed at scope exit) and the previously-aliased instance stays owned by its owner
-  *(patch)* - The freeze write-gate names the spawn that lent the donor ("'xs' is borrowed by the 'worker' spawn …")
-  *(patch)* - aarch64: deep-copy enum-with-data fields of container elements on mv load (stale free)
-  *(patch)* - Fix the internal 'Unknown value: _recv_N' check error on a chained Box deref through an accessor result
-  *(patch)* - Enforce the mv spelling on generic struct templates whose instantiation owns heap (was silently derived per-mono)
-  *(patch)* - Fix destructuring markers dropped by per-mono body clones; variadic params are callee-owned (mutable)
-  *(patch)* - Map's variadic init uses an explicit mv-destructure transfer chain; retire the temp-rooted mv-arg exemption
-  *(patch)*
  Fixed-array struct elements: correct ctor copy stride + uniform-heap detach on both backends, per-element destroy walks (trait-declared owned fields reclaimed), valid C emission for array fields
-  *(patch)*
  Buffer primitives: mv store_T reclaims displaced owned state behind per-leaf identity guards; alloc destroys and frees the old slab before the exact-cap calloc (modify_T's container leak re-recorded — a guarded reclaim is unsound there)
-  *(patch)*
  Unbounded todo demo controls, TextBox.set_placeholder, right-click events, Container.remove_leaf, List.remove_at_or_panic, constant folding across conditional branches
-  *(patch)* - Controls: Switch (NSSwitch/UISwitch) — the settings toggle
-  *(patch)* - aarch64: ABI thunk bridges float params/returns into aarch64_use_c C bodies (x/d register files)
-  *(patch)* - Controls: Slider (NSSlider/UISlider) — min/max/value for the manual loop
-  *(patch)* - Controls: Progress (NSProgressIndicator bar/UIProgressView) — value 0..1 + indeterminate flag
-  *(patch)*
  Controls: Spinner (NSProgressIndicator spinning/UIActivityIndicatorView); aarch64 naked-inline loads sub-word fields at storage width
-  *(patch)* - Controls: Radio (NSButton radio type) — group semantics stay Nomen-level; iOS deferred
-  *(patch)* - Controls: Toggle (NSButton push-on-push-off/UIButton selected)
-  *(patch)* - Controls: SecureField (NSSecureTextField/UITextField secureTextEntry)
-  *(patch)* - Controls: SearchField (NSSearchField/UISearchTextField)
-  *(patch)* - Controls: Select (NSPopUpButton) — items + selected_index; iOS block deferred
-  *(patch)* - Controls: Segmented (NSSegmentedControl/UISegmentedControl)
-  *(patch)* - Controls: Stepper (NSStepper/UIStepper) — min/max/increment + polled value
-  *(patch)* - Controls: TextView (NSTextView/UITextView) — multiline editing
-  *(patch)* - Controls: ImageView (NSImageView/UIImageView) — file path + SF Symbol, has_image
-  *(patch)* - Controls: DatePicker (NSDatePicker/UIDatePicker) — epoch-seconds value API
-  *(patch)* - Controls: ColorPicker (NSColorWell/UIColorWell) — 0-255 rgb component API
-  *(patch)* - Controls: LevelIndicator (NSLevelIndicator, macOS-only); aarch64: Mach-O-safe companion symbols for L-prefixed labels
-  *(patch)* - Controls: Separator + GroupBox (NSBox separator/primary styles, macOS-first)
-  *(patch)* - Controls: Tooltip helpers (view.toolTip by handle) — set/get, macOS-first
-  *(patch)* - Controls: Alert (NSAlert) — title/message/buttons + blocking run(); iOS deferred
-  *(patch)* - Controls: Sheet (beginSheet:) — content_window() exposes the sheet as a layout root; iOS deferred
-  *(patch)* - Controls: Popover (NSPopover) — content sizing + anchor-to-handle show; iOS deferred
-  *(patch)* - Sheet: content_window retains the sheet window so the Window-shaped copy's destroy is balanced
-  *(patch)* - Controls: Scrollable (NSScrollView document view) — content_window layout root, offset polling; iOS deferred
-  *(patch)* - Controls: Tabs (NSTabView) — per-page content_window layout roots; iOS has no counterpart, deferred
-  *(patch)* - Controls: List (NSTableView, single column) — C-global data-source bridge, polled selection; iOS deferred
-  *(patch)* - Controls: ComboBox (NSComboBox, editable + completing) — macOS-only; iOS deferred
-  *(patch)* - Controls: Menu (NSMenu context menu) — attach-to-handle, edge-triggered clicked_item poll; iOS deferred
-  *(patch)* - Controls: Toolbar (NSToolbar delegate items) — labeled push buttons, edge-triggered click poll; macOS-only
-  *(patch)* - Controls: SplitView (NSSplitView panes as layout roots) — programmatic divider position; iOS deferred
-  *(patch)* - Controls: OutlineView (NSOutlineView tree bridge) — C-global node pool, NSNumber items; macOS-only
-  *(patch)* - Fix: displaced-destroy of a generic-typed var reassigned in a nested scope emitted the bare (unmono) destroy symbol
-  *(patch)* - Fix: aarch64 float-to-int cast converted stale d0 instead of materializing the bits in x0
-  *(patch)* - Controls: Table (NSTableView multi-column) — view-based reusable cells, row-major C-global cell grid; macOS-only
-  *(patch)* - Fix: aarch64 custom #init staged by-address struct params as the struct itself when passing them to nested ctors
-  *(patch)* - Controls: NumberInput composition (TextBox + Stepper, int hundredths)
-  *(patch)* - Controls: OtpInput composition (five SecureFields in a row)
-  *(patch)* - Controls: Pagination composition (prev/next + numbered Button row, clamped page state); Button set_hidden/is_hidden
-  *(patch)* - Controls: Form composition (GroupBox + label rows over a ZStack); gallery Composites section
-  *(patch)* - Fix: float field defaults pool a .double entry; ctor function_data flushes after ret (literals landed inline)
-  *(patch)* - Controls: composites use direct field ctors and NumberInput's float API (int-math text formatting)
-  *(patch)*
  Fix: per-body variable_types isolation for struct methods/inits (a float param inherited a view-string's type and mis-lowered to_string on both backends)
-  *(patch)* - Scrollable: content_click window-to-document translation (free function, tuple destructure) and scroll_to_bottom
-  *(patch)*
  Container: a grow leaf carries the matching autoresizing size bit so the flexible region resizes live during a window drag
-  *(patch)* - Fix: Window.set_frame sent setFrame: (an NSView selector) — NSWindow needs setFrame:display:
-  *(patch)*
  Fix: Scrollable scroll_to_top/bottom set the clip origin directly (scrollPoint/scrollRectToVisible get constrained short of the edges live)
-  *(patch)* - Fix: Scrollable clamps the document height up to the viewport so short content stays top-anchored
-  *(patch)*
  Fix: Window.process_events drains an autorelease pool per pump (the manual loop leaked tens of MB/s: unbounded autoreleased AppKit objects)
-  *(patch)* - aarch64: string interpolation of 8+ arguments (helper frame collision)
-  *(patch)* - aarch64: ref-scalar receiver passed &caller-storage instead of its value (ref param interpolation read garbage)
-  *(patch)* - Fix: conditional mv string transfer leaked the not-taken path's heap string
-  *(patch)* - Fix: TextBox iOS get_text sent a typo'd Objective-C selector
-  *(patch)* - Controls: page scrolls; Toolbar.set_label; Table cell fix; measure cache (resize shrink)
-  *(patch)*
  Fix: C-backend trait-boxing referenced the audit-only malloc wrapper, so trait-typed mv parameters failed to compile in non-audit builds
-  *(patch)*
  Reject mixed aarch64_use_c bodies at check time (find_use_c_mixed_body); move Container's handle-0 guards into every arch block; build_and_check_output asserts BuildResult.errors; asm validator accepts external branch targets in split user-TU builds
-  *(patch)* - Fix: receiver-relative field accesses beyond the aarch64 immediate ranges
-  *(patch)* - Fix: List<Own>.at() element reads of destroy-aliasing structs are pure borrows (double-release)
-  *(patch)*
  aarch64: use_c raw blocks nested in control flow are now a check + build error (were silently dropped from the companion); mixed use_c/Nomen bodies already errored, nested ones escaped the top-level scan

## 0.7.1
<sub>2026-10-12</sub>

-  *(patch)* - Fix: Box<T>(T(...)) builds in place, eliding the struct copy
-  *(patch)* - Fix: split return-save stp/ldp beyond the +504 scaled-offset range
-  *(patch)* - Fix: reject ownership transfers out of bare mv-struct params
-  *(patch)* - Fix: swap replacement builds into a temp, not the sret buffer
-  *(patch)* - Fix: heap-own string locals reassigned a literal conditionally
-  *(patch)* - Fix: Box fields on mv-container elements deep-copy on load, transfer on store
-  *(patch)* - Fix: conditional mv-struct move no longer leaks its string default
-  *(patch)* - Fix: conditional move no longer leaks on continue
-  *(patch)* - Fix: heap Array<T> temp reclaim on the return path (aarch64)
-  *(patch)* - Fix: conditional return of a local owning string leaks its heap (both backends)
-  *(patch)* - Fix: owned return discarded in a while post-statement leaks (both backends)

## 0.7.0
<sub>2026-10-10</sub>

**Language changes — migration notes.** The ownership model was rebuilt this release: classes are gone, ownership is declared on the type, and `string` participates. The entry points:

-  *(minor)*
  Breaking: the `class` keyword retires — `class X { ... }` is now a compile error naming the fix: declare `mv struct X` (single-owner, move-only). Spell sharing where it happens: `ref` aliases (`ref Box<Node> q = p` — both names see one instance, the owner defers its free), `Box<T>` for heap indirection, `Mutex`/`Atomic<T>` for cross-task mutation, `WeakHandle<T>` for back-pointers. `extend class` retires with it (`extend struct` only).
-  *(minor)*
  Breaking: ownership is declared, not inferred — a bare `struct` is Copyable and the checker verifies the claim (a `Box<T>`, `mv struct`, or `mv enum` field is rejected, with the fix named: mark the struct `mv struct` or drop the field). `mv struct` bindings MOVE: `var Config c2 = c` is an error — spell `mv Config c2 = c` to transfer (c is invalid afterwards) or `c.copy()` for a deep copy. The same verifier covers enums: a case payload typed a `mv struct` requires `mv enum`. Passing a `mv` value bare to a function is a read-only borrow; `mv` params transfer; `ref` params are mutable borrows the call site must acknowledge.
-  *(minor)*
  Breaking: `string` is an owning type — initializing/assigning from another string variable requires `mv` (transfer) or `.copy()` when the source outlives the binding, reading a `string` field (and `return self.field`) requires `.copy()`, and a `mv string` parameter requires `mv` at the call site. Adds `string.copy()` (literals stay exempt).
-  *(minor)*
  New: `Box<T>` — a single-owner pointer to a heap-allocated value, the cycle-breaking and stable-address shape. Boxing takes ownership (`Box<Node>(mv n)`), access through the box is transparent (`b.value`), `Box<T>?` is the natural null slot, and an inline containment cycle (`var Node next`) is a compile error naming `Box<Node>` as the fix.
-  *(minor)*
  New: trait objects box at every trait position — a trait-typed value (binding, array element, call argument; struct fields are still pending) is a heap-boxed handle on both backends; boxing takes ownership, and bare trait params take the box (T3 stack-copy convention).
-  *(minor)*
  New: `WeakHandle<T>` — a generation-validated weak handle for child→parent / delegate back-pointers. The tracked object must be owned elsewhere (fresh temporaries are rejected); `#destroy` invalidates every handle to it; `h.get()` returns the live pointer or `null` (bind to `T?` and nil-check).
-  *(minor)*
  New: `Atomic<T>` — lock-free protected 64-bit slots shared across tasks (`load`/`store`/`fetch_add`/`swap`, sequentially consistent). An `Atomic<T>` field is the sanctioned way to mutate a borrowed capture from another worker (the freeze exempts it).
-  *(minor)*
  Breaking: the task-boundary sharing model is spelled at the call site — `Sendable` auto-derivation is gone (opt in with `: Sendable`); scalars/strings/`Copyable` structs cross by copy, `mv` structs move (donor invalidated), and a `mv struct` or `view` passed bare inside an `async` block is a checked region borrow: the join at the closing brace bounds it, and the freeze forbids writing, moving out, or `ref self`-mutating the donor while tasks read it. `.detach()` accepts owned (`mv`) captures only; app-lifetime state is a root-scope global (exempt). Thread, Fiber, Task, Channel, Mutex, Tcp, Tester and Random are now `mv struct`s — they move instead of alias.
-  *(minor)*
  New: nested nullable lowerings — `Box<T>?` (and pointer-shaped handles) null to the pointer itself; inline `T?` (Copyable or `mv`) keeps the companion `_has` flag. Nothing boxes silently.
-  *(minor)* - Breaking: keyword renames — `owning struct/enum` → `mv struct/enum`, keyword `move` → `mv`
-  *(minor)* - Language: remove the unused reserved words `in` and `cp`
-  *(minor)* - Breaking: rename the `must_use` modifier to `checked` (`pub checked enum Result<T, E>`)
-  *(minor)* - Breaking: rename the `extern func` FFI modifier to `foreign func` (avoids the `extend` collision)
-  *(minor)* - Feat: bare nested block statements — a plain lexical scope whose mv values release at the closing brace (both backends)
-  *(minor)*
  Breaking: remove the Func<T, R> func-type alias — spell func types as 'func (params, out result)' (a parse error points at the new form)
-  *(minor)*
  Breaking: match/switch else arms move outside the case braces — 'match x { cases } else { ... }', consistent with if/else
-  *(minor)*
  Phase N tranche 2: R1 checked region borrows (owning structs + views at the task boundary), R3 freeze, sound spawn packing on both backends
-  *(minor)* - Phase N tranche 3: WeakHandle<T> (generation-validated registry, #weak construction hook, destroy invalidation)
-  *(minor)* - Phase N tranche 4: Atomic<T> protected slots, ref-arg spawn borrows, protected-slot freeze derivation
-  *(minor)* - Phase B tranche 1: owning struct/owning enum declared ownership + the Copyable verifier
-  *(minor)* - Phase B tranche 2: Box<T> (transparent boxed owning pointers, cycle detector, Box fields in structs)
-  *(minor)*
  Phase B tranche 3 (B4): trait objects box at every trait position — boxed handles on both backends, tier-1 demotion, boxing-takes-ownership rules (moves donors, rejects ref/view sources and trait-handle copies), the T3 stack-copy convention at bare Trait params, and dispatched destroy through the vtable shim.
-  *(minor)*
  Phase R tranche 1: the #spawn construction hook on owning structs (inline-value C construction, sret aarch64 helper) — the launch surface classes monopolize now reaches the value tier
-  *(minor)*
  Phase R tranche 2: Thread/Fiber/Task as owning structs (handle fields, inline nursery-spawn emission, value-self Awaitable.wait, owned-return reassignment + boxed moved-trait-arg fixes)
-  *(minor)*
  Phase R tranche 3: Channel/Mutex/Tcp/Tester/Random as owning structs (Sendable dropped, spawn region-borrows + global exemption, split-build WeakHandle fix, root-scope owning-struct globals)
-  *(minor)*
  Retire the class keyword: it now emits the retirement error and parses as an owning struct (STRUCT_PLAN_3 Phase R, the flip)
-  *(minor)*
  B1 full cutover: the Copyable verifier over the closed owning predicate (string fields make a struct owning), declared-ownership migration across core/ and the corpus, bare owning params are read-only const borrows (pbv shell retired), move-transfer rows on both backends
-  *(minor)*
  STRUCT_PLAN_3 phase B1 backend cutover: owning structs' string fields are uniformly heap (ctor strdup, owning stores strdup + displaced reclaim, scope-exit destroy frees unconditionally) on both backends; borrow-accessor bindings (.at/.first/.slice/.load/.at_or_panic/.get_or) strdup their copies; method string returns normalize to heap for vtable dispatch; move-base literals and recv carriers follow ownership
-  *(minor)*
  STRUCT_PLAN_3 D3 endgame: `string` is a declared owning type — bindings/assignments from another string variable require `move` or `.copy()`, string field reads and `return self.field` require `.copy()`, owning fields reject borrowed stores, `move string` parameters demand `move` at the call site, container stores transfer, and the silent last-use assign copy is retired. Adds the `string.copy()` method; literals remain exempt. String captures in lambdas stay backend snapshots with checker read-invalidation.
-  *(patch)* - Phase A: spelled ref class aliases; fix prefix-move transfer gap and aarch64 class transfer double-destroy
-  *(patch)*
  Phase N tranche 1: checked region borrows at the task boundary (root rule + detach owns its captures); fix root-scope class globals on both backends
-  *(patch)*
  Phase B tranche 4: owning structs own class-typed fields (var spelling, transfer-on-store, displaced reclaim, destroy on both backends), the field restrictions collapse into the Copyable verifier, and the nullable lowerings are pinned (Box<T>? null pointer, inline companion flag, nullable owning-struct return normalization)
-  *(patch)* - Fix generic construction without call-site type args linking the generic's init
-  *(patch)* - Fix aarch64 box member access on a call result
-  *(patch)* - Track nullable field/box bases for member access
-  *(patch)* - Fix aarch64 nursery join clobbering promoted registers
-  *(patch)* - Sweep vp check lint/type findings hidden behind the formatting gate
-  *(patch)* - Post-R cleanup: remove dead class-keyword plumbing; reword stale class diagnostics to owning-struct vocabulary
-  *(patch)*
  Backend fixes: aarch64 swap write-back struct-copy, ClassBuffer.modify move contract, nullable owning-field construction/displacement destroy fixes on both backends, capture_destroys recursion
-  *(patch)*
  Box transfer ownership: Box<T>(move x) drops donor string records (shallow copy takes ownership); generated Box destroy reclaims string-only pointees — fixes guarded .at() short-circuit reads through boxed elements
-  *(patch)* - Fix: 'move ... swap' on a string leaked at runtime
-  *(patch)* - Fix: trait-typed root-scope globals
-  *(patch)* - Fix: borrow-accessor carrier leaked deep-copied containers
-  *(patch)* - Fix aarch64 trait-handle re-boxing in a loop (SIGSEGV)
-  *(patch)* - Fix: aarch64 container destroy over-destroying empty cap slots
-  *(patch)* - Fix: box value-struct conformers into trait enum payloads
-  *(patch)* - Fix: box fresh-ctor trait enum payloads
-  *(patch)* - Fix: boxing a string-field conformer no longer leaks
-  *(patch)* - Fix: free trait-dispatched string returns
-  *(patch)* - Fix: trait-target string field writes are uniform-heap
-  *(patch)* - Fix: owning-struct func-field closure lifetime
-  *(patch)* - Fix: enum-case .copy() string args leak — hoist an owning _param temp (both backends)
-  *(patch)* - Fix: string? .copy() preserves null (null-guarded lowering, result typed string?)
-  *(patch)* - Fix: mv-from-untracked string donor leaked/stale-freed (C declare + assign paths)
-  *(patch)* - Fix: box trait-returning switch/match/if joins (both backends) + park box-copy source across malloc bl
-  *(patch)*
  Fix: trait-default bodies link — bind self/params on aarch64; scope C trait-body state; reclaim fieldless mv conformers' trait fields
-  *(patch)* - Fix: trait-field reassign on mixed conformer sets no longer frees rodata
-  *(patch)*
  Fix: nested trait-field conformers — custom-init seeds trait defaults (both backends); destroy predicate sees trait-declared state
-  *(patch)* - nomen test now lists discovered test files up front and streams each file's result the moment it finishes

## 0.6.13
<sub>2026-10-04</sub>

-  *(patch)*
  aarch64: call-bearing auto-inline unlocked (splice state-leak fixes: nir_site_allocs restore, dest-hint isolation); transitive splice cost model
-  *(patch)* - aarch64: NEON shifted-read vectorization (load_T(i+c), c>=1) with per-element event-order soundness rule
-  *(patch)*
  aarch64: NEON byte (.16b) element kinds — load_u8/store_u8 primitives + planner descriptor; index-temp class exemption for shifted reads
-  *(patch)*
  checker: shifted-bound discharge — path±int bound rendering, path-vs-path guard mirroring, transitive relaxation + path_bounds consultation
-  *(patch)*
  checker: variable-shift index discharge (load(j + d) vs j < n - d) with referenced-token invalidation; fix numeric-range transfer for shifted args
-  *(patch)*
  aarch64: frame-slot store-store kill (orphaned pending store drops when the slot's next block access is another store); pidigits -1-2.4%

## 0.6.12
<sub>2026-10-02</sub>

-  *(patch)* - Fix: moved-param teardown clobbered fat-string returns

## 0.6.11
<sub>2026-10-02</sub>

-  *(patch)* - Fix: nomen test loses records in parallel runs
-  *(patch)* - Fix: aarch64 force-heap borrow-init double free
-  *(patch)* - Fix: moved value-struct param teardown leak
-  *(patch)* - Fix: stale ownership flag in ctor field defaults

## 0.6.10
<sub>2026-10-02</sub>

-  *(patch)* - Cheapen aarch64 asm pipeline: shared lift, label maps, parse memo
-  *(patch)* - aarch64 displaced container-field reclaim + field-read borrow fixes
-  *(patch)* - per-test leak attribution in nomen test --audit
-  *(patch)* - explicit free_strings in aarch64 field destroys
-  *(patch)* - audit runtime: diagnose unmatched frees, mode-matched system object

## 0.6.9
<sub>2026-10-01</sub>

-  *(patch)* - parallel nomen test files
-  *(patch)* - StringBuilder.to_string resets len/cap so the builder is reusable
-  *(patch)* - Auto-discover audit_runtime.c for --audit (bundled fallback)
-  *(patch)* - Fix chained receiver temps, C container move-assign mono lookup, aarch64 anchor-walk array cleanup

## 0.6.8
<sub>2026-10-01</sub>

-  *(patch)*
  Array<T> params accept varying-length literals (stamp dropped on conflict instead of erroring); raw T[] params keep the conflict check
-  *(patch)*
  C branch builders copy heap_string_fields per branch (in-place record adds leaked into siblings, freeing zero-init field defaults)
-  *(patch)* - Fix: value-struct elements in aarch64 Array<T> literals
-  *(patch)*
  nomen test accepts --release: optimized test/bench builds (optimize passes + clang -O2), so t.bench numbers are meaningful
-  *(patch)* - nomen test links the build result's companion C file (spawn/UI test files no longer fail to link)
-  *(patch)* - #embed_file + test binary CWD contract
-  *(patch)* - conditional ref-param string field transfer
-  *(patch)* - Buffer field deep-copy in container elements

## 0.6.7
<sub>2026-09-30</sub>

-  *(patch)* - Fix: owning container fields transfer/deep-copy in containers
-  *(patch)* - Fix: normalize plain = assignment operator
-  *(patch)* - Fix: nullable scalars everywhere: simple enums/bitsets get the _has flag, file-scope globals apply initializers, flagged-nullable container/array elements and data enums are rejected

## 0.6.6
<sub>2026-09-30</sub>

-  *(patch)* - Fix: null-safe string dup on struct return
-  *(patch)* - Fix: string[] parameter length on C
-  *(patch)* - Fix: switch case condition temp placement
-  *(patch)* - Fix: exclusive-branch string field records
-  *(patch)* - Fix: loop promotion shared carried registers
-  *(patch)* - Fix: aarch64 value-struct branch field stores
-  *(patch)* - Fix: nullable ?? string result ownership
-  *(patch)* - Fix: conflicting array param lengths rejected
-  *(patch)* - Fix: nullable string local assignment aliasing the source (aarch64 dup gate)
-  *(patch)* - Fix: override-constructor returns normalized (dangling heap-local fields)
-  *(patch)* - Fix: last-use scan misses checker-hoisted interpolation reads
-  *(patch)* - Fix: override ctor displaced-copy reclamation + hoisted arg emission
-  *(patch)* - Fix: aarch64 never evaluated non-literal field defaults
-  *(patch)* - Fix: #init computed-seed ownership: record/reclaim on both backends
-  *(patch)* - Fix: ref-param field stores transfer records to caller
-  *(patch)* - Fix: warn on redundant move on value-struct fields

## 0.6.5
<sub>2026-09-29</sub>

-  *(patch)* - Fix: reject moved value-struct local at trait boundary
-  *(patch)* - Fix: nullable scalar values track null via a companion flag
-  *(patch)* - Fix: initialize and free trait-declared fields
-  *(patch)* - Fix: nullable struct member ownership
-  *(patch)* - Fix: normalize struct constructor returns
-  *(patch)* - Fix: pair-load string array elements
-  *(patch)* - Fix: treat field-read string locals as borrows
-  *(patch)* - Fix: allow raw as an identifier

## 0.6.4
<sub>2026-09-28</sub>

-  *(patch)* - aarch64 nullable struct local frees guarded on _has flag
-  *(patch)* - nullable struct reassignment reclaims old value
-  *(patch)* - global const array literal initializers
-  *(patch)* - move destructuring for tuples and structs
-  *(patch)* - last-use move inference for tuple literals
-  *(patch)* - tuple return string transfer, no dangle
-  *(patch)* - for-of over field access chains
-  *(patch)* - aarch64 call-chained field receiver address
-  *(patch)* - tuple return string normalization
-  *(patch)* - drop dead C epilogue auto-free
-  *(patch)* - fix aarch64 func-value string return leak
-  *(patch)* - fix aarch64 func-value arg overflow and ordering
-  *(patch)* - reject lambda arity mismatch against zero-param func type

## 0.6.3
<sub>2026-09-27</sub>

-  *(patch)* - nested field write through a class-typed field
-  *(patch)* - nomen test: audit leaks count as failures
-  *(patch)* - honor --in over package entry
-  *(patch)* - Regex: lookbehind, counted repetition, non-capturing groups
-  *(patch)* - nullable func types (func? / Func<...>?)
-  *(patch)* - lambda assignment to func variables/fields
-  *(patch)* - returned value structs no longer leak string fields
-  *(patch)* - owning struct args: reject aliased params the callee writes
-  *(patch)* - owning-struct arg gate applies to library too
-  *(patch)* - pass-by-value for owning value-struct args
-  *(patch)* - move-declared params of owning value structs transfer ownership (no boundary copy, source invalidated)
-  *(patch)* - copy() synthesized for monomorphized structs and required-param inits
-  *(patch)*
  CLI: dev-tree asset resolution prefers the repo's live core/ over a stale cli/core bundle copy left by an old build (published installs unchanged)

## 0.6.2
<sub>2026-09-24</sub>

-  *(patch)* - Fix: Regex engine escapes (\r, \n, \t) and pattern-escape lint
-  *(patch)* - aarch64: spill call args across sibling arg evaluation
-  *(patch)* - fold composed const strings into single literals
-  *(patch)* - regex: continuation-aware alternation backtracking
-  *(patch)* - add List.set_or_panic (runtime-checked write)
-  *(patch)* - hoist composed module consts like functions
-  *(patch)* - StringBuilder: explicit member visibility
-  *(patch)* - nomen test: name the failing stage in reports
-  *(patch)* - fold module-level primitive const initializers

## 0.6.1
<sub>2026-09-24</sub>

-  *(patch)* - Fix: System::Text import dragging Controls into builds; test TUs as .m on macos
-  *(patch)* - Fix: Regex prefilter dropped nullable first atoms
-  *(patch)* - Fix: void lambda lowered as value return
-  *(patch)* - Fix: variable_types leaked across function builds
-  *(patch)* - Fix: audit-only free wrapper emitted in non-audit asm
-  *(patch)* - Feat: StringBuilder read-back/trim API

## 0.6.0
<sub>2026-09-23</sub>

-  *(minor)* - Thread.start/detach and Fiber.start become real library methods with lexical nursery capture (ASYNC_PLAN phase 1)
-  *(minor)* - Spawnable<T> trait; Thread/Fiber conform; mono clones carry substituted trait args (ASYNC_PLAN phase 2)
-  *(minor)* - #spawn construction marker; special form keyed on the member, not the name (ASYNC_PLAN phase 3)
-  *(minor)* - Drop generalized Awaitable construction sugar; #spawn is the only construction hook (ASYNC_PLAN phase 4)
-  *(minor)* - Shrink Sendable to shared class/trait refs; exempt moved and copied values; retire nursery borrows (ASYNC_PLAN phase 5)
-  *(minor)* - Runtime dependency keyed on library body content; declared Task deps replace token scan (ASYNC_PLAN phase 6)
-  *(minor)* - Add Random (splitmix64) to the System library
-  *(minor)* - Add Task.is_done; fix aarch64 Channel.send_string fiber wake
-  *(patch)* - Fix aarch64 large immediate expansion
-  *(patch)* - Fix aarch64 class ctor stack imbalance
-  *(patch)* - Fix aarch64 trait dispatch receiver marshalling
-  *(patch)* - Fix aarch64 class field ctor default
-  *(patch)* - Fix aarch64 value-struct ctor dest in return buffer
-  *(patch)* - Fix aarch64 class-field chain receiver
-  *(patch)* - Fix aarch64 moved-param destroy base
-  *(patch)* - Fix aarch64 adr and literal-pool range
-  *(patch)* - Fix aarch64 null string return strdup
-  *(patch)* - Fix aarch64 if/else branch scope frames
-  *(patch)* - Fix aarch64 to_string force-heap init
-  *(patch)* - Fix aarch64 fold of reassigned string vars
-  *(patch)* - Fix: no space before paren in `panic(`, `move(`, etc
-  *(patch)*
  Strip redundant generic constructor annotations (`var keys = Buffer<TK>()`); infer the type instead. Colour generic `<...>` brackets and type parameters in the extension.
-  *(patch)* - Add demos/async GUI demo app; record async-loop FOLLOWUP notes
-  *(patch)* - Fix owned-return receiver leak (chained Task handles)
-  *(patch)* - Fix aarch64 fn-value spawn rodata result crash
-  *(patch)* - Fix aarch64 zero-arg spawn ctor signature
-  *(patch)* - Return inside async block joins the nursery
-  *(patch)* - Fix aarch64 string accumulation in a loop inside async
-  *(patch)* - Fix aarch64 spawn ctor arg types conflicting across sites
-  *(patch)* - Free unconsumed string task results at future release

## 0.5.0
<sub>2026-09-21</sub>

-  *(minor)*
  Replace the spawn keyword with the Thread class: spawn fn(args) becomes Thread(fn(args)).start(), and the nursery escape hatch name.spawn(fn(args)) becomes name.start(Thread(fn(args))); spawn leaves the reserved-words list (Phase 0 of ASYNC_PLAN.md)
-  *(minor)*
  Add Fiber: stackful coroutine tasks over the worker pool. Fiber(fn(args)).start() yields a Task<T> like Thread, but a waiting fiber parks (freeing its worker) instead of blocking; Fiber.yield/is_fiber, Fiber.start_on(buffer) on a caller-provided stack (C backend), and Fiber.set_cooperative for no-thread single-threaded runs
-  *(minor)*
  Park-aware Channel: an empty receive from a fiber parks on the channel wait list instead of blocking its worker, send wakes parked receivers, and a cancelled waiter returns instead of waiting forever; cancellation now reaches parked fibers (Task.cancel/nursery timeout schedule the owning fiber and restore its task-local cancel flag on resume); fix __nomen_future_timedwait to use a real absolute deadline
-  *(minor)*
  Add the async I/O netpoller (kqueue/epoll) with __nomen_io_wait parking fibers on socket readiness, and a non-blocking Tcp stdlib (listen/accept/connect/send/recv/recv_all/close); concurrent-connection scale validation and the Http port are still pending
-  *(minor)* - Closure descriptor ABI: func values carry { code, env, owned } (Phase 1 of docs/CLOSURE_PLAN.md)
-  *(minor)* - Closure captures phase 2a: lambdas capture outer scalars by copy (heap env + owned descriptor, freed at scope exit)
-  *(minor)* - Closure captures phase 2b: lambdas capture outer strings (deep-copied into the env with a per-lambda destructor)
-  *(minor)* - Closure captures phase 2c: lambdas capture non-owning value structs by copy
-  *(minor)*
  Closure captures phase 2c part 2: lambdas move-capture owning value structs, class instances, and nested capturing closures (donor-local invalidation, env destruction)
-  *(minor)*
  Closure captures follow-ups: move-captured move parameters, class-backed trait references, and move-only capturing values (func-field ownership, value-struct field rejection)
-  *(minor)*
  Make Thread(fn(args)) / Fiber(fn(args)) real storable library classes: eager argument binding, start-later, and must-start enforced by #destroy (destroying an unstarted value aborts with an explanation)
-  *(minor)*
  Accept zero-argument function values in the spawn construction — Thread(() => work(base)) with the lambda's captures as the eager arguments — including through the nursery escape hatch
-  *(minor)*
  Own the spawn env's packed arguments (deep-copied strings, copied-and-destroyed owning structs) so tasks cannot dangle their donors' buffers; allow non-Sendable class arguments inside nurseries as join-bounded borrows (detach still requires owned args); add the Awaitable trait (Task<T> conforms); and make cancellation observable to channel-waiting thread tasks with the nursery join waiting for done after cancel
-  *(minor)*
  The Awaitable construction sugar generalizes beyond Thread/Fiber: any user class conforming to Awaitable with the spawn-field contract (uint64 task/result_slot/cancel_flag/future, optional started) takes the same eagerly-packed construction, launches through the new Task.pool_submit / Task.future_* library seam, dispatches through the Awaitable vtable, and monomorphizes as C<T>; a contract-missing class gets a dedicated compile error
-  *(minor)*
  Anonymous functions gain the keyword form inline (func (out int) { ... }, func (x) => x * 2) and the block-without-arrow form parses inline too; passing a func-typed binding as a call argument no longer false-mismatches ('int (expected func)') or resolves to the static descriptor over the local's heap closure
-  *(minor)* - Add #init field-completeness checker diagnostic
-  *(minor)* - Remove block-body lambda forms: '=>' now takes a single expression only; block bodies require the func keyword
-  *(minor)* - Missing return now fires for signature-merged lambdas (declaration annotation, func-typed arg, func-typed field)
-  *(minor)* - Add nested func types and closure factories
-  *(minor)* - Add Func<> function types
-  *(patch)*
  Fix the nursery futures list overflowing at 64 concurrent spawns (fixed stack array -> heap list on the C backend, pointer slot on aarch64); un-skips and passes the concurrent Tcp echo test at 256 connections on both backends
-  *(patch)* - Fix: Channel #destroy frees only owned-string payloads
-  *(patch)* - Fix: aarch64 frame offsets past the imm12 limit
-  *(patch)* - Fix: Mutex.lock parks in the threaded model
-  *(patch)* - Fix: one shared concurrency runtime per process in C system_lib builds
-  *(patch)* - Fix: aarch64 system companion carries library aarch64_use_c bodies
-  *(patch)* - Fix: finish async Phase 3 — Http over Tcp, growable nursery lists, module-level statements
-  *(patch)* - Fix: scope aarch64 status.moved per struct method body
-  *(patch)* - Runtime deadlock detector: abort with a wait-graph dump instead of hanging silently
-  *(patch)* - Thread(fn(args)).detach(): daemon tasks on a dedicated detached pthread that never block nursery join or process exit
-  *(patch)* - Fix aarch64 closure captures read through address-taking paths (method receivers)
-  *(patch)*
  Lower the spawn runtime onto the closure descriptor ABI (the pool, fiber scheduler, and daemon launcher take a single task closure) and fix the daemon form's double-free of its args struct
-  *(patch)*
  C backend: string methods on view string receivers alias the view into the callee's pair (test/view_string_methods.test.ts)
-  *(patch)*
  C backend: switch case-condition statement hoister no longer shreds statement expressions (splits at top-level semicolons only)
-  *(patch)* - Custom #init first field write no longer destroys uninitialized garbage (C + aarch64)
-  *(patch)* - Re-assigning a borrowed class alias from another borrow keeps it non-owning (C backend)
-  *(patch)*
  While-loop condition temporaries re-evaluate every iteration (C + aarch64); hoisted call args no longer freeze the condition
-  *(patch)* - field = move local into a value-struct field transfers ownership (splices the source) instead of dangling it
-  *(patch)* - C trait dispatch: ref args rooted at class locals now pass &slot (address-of was dropped)
-  *(patch)* - nomen format: hyphenated import names survive formatting (intra-name hyphens bind tight)
-  *(patch)*
  nomen test: *.test.nm entries no longer inline their folder's sibling test files (quadratic build weight OOMed the suite)
-  *(patch)*
  fix quadratic string volume in the C emitter (scratch-buffer speculative emission + node-driven statement tails); 4MB-code builds no longer OOM
-  *(patch)*
  aarch64 emitter: chunked code buffer + per-function bodies kill the quadratic string-volume cost (endsWith peeks, whole-file peephole scans, peephole spread overflow)
-  *(patch)* - Fix: aarch64 trait dispatch ref class-local arg marshal
-  *(patch)* - Fix: dispose inline capturing lambda descriptors at direct call sites
-  *(patch)* - Fix: dispose inline capturing lambda descriptors at method and trait-dispatch call sites
-  *(patch)* - Fix: aarch64 closure direct-call inlining
-  *(patch)* - Fix: check func value signatures at use sites
-  *(patch)* - Fix: nested function absorbs enclosing hoisted temporaries

## 0.4.0
<sub>2026-09-17</sub>

-  *(minor)*
  Constructor overloading: multiple #init functions with differing parameter types; constructor calls resolve the overload by argument count and types on both backends
-  *(minor)* - replace BigInt.new with an int #init overload
-  *(minor)*
  Buffer/ClassBuffer modify_T: sound in-place slot mutation (the load-modify-store dance) on both backends; generic func (T, out T) params monomorphize correctly; C func-pointer signatures use tag forms; aarch64 func-param calls pass fat-string pairs
-  *(patch)*
  move-param leak fix: a method call on a moved class param no longer disables the callee's epilogue reclaim unless the method can retain its receiver
-  *(patch)*
  fix monomorphization of generic-enum returns from generic-struct methods (signature, locals, deferred case constructions)
-  *(patch)*
  base-seeded literals: scalar override values are evaluated into temporaries before the base copy/init, so an override reading the destination sees the pre-assignment value
-  *(patch)* - fix aarch64 variadic-pairs Map constructor (value-struct TV tuple packing passed the first word instead of the address)
-  *(patch)*
  fix generic enums with class/trait payloads: mono case payload rides as a struct Tag pointer on C, payload ownership enforced at check time, payload destroy+free at scope exit on both backends
-  *(patch)* - Fix: residual string hazards
-  *(patch)* - Fix: bitset immediates, self rewrite, array scoping
-  *(patch)* - Fix: modify_T-corpus aarch64 ownership bugs (store_T move, mono string fields, ctor clobber)
-  *(patch)* - Fix: match-expression result lowering (aarch64 fat-pair join, C reassign switch)
-  *(patch)* - Fix: field-override destination reads, move-reassign ownership
-  *(patch)*
  Fix enum-with-string-payload ownership in value structs (field stores, destroy walk, sret field-read returns) on both backends
-  *(patch)* - Fix aarch64 inline splices: isolate body locals so nested generic splices (List.at, JsonTree) compile correctly
-  *(patch)* - Scope-label same-named nested types so the build's flat type table can't be poisoned (struct/class/enum/bitset)
-  *(patch)* - Enums with string payloads as container elements: owning Buffer/List deep-copy on both backends
-  *(patch)* - Add internal visibility modifier; make Buffer internal to the System library
-  *(patch)* - Add readonly fields (read anywhere, assignable only inside the declaring type)
-  *(patch)* - Re-export Buffer with a sound public API; drop the _T suffix from the size-aware primitives
-  *(patch)* - Enforce internal type-name visibility; fix generic struct-field swap codegen
-  *(patch)* - Remove dead Buffer address pipeline (ASM_PLAN_3 tranche K) and its BuildStatus fields
-  *(patch)*
  Fix folded store addressing on aarch64: the region-bracket base-fold's bare-induction register was dropped when the tranche-K hoist block was removed, so store_int through a folded base indexed with a stale staging register (edigits segfault, pidigits wrong digits)

## 0.3.0
<sub>2026-09-14</sub>

-  *(minor)* - string replace_first/replace_all with view needle/replacement
-  *(minor)* - System::string query methods: index_of, contains, prefix/suffix, char_code_at, substring, trim, case mapping
-  *(minor)* - StringBuilder.append_string_view and seed: memcpy views without to_string copies
-  *(minor)* - char classification: is_digit, is_alpha, is_alphanumeric, is_ascii_space
-  *(minor)* - Regex.captures: capture group extraction into List<string>
-  *(minor)* - Regex.find + RegexMatch: mvzr-style match positions
-  *(minor)* - Regex lazy quantifiers: *? +? ??
-  *(minor)* - Regex case-insensitive matching: *_ci wrappers via pattern folding
-  *(minor)* - Regex backreferences: \1-\9 incl. quantified and lazy forms
-  *(minor)* - Regex \s \d \w shorthands with \S \D \W complements
-  *(minor)*
  Add `unsafe` (library-only): ptr T values, pointer indexing, pointer casts, and generic T_SIZE/T_NEEDS_STRDUP/T_FAT constants; rewrite core memory primitives (Buffer alloc/grow/zero/destroy, StringBuilder ensure/append/seed/destroy, Array at/first/at_end/set, String at/set) as unsafe Nomen with memory externs
-  *(minor)* - Base-seeded struct literals: [ .. base, field = value ] replaces the T() + [ ... ] override syntax
-  *(minor)* - string.char_code_at is bounds-constrained; add char_code_at_or / char_code_at_or_panic
-  *(minor)* - nomen check/build on a project file anchors to the package.jsonc entry
-  *(minor)* - Joiner walks the import graph cycle-safely; self-import and unresolvable-import diagnostics
-  *(minor)*
  Two-tier rule for value-struct trait conformers: cross-conformer reassignment, trait-array elements, and call-boundary passes of value-struct-backed trait locals are now check-time rejections; the inline local form is documented as tier 1 (docs/TRAITS.md)
-  *(minor)*
  Reject passing a view string where an owned string parameter is expected — call .to_string() to materialize (was: silent alias on aarch64, clang error on C)
-  *(minor)*
  Add System.Arena<T> + ArenaRef<T>: a generational arena (one owner, copyable generation-checked handles) for the single-ownership parent/child-reference pattern (allmark PORT)
-  *(minor)*
  Allow move on trait-typed parameters (checker + both backends reclaim via the trait <Trait>_destroy shim), unblocking add(move Renderer r) style APIs
-  *(minor)*
  Func-typed struct/class fields: declare, assign, and call s.f(args) via an indirect call (allmark BlockRule object shape)
-  *(patch)*
  Scope trait_class_locals per function body so a trait-typed local in one monomorphized body cannot poison later bodies' auto-free
-  *(patch)* - Verify Map rehash auto-free is fixed by trait_class_locals scoping; add regression test
-  *(patch)* - aarch64 custom init: spill fat string params as (ptr,len) register pairs so following scalars read the right registers
-  *(patch)* - C init: dup class string field literal defaults so reassignment/destroy never frees rodata
-  *(patch)*
  C return/cast: lower return 0 with a struct out type to a zero-initialized compound literal so Map<string, Struct> compiles
-  *(patch)* - Verify explicit List<Trait> annotations check clean (regression test)
-  *(patch)* - Reject func-typed struct/class fields with trait guidance; fix func-type field parse
-  *(patch)* - Allow methods to return class borrows rooted at self (accessor pattern); non-self borrows still rejected
-  *(patch)* - Constraint verifier: literal-length facts, same-base offset algebra, dotted-path offset args
-  *(patch)* - Tokenize escape pairs left-to-right; decode char-literal escapes in both backends
-  *(patch)* - Materialize rvalue trait receivers once; reclaim owned receivers on both backends
-  *(patch)* - aarch64 trait dispatch: free owned string results when all conformers return owned heap
-  *(patch)* - Checker: synthesize func-value calls for any signature (incl. out returns) and signature-check reassignment
-  *(patch)* - Map() + set() works for class/trait values; variadic pairs gate refined
-  *(patch)* - System.Text UTF-8 helpers (Utf8, Chars, CharIndex)
-  *(patch)* - Fix string-literal byte hazards (fold, lengths, NUL)
-  *(patch)* - Remove stale tuple bug report, already fixed
-  *(patch)* - aarch64: strdup a heap-local string stored into a ref-param struct field (store used to dangle)
-  *(patch)*
  aarch64 backend: constant rematerialization — float literal-pool loads become fmov immediates (hoisted out of hot loops), movz-range literal-pool loads become mov immediates
-  *(patch)*
  aarch64 backend: stack-staging elision — push/pop staging pairs around computed indexes become direct register reads (mov-form rename verdict-gated on exact liveness; bare pairs deleted as identities)
-  *(patch)*
  aarch64 backend: pointer-walk strength reduction — single-access loop addressing becomes post-index walked pointers (`ldr [w], #stride`), killing the index arithmetic from the memory op
-  *(patch)*
  aarch64 backend: auto method inline mechanism for small unmarked methods (ensure/clear-shaped) — lands kill-switch-only (default OFF) pending the JsonTree splice crash root-cause
-  *(patch)*
  aarch64 backend: ×2 unrolling of validated straight-line loop cycles (pre-guard hoist + body/guard duplication, exact for every trip count)
-  *(patch)*
  aarch64 backend: auto method inline unlocked (default ON) — small unmarked methods splice at call sites; bodies calling T-generic Buffer methods (load_T/store_T) take the real call (JsonTree crash class gated out)
-  *(patch)*
  aarch64 backend: naked inline expansion for allocation-free leaf bodies — BigInt limb accessors, ClassBuffer alloc/grow and JsonTree slab primitives converted from raw asm to plain Nomen (single-sourced across backends); List.at now takes a real call (generic-nested splice gate)
-  *(patch)* - Fix C-backend trait-typed local poisoning invalid C
-  *(patch)* - Scope aarch64 trait-class bindings per local
-  *(patch)* - Close C value-struct conformer dispatch gap
-  *(patch)* - Fix nullable string initialized to null emitting invalid C on the backend
-  *(patch)* - null into string? params and aarch64 defaulted nullable-string fields now lower to the zero pair
-  *(patch)*
  Trait-typed local copies of value-struct slots now build on C (concrete-struct declaration); class-backed trait-slot copies and value-struct stores into class-backed slots are check-time rejections; borrow-slot reassignment no longer destroys the shared instance on C
-  *(patch)*
  Reject storing a borrowed class value into an owning (move) class field — the borrowed shape double-freed on both backends; the move-param mutator idiom stays legal
-  *(patch)*
  Fix trait dispatch through container elements: C no longer takes the address of a class-typed receiver expression (container element), and aarch64 no longer frees a borrowed trait slot's container-owned element on reassignment
-  *(patch)*
  Plain func_call resolution must not resolve to a struct/trait method (a method named like a free function, e.g. Arena.free vs the extern free, stole the call)
-  *(patch)* - Fix lambda arguments and func-typed values on aarch64; reject func signature mismatches

## 0.2.3
<sub>2026-09-10</sub>

-  *(patch)* - Fix namespace imports resolving directories and spaced :: segments
-  *(patch)* - Desugar for x of List to element iteration

## 0.2.2
<sub>2026-09-10</sub>

-  *(patch)* - Fix: unify bound namespaces and chain inclusive bounds
-  *(patch)* - Fix: view to owned transfers materialize

## 0.2.1
<sub>2026-09-10</sub>

-  *(patch)* - Fix: honor --out as the linked binary path
-  *(patch)* - Fix: view receivers and view structs in Lists

## 0.2.0
<sub>2026-09-10</sub>

-  *(minor)*
  Rename keywords: `mov` → `move` (reads as English like the rest of the keyword set) and `strict` → `must_use` (names the actual rule — values may not be silently discarded — and avoids the one-letter `struct` collision)
-  *(patch)*
  Fix: C backend alias-own flags leak across functions (undeclared _alias_owns_X compile error when a later function reuses a variable name that a borrow was bound to in an earlier one)
-  *(patch)*
  Fix: C backend string-ownership sets (string_borrow_vars, moved_string_vars, heap_strings, owned_string_vars, moved) leak across functions like the alias maps did — a borrow-only local name in one function suppressed the scope-exit free of an unrelated owned same-named variable in a later one (leak visible under --audit)
-  *(patch)* - Add --audit/--audit-runtime support to the test command
-  *(patch)*
  Fix: element type of a cross-file generic return resolved order-independently — the mono instantiation is flowed at call time and materialized on demand at member access, so implicit-typed results (const diffs = combined(a, b)) no longer degrade to the bare type param in entry-first merge order
-  *(patch)*
  Fix: owned-string expression temps never freed on aarch64 — string comparisons (==/!=) now spill-and-free owned heap-temp operands (the result-type gate missed bool-yielding comparisons), grouped operands like ("a" + "b") + "c" classify as owned temps, nested-in-function callees resolve through their emission label, and the C backend's spill-and-free path no longer drops the != inversion
-  *(patch)* - Fix aarch64 ref-deref arg clobbering arg 0

## 0.1.0
<sub>2026-09-09</sub>

-  *(minor)* - Replace / namespace separator with :: and add qualified references (Namespace::Name) in code
-  *(minor)*
  Convert Http to the error-enum pattern: Http.get/post now return Result<string, HttpError> (new core/System/Stream/HttpError.nm) instead of a plain string with a 0 status sentinel
-  *(minor)*
  Add a `strict` enum modifier: values of a strict enum (core `Result`) can no longer be silently discarded in statement position — bind (`var _ = f.close()`) or match deliberately. Also fixes latent aarch64 pair-store range bugs the new discard locals exposed.
-  *(patch)*
  check/build: walk switch/match case subtrees in every generic AST scan via the shared child_nodes helper (warnings, ownership, last_use, string mutation scan, objc/NEON/inline/heap-return scans)
-  *(patch)* - Fix: keywords can't be used as variable, parameter, field, type, or case names
-  *(patch)* - Fix: validate imports
-  *(patch)*
  Fix: editor loads project-relative imports (subfolder modules) for hover/go-to-definition/diagnostics, refs work on generic type arguments, and import validation only applies to System-rooted paths
-  *(patch)* - aarch64: registerize loop inductions in region brackets
-  *(patch)* - Fix call-free scan missing struct operator calls
-  *(patch)* - Fix asm validator rejection of numeric local labels
-  *(patch)*
  Plain string assignment now restores value semantics (s = t strdups an owned copy) with move-on-last-use transfer for provably dead sources; fixes cross-scope dangle, return-escape, and ref-mutation aliasing UAFs on both backends
-  *(patch)* - aarch64: scratch-pool receiver hoists in region brackets
-  *(patch)*
  Close the plain string assignment residuals: borrow-initialized assignees now take an ownership restart (borrow receptions strdup'd on both backends, sound under untaken restart branches), explicit s = mov t actually transfers (was a C double free), and the C move gate accepts bare-variable-initializer sources
-  *(patch)*
  Convert core raw #arch blocks to plain Nomen (Math.power, primitive hashes, String.hash, Regex.find_next_byte); fix C-backend primitive-method self deref and add sxtb/sxth/sxtw to aarch64 asm validator
-  *(patch)* - Add extern func C-FFI declarations; convert atoi and strdup raw blocks to it
-  *(patch)* - Fix free library function resolution from parameterless main
-  *(patch)* - Fix checker name resolution shadowing core bodies
-  *(patch)* - aarch64: reload raw `#arch: aarch64` block params after control flow
-  *(patch)* - extern Math.log, method extern labels
-  *(patch)* - Fix: SLP pairs only form in call-free scopes (extern-sqrt nbody miscompile)
