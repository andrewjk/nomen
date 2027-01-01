# Rule changes in the fast compiler

What `compiler/fast` accepts, rejects or does differently from the current compiler. Each entry can be
changed back on its own; the ones that need a decision come first.

## Agreed

1. **Some proofs have to be helped.** Constraints are proven while compiling, and there are no checks at run time. The
   prover isn't the current one, so it accepts and rejects slightly different programs:
   - A function that changes a list's length, or a `readonly` field, that its callers can see has to say so after
     `out:`. The current compiler works some of this out from the body.
   - A fixed-length array has to be shown to get a value of that length.
   - Five test programs that the current compiler accepts are rejected: `nested_arrays` 12, 13 and 23,
     `readonly_field` 4, `view_whole_string` 50. All five use an index or a length that nothing in the program shows to be
     right, and the current compiler doesn't look.
   - It can't use that the sum of two numbers fits when nothing says how large they are (`base + w > v.length`).
2. **Unused generic functions without bounds are only checked for names.** One that says what it asks of its types
   (`<T: Equatable>`) is checked against that, used or not, as in the current compiler. Any other is checked with real
   types, once for each way it is used. In one that nothing uses, and in the functions of a trait, only names, fields and
   methods that don't exist are errors. An unused function that isn't generic is checked in full.
3. **Copies are said, as in the current compiler.** Text, arrays and functions that captured something need `mv` or
   `.copy()`. What is still copied without a word: an array of a known length (`int[3]`, or a literal without a type), and
   text that is an element (`names.at(0)`), is returned, is one of the values of an `if`, `match` or `??`, or is given to
   `[ .. base, x = s ]`, a `...` parameter or a task. Where the two still differ:
   - `const t = s` is another name for `s`, and nothing is copied: it is an error only if `s` changes while `t` is used.
     The current compiler asks for `mv` or `.copy()` at once.
   - A borrowed `Array<T>` or `int[]` can't be returned or stored without `.copy()`. The current compiler accepts it, and
     the program then frees it twice or reads freed memory.
4. **A closure that is kept takes what it captures**, as in the current compiler: text and what else owns memory moves in,
   and what is only borrowed, or a `ref`, is an error. Where the two differ:
   - A closure that is only called by the function it is given to borrows what it uses, so there it can use anything.
   - An array of the function's own moves in like a List. The current compiler can't capture arrays.
   - Changing a captured List or struct inside the closure is an error, as the change would be lost. What can't be copied
     (a Channel) moves in too; `.copy()` of the closure then has it together with the first, and the last one ends it.
5. **The library is proven too, when it changes.** `library.sh` checks every function of the library with stand-in types
   (0.15 s), and a compile then relies on that. What it can't show is listed with a reason in `library/unproven.txt`: 524
   places in 143 functions, 385 of them in `Regex`, 29 in `SortedMap` and 27 in `BigInt`, where the checks would need to know what a list
   holds. Anything new has to be shown or added to that list. `library/shown.txt` has the constraints that the current
   compiler can't read yet.

## Stricter

