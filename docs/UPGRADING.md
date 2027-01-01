# Upgrading from 0.19

This version has a new compiler, written in Nomen. It compiles most programs in a few milliseconds, and finds
more of what can go wrong with memory. Most programs need some changes: start with `nomen check`, and then
`nomen check --fix` for what it can change itself. This page has what is different, and what to write instead.

## Names and copies

**`const b = a` is another name for `a`.** It was an error for a string, an array or an `mv struct`. Nothing is
copied now, and it's only an error if `a` changes while `b` is still used. `var b = a` still needs `mv` or `.copy()`.

**What an accessor gives is never copied for you.** `const x = xs.at_or_panic(0)` and `m.get(key)` name the
element, so the name can't be used once the container changes. Write `.copy()` to keep it, or `ref x = …` to change it:

```
var names = List<string>()
names.push("Ada")
const first = names.at_or(0, "").copy()
names.push("Grace")
Console.write_line(first)
```

**`mv` needs something to move.** These were sometimes accepted, and copied:

- `mv p`, where `p` is a plain parameter or a loop's item: write `p.copy()`, or declare the parameter `mv`.
- `mv xs.at_or_panic(0)`: use `xs.remove_at_or_panic(0)`, or `.copy()`.
- `mv self.field` in a method, or `mv` of a global or a `ref` parameter: write `mv self.field swap <new value>`. A
  string, `List`, `Map` or `Set` of a global is left empty, and needs no `swap`.

**`return [a, b]` needs `mv a`** for a list and other things that own memory, if they are variables.

**A borrowed array can't be returned or stored** without `.copy()`. That used to free it twice.

**A borrow is of all of its owner.** After `view l = h.label()`, any change to `h` ends `l`, also one to another field.
Copy it, or use it first. A borrow of a field (`ref s = h.stats`) only ends if that field, or all of `h`, may change.

**A name from a `match` or `[a, b] = …` ends when what it came from is replaced**, also for a plain struct. Numbers
are copies. Read what you need first:

```
struct Point {
    var int x
}

enum Shape {
    case dot(Point at)
    case none
}

var shape = Shape.dot(Point(1))
match shape {
    case .dot(at) {
        const x = at.x
        shape = Shape.none
        Console.write_line("\{x}")
    }
    case .none {}
}
```

## Closures

A closure that is only called by the function you pass it to borrows what it uses. One that is kept still
takes what it captures, with these differences:

- It can't change a list or struct it captured, as that change was lost. Use a `Locked<T>`, or pass what
  changes as a parameter.
- It can't move on what it captured, because it may run again: `.copy()` it in the closure.
- It can't keep a view. Capture a `.to_string()` of it.

## Constraints

Constraints are proven by a new prover. Where it can't follow one, add a guard, or use a form with a fallback such as
`at_or`. Two things have to be written that weren't:

- A function that changes a `readonly` field or an array's length, where its caller can see it, says so after `out:`
  (`out: self.count += 1`).
- A constraint in a struct's method on the struct's own fields has to be in the trait as well, if it comes from one.

A field's constraint is checked again after anything that may change that field, also through a `ref` name.

After a call that changes a global, nothing that was known of the global holds, also if it was checked for `null`.

## Statements and declarations

- A `match` on a string or a number needs a `case _`, also as a statement.
- `switch`, `match` and `while` can't be outside a function.
- `ref` can't declare a global.
- A struct is made as a whole. Setting the fields of a variable without a value, one by one, is an error.
- A plain `struct` can't have a field that owns memory, also if that comes from a trait.
- A function that takes a `string` can't be used where one without parameters is asked for.
- `const ok = r as Res.ok` names what is in `r`, so `r` has to be a variable. Read what it has with a `match`.
- A type that contains itself needs a `Box`, also if there is a tuple or another type in between.
- The `at` of an `Enumerable` has to be bounded by one field only: `i >= 0 && i < self.count`.
- `[ .. base, x = 1 ]` can't set a `readonly` field.

## Tasks

- A task that can fail can't be let go with `.detach()`: handle its error in the function.
- Waiting in a `with` for a task that takes the same lock is an error.
- A struct of `Atomic`s that a task has by `ref` can't be used outside the task before the `async` block ends. Give the
  tasks the `Atomic`s.
- What a `WeakHandle`'s `get()` gives can only be read, right there. To change the object, go through its owner:

```
mv struct Widget {
    var int id
}

const child = Box<Widget>(Widget(2))
const handle = WeakHandle<Box<Widget>>(child)
const live = handle.get()
if live != null {
    Console.write_line("\{live.id}")
}
```

## Compile-time code

- `#raw` is only for the library. Call C code with a [`foreign func`](SPEC.md#foreign-functions).
- `META.arch` is `"c"` only with `--arch c`, which is also what x64 uses.
- Types are written as you write them: `META.info(Holder<int>)`, not `META.info(Holder_int)`. So are their names in
  `META` and in messages.
- A `#for` inside a function can't declare types. Put it outside.
- A struct has no hidden first word any more, and a `Box<T>?` is one pointer, so `META.size_of` and
  `META.offset_of` give other numbers.

## Commands

- Platforms are `macos` and `linux`, on arm64 and x64. The others were never finished.
- With `--arch js`, a program is WebAssembly with JavaScript around it. An `int` has 64 bits there too. A
  program that waits for a task needs Node 25 or later. Sockets, TLS and terminals aren't there.
- `nomen check --in <folder>` checks the program in it, not each file by itself.
- `nomen format` no longer rewrites spellings of `mv` and `ref` from before 0.19.
- Warnings are written to stderr.
