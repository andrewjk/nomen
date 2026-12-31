# Rule changes in the fast compiler

What `compiler/fast` accepts, rejects or does differently from the current compiler. Each entry can be
changed back on its own; the ones that need a decision come first.

## Needs a decision

1. **Some proofs have to be helped.** Constraints are proven while compiling, and there are no checks at run time. The
   prover isn't the current one, so it accepts and rejects slightly different programs:
   - A function that changes a list's length, or a `readonly` field, that its callers can see has to say so after
     `out:`. The current compiler works some of this out from the body.
   - A fixed-length array has to be shown to get a value of that length.
   - Ten test programs that the current compiler accepts are rejected: `computed_globals` 17 and 18, `nested_arrays` 12,
     13, 19, 21 and 23, `nullable` 86, `readonly_field` 4, `view_whole_string` 50.
   - A constraint on a named type (`type Month = uint8: …`) isn't supported yet, and is an error. Put it on each
     parameter, field and variable.
   - The System library is trusted: its bodies aren't proven here. The current compiler checks them.
2. **Unused generic functions aren't checked.** A generic function is checked with real types, once for each
   way it is used. An unused function that isn't generic is still checked.
3. **`Array` values are copied where the current compiler asks for `mv` or `.copy()`.** Safe, but it can
   hide a cost. Strings, functions and errors are copied in the same way, as they are now.
4. **A closure takes what it captures.** A local that owns memory moves into a closure that is kept, as now.
   Something only borrowed is copied, where the current compiler rejects it. Changing a captured List or
   struct inside the closure is an error, as the change would be lost.

## Stricter

- `mv` of something borrowed is always an error. The current compiler lets some of these through
  (`Dog(mv n)` for a plain `string n` parameter, `list.push(mv p)` for a loop's item) and copies.
- Moving a field, an element, a global or a `ref` parameter away needs a `swap`, unless the variable is a local, the `ref`
  parameter gets a new value before the function ends, or what is left is just empty (text; a global List, Map or Set).
  `mv r = recs.at_or_panic(0)` is an error; the current compiler copies there.
- A closure can't give away what it captured, as it may run again.
- A `match` used as a statement on a string or number needs a `case _`.
- A plain `struct` can't have an owning field, also when the field comes from a trait or is an anonymous
  struct in another.
- `return [a, b]` needs `mv a` for a List and the like; the current compiler moves them itself.
- `const k = xs.at(0)` borrows, and `k` can't be used once `xs` changes, for every kind of element.
- A nullable global that was checked for null has to be checked again after a call to any function of the
  program.
- `x as Res.ok` needs a variable for `x`.
- A slice or field of something can't be passed next to the same thing passed by `ref`.

## Looser

- A private global can be used from another namespace (the port does this; so does the current compiler).
- The arms of an `if` with a condition that is known while compiling aren't all checked.
- `return` of an `int` where a `bool` is wanted is accepted (it means `!= 0`).
- A field `var string name` may own its text; the current compiler asks for `mv string`.
- A global given with `ref` to a function that also changes that global isn't an error (`global_argument_changed`).
- A constraint that can't be checked (`x % 2 == 0`) is an error where the function is called, not where it is declared.
- A nested function may use the variables around it.
- An `out view` may come from a plain parameter. The result then borrows from that argument.
- A plain string or array read from something that then changes is a copy, not an error.
- Text given to a task is copied, so it doesn't have to outlive the `async` block.
- Taking a lock that is already held isn't an error. **It deadlocks.**
- Warnings aren't given (unused variables, `var` that never changes, redundant types).

## Different

- `Box<T>?` is one pointer, so `META.size_of` and `META.offset_of` give other numbers.
- `META.arch` is `"fast"`: `#raw` bodies in the library have a version in Nomen instead
  (`library/bodies.nm`). Programs can't use `#raw`.
- Type names in messages and `META` are written `List<int>`, not `List_int`.
- `a += b` reads `a` after `b` has run.
- Variables that a `for mv` with a `break` leaves behind are freed in another order.
- The initial value of a global that nothing uses isn't evaluated, and globals aren't destroyed at exit.
- A `mv self` method called through a trait leaks what it was called on.

## Not there yet

- C code in a program, and anything but macOS on arm64. The C and JavaScript targets stay with the current
  compiler.
- Debug information, the audit build, and warnings.
- Recursive `const` lambdas, `WeakHandle`, and the UI library.
- Two tasks changing one global at once isn't an error. The current compiler accepts it too.
