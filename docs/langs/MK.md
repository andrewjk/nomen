# Mk

Mk is a systems language with no garbage collector, for CPUs and GPUs, written for people and coding agents alike. Of the languages here with public documentation, it is one of the closest to Nomen: borrows are checked without lifetime parameters, errors are typed, and nothing allocates unless it was handed an allocator. It compiles through LLVM or its own x86-64 backend, and turns GPU functions into SPIR-V and HLSL.

**Facts:** [zerodayokay/Mk-Lang](https://github.com/zerodayokay/Mk-Lang) · [docs](https://zerodayokay.github.io/Mk-Lang/) · MIT · written in Go · created 2026-11-19, last pushed 2026-12-24 · 91 stars · read at `7ea8761`.

## How it differs from Nomen

| Area                       | Mk                                                                             | Nomen                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Moves                      | Plain, unique and linear values. A linear value must be consumed on every path | Copyable and `mv` structs; `#destroy` runs at scope exit                                                                                                |
| Cleanup                    | `defer`, `onerr`; no hidden destructors                                        | `#destroy` only                                                                                                                                         |
| Borrow conflicts           | Shared or exclusive loans, like Rust                                           | Aliases allowed; a mutation invalidates borrows                                                                                                         |
| Borrowed results           | `from a, b` in the signature names the sources                                 | Simple cases need no annotation, even with two sources; a method can't return a view of either `self` or a parameter ([FOLLOWUP.md](../../FOLLOWUP.md)) |
| Allocation                 | Passed in as `&Arena` or `&Alloc`; `noalloc` is enforced                       | Implicit in the types that own memory                                                                                                                   |
| I/O                        | Passed in as `Io` or `&System`                                                 | Available anywhere                                                                                                                                      |
| Bounds, overflow, division | Run-time checks, removed when proved                                           | Bounds and divisors proved; overflow wraps                                                                                                              |
| Contracts                  | `requires` / `ensures` / `invariant`, with a property tester                   | Constraints proved at compile time                                                                                                                      |
| Compile-time code          | Ordinary functions in `const`; generators with `gen` and `quote`               | `#if` / `#for` / `META`                                                                                                                                 |
| Diagnostics                | Facts, fix classes, `mk fix`, `mk explain`, about thirty queries               | Stable codes, docs links, LSP quick fixes                                                                                                               |
| GPU                        | Yes                                                                            | None                                                                                                                                                    |

**Borrow checking.** Both languages avoid lifetime parameters, but differ in what a conflict is. Mk follows Rust: while a loan is live, no conflicting access is allowed. Nomen lets aliases coexist and rejects using a borrow after its owner changed. Mk therefore rejects more programs. Its [memory document](https://github.com/zerodayokay/Mk-Lang/blob/main/doc/memory.md) even lists patterns that Rust accepts and Mk doesn't, each with a mechanical rewrite. It says the rules are "tested, not proven".

**Cleanup.** Mk has no destructors. A file that isn't closed is a compile error, and closing can fail in a way the caller must handle. Nomen's `#destroy` is less to write, but has nowhere to report a failed close.

## A taste

Adapted from the memory document. The clause after the result says which inputs it borrows:

```mk
export Longest(a: str, b: str): str from a, b {
    if a.Len() > b.Len() {
        return a
    }
    return b
}
```

A private function may leave the clause out, and the compiler infers it.

## Worth adapting

1. **Fix classes, checked by recompiling (medium).** Mk sorts every suggested edit into _proven_ (keeps behaviour, applied by `mk fix`), _compiles_ (passes the checks but changes behaviour, only offered) and _alternatives_ (unchecked). Each fix is recompiled before it is labelled. Nomen's quick fixes have no such label. Adding a class to `QuickFix` before there are many of them is cheap, and it decides which ones `nomen check --fix` may apply without asking. Details: [tools.md §4](https://github.com/zerodayokay/Mk-Lang/blob/main/doc/tools.md).
2. **`from` on borrowed results (medium to large).** FOLLOWUP's "Borrowed-or-owned string fields need multi-source view returns" proposes `out view string from buf, s`. Mk has that exact clause working, with useful rules around it: write it only when the types leave the source open, infer it for private functions, and allow a field path (`from self.src`) to borrow less than the whole value. The last one also answers the note in [GROUP_BORROWING.md](../GROUP_BORROWING.md) that paths in signatures leak representation. It would need the same limit as field effects: public names only.
3. **Point borrow errors at the mutation too (small).** Mk's message gives the access, the loan and where it was made, and the variable holding it. Nomen's says "Borrow 'first' was invalidated by a mutation of its owner of 'xs'" and points at the later use, but not at the line that did the mutating. In a long function that line is what the reader has to find. `CompileError` already carries secondary locations for other errors.
4. **`why` queries (medium).** `mk query why-live F line` says what keeps a borrow alive, `allocs F` gives the call path to an allocation, and `panics F` lists reachable panics. The ones that suit Nomen are "why is this constraint not proved here", listing the facts known at a line, and "what does this function allocate", the static partner to `--trace`. Start with the facts query. It would help people as much as agents.
5. **An "if you know Rust, Go or Zig" page (small).** [agents.md](https://github.com/zerodayokay/Mk-Lang/blob/main/doc/agents.md) lists habits that compile elsewhere and fail in Mk, with the error code each one triggers. `NOMEN_AGENTS.md` has some of this. Organising it by error code would let the page and the diagnostics link to each other.

Mk also has two ideas already on the list: property tests with shrinking and a saved corpus ([BLOOD.md](BLOOD.md) item 1), and seeded schedule exploration with replay (item 2). Its replay format, a short list of which ready task to run at each step, is a good model for the second.

## Not worth adapting

- **Linear types as a third kind.** `mv` plus `checked` covers most of it. The remaining gap, a close that can fail, is better handled by a `checked` `close()` as `File` does today.
- **Passing an allocator and I/O everywhere.** Honest, but it puts two parameters on most functions. It is the same objection as in [BLOOD.md](BLOOD.md) item 6.
- **Exclusive loans.** Nomen chose otherwise on purpose; see [GROUP_BORROWING.md](../GROUP_BORROWING.md).
- **GPU shaders.** A large, separate project.

## Evidence and gaps

I read the README, the agent guide, the error guide, and the main parts of the memory and tools documents. I didn't build it. The repository holds a very large amount of code for five weeks of work, much of it example programs and tests. The [technical debt file](https://github.com/zerodayokay/Mk-Lang/blob/main/TECH-DEBT.md) would be the next thing to read before relying on any claim.
