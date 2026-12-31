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
2. **`mv` of something borrowed is always an error.** The current compiler lets some of these through
   (`Dog(mv n)` for a plain `string n` parameter, `list.push(mv p)` for a loop's item) and copies.
3. **`Array` values are copied where the current compiler asks for `mv` or `.copy()`.** Safe, but it can
   hide a cost. Strings, functions and errors are copied in the same way, as they are now.

## Stricter

- A `match` used as a statement on a string or number needs a `case _`.
- A plain `struct` can't have an owning field, also when the field comes from a trait or is an anonymous
  struct in another.
- A value from a call that may be null (`s.get(1).value`) has to be checked first.
- `return [a, b]` needs `mv a` for a List and the like; the current compiler moves them itself.
- `const k = xs.at(0)` borrows, and `k` can't be used once `xs` changes, for every kind of element.

## Looser

- Generic functions are checked when they are used, with real types, not on their own.
- Calls to functions that change a global don't end borrows of that global. **This is a hole**: the
  borrow can point at freed memory.
- A private global can be used from another namespace (the port does this; so does the current compiler).
- A closure copies what it uses, also when that is borrowed.
- The arms of an `if` with a condition that is known while compiling aren't all checked.
- `return` of an `int` where a `bool` is wanted is accepted (it means `!= 0`).
- Where a type names a case (`Shape.circle`), a `match` anywhere in the program may leave out cases. One
  that nothing matches stops the program.
- Warnings aren't given (unused variables, `var` that never changes, redundant types).

## Different

- `Box<T>?` is one pointer, so `META.size_of` and `META.offset_of` give other numbers.
- `META.arch` is `"fast"`: `#raw` bodies in the library have a version in Nomen instead
  (`library/bodies.nm`). Programs can't use `#raw`.
- Type names in messages and `META` are written `List<int>`, not `List_int`.
- Variables that a `for mv` with a `break` leaves behind are freed in another order.
- The initial value of a global that nothing uses isn't evaluated.
- Assigning a closure copies it.

## Not there yet

- `async`, tasks, threads, channels and locks.
- `with` blocks, `#init` with more than 8 parameters, recursive `const` lambdas.
- C code in a program, anything but macOS on arm64, debug information, and the audit build.