- `mv` of something borrowed is always an error. The current compiler lets some of these through
  (`Dog(mv n)` for a plain `string n` parameter, `list.push(mv p)` for a loop's item) and copies.
- Moving a field, an element, a global or a `ref` parameter away needs a `swap`, unless the variable is a local, the `ref`
  parameter gets a new value before the function ends, or what is left is just empty (text; a global List, Map or Set).
  `mv r = recs.at_or_panic(0)` is an error; the current compiler copies there.
- A closure can't give away what it captured, as it may run again.
- `ref` can't declare a global: it would be a copy.
- A `match` used as a statement on a string or number needs a `case _`.
- A plain `struct` can't have an owning field, also when the field comes from a trait or is an anonymous
  struct in another.
- `return [a, b]` needs `mv a` for a List and the like; the current compiler moves them itself.
- `const k = xs.at(0)` borrows, and `k` can't be used once `xs` changes, for every kind of element.
- A nullable global that was checked for null has to be checked again after a call to any function of the
  program.
- `x as Res.ok` needs a variable for `x`.
- A slice or field of something can't be passed next to the same thing passed by `ref`.

- `var x = xs.at_or_panic(0)` of a struct, List or tuple that owns memory names the element, as `const` does. Changing it
  through `x` is an error: say `ref x` to change the element, or `.copy()`. The current compiler copies in some of
  these (`List.at_or_panic`, `Map.get`) and refuses others.
- `for ref c of cs` over a `...Trait cs` parameter can't change what it goes over: those are copies.
- Moving out of an element or a loop's variable, `mv` from a plain `string` parameter, and copying a `Box` out of an
  element, a payload or an enum are errors.
- `ref q = p` of a `const` can't be used to change it.
- A `Box` that is replaced ends what was borrowed from it, also through another name.
- A name that a pattern or `[a, b] = …` gives for a struct ends when what it is in is replaced, also if it owns nothing, and
  a number can't be set through a `ref` once its list has changed. The current compiler copies such structs.
- The rules on a struct's fields are checked again after anything that may change one of them, also through a `ref` name.
  A constraint on a `ref` parameter is checked at each change of it, unless `out:` says that the function changes what it is
  about; then that is what is known after a call.
- A `switch`, `match` or `while` at the top of a file, outside any function, is an error, and so is calling `main()` there.
  (29 test programs do that. The current compiler runs the first kind and crashes on the second.)
- Conditions on `META` have to be ones that hold for this compiler. `META.arch == "c"` only is with `--arch c`, and what is
  behind a size or an offset that differs is checked where the current compiler skips it.
- A `#for` inside a function can't declare types, and `META.info(Holder2_int)` is written `META.info(Holder2<int>)`.
- `func (string)` can't be used as a `func ()`. The current compiler calls it with nothing.
- A trait that only promises where elements stay (`StableIndexable` on a type of the program's own) isn't believed:
  adding something ends what was borrowed. Nothing checks that promise, and a type that holds a `List` breaks it.
- `const r = f(); match r { case .ok(v) -> x = mv v }` takes a part out of `r` without a word: write `match f()`.
- An element's row can't get another length than `int[2][2]` says, in any function.
- Names for what an element held (text, an array, a `Box`, a function) can't be used once it is replaced, also by
  `a.set(i, x)`. The current compiler accepts that for arrays in arrays, and reads freed memory.
- Setting a part of what `get`, `get_or` or `at_or` gives is an error, as it may not be what is stored.
  `m.get(k) = v` and `m.get(k) += v` store.
- A `List` or `Map` of what can't be copied has no `.copy()`.
- What a `WeakHandle` gives is lent, to read: `const live = h.get()`. The current compiler lets it be used after the
  object is freed. Who owns the object isn't known, so this goes by type:
  - `live` ends at whatever could free or change a `Box<T>`: setting, moving or giving with `ref` anything that can hold
    one, a call of a function of the program if a global can hold one, and the end of a variable that can hold one. A
    variable declared after `live` doesn't count, nor does one that can't hold a `Box<T>`.
  - `live` can't be changed, returned, or kept in something that stays. `h.get()` itself can only be given a name or
    compared with `null`.
  - A task can't be given a handle, or anything that can hold an object that handles are used for. In a program with
    tasks, a global can't hold such an object either.
- Borrows are of the whole owner where the current compiler looks at one field, one index or the body of a method: after
  `view l = h.label()`, any change of `h` ends `l`.
- A closure that is kept can't take a view, or a struct with one: give it a copy. What a task shows has to stay until its
  `async` block ends.
- A view of a value that nothing keeps (`line = Line("a\{n}")`) can only start a new variable.
- What a call is lent of a global can't be changed while it runs: by the function, what it calls, a closure it is given,
  another task while it waits, or a `#destroy` (the current compiler doesn't look at those). A `ref` name for a global, and
  the functions the language calls itself (`next`, `op_eq`, `to_string`), count too.
- `#init` can't call a function of its own that reads a field it hasn't set yet.
- A trait's function whose constraint is about the trait's fields has to say so in the trait.
- A task that can fail can't be let go with `.detach()`: nothing would see the error.
- A task that takes a lock can't be waited for inside a `with` that holds that lock.
- A type that contains itself without a `Box` is an error whatever is between them (tuples, generic types), and so are types
  that nest without end (`A<List<T>>` in `A<T>`).
- Two parameters with one name are an error.
- A struct is made as a whole: setting one field of a variable without a value is an error.
- A nullable result has to be checked before it is used, also where the current compiler lets it go.
- Taking a lock that this task already holds is an error.
- A task can't leave the `async` block that waits for it.
- `var func () f = Console.write_line` is an error: that function takes a string.
- A missing key's zeros have to fit the type's constraints for `Map.get` to be used at all.
- A lambda that takes something that can't be copied can't be written as an argument of a function that keeps it: it has
  to be in a variable first.
- The arguments of a call that gives back a part of what it is given (`ref out`, `out view`) have to be in the order of
  its parameters, if they are named and finding them does something.
- `[ .. base, x = 1 ]` can't set a field that is `readonly`, or that is `internal` to something else.
- The index of an `Enumerable`'s `at` has to be bounded by one field and nothing else (`i >= 0 && i < self.count`), as a loop goes
  up to that.
- What a value cast to a case has (`const ok = r as Res.ok`, then `ok.v`) is read with a `match`.
- After a call that changes a global, nothing is known of it, also if the function only adds to it. A variable of the function
  with the same name counts as the global.
- A struct of `Atomic`s that a task has by `ref` can't be used outside the task until the `async` block ends: give the
  tasks the `Atomic`s.

## Looser

- A private global can be used from another namespace (the port does this; so does the current compiler).
- The arms of an `if` with a condition that is known while compiling aren't all checked.
- A global given with `ref` to a function that also changes that global isn't an error (`global_argument_changed`).
- A constraint the current compiler has no proof for (`x % 2 == 0`, `x & 3`, `-x`) can be declared. A call is accepted
  if what it gives is a number that is known (`half(4)`), and is an error otherwise.
- A struct with `view` fields can be given to a function, returned, and kept in an enum, a tuple or a list. The borrow
  goes with it: using it after what it shows has changed or ended is an error.
- `var [n, s] = pairs.at(0)` names the parts where they are. What owns memory can't be set through such a name.
- A `WeakHandle` variable can be set to another handle. A field, a list or a result can be one too.
- A `switch` on one bool both ways (`case b`, `case !b`) covers everything.
- An array parameter takes any length, unless its type says one.
- A global can use one that is declared below it, if it doesn't need itself.
- Methods on a generic enum, a nullable enum with data, and `ref` to what a `Box` holds are accepted.
- A closure inside another can use what the outer one only borrowed.
- A struct with arrays of arrays of lists or structs has a `copy()`.
- A nested function may use a `const` around it that is a known number.
- An `out view` may come from a plain parameter. The result then borrows from that argument.
- A nullable string or array read from something that then changes is a copy, not an error.
- Text given to a task is copied, so it doesn't have to outlive the `async` block.
- A `??` chain can end in something that may be null (`a ?? b?.c`): the result may then be null too.
- A `Box<int>` can be given where an `int` is wanted, and a `Box<Node>` to a parameter without `mv` or `ref`, which borrows
  it.
- `out Result<T, E>` takes a plain value or an error's case in a `return`, as `out T ! E` does. An enum that isn't an
  `error` can be one of a function's errors, and so can unnamed cases beside named errors.
- `try f() catch { … }` as a statement may drop the value of `f()`.
- Making a trait's value from a plain struct copies it, so the variable can still be used.
- A signed and an unsigned number that are both the results of calls can be compared: the comparison is right for all
  values.
- `?? return` and `mv s swap …` can be anywhere in an expression, as each part runs when it is its turn.
- `for ref` can go over nullable items, and `for mv` over an array. An array with a fixed place can be given to a
  `ref Array<T>`.
- A closure can be given to more than one task, and one that gives an array can be a task.
- An `enum` can be a `type` argument. A `#for` in a function can have an `extend`.
- What a type parameter stands for is worked out from a closure's body.
- A derived `to_string` or `hash` that can't be made, because of a field, is an error where it is used.
- `const t = s` makes another name in a generic body too, so `const x = a` isn't a copy there.

- A control can hand the app to one of its own functions while it is a part of that app: `self.pager.tick(ref self, ref win)`.
  In return, a function that was lent an app and passes it on knows nothing more about what it was lent after that.

## Different

- `Box<T>?` is one pointer, so `META.size_of` and `META.offset_of` give other numbers.
- `META.arch` is `"aarch64"`, or `"c"` with `--arch c` and `"js"` with `--arch js`. `#raw` bodies in the library have a version in Nomen
  instead (`library/bodies.nm`), for all of them. Programs can't use `#raw`.
- With `--arch js` a program is WebAssembly with JavaScript around it, and runs as a native one does: an `int` has 64
  bits, text is UTF-8, memory is freed when it isn't used any more, and tasks take turns (a loop that never waits stops
  the others). A program that waits for another task needs Node 25 or later. Sockets, TLS and terminals aren't there. A
  process runs when its output or exit code is first needed, with what was written to it until then, as now.
- `--arch` is `aarch64` if it isn't given. Through C, dividing by 0 and -1 and making a whole number of a float that is too
  big give what an arm64 processor gives.
- Type names in messages and `META` are written `List<int>`, not `List_int`.
- Variables that a `for mv` with a `break` leaves behind are freed in another order.
- A global that nothing uses isn't evaluated if its value only makes something of the library (`List<int>()`).
- Memory that globals have isn't freed at exit. A `#destroy` of the program's own is run, from the top global down.

### Warnings

All 16 kinds are given, with the same words and codes. They go by the variable rather than its name, and are read from the
source, so:

- A name that is used or changed in another function, or in another block, no longer hides one that isn't.
- Fields of a struct declared inside a function aren't reported as unused variables.
- Functions inside a function that are never called are reported, as are types that say nothing new for a `Map`, an `Arena`,
  `0xFF`, `-7` and every other constructor whose type is written out.
- The names of `[a, b]` are each pointed at, and aren't told to be `const`.
- `b = a swap c` counts as a change to `a`, and a change through a `ref`, a `Box` or a `case` name counts for what it is in.
- A `ref self` that a trait asks for, and a number of turns (`for i of 0..n`) that isn't used, are left alone.
- A parameter that is `ref` and not used at all is "never used" rather than "only read".
- A function that gives back a `string` from a list isn't told to lend it.

### Commands

- The library is the one given with `--lib`, or the project's own if it was built for this compiler, or else `target` beside the
  program.
- "Processing" and "Created" aren't printed, and warnings go to stderr.
- `check --in FOLDER` checks the one program in it, rather than each file as if it were one.
- `--audit` also counts what a global holds, and `test --audit` doesn't count the name of a test as a leak. `--audit-runtime`
  does nothing: what counts is part of the library.
- `format` doesn't rewrite older spellings of `mv` and `ref`.
- `docs --in` a path that isn't there is an error. The handle types made for `#handle` aren't listed.
- `check --fix` makes the changes that move something last. One is undone if it leads to an error about the name it moves.
  "Insert 'mv'" and "Leave out the 'mv'" are offered for calls too.
- `--audit` with `--arch js`, and platforms other than `macos` and `linux`, are refused.

- `test --arch c` and `test --arch js` run the tests that way. A test whose program ends before the test does has failed.
- The tests in a folder of a package without a `src` beside it are about the package itself: they don't get `../src`.
- `Tester` has five more: `expect_output(text)` and `expect_exit(code)` for what a test prints and how it ends, and
  `expect_compiles(source)`, `expect_warning(source, code, line)` and `expect_no_warnings(source)` next to
  `expect_error(source, code, line)`. A source that starts with an `import` is a whole program.

### In an editor

- Files of the library show no errors, and a definition in it opens the copy in `build/target`, where some bodies differ.

### Debug information

- A program has it unless `--release` or `--no-debug` is given. `--debug` gives it too.
- The program's own functions aren't put into each other then, nor made faster, so that each line has its own
  instructions. The library's are. A panic in library code names the line that called it.
- A variable is there from where it has its value to the end of its block.

## Not there yet

- C code in a program (`#raw("c")`), and anything but macOS and Linux.
- Source maps for JavaScript. The playground on the site uses the current compiler.
- A function that runs once, with a long loop in it, is only optimised by Node with `node --no-liftoff`.
- The errors have the codes of the current compiler where there is one. 41 are new. `codes.txt` has them all, and those
  that aren't given any more.
- Debug information for what's made with `--release`.
- In a debugger, an array in a struct shows its length and where its items are, not the items.
- On x64, and with `--arch c`, a debugger stops at the right lines, but shows the variables of the C that is made, not the
  program's own.
- A `const` lambda that calls itself has to say what it gives (`out int`).
- Two tasks changing one global at once isn't an error. The current compiler accepts it too.
