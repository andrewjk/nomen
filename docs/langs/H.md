# H

H is a Ruby-flavoured systems language: `def … end` blocks, `#{…}` interpolation and method chaining over static types, with a tracing garbage collector by default and three stricter memory tiers below it. It is aimed at people who like Ruby's surface but want native binaries and direct C interop. The compiler is self-hosted and emits native code through LLVM or a partial C backend, for Linux, macOS, Windows and FreeBSD; a WebAssembly target is listed as unreleased. It is pre-1.0, but the README says the syntax is frozen against breaking changes. The repository also says AI generated much of the code and documentation, with human review.

Repo: [hlangdev/h-lang](https://github.com/hlangdev/h-lang) · Site: [h-lang.dev](https://h-lang.dev) · 34 stars · created 2026-12-01, last push 2026-12-24 · Apache-2.0 · written in H, with a C seed for bootstrapping (GitHub labels it Ruby) · read at `954704a` (just after 0.5.2)

## How it differs from Nomen

| Area          | H                                                                                                                                                                            | Nomen                                                                                                        |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Memory        | Conservative stop-the-world mark-and-sweep collector for `class`, `Array` and dynamic strings. `@[nogc]` per function, `--no-gc` per program, `--freestanding` without libc. | Single ownership, `mv`/`ref`/`view`, `#destroy` at scope exit. No collector and no reference counting.       |
| Unsafe reach  | `Ptr[T]`, pointer arithmetic and `Heap.free` are available everywhere, with no `unsafe` marker.                                                                              | Raw pointers and raw blocks are limited to the System library. `foreign func` is open to all code.           |
| Scoped arenas | `with_arena(n) do \|a\| … end`, with a compile-time check that nothing allocated from it escapes.                                                                            | `Arena<T>` is a container with generation-checked handles, for shared graphs. It is not a scratch allocator. |
| Bounds        | Checked at run time.                                                                                                                                                         | Proved at compile time from constraints.                                                                     |
| Errors        | `Result[T, E]`, postfix `?`, with implicit conversion between error types.                                                                                                   | `out T ! E`, postfix `!`, `!!`, `try … catch`, composed error sets.                                          |
| Nullables     | `T?`, `??`, `&.`, flow narrowing. `?` also propagates `nil`.                                                                                                                 | `T?`, `??`, `?.`, flow narrowing, `?? return`.                                                               |
| Generics      | Monomorphized, `[T: Bound]`. Interfaces can be satisfied structurally, even by free functions.                                                                               | Monomorphized. Trait conformance is declared, and can be added with `extend`.                                |
| Method calls  | Any free function can be called as a method on its first argument.                                                                                                           | Methods, plus `extend` blocks.                                                                               |
| Concurrency   | OS threads, atomics and locks in `std/sync` and `std/thread`.                                                                                                                | Nurseries, threads, coroutines, typed channels, cancellation, `Sendable`.                                    |
| Backends      | LLVM; a C backend that rejects several features.                                                                                                                             | C, AArch64 assembly and JavaScript.                                                                          |
| Tooling       | Formatter, language server, package manager, test runner, a server for AI agents inside the compiler, signed "proof certificates".                                           | Formatter, language server, package dependencies, tests with benchmarks, docs, `--audit`, `--trace`.         |

**The defaults are opposite.** H starts with a collector and lets you opt out where it hurts. Nomen starts with ownership and has nothing to opt out of. H's version is easier to begin with, but the strict tiers change which language you have: under `--no-gc` there are no classes, growable arrays or string interpolation. The strict tiers also stop short of memory safety. `@[nogc]` proves that a function doesn't allocate from the collector. It doesn't prove that a manually freed slice isn't used afterwards.

**The no-allocation promise is part of the signature.** `@[nogc]` is checked through calls, callbacks, generics and interface methods, and the error explains which callee broke it. Nomen can measure allocations (`--trace`) but can't promise their absence.

## A taste

Adapted from the README and [SPEC.md](https://github.com/hlangdev/h-lang/blob/main/SPEC.md):

```ruby
@[nogc]
def sum_scratch(n: Usize) -> I32
  with_arena(1024) do |scratch|
    xs = scratch.alloc_slice[I32](n)
    xs[0] = 42
    return xs[0]      # fine: a scalar copy
    # return xs       # error: arena memory would escape
  end
  0
end
```

## Worth adapting

1. **A checked "does not allocate" contract (medium).** In H, `@[nogc]` rejects string interpolation, growable collections, capturing closures and calls to any function not marked the same way. An interface method can require it of its implementers.

   In Nomen this would be a contextual modifier next to `inline`, since attributes have no meaning to the compiler:

   ```
   pub noalloc func step = (ref self {}, float dt) { … }
   ```

   The rule would be "no heap allocation in this function or anything it calls". It suits the existing idea that the signature is the contract, as field effects do, and it gives frame loops, audio callbacks and parsers something `--trace` can only observe. The work is an inventory of implicit allocations (string `+` and interpolation, `.copy()`, `Box`, `List` growth, captured environments, task starts), a flag on `System` functions, and a trait rule that an implementer must be at least as strict. `foreign` functions and `#raw` bodies would need to state it themselves. It is the static version of the allocation budgets in [BLOOD.md](BLOOD.md) ("Smaller things"), which check one test run. It is also one kind of declared effect, so [ULTRA.md](ULTRA.md)'s evidence applies: checking is cheap, but the marker spreads to every callee. Allocation is the effect with the clearest local use, which makes it a good trial. The cheaper first step is the one BLOOD.md item 6 suggests for effects generally: infer it and show it in hover.

2. **Diagnostics that name the culprit and the exits (small).** The allocation errors carry the callee's name, where it is defined, and a suggestion chosen by case: mark the callee, pass in a buffer, or drop the promise ([typecheck.hln](https://github.com/hlangdev/h-lang/blob/main/compiler/typecheck.hln)). Nomen's `Sendable` and field-effect errors have the same shape, where a failure several calls down surfaces at the top. Reporting the chain in those messages would be a contained change.

3. **A stack trace on panic (medium).** H prints one for panics, bounds failures and fatal signals, and resolves lines when built with `-g`. Nomen's `panic` prints the message and exits. Debug builds already carry line information ([DEBUGGING.md](../DEBUGGING.md)), so the missing parts are an unwinder and symbol lookup on two native backends. [AARCH64.md](../AARCH64.md) notes that unwind directives aren't emitted yet. Parked coroutine stacks need separate thought.

4. **Reference points for C library output.** `--emit-c-header` with `@[export]`, `--shared` and `--static-lib` cover much of stage 1 in [INTEROP.md](../INTEROP.md). One choice to avoid: H silently leaves payload enums and classes out of the header. Nomen's plan to reject them is better.

## Not worth adapting

- **The collector and its tiers.** They solve a problem Nomen doesn't have.
- **Scoped arenas as a language form.** The escape check is neat, but Nomen's `view` rules already cover "can't outlive its source". A bump allocator would also need collections that accept an allocator. Nomen's own allocator experiment, [ALLOCATOR_PLAN.md](../scratch/ALLOCATOR_PLAN.md), found no gain from faster small allocations.
- **Calling any free function as a method.** It makes `x.name` depend on what is imported. `extend` does the same job explicitly.
- **Error conversion by search.** H's `?` tries `into`, then `from`, then `to_string`, then wrapping in an enum case. Composed error sets give one predictable rule.
- **Casing that decides the parse.** Required upper-case types let H use `[...]` for generics. Nomen's grammar is settled.
- **Proof certificates.** These are signed records that the type checker passed, tied to source hashes. The document is candid that they say nothing about code generation. A lock file and CI give most of the value.

## Evidence and gaps

Read: README, [SPEC.md](https://github.com/hlangdev/h-lang/blob/main/SPEC.md), the wiki pages on [memory](https://github.com/hlangdev/h-lang/blob/main/wiki/Memory-Model.md), [generics](https://github.com/hlangdev/h-lang/blob/main/wiki/Generics-and-Interfaces.md) and [tooling](https://github.com/hlangdev/h-lang/blob/main/wiki/Tooling-and-LSP.md), part of the changelog, four examples, and extracts of the type checker and [region.hln](https://github.com/hlangdev/h-lang/blob/main/compiler/region.hln).

- The `@[nogc]` checks and their diagnostics exist in the type checker. I did not run them or look for ways around them.
- [BENCHMARKS.md](https://github.com/hlangdev/h-lang/blob/main/BENCHMARKS.md) reports times close to C on 20 programs. Those are the project's own measurements.
- Debug information covers scalars and pointers only; structs are not described yet.
- The C backend rejects interface dispatch, `yield`, vectors and inline assembly, so it isn't an equal second target.
