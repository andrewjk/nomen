# Things that tripped me up writing Nomen

Kept while porting the compiler, as candidates for `NOMEN_AGENTS.md`, SPEC.md
or a better diagnostic. Add to it whenever something costs a compile cycle.
Bugs go in `FOLLOWUP.md`; ideas for the port itself go in `IMPROVEMENTS.md`.

## Worth adding to NOMEN_AGENTS.md

Syntax:

- `switch { case cond -> … }` tests conditions. To compare one value with
  patterns, use `match value { case "a" -> … case _ -> … }`. `switch value {`
  is a parse error, and one that reports a dozen follow-on errors.
- The ban on `else if` covers the expression form too:
  `if a -> x else if b -> y else -> z` must be a `switch`.
- `=>` takes one expression. A lambda with a block body is
  `func (int a) { … }`, not `(int a) => { … }`.
- Words you'd reach for as names are taken: `of`, `swap`, `error`, `out`.
- `panic` takes a plain string literal: no interpolation, no variable. Print
  the details first.
- A `Result`'s cases are `.ok` and `.fail` (not `.err`).

- An arm of a `match` or `switch` can't be `-> return x`, or `->` a call that
  returns nothing: use a block.

Functions as values:

- A `func` parameter can be called or passed on, but a closure can't capture
  it, and it can't safely be kept in a field.
- Closures can only be moved. For a callback shared by several owners, store
  an id and `switch` on it.

Declarations:

- A global read by a function above its declaration needs its type spelled
  out: `pub var Pool<Node> pool = Pool<Node>()`. The compiler then warns that
  the annotation is redundant; it isn't.
- Every `.nm` file in a folder is one module, and files in the parent folder
  are pulled in too. Give each scratch program a folder of its own.

- A global has to be declared before a struct that uses it, in the order the
  files are joined.
- A struct whose fields all have defaults takes no constructor arguments: make
  it, then set the fields.
- `x as int16`, not `int16(x)`.

Library names that aren't what you'd guess:

- `Map.has(key)`, not `contains`; `get_or(key, fallback)` for a default.
  (`string` does have `contains`.)
- `StringBuilder.append` takes a string, `int`, `float` or `char`; there is no
  `append_char`.
- `int` to `float` is `n as float`, not `n.to_float()`.
- `float.to_string()` always has a decimal point (`3.0`) and switches to
  exponents at 1e16 and below 1e-4, unlike JavaScript.
- `File`, `FileLock` and `Directory` need `import System::IO`, and `Tcp`, `Tls`
  and `Http` need `import System::Net`; `List`, `Map` and `Console` only need
  `import System`.
- `Regex` calls take the pattern first: `Regex.test(pattern, input)`. To use one
  twice, `Regex.compile(pattern)` gives a `CompiledRegex`.
- Nothing gives the working folder; declare `foreign func getcwd`.
- `Init.args` is a fixed 16 entries, `""` after the last argument: use
  `init.argc`.
- `Console.write_error` and `write_error_line` write to stderr.

Memory:

- `const b = a` on a string is an error, including at file scope: write
  `a.copy()`, or `mv a`.
- Indexing and slicing need bounds the compiler can prove. `at_or(i, x)` is
  the way out when it can't.

- A string read from a global can't be passed to a function that changes that
  global: pass a `.copy()`. It counts as changing it if anything it calls does.
- A method can't return a borrow of another global, only of `self`.
- A method of your own named like a string's (`copy`) makes the check for that
  think any call of that name changes what yours does. Name it something else.

- `x.at(i).text += f()` copies the left side when `f` may change it. Where it is
  long, make the right side first.
- A parameter can't have the name of a global, in any module of the program.
- A global can't be given a new value in a file joined before the one that
  declares it. Call a function in the declaring file (`FOLLOWUP.md`).
- A field default that names a global string moves it, and every later use of
  the global is then an error. Write the literal, or `.copy()`.
- A struct with an owned field (`mv name = ""`) has to be `mv struct`.
- `Regex` recurses for each round of a repeated group: `(?:[^"]|\\.)*` over a
  few thousand characters overflows the stack. Let a round take many:
  `[^"\\]*(?:\\.[^"\\]*)*`.
- A function that returns `ref out T` from a `StableList<T>` hands back a copy,
  so its fields can't be set. From a `List<Box<T>>`, `ref out Box<T>` can.
- An `mv struct` with a `#destroy` is the way to say "free these when I return",
  whichever `return` that is. If it changes a global, though, every call ends
  every borrow from that global, as any call may run any destructor. Have it
  queue the work, and do it from an ordinary function.

