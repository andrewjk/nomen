# Wyzer

Wyzer is an early systems language built around one idea: the compiler works out which struct or function should own each value, puts it in that owner's memory region, and frees the region in one step. It has no garbage collector and no reference counts. What exists today is a checker for that model and a small interpreter. There is no code generator, no `if` and no loop.

**Facts.** [Wyzer-Lang/wyzer](https://github.com/Wyzer-Lang/wyzer), [site](https://wyzer-lang.vercel.app/), 261 stars, created 2025-04-13, last commit 2026-12-20, Apache 2.0, about 3,760 lines of Rust. Read at `83d49b7`. Not run. Nomen results marked _(ran)_ come from this branch's compiler.

**Does the substance match the attention?** Not yet. The README calls Wyzer "compiled" and says it has "distributed safety via choreographic programming" (writing a whole protocol once and deriving each party's part). The same README says this is the third rewrite. I found nothing about choreography in the source or in the drafts, and the [to-do list](https://github.com/Wyzer-Lang/wyzer/blob/83d49b7/TODO.md) still includes control flow, enums and error handling. The [memory model draft](https://github.com/Wyzer-Lang/wyzer/blob/83d49b7/draft/sorm.md) is worth reading, and part of it is implemented.

## How it differs from Nomen

| Area           | Wyzer                                                              | Nomen                                                  |
| -------------- | ------------------------------------------------------------------ | ------------------------------------------------------ |
| Status         | Checker and tree-walking interpreter                               | Three backends, library, tools                         |
| Ownership      | Each value belongs to a region: a function or a struct             | Each value has one owner                               |
| Shared data    | `~T`: read-only; the compiler moves the value up to a common owner | `Box`, `WeakHandle`, `ref`, or an index                |
| Freeing        | A region at a time                                                 | Each value, at the end of its scope                    |
| Borrows        | `&T`, may be stored in a struct                                    | `view` fields, in structs that can't leave their scope |
| Mutable params | `Counter!` in the signature; nothing at the call                   | `ref` in both places                                   |
| Moving buffers | `Vec` moves its items, `Stable` never does                         | `List`, `StableList`                                   |
| Cycles         | Allowed through `~`                                                | Through `WeakHandle`                                   |
| Bounds         | Checked at run time                                                | Proved at compile time                                 |

**Placement is the interesting part.** If `Logger` and `Renderer` both hold a `~Config`, neither owns it. The compiler finds the nearest struct that contains both, say `App`, and puts the `Config` there. The author writes one `~` and never says where the value lives. In Nomen you would make that choice by hand: put the `Config` in `App` and pass it as a borrow.

**How far it goes.** The [struct checker](https://github.com/Wyzer-Lang/wyzer/blob/83d49b7/src/checker.rs) does find that nearest owner, and `wyzer check` prints it. But no memory is laid out from the answer. The [interpreter](https://github.com/Wyzer-Lang/wyzer/blob/83d49b7/src/interp.rs) keeps lists in Rust's reference-counted cells, so the claim of no run-time cost has not been tested. Two hard cases are [marked pending](https://github.com/Wyzer-Lang/wyzer/tree/83d49b7/wyz_tests): a value created inside a function and stored into a parameter, which is how any linked list grows, and sharing between threads.

The [body checker](https://github.com/Wyzer-Lang/wyzer/blob/83d49b7/src/body.rs) works on variable names in straight-line code. Loops and branches, where borrow checking gets difficult, can't be written yet.

## A taste

Adapted from [test 13](https://github.com/Wyzer-Lang/wyzer/blob/83d49b7/wyz_tests/test13.wyz). Both nodes are placed in `main`'s region, so the cycle needs no weak pointer.

```
struct Node {
    value: i64;
    next: Option<~Node>;
    prev: Option<~Node>;
}

fn main() {
    var a = Node.new(1, None, None);
    var b = Node.new(2, None, None);
    a.next = Some(b);
    b.prev = Some(a);
}
```

## Found in Nomen on the way

Wyzer forbids a destructor from reading through a shared field, because the target may already be gone. **Nomen has no such rule, and it needs one** _(ran)_:

```nomen
import System

mv struct Logger {
	view int data

	func #destroy = (self) {
		for x of self.data {
			Console.write_line("bye \{x}")   // should print 7; prints 4424
		}
	}
}

pub func main = (Init init) {
	var xs = List<int>()
	xs.push(7)
	const log = Logger(xs.slice(0, 1))
	Console.write_line("in \{log.data.length}")
}
```

This passes `check` with no warning and prints the same stray value on aarch64 and C. AddressSanitizer reports a use after free in `Logger_destroy`. Nomen destroys locals in the order they were declared, so `xs` is freed before `log`. A view's source nearly always comes first, which makes this the usual case, not a corner.

## Worth adapting

**1. Decide what a destructor may read.** _Small. New._ There are two fixes:

- **Reject it.** A `#destroy` may not read a `view` field, directly or through a method it calls. This is Wyzer's rule, and it is easy to explain. Few destructors need borrowed data.
- **Destroy in reverse order**, as C++ and Rust do. This fixes the program above, but not one that later points the field at a newer local (`log.data = late.slice(0, 1)`), which happens to work today.

I'd reject the read now. Reverse order may be worth having anyway, since later values tend to depend on earlier ones, but it changes the output of existing programs and should be decided separately.

**2. Say where a shared value should live.** _Medium. New; a diagnostic, not a feature._ Nomen won't move values for you, and shouldn't. But when code tries to store a borrow in two sibling structs, the checker could suggest the fix that Wyzer computes: "`Config` is used by `Logger` and `Renderer`; own it in `App` and pass it to both". That is the advice newcomers from garbage-collected languages need most. The calculation is short, because it only follows which struct contains which. Wait for evidence that people get stuck here, for example from the agent-guide tests ([SUMMARY.md](SUMMARY.md) item 14).

**3. Expectations inside test programs.** _Small. Adds to SUMMARY items 3 and 33._ Each `.wyz` test states its verdict (`// expect: reject`), marks the line that must fail with `// ERROR(stale-ref)`, and may carry `// status: pending (reason)`. The runner reports skips separately and fails on an unexpected extra error. That format suits a folder of programs Nomen must reject. Nomen's stable error codes fit straight into the comment.

## Not worth adapting

- **Placing values automatically.** Moving a value to a longer-lived owner delays its destructor and keeps its memory, and an edit in one struct can change where another struct's data lives. Nomen's strength is that you can see both.
- **Freeing by region.** `Arena` already offers this where it helps.
- **`T!` for mutable parameters.** The call `bump(counter)` doesn't show that `counter` changes. Nomen's `ref` at the call does.

## Evidence and gaps

- Read: the README, to-do list and drafts (memory model, syntax, errors, library, package manager), most of the body checker, the test runner and command line, and outlines of the struct checker and interpreter. Of the 41 test programs, I read 15 in full and the header of the rest. Three are marked pending.
- A search of all ten source files for choreography, deadlocks, `if` and `while` found nothing.
- "Deadlock safety", "no runtime cost" and "safe metaprogramming" are goals in the README. Nothing in the repo supports them yet.
