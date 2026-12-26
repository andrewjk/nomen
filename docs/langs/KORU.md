# Koru

Koru describes itself as an event continuation and effect language. A program is made of _tors_: operations that declare their possible outcomes, and whose callers write one continuation per outcome. Koru code connects tors into flows, and the actual work is often written in the host language inside a `proc name|zig` or `proc name|js`. It targets Zig and JavaScript; the tests also cover LLVM, MLIR and Lean variants of a tor. The compiler is meant to be extended by libraries: `if`, `for` and `print` are library transforms. It is declared experimental, with no compatibility promise.

[Repo](https://github.com/korulang/koru) · [site](https://korulang.org) · 60 stars · created 2025-12-28, last commit 2026-12-25 · README says MIT, but there is no licence file · written in Zig · read at `df35fcb`

## How it differs from Nomen

| Area            | Koru                                                                            | Nomen                                                 |
| --------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Shape of code   | Flows of `call \|> call`, with a branch per outcome                             | Statements and expressions                            |
| Errors          | An outcome like any other (`\| ok f`, `\| err e`); each must be handled         | `T ! E`, `!`, `!!`, `try / catch`                     |
| Resources       | _Obligations_: a state on a type that some later call must discharge            | `mv struct` with `#destroy`                           |
| Resource states | In the type: `*Transaction<active!>`                                            | A runtime field, or one type per state                |
| Memory          | Whatever the host code does; the examples allocate and free in Zig              | Ownership and borrows, checked                        |
| Effects         | `! each x` arms: the callee calls back into the caller's code, maybe repeatedly | Function parameters and lambdas                       |
| Concurrency     | Library channels and a pump over host threads; no nursery or cancellation found | Nurseries, coroutines, channels, checked cancellation |
| Metaprogramming | Compile-time tors that rewrite the program's syntax tree                        | `#if`, `#for`, `META`                                 |
| Backends        | Zig and JavaScript source                                                       | AArch64 assembly, C, JavaScript                       |

**Obligations are the idea to look at.** A type can carry a state name in angle brackets. `<active!>` on a result means "you now owe something". `<!active>` on a parameter means "this call pays it". `<active>` only requires the state. If a path ends with a debt unpaid, one of two things happens. When exactly one call could pay it and returns nothing, the compiler inserts that call. When there is a choice, such as commit or rollback, it refuses to compile and names the options.

Nomen's `#destroy` does the first half better, because it covers every type without annotation. It has no form of the second half: a type can't say "there is no sensible default, so you must choose".

"Effect" here doesn't mean what it does in Koka or in [HALE.md](HALE.md). It is a callback arm written at the call site, with an optional value returned to the callee. I found nothing that records what a function touches; a note in the repo [assesses compile-time capability manifests](https://github.com/korulang/koru/blob/main/docs/assays/2026-11-05-capability-manifests.md) and lists what is missing.

## A taste

A transaction API, shortened from [this test](https://github.com/korulang/koru/blob/main/tests/regression/900_EXAMPLES_SHOWCASE/910_LANGUAGE_SHOOTOUT/2104_15_open_tx_auto_close/db.kz):

```koru
pub tor tx.begin    { conn: *Connection<!connected|!active> } -> *Transaction<started!>
pub tor tx.commit   { tx: *Transaction<!active> } -> *Connection<active!>
pub tor tx.rollback { tx: *Transaction<!active> } -> *Connection<active!>
```

Forgetting to finish a transaction is a compile error. Nomen can already say the first half, that a finished transaction can't be used again:

```nomen
mv struct Transaction {
	var int id
}

mv struct Connection {
	var int id
}

func commit = (mv Transaction tx, mv out Connection) => Connection(tx.id)
```

A second `commit(mv tx)` fails with "Variable 'tx' used after mv". Never calling `commit` at all compiles, and `#destroy` has to guess what was meant.

## Worth adapting

**1. Values that must be finished explicitly (medium).** Let an `mv struct` say that going out of scope is an error, and that only moving it into a function that takes it with `mv` ends its life. `checked` already means "can't be silently discarded" on enums, so it is the natural word:

```nomen
checked mv struct Transaction {          // proposed
	var int id
}

func commit = (mv Transaction tx, out ! DbError) { ... }
func rollback = (mv Transaction tx) { ... }
```

- _We have a user for it now._ An unstarted `Thread` or `Coroutine` is "a programming error" that `#destroy` reports by aborting (docs/ASYNC.md, "must-start"). With this rule it becomes a compile error.
- _How:_ the checker already decides where a scope inserts `#destroy`. For these types it reports an error there instead, listing the functions that take the type with `mv`. A consuming receiver (`mv self`, rejected today) would let these be methods, and should come with it.
- _Hard parts:_ early exits through `!` (the error path must finish the value too, which makes `errdefer` more useful), fields and containers of such types, and cancellation, which leaves through ordinary `!` exits. Start by allowing only locals and parameters.
- Several languages in this set share the idea; see also [GIG.md](GIG.md). Koru's contribution is the diagnostic that lists the ways out, and the split between one obvious ending and a real choice.

**2. A generated coverage grid for ownership tests (small).** Koru's [obligation matrix](https://github.com/korulang/koru/blob/main/docs/obligation-matrix.md) crosses resource states with ways of leaving scope. Each cell is a test, and the page is generated from the results, so empty cells show what nobody has tried. The same grid for Nomen would be kinds of value (`string`, `Box`, `mv struct`, array, nullable, enum payload) against exits (`return`, `break`, `!`, `!! return`, match arm, cancelled task), run under `--audit` on both native backends. Several FOLLOWUP.md entries are single cells of that grid.

## Not worth adapting

- **States in types.** Functions that take one type with `mv` and return another already express "begin gives a Transaction, commit gives back a Connection". State names add a second type system for the few cases where one type has several live states.
- **Flows and outcome branches as the main syntax.** Nomen's `match`, `!` and `!!` say the same with ordinary control flow.
- **Libraries that rewrite the syntax tree.** Powerful, but the design notes show how many cases break when transforms nest, and it would hide control flow that Nomen shows.
- **Work done in blocks of host code.** Nomen reserves `#raw` for the System library, and user programs get an error. That keeps the checker's promises whole.
- **Channel ends as `full` and `none` branches.** `Channel<T>` parks, reports `.closed` and has `receive_for`; a non-blocking try is the only thing the branches would add ([MARCH.md](MARCH.md), item 1).

## Evidence and gaps

- Read: README, tutorial, the start of the generated "by example" page, `docs/CHANNEL.md`, the obligation matrix, the outstanding-decisions list, differential testing, the capability note, four transaction tests and several design fragments in `concepts/`. Nothing was built or run.
- The matrix snapshot is dated June 2026 and has six cells filled, one of them failing. The newest state may be better.
- Safety stops at the host boundary. Obligations track names of states, and the Zig code behind them can do anything. In the transaction example the pointer is freed by hand inside the `proc`.
- The repo says its tests, not its prose, define the language, and warns that its documents drift. I followed the tests where they disagreed.
- An idea in [`concepts/`](https://github.com/korulang/koru/blob/main/concepts/frag-an-obligation-is-a-liveness-interval.md), that nested obligations would let the compiler compute peak memory exactly, is described there as unbuilt.