- A test for a leaked or copied string needs text made at run time. A constant is
  never copied or freed, and `"one \{1}"` is a constant.

- `text += "…\{f(x)}…"` copies all of `text` first, in case `f` changes it. In a
  loop, make the new part on its own line and append that.

- `for i of at + 2..end` is an error: `..` binds tighter than `+`, so this adds a
  range to a number. Give the start a name first.

- A program that recurses deeply (a parser, a tree walk) can overflow the stack
  when built without `-O2`, though it is fine with it.

- When a program has errors, the compiler checks it a second time with the whole
  library, so a failing check takes about twice as long as a passing one.

## From writing the port

- **Small samples don't reach size limits.** Reusing part of a larger spare array passed all 52 samples on three
  backends, and failed on the first array of over 2^20 items. Only the self-build has those: run it after any change to
  how the runtime stores things.
- **A function value moves the lists it captures.** A list used both inside a function value and after it
  can't be a plain `List`, so the translator leaves those in the pool.
- **An empty list isn't `undefined`.** A function that returned `undefined` for "no parameters" came to return an empty
  list, which its caller stored as "has parameters". Before giving up `undefined`, look at what the result is stored in.
- **State kept across a phase that frees its memory.** The aarch64 backend frees every list its assembly passes made,
  apart from those it is told to keep. When `main` began to hold panics back across those passes, their lines were freed
  and reused, and one sample of 52 had other code in their place. Anything held across the passes has to be saved in
  `start_scratch`.
- **A number that stands for something else.** `Infinity` and `NaN` are large integers in the port, so `isFinite` has to
  reject a range of values rather than one: when it didn't, two false constraint errors came out of 9 samples.
- **Two record types in one parameter become one type.** The translator gives them one table, with the fields of both.
  Pass the few values that are needed instead.
- **A number kept as an `int` loses its fraction without a word.** The port read `0.5` and `1.0` as "not a number", so
  `share > 0.5 = 1.0` was rejected and `>= 0.9 = 0.75` could have been accepted. No sample had a decimal limit. Where
  the original says `number`, look for what can be a fraction before choosing `int`.
- **Splitting one folder into several changes what each file can see.** A folder is a namespace: names need `pub` and
  an import to be used in another, and a function of your own with the name of one in `System` becomes ambiguous.
- **Files are joined in the order they are imported**, not by name, so a program that passes by luck of the order in one
  folder can fail in several. That turned up three compiler bugs, all fixed.
- **`undefined` in a sum is `NaN`, and `NaN` is never less than anything.** A large negative stand-in for "no number" is
  less than everything, so an unproved constraint came out as broken. Stand-ins need their own functions for `<`, `+`
  and the rest.
- **The order of an object's fields is part of its behaviour.** Walks take a node's children in the order its class
  declares them. One table for all the node classes had another order, and a cancellation warning went missing.
- **A flag for an exception is cleared by whoever looks first.** A `catch { continue }` that goes on with an outer loop
  has to leave the flag set in the inner one, or the outer loop carries on with half a result.
- **Compare on programs that are wrong, too.** The samples all compile. The tests' programs with errors found
  differences that 1,426 good files didn't, and a crash in the TypeScript version.

- **`case x -> value` in a `match` that is a statement drops the value**, without a word, also as the last thing in a
  function that gives something back. Write `case x { return value }`, or `return match …`.
- **Tests that write a program to the temp folder also read the `.nm` files one folder up.** A scratch file left in `$TMPDIR`
  made two of the language server's tests fail. Keep scratch files in a folder of their own.
- **The port's C target makes a `foreign func` inside a file-scope `#if` call itself forever**, when the program is a
  folder. The TypeScript compiler doesn't. Declare C functions outside the `#if`, and only call them from inside it.

## Better fixed in the compiler

- A `{` in a string inside an interpolation (`"\{f("a {")}"`) is "Unterminated
  string": the braces are counted without skipping strings.

- `switch value {` could say "use `match` to compare a value" and stop there.
- The redundant-annotation warning on globals used before their declaration.
- C errors reach the user when a name is a C keyword or macro (`asm`,
  `signed`, `INT64_MIN`).
- A function and a global with the same name aren't reported: the C compiler
  finds them.
- In a multiline string, a continuation line with nothing after its `"` followed by another continuation line closes the
  string: the scan skips white space (line breaks too) after the `"`, and takes the next line's `"` for the end. Write
  the blank line as `\n` at the end of the line before.
