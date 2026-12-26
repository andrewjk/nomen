# Valen

Valen is Evan Ovadia's successor to Vale. It aims to be a memory-safe systems language that allows several mutable references to the same data, and that can use Rust libraries directly. It compiles to native code through LLVM. The README is frank that this is a prototype that has only just proved the concept, and version 0.1 is planned for around February 2027. It is for people who follow language design, not yet for people with programs to write.

Repo: <https://github.com/valen-lang/Valen> | 671 stars, created 2026-08-15, last commit 2026-12-21 | Apache-2.0 | Written in Rust, with a C++ backend | Read at `2ecbed2`

**Does the substance match the attention?** Yes, as research. The borrowing idea is new and is explained honestly, limits included. As a compiler it is early, and the repository has been quiet since 18 October, with one merge in December.

[GROUP_BORROWING.md](../GROUP_BORROWING.md) already compares the borrowing model with Nomen's in detail. In short, both let mutable references overlap, and both end a reference when a mutation might free what it points at. Valen tracks the path a reference came through, where Nomen tracks the owner and the fields a function declares it writes. This page covers the rest: Rust interop, what happened to generational references, how the checker works now, and a hole in Nomen that reading it turned up.

## How it differs from Nomen

| Area                    | Valen                                                             | Nomen                                                |
| ----------------------- | ----------------------------------------------------------------- | ---------------------------------------------------- |
| Rust libraries          | Imported by name, generics included                               | None; `foreign func` takes numbers and strings       |
| Compiler needed         | A patched `rustc` for Rust interop                                | Its own backends, plus `clang` to link               |
| Direction of the check  | Walks each function backwards                                     | Walks forwards, recording what each mutation ends    |
| Loops                   | Uses at the top of a body are compared with mutations later in it | **Not compared** (item 1)                            |
| Closures                | Not borrow-checked yet                                            | Checked                                              |
| Generational references | Planned; switched off for now                                     | `WeakHandle<T>` and arena references, in the library |
| Opting out              | `#!BorrowCheck` on a function                                     | `#raw` blocks                                        |
| Aliasing told to LLVM   | Yes, worked out from groups                                       | No `restrict` in the C output                        |

**Rust interop is the ambitious part.** You list crates in `Valen.toml` and import their types, with no bindings to write. The two compilers run together: Valen asks `rustc` for signatures, and each asks the other to generate the generic code it needs. It needs a patched `rustc` that you [build yourself](https://github.com/valen-lang/Valen/blob/HEAD/README.md). The author says the patches are small, and doesn't expect them to be accepted upstream. There are real limits, by the author's own account: a Valen type that implements a Rust trait must have no fields, and `String` and `HashMap` need more work.

The borrow checker also covers those calls. A Rust method that returns a reference is taken to return something inside its receiver, so changing the receiver afterwards ends it.

**Generational references are out for now.** Vale's best-known idea was a counter beside each object, checked when a reference is used. The README says they are temporarily disabled. When they return they will be an ordinary form, without Vale's perfect replay or its isolation of foreign code. Nomen already has this where it is useful, in `WeakHandle<T>`.

## A taste

Adapted from its Rust interop example. `Chest` and `Gem` are Rust types:

```valen
exported func main() i64 {
  chest = Chest.new();
  gem = chest.gem();
  chest.replace(8i64);   // may free the gem
  return gem.get();      // error: used after it was invalidated
}
```

Nomen rejects the same mistake in its own types _(ran)_:

```nomen
var chest = Chest(mv Box<Gem>(mv Gem(7)))
ref Box<Gem> gem = chest.gem
chest.replace(8)
Console.write_line("\{gem.value}")   // error: borrow 'gem' was invalidated
```

## Worth adapting

### 1. Check borrows around the back of a loop (small to medium; a safety fix)

**Nomen accepts this program, and it reads freed memory** _(ran)_:

```nomen
var xs = List<Ship>()
xs.push(Ship(7))
if xs.length > 0 {
	ref Ship e = xs.at(0)
	for i of 0..5 {
		Console.write_line("\{e.fuel}")
		for j of 0..500 {
			xs.push(Ship(i * 1000 + j))
		}
	}
}
```

It should be rejected. It passes `check` and prints 7, 4, 4, 4, 4 on both native backends, where a live element would give 7 each time. AddressSanitizer reports `heap-use-after-free` at the read. On the first pass `e` is good. The pushes then move the list's storage, and the second pass reads through the old address. The same shape gives garbage with a `view` of a string that the body reassigns. It also lets a `ref` to a `Box` field survive the box being replaced.

Without the loop, the same steps are correctly rejected. The checker reads the body once, from top to bottom, so it never sees that the end of the body comes before its start. GROUP_BORROWING.md says this can't happen, because no borrow lives across iterations. That is true of borrows made inside the body, but not of one made before the loop.

**Valen's rule.** Its current checker walks [backwards](https://github.com/valen-lang/Valen/blob/HEAD/src/typing/borrow_checker/symphony/check_usages.rs), carrying the uses still to come. At the top of a loop it compares the borrows the body needs with everything the body changes. A clash is an error unless the borrow is taken afresh first. [RUX.md](RUX.md) gets the same effect going forwards, by treating a name used anywhere in the body as in use until the body ends.

**In Nomen** there is no need to change direction. At the end of a loop body, reject any borrow that:

- was made outside the body,
- is used in the body before being taken again, and
- was invalidated somewhere in the body.

The simplest way is to check the body a second time, starting from the invalidations the first pass left behind. `persist_invalidated` already collects them. Nested loops should record a summary instead, or the work doubles at each level. The test must include `while`, `continue`, a mutation inside a branch, and a borrow taken again at the end of the body, which is fine. It touches the loop checks and `test/borrow-loop-invalidation.test.ts`, whose cases all miss this order.

### 2. Tell the C compiler when two references can't overlap (medium, with care)

Valen works out from its groups which parameters can't alias, and marks them for LLVM ([source](https://github.com/valen-lang/Valen/blob/HEAD/src/typing/borrow_checker/symphony/calculate_aliasing_info.rs)). [PERFORMANCE.md](../PERFORMANCE.md) already considers emitting `restrict` for the same reason. Valen is also a warning. From reading alone, passing one object to two groups that are meant to be distinct looks unchecked when both are mutable: the error for it is declared, but I found nowhere that raises it. If so, LLVM would be told something false. In Nomen, a wrong `restrict` would turn a missed borrow error into silent miscompilation, so this should wait for item 1 and for sanitizer runs (item 2 in [SUMMARY.md](SUMMARY.md)).

## Not worth adapting

- **Rust interop by joining compilers.** It ties a language to one compiler's internals, a patched copy of it, and LLVM. A C interface is a better first step for Nomen ([INTEROP.md](../INTEROP.md)).
- **Path tracking in place of declared fields.** GROUP_BORROWING.md argues this, and nothing I read changes it.
- **A per-function switch for the borrow checker.** It makes sense while the checker is unfinished.

## Evidence and gaps

- Read: the README, four blog posts, the borrow checker's main source files, its test names and the commit history. Nothing from Valen was built or run.
- The checker is new (its second version landed on 17 October) and incomplete. `break`, `continue` and closures aren't handled, and several kinds of expression, including weak references, interface calls and array pushes, stop at an "unimplemented" marker.
- The unchecked mutable groups in item 2 come from reading three files. I could have missed a check elsewhere.
- The Nomen programs were run at `213c5d78c`, on AArch64 and C, and the first under AddressSanitizer on C.
