# Cinch

Cinch is a strict functional systems language in the Haskell and Idris tradition: dependent types, refinement types, tracked effects, linear values, borrows, and reference counting inserted by the compiler instead of a garbage collector. It aims at people who want proofs and low-level control in one language. It is two months old, has two compilers (a Rust one and one written in Cinch), and compiles through LLVM to native code and WebAssembly. It is ambitious and moves fast; its own [support page](https://github.com/iand675/cinch/blob/main/reference/16-support-and-roadmap.md) labels each feature current, partial, API-only or planned.

Repo: <https://github.com/iand675/cinch> | Site: <https://cinch.systems> | 118 stars, created 2026-10-29, last commit 2026-12-24 | Apache-2.0 with LLVM exception | Rust and Cinch | Read at `c8348fc`

## How it differs from Nomen

| Area                        | Cinch                                                                                    | Nomen                                                             |
| --------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Style                       | Functional, layout-based, functions total by default                                     | Imperative, braces, mutation                                      |
| Memory                      | Automatic reference counting, reusing memory when a count is 1; borrows tied to a region | One owner, freed at a known point                                 |
| "Use exactly once"          | `data %1 Tx`: forgetting to consume the value is an error                                | `mv struct`: freed automatically, so forgetting is fine           |
| Conditions on values        | Named refinement types: `type Small = { n: Nat \| n < 5 }`                               | Conditions on parameters, fields, variables and results; no names |
| When the checker can't tell | You can write a proof, or test at run time with `decide`                                 | Add a guard                                                       |
| Effects                     | In the type: `[IO r]`, `[Blocking]`, with handlers                                       | Not in signatures                                                 |
| Concurrency                 | Task scopes, channels, transactional memory                                              | `async { }`, coroutines, `Channel`, `Locked`                      |
| Checking a design           | State machines explored by the compiler                                                  | Nothing built in                                                  |
| Metaprogramming             | Queries over tables describing the program                                               | `#if`, `#for`, `META`                                             |
| Fixing code                 | `cinch fix`, `cinch lint --format agent\|json\|sarif`                                    | Quick fixes in the editor; `nomen format` for ownership spellings |

**Cinch asks for more, and gives more ways to answer.** Both languages reject an index they can't prove. Nomen has one answer, a guard the flow analysis understands. Cinch adds proof tactics and hand-written proofs. That is a large second language to learn, and Nomen's docs deliberately avoid it.

**State machines use the program's own functions.** A `machine` names a state type, a start value and a list of actions, each an ordinary function from a state to an optional next state. The compiler visits every reachable state up to a limit and checks each `#[invariant]`. There is no separate model to drift from the code.

## A taste

From the [chapter on temporal contracts](https://github.com/iand675/cinch/blob/main/reference/17-upgrades-and-temporal-contracts.md), shortened:

```cinch
start: Pool -> Option Pool
start s =
  let q = s.queued
  in if q > 0 && s.running < 1
     then Some (Pool { ..s, queued = q - 1, running = s.running + 1 })
     else None

machine WorkerPool
  state = Pool
  init = Pool { queued = 0, running = 0 }
  actions = [accept, start, finish]

#[invariant(WorkerPool)]
bound-inv: Pool -> Bool
bound-inv s = s.queued + s.running <= 2 && s.running <= 1
```

## Worth adapting

### 1. Fixes from the command line, each one re-checked (small)

`cinch fix` applies the compiler's own suggestions. By default it makes only edits that keep behaviour the same; `--suggested` adds the rest, `--dry-run` shows a diff, and `--strict` skips any edit that fails to check afterwards.

Nomen has the parts: `quick_fix` on `CompileError`, and the apply-and-recheck loop in `src/format_ownership.ts`. This is the `nomen check --fix` proposed in [ZERO.md](./ZERO.md#worth-adapting). Cinch adds two details worth copying:

- **Two groups of fixes.** Adding a missing `mv` is safe. Inserting a guard changes what the program does, so it needs an explicit flag.
- **Undo a fix that adds errors.** Check after each edit and put the file back if the error count rises.

### 2. Model checking: refuse checks that prove nothing (small, on top of ULTRA.md item 1)

[ULTRA.md](ULTRA.md) already ranks a model checker in `System::Test` first, and Cinch doesn't change that design. It adds three rules for making a pass mean something:

- **An invariant that never applied is an error.** If a rule has an assumption and no reachable state satisfies it, Cinch refuses the check.
- **Report when the limit was hit.** "No violation in the first 10,000 states" is a different result from "no violation". Cinch has a flag that turns the first into a failure.
- **Check for getting stuck**, separately from checking for bad states: every state that isn't an allowed end must have a next step.

All three fit `t.check_model(...)` as extra fields on its result.

### 3. Values that must be finished (medium)

A `%1` value has to be consumed exactly once on every path, and the rule spreads to anything holding one: an optional transaction is also `%1`. So "you forgot to commit or roll back" is a compile error.

Nomen frees a forgotten `mv struct`, which is right for memory and wrong for a transaction. [MAXON.md](./MAXON.md) and GIG.md in this folder propose spelling this `checked mv struct`, by analogy with `checked enum`. Cinch shows what the rule must also cover:

- A container, tuple or optional holding one becomes `checked` too.
- A `match` arm that ignores the payload is an error.
- A generic function may only accept one if it promises to pass it on.

The last point is the expensive part, because `List<T>` would need to say whether it can hold such a value. Starting with "can't be put in a container" avoids it.

### 4. Tests that must not compile (small)

Cinch has two forms. Code blocks in its reference carry a hidden comment such as `cinch:reject contains="is used 2 time(s)"`, so the documentation is the test suite. A design document also proposes `#[compile_fail(ownership, "message")]` for a declaration inside a normal source file.

Nomen already compiles the valid examples straight from SPEC.md (`test/docs_fences.ts`), but the error examples are matched to hand-written tests. A hidden comment naming the expected code, for instance `<!-- error: use_after_mv -->`, would let the same runner cover them. [MAXON.md](./MAXON.md) reaches the same proposal from a different language. Stable codes make this sturdier than Cinch's matching on message text.

## Not worth adapting

- **Dependent types, proof tactics and termination checking.** They would change what kind of language Nomen is.
- **Effects in types.** Function colouring, rejected in [docs/ASYNC.md](../ASYNC.md).
- **Compiler-inserted reference counting.** Nomen's single owner already gives a known free point without counts.
- **Live upgrades with checked migrations.** Well designed (a migration must consume the old state exactly once), but it needs versioned shared libraries and a rollout story. See the live-update discussion in [ULTRA.md](ULTRA.md).
- **Metaprogramming by query.** `#for` over fields covers Nomen's uses with far less to learn.

Named refinement types are the same idea as item 4 in [BLOOD.md](BLOOD.md); three of the languages I read have them (Blood, Alien, Cinch).

## Evidence and gaps

- Read: README, the support matrix, the chapters on ownership, refinements, the command line, diagnostics and temporal contracts (each in part), and the testing design document. Cinch was not run.
- Some pages disagree about what exists. `compiler/CONFORMANCE.md` still lists most of the original example programs as "todo", while the support page calls the same features current. I followed the support page.
- Several commands, including `fix`, the documentation tools and the package manager, exist only in the Rust compiler.
- `cinch check` prints text or SARIF (a standard JSON format for analysis results); the `agent` and `json` formats are documented for `lint`.
- Model checking is limited to a set number of states; proofs beyond that are listed as planned.
