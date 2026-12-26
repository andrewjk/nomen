# Copper

Copper is a minimal compiled language that its author, Marc Kerbiquet, uses in place of C. It has Ruby-like syntax, generics, option types, multiple return values and `defer`. Memory is managed by hand. It compiles itself, with its own x86-64 backend plus C and LLVM output. The author calls it a playground, adds and removes features freely, and says he isn't promoting it. Its record of what was tried and removed is as useful as the language.

[Site](https://tibleiz.net/copper/) · [source browser](https://tibleiz.net/browser.html?path=copper&title=Copper%20Source%20Code) · [Hacker News, October 2026](https://news.ycombinator.com/item?id=50308754) · version 11.3 · source published on the author's site, not in a repository, so there is no commit to cite · no licence found on the pages or in the files I read, so take ideas and not code

Not to be confused with [chronologicaldot/CopperLang](https://github.com/chronologicaldot/CopperLang), an unrelated interpreter.

## How it differs from Nomen

| Area              | Copper                                                                          | Nomen                                                                 |
| ----------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Memory            | `alloc` and `delete` by hand, pools, `defer`; a leak count at exit in debug     | Ownership and `#destroy`                                              |
| Values            | Every struct and array is used through a reference; `T!` means the value itself | Values, with `ref` and `view` for borrows                             |
| Bounds            | Not checked; `Vector` indexes its array directly                                | Proved at compile time                                                |
| Nullables         | `T?`, narrowed by comparing with `nil`; stored as a reserved value of `T`       | `T?`, narrowed the same way; scalars and structs keep a separate flag |
| Errors            | An error object returned beside the value; `[mustcheck]` types can't be ignored | `T ! E`, `checked enum`                                               |
| New integer types | `class Age: Uint8`; an `Age` is a `Uint8` but not the reverse                   | None; constraints on parameters, fields and variables                 |
| Loops over types  | `for x in obj.each`, where `each` is a function that calls `yield`              | `for x of xs` over built-in containers and `Enumerable`               |
| Dynamic dispatch  | Built by hand from a generated function table                                   | Traits                                                                |
| Concurrency       | Threads in the library, no checking                                             | Nurseries, coroutines, threads, `Sendable`                            |

Copper trusts the programmer where Nomen asks for proof, so its safety design has little to offer. Two things do carry over: its iterators, and the author's notes on what he tried and took out.

## A taste

An iterator is a function that yields. The loop body is compiled into it, so there is no iterator object and no closure ([overview](https://tibleiz.net/copper/overview.html)). Written for this page:

```
func evens(limit: Int) [Int]
    var i = Int: 0
    while i < limit
        yield i
        i += 2
    end
end

for n in evens(6)
    total += n
end
```

Today's nearest Nomen passes a function, so the body can't `return` from the outer function or `break` out of the loop _(ran)_:

```nomen
func each_even = (int limit, func (int) body) {
	for i of 0..limit {
		if i % 2 == 0 {
			body(i)
		}
	}
}

each_even(6, func (int i) {
	Console.write_line("\{i}")
})
```

## Worth adapting

### 1. Iterators as functions that yield (medium to large)

[CODE_REVIEW.md](../CODE_REVIEW.md) lists an iterator protocol as wanted: a cursor like `Text::Chars` can't be used in `for … of`. The usual answer is a cursor object with a `next` method. In an ownership language that object has to hold a borrow of the container, which is a `view` field and brings its limits.

Copper's form avoids the object. The iterator is an ordinary function, its locals are the loop state, and the body is compiled in where it says `yield`. In Nomen (proposed syntax):

```
pub func chars = (view string text, yield uint32) { ... yield c ... }

for c of chars(text) { ... }
```

- **Borrows are simple.** `text` is borrowed for the length of the call, which is the length of the loop. That is the rule `for … of` over a `List` follows now.
- **`break` and `return` in the body** become exits from the inlined function, running `#destroy` for its locals on the way.
- **Limits.** It can't be stored, passed on or stepped by hand, so it doesn't replace `Text::Chars`. Recursive iterators, such as a tree walk, can't be inlined. Copper's author also warns that large ones make large programs, because the body is repeated at each `yield`.
- It clashes with `Coroutine.yield()` only in name, but another word may be clearer.

### 2. A line after which nothing may fail (small)

Kerbiquet added exceptions, then [took them out](https://tibleiz.net/blog/2024-12-14-my-take-on-exceptions.html). One piece deserves keeping. He writes methods in two halves: parse and check first, change the object second. A `---` line between them made the compiler reject anything below it that could throw.

Nomen has no hidden exits, since `!` is visible, but nothing stops a `!` halfway through a set of field writes. The result is a half-updated object. [MILLIPEDE.md](MILLIPEDE.md) proposes promising in the signature that a failed call changed nothing. This is the cheap local version, and a way to check that promise: **no failing exit after the first write to `self` or a `ref` parameter.** It could start as an optional lint and needs no prover.

### 3. Let a type give up a value for null (medium)

In Copper `nil` is not always zero. Each type may name one of its own values as `_nil`, so `T?` is the same size as `T` with no flag. A colour can reserve a bit pattern, and an index can use `-1`. The library's `Error` reserves the address 1, because 0 already means success ([error.co](https://tibleiz.net/files/std/core/error.co)).

Nomen can do this without asking the programmer. A named constrained type ([BLOOD.md](BLOOD.md) item 4) says which values never occur: with `self >= 0`, `-1` is free. [Blood](BLOOD.md) already does it for `Option<Month>`. It would also be another route to the small nullables in FOLLOWUP ("Headerless wrappers for sub-word nullable scalars"). It should wait for named types, and for [field constraints that always hold](SUMMARY.md): a broken constraint would turn a value into `null`.

## Evidence for open questions

- **Union types were tried and cut down to `T?`.** [His account](https://tibleiz.net/blog/2025-03-16-union-types-and-option-types.html): nearly every use was "a value or nothing" or "a value or an error", and the general form cost too much compiler. Nomen has exactly those two forms built in.
- **`defer` survived every rewrite since version 4.** With hand-freed memory it has more to do than it would in Nomen, but it is one more vote for the CODE_REVIEW entry.
- **Removed over the years:** default values, `++`, multi-line strings, macros, implicit return types and a separate `enum`. The [change list](https://tibleiz.net/copper/changes.html) is worth reading before adding small conveniences.

## Not worth adapting

- **Everything is a reference.** `=` never copies a struct, so two names for one object are normal. Ownership is meant to prevent that.
- **Literals with no default type.** `var a = 5` is an error and needs `Int32: 5`. Safe, but noisy.
- **Stopping at the first syntax error.** It lets the parser drop its error checks. Editors and agents need the rest of the errors.

## Evidence and gaps

- Read: the overview, language reference, change list, three design articles, the author's comments on Hacker News, and parts of the standard library and compiler (errors, vectors, leak checker, null handling, entry point). I did not build or run it. One commenter reported that it didn't build on Linux as published.
- The author says his compilers reach 500,000 lines a second on one core ([article](https://tibleiz.net/blog/2024-02-04-writing-a-fast-compiler.html)). I haven't checked that.
- Another commenter found it slower than Go on their benchmark, and blamed the author's own x86-64 backend.
