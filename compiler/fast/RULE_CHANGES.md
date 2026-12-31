# Rule changes in the fast compiler

What `compiler/fast` accepts, rejects or does differently from the current compiler. Each entry can be
changed back on its own; the ones that need a decision come first.

## Needs a decision

1. **Constraints that can't be proven are checked at run time.** `int i: i < xs.length` is still settled
   while compiling when the values are known, and a constraint that is known to be false is still an error.
   Anything else is checked when the function is called, and panics with the caller's line. The current
   compiler rejects the program instead. This replaces the prover (facts, loop bounds, narrowing), which is
   the biggest part of the current checker. Options: keep it, add a strict mode that rejects what isn't
   settled, or prove the common cases again to save the checks.
   - Array and view indexing with `[ ]`, and integer `/` and `%`, are checked the same way.
   - Code in the System library calls the unchecked versions: it is trusted.
   - `out:` constraints and length effects (`out: self.length += 1`) are read but not checked or used.
   - A function with constraints can be used as a value or through a trait, as it checks its own arguments.
   - A variable or field with a constraint that is passed by `ref` isn't checked again after the call.
   - `field.accepts` is always true, and JSON decoding doesn't check a field's constraint.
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
- A `match` used as a statement on a string or number needs a `case _`.
- A plain `struct` can't have an owning field, also when the field comes from a trait or is an anonymous
  struct in another.
- `return [a, b]` needs `mv a` for a List and the like; the current compiler moves them itself.
- `const k = xs.at(0)` borrows, and `k` can't be used once `xs` changes, for every kind of element.
- A nullable global that was checked for null has to be checked again after a call to any function of the
  program.
- A slice or field of something can't be passed next to the same thing passed by `ref`.

## Looser

- A private global can be used from another namespace (the port does this; so does the current compiler).
- The arms of an `if` with a condition that is known while compiling aren't all checked.
- `return` of an `int` where a `bool` is wanted is accepted (it means `!= 0`).
- Where a type names a case (`Shape.circle`), a `match` anywhere in the program may leave out cases. One
  that nothing matches stops the program.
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
