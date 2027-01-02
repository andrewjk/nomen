# Things that tripped me up writing Nomen

Kept while the compiler was being written in Nomen, as candidates for `NOMEN_AGENTS.md`, SPEC.md
or a better diagnostic. Add to it whenever something costs a compile cycle.
Bugs go in `FOLLOWUP.md`, ideas for the language in `IMPROVEMENTS.md`.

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
  declares it. Call a function in the declaring file.
- A field default that names a global string moves it, and every later use of
  the global is then an error. Write the literal, or `.copy()`.
- A struct with an owned field (`mv name = ""`) has to be `mv struct`.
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

## More that cost time

- **`case x -> value` in a `match` that is a statement drops the value**, without a word, also as the last thing in a
  function that gives something back. Write `case x { return value }`, or `return match …`.
- **Tests that write a program to the temp folder also read the `.nm` files one folder up.** A scratch file left in `$TMPDIR`
  made two of the language server's tests fail. Keep scratch files in a folder of their own.
- **`quick.sh` builds with the last compiler that went well**, so running it twice doesn't build the new one with itself. Run
  `compiler/dev/self.sh` or `npm run build` for that.

## Better fixed in the compiler

- `switch value {` gives four errors. It could say "use `match` to compare a value" and stop there.
