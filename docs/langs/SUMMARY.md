# New languages, compared with Nomen

What 66 recent programming languages do differently from Nomen, and what is worth taking. Each has its own page here with sources. Written 2026-12-25 against Nomen `213c5d78c`.

The languages come from five places:

- [awesome-slop-languages](https://github.com/cyrusmsk/awesome-slop-languages).
- [This thread](https://x.com/southpolesteve/status/2135790792124026905). X shows a signed-out reader only a few of its 54 replies, so languages named in the others may be missing.
- Ultra and Goose, by request.
- 16 picked from the [Agentic Language Index](https://language-index.parkerrhunt.workers.dev/), which ranks 100 languages by run time, memory and tokens. I chose those whose approach to memory, proof or tools bears on Nomen, not the highest ranked. The index is run by the author of [Metal](METAL.md), which it ranks first.
- Eight found by searching the web, GitHub and Hacker News for languages getting attention (Blaze, Evergreen, Jacquard, Mojo, MoonBit, Rux, Valen and Wyzer), and [Copper](COPPER.md) and [Milo](MILO.md), by request.

Languages without public code are left out: Astra (Majid Nisar's), Axiom, Ship and potetolang.

Nothing from these projects was built or run for these pages. Statements about them come from their documents, source and tests, and speed figures are their own claims. Statements about Nomen were checked in its docs and source, and the bugs below were reproduced with this branch's compiler.

## The short version

1. **Fix the safety bugs first.** Comparing notes with other languages turned up eight kinds of program that Nomen accepted and that broke memory safety. Most are now fixed.
2. **Then make the checker hard to fool.** The best ideas here aren't syntax. They are ways of attacking your own compiler: sanitizers, planted bugs, false claims that must be rejected, a record of every proof accepted.
3. **Give the CLI structured output.** `nomen check --json` and `--fix` are the most common feature on this list that Nomen lacks, and most of the work is done.
4. **Accept more correct index code.** Binary search is rejected today.
5. **Leave the rest of the language alone.** Nomen already has most of what these languages are adding: typed errors, exhaustive `match`, ownership without lifetimes, structured concurrency.

## Bugs found in Nomen

I reproduced each of these with Nomen `213c5d78c`. As of 2026-12-30 all are fixed except three: a view of a global, or a fact about one, can still cross a wait while another task changes it; tasks can still write the same ordinary global (now a warning), and writing a field can still break the constraint of a field that names it (`high: high >= low`, then writing `low`). A field's own constraint is now checked on every write. Those, and rarer forms of the others, are in [FOLLOWUP.md](../../FOLLOWUP.md).

| Bug                                                                                                                                                                                                   | Effect                                                 | Found through                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------- |
| A result constraint (`out int: out < xs.length`) is believed by callers but not checked against the body. An inclusive `<=` bound also passes as an index                                             | Reads past the end                                     | [ALIEN](ALIEN.md), [BRASS](BRASS.md), [TRUSS](TRUSS.md)   |
| The prover ignores integer wrap in `i + j`                                                                                                                                                            | Reads before the start                                 | [CHELIS](CHELIS.md)                                       |
| Some views aren't tied to their source: returned by a free function, taken before a direct field store, inside a copied struct, passed as a slice beside a `ref` to its list, or read by a destructor | Reads freed memory                                     | [GIG](GIG.md), [MOJO](MOJO.md), [WYZER](WYZER.md)         |
| A borrow taken before a loop, used at the top of the body and invalidated further down                                                                                                                | Reads freed memory                                     | [VALEN](VALEN.md), [RUX](RUX.md)                          |
| Facts about a global survive a call that changes it                                                                                                                                                   | Crashes and bad reads                                  | [DEWDROP](DEWDROP.md), [VERA](VERA.md), [CALOR](CALOR.md) |
| A parameter constraint is lost when the function is called through a function value, or through a trait that lacks it                                                                                 | Bad reads and crashes                                  | [QUOD](QUOD.md)                                           |
| Two tasks may write the same `ref` or global                                                                                                                                                          | Crashes and lost updates                               | [IYI](IYI.md)                                             |
| A view of a global, or a fact about its length, is kept across a wait, where another task can change it                                                                                               | Reads freed memory, and crashes                        | [MILO](MILO.md)                                           |
| Locking the same `Locked` again through a helper function                                                                                                                                             | Hangs, with no report                                  | [WITH](WITH.md)                                           |
| Writing one field can break another field's constraint                                                                                                                                                | No bad read: such a constraint is never used as a fact | [VX](VX.md), [RATTLE](RATTLE.md)                          |
| `nomen test` silently skips a `test_*` function with extra parameters                                                                                                                                 | A test you think runs doesn't                          | [NUTRIA](NUTRIA.md)                                       |
| Two valid programs fail to build on C: a function named `div`, and a nullable string global with a value                                                                                              | Build error                                            | [VERA](VERA.md), [BUILDLANG](BUILDLANG.md)                |

The first eight matter more in Nomen than they would elsewhere. Many of these languages keep a run-time check when a proof fails. Nomen has no such net, so a mistake in the checker is a bad memory access.

## What to take, in order

The numbers are labels that the pages refer to. Items from 29 up came with later batches and are placed where they belong. S, M and L are rough sizes: days, a week or two, longer. "Seen in" lists the pages with the most useful design, not every language that has it. Items marked † refine something already in [BLOOD.md](BLOOD.md) or [ULTRA.md](ULTRA.md).

### First: trust in the checker

| #   | Idea                                                                                                                                                   | Size | Seen in                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- | --------------------------------------------------------------- |
| 1   | Check result constraints at every `return`, as arguments are checked **Done:** every `return` is checked.                                              | S–M  | [TRUSS](TRUSS.md), [BRASS](BRASS.md), [ALIEN](ALIEN.md)         |
| 2   | Run accepted programs under AddressSanitizer and ThreadSanitizer, through the C backend **Done:** `npm run test:sanitize`.                             | S    | [WEIR](WEIR.md)                                                 |
| 3   | A folder of false claims and unsafe programs that must be rejected, grown by attacking the checker on purpose                                          | S    | [FIRE](FIRE.md), [GIG](GIG.md), [WEIR](WEIR.md)                 |
| 4   | A debug build that keeps the bounds checks the prover removed †                                                                                        | S–M  | [ZERO](ZERO.md)                                                 |
| 5   | Close the task races                                                                                                                                   | M    | [IYI](IYI.md)                                                   |
| 29  | Drop facts and borrows about a global at any call that may write it. Needs the same walk of callees as item 5, so build it once                        | M    | [METAL](METAL.md), [DEWDROP](DEWDROP.md)                        |
| 30  | Keep constraints through function values and traits; rejecting the conversion is enough at first                                                       | S    | [QUOD](QUOD.md)                                                 |
| 39  | Check a loop body against its own invalidations, since its end comes before its next start                                                             | S–M  | [VALEN](VALEN.md), [RUX](RUX.md)                                |
| 40  | Treat a slice made in an argument as a borrow of its source, and reject reads of `view` fields in `#destroy`                                           | S    | [MOJO](MOJO.md), [WYZER](WYZER.md)                              |
| 31  | Record every proof the checker accepts, and compare the lists between two compiler versions. A new proof needs a reason                                | S–M  | [VERA](VERA.md)                                                 |
| 32  | Generate programs with risky reads, keep what the checker accepts, and run each with `.at` swapped for `.at_or_panic` **Done:** `npm run fuzz:prover`. | S–M  | [DEWDROP](DEWDROP.md), [CALOR](CALOR.md), [VERA](VERA.md)       |
| 6   | Reject constraints the checker can't use, where they are declared                                                                                      | S    | [RATTLE](RATTLE.md)                                             |
| 7   | Plant bugs in the compiler or library, and require a test to notice                                                                                    | M    | [ENT](ENT.md), [TELOS](TELOS.md), [CLEVER](CLEVER.md)           |
| 8   | One page on what a passing `nomen check` guarantees, what is trusted and which holes are known                                                         | S    | [RATTLE](RATTLE.md), [WEIR](WEIR.md), [MILLIPEDE](MILLIPEDE.md) |
| 33  | A program that must be refused for every "is an error" rule in SPEC.md                                                                                 | S–M  | [ULTRAVIOLET](ULTRAVIOLET.md)                                   |
| 34  | Warn about a constraint that is always true or can never hold                                                                                          | S    | [VOW](VOW.md), [QUOD](QUOD.md)                                  |
| 51  | End views of globals, and forget facts about them, at any call that may wait                                                                           | M    | [MILO](MILO.md)                                                 |
| 52  | One table of what every kind of container does with every risky operation, compared on each run                                                        | S    | [MILO](MILO.md)                                                 |
| 41  | A switch that compares every cached build with a fresh one                                                                                             | S    | [BLAZE](BLAZE.md), [RUX](RUX.md)                                |

Item 2 is the cheapest protection on this page. `--audit` reported nothing for the freed-memory bug, while AddressSanitizer pointed at the right line.

Item 32 paid for itself at once: its first runs found three ways to read out of bounds and a crash in the checker, all since fixed. Item 31 should come before any change to what the prover accepts (items 21 and 22).

### Second: tools for people and agents

| #   | Idea                                                                                                                                                        | Size | Seen in                                             |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | --------------------------------------------------- |
| 9   | `nomen check --json`: one object per diagnostic, with its code and any fix **Done:** `nomen check --json`.                                                  | S    | [ZERO](ZERO.md), [KUJO](KUJO.md)                    |
| 10  | `nomen check --fix`, applying only fixes labelled safe and rechecking after each **Done:** `nomen check --fix`.                                             | S–M  | [MK](MK.md), [CINCH](CINCH.md), [LOM](LOM.md)       |
| 11  | Suggest the right name for a wrong guess (`println`, `append`, `size`)                                                                                      | S    | [THERA](THERA.md), [KOVA](KOVA.md), [K1](K1.md)     |
| 12  | When a proof fails, show the known facts or an input that breaks it, and say "couldn't decide" when that is the truth **Done:** on every failed constraint. | S–M  | [CLEVER](CLEVER.md), [BEND](BEND.md), [ZED](ZED.md) |
| 13  | `nomen explain <code>`, from the data behind the errors page                                                                                                | S    | [MK](MK.md)                                         |
| 14  | Test the agent guide by removing sections and seeing what gets worse †                                                                                      | S    | [ZERO](ZERO.md), [THERA](THERA.md)                  |
| 35  | Print the source position of a panic **Done.**                                                                                                              | S–M  | [LOM](LOM.md)                                       |
| 36  | Warn when a coroutine runs for long without waiting, which holds up the others                                                                              | S–M  | [AVER](AVER.md)                                     |
| 37  | Say whether a change to a package's public API is compatible, constraints included                                                                          | S–M  | [QUOD](QUOD.md)                                     |
| 42  | Turn off one optimizer pass by name, to find the one that broke a program                                                                                   | S    | [RUX](RUX.md)                                       |
| 43  | An author's message on a constraint, shown when it can't be proved                                                                                          | S    | [MOJO](MOJO.md)                                     |
| 44  | Definitions, uses and docs by symbol name from the command line                                                                                             | S–M  | [MOONBIT](MOONBIT.md)                               |
| 53  | A cost report per function: copies, allocations, stack and code size                                                                                        | M    | [BLOOD](BLOOD.md)                                   |
| 54  | List the functions whose signature, effects or constraints a change altered, ignoring formatting and renames. Shares its comparison with item 37            | S–M  | [BLOOD](BLOOD.md)                                   |

`CompileError.quick_fix` already holds a structured edit, and the language server uses it. Items 9 and 10 mostly give the command line the same data. Thera's study is a caution: it found no efficiency gain over Python or Go from a language designed for agents, so measure before claiming one. [Calor](CALOR.md) is a second caution: its early lead over C# in catching planted bugs disappeared when the study was repeated. [Quod](QUOD.md) measured no gain from its main check either.

### Third: tests

| #   | Idea                                                                                                            | Size | Seen in                                             |
| --- | --------------------------------------------------------------------------------------------------------------- | ---- | --------------------------------------------------- |
| 15  | `t.equal(a, b)` showing both sides, then the parts of any failed condition, then snapshots **Done:** `t.equal`. | S    | [POLAR](POLAR.md), [POMARLANG](POMARLANG.md)        |
| 16  | Fail a test that asserts nothing **Done.**                                                                      | S    | [ENT](ENT.md), [NUTRIA](NUTRIA.md)                  |
| 17  | Tests that must not compile, or must panic **Done:** `t.expect_error` and `t.expect_panic`.                     | S    | [NUTRIA](NUTRIA.md), [K1](K1.md), [CINCH](CINCH.md) |
| 18  | Property tests that use a parameter's constraint as the range of inputs, edge values first †                    | S–M  | [NUTRIA](NUTRIA.md), [ENT](ENT.md), [MILO](MILO.md) |
| 19  | Seeded task order, as a first step to virtual time †                                                            | M    | [IYI](IYI.md), [MK](MK.md)                          |
| 20  | Model checker that calls the compiled `step` function and says what it didn't cover †                           | S–M  | [ULTRA](ULTRA.md), [CINCH](CINCH.md)                |
| 45  | Line and branch coverage, using clang's own on the C backend's output                                           | S–M  | [MOONBIT](MOONBIT.md)                               |
| 46  | Run a test once for every combination of outcomes its fakes can give                                            | S    | [JACQUARD](JACQUARD.md)                             |
| 53  | Fail `nomen test -f` when the filter matches nothing                                                            | S    | [MILO](MILO.md)                                     |
| 47  | Skip a test file that passed and whose inputs haven't changed                                                   | M    | [BLAZE](BLAZE.md), [SILK](SILK.md)                  |
| 51  | Collect known security bugs from other HTTP servers and parsers, and test the library for each kind             | S–M  | [BLOOD](BLOOD.md)                                   |
| 55  | Shrink a failing concurrency test to the shortest sequence of events that still fails. Needs item 19 †          | M    | [BLOOD](BLOOD.md)                                   |
| 56  | Run two versions of a function on the same inputs, and shrink the first difference into a test                  | M    | [BLOOD](BLOOD.md)                                   |

### Fourth: the language

| #   | Idea                                                                                                                                                                                    | Size | Seen in                                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------------------------------- |
| 21  | Learn more loop facts from the loop's shape: binary search, two ends, counting down **Done.**                                                                                           | M    | [FIRE](FIRE.md)                                   |
| 22  | Prove `y * w + x`, once wrap is handled **Done.**                                                                                                                                       | S–M  | [ZED](ZED.md)                                     |
| 23  | Name what a returned view borrows from (`from a, b`)                                                                                                                                    | M    | [MK](MK.md), [GOOSE](GOOSE.md)                    |
| 24  | Field constraints that hold on every write and count as facts on every read, then named constrained types † **Done,** except a rule across two fields, which needs a way to change both | M    | [RATTLE](RATTLE.md), [OMEGA](OMEGA.md)            |
| 25  | `checked mv struct`: a value that must be finished explicitly, not just dropped **Done:** final methods.                                                                                | M    | [KORU](KORU.md), [GIG](GIG.md), [MAXON](MAXON.md) |
| 26  | An opt-in "does not allocate" or "does not wait" promise that shows the call chain breaking it                                                                                          | M    | [HALE](HALE.md), [SWEAT](SWEAT.md), [H](H.md)     |
| 27  | Tasks that write separate parts of one array                                                                                                                                            | M–L  | [BEND](BEND.md), [ENT](ENT.md)                    |
| 28  | Index types, checked once where the index enters the data                                                                                                                               | M–L  | [GOOSE](GOOSE.md)                                 |
| 38  | Chained comparisons, `0 <= i < n`                                                                                                                                                       | S    | [METAL](METAL.md)                                 |
| 48  | An explicit form for arithmetic that is meant to wrap, ready before the wrap fix starts rejecting code †                                                                                | S–M  | [RUX](RUX.md)                                     |
| 49  | Iterators written as functions that yield, with the loop body compiled in                                                                                                               | M–L  | [COPPER](COPPER.md)                               |
| 50  | Reject a failing exit after a function's first write to `self` or a `ref` parameter, as an optional lint                                                                                | S    | [COPPER](COPPER.md), [MILLIPEDE](MILLIPEDE.md)    |
| 52  | Match the start of a list and keep the rest as a view, `[a, b, .. rest]`. The match proves the length                                                                                   | M    | [BLOOD](BLOOD.md), [MECH](MECH.md)                |

Item 26 is the most promising answer to the effects question. One function makes the promise and the compiler checks everything below it, so callers have nothing to declare. That avoids the function colouring [ASYNC.md](../ASYNC.md) rejects. Blood's users [ask for it too](BLOOD.md#what-bloods-users-ask-for), along with repeatable task order (19) and coverage (45).

### Small library pieces

A `Secret` type that prints as `***` ([KUJO](KUJO.md)) and wipes itself ([JANUS](JANUS.md)). A choice of what a full channel does ([MARCH](MARCH.md)). Shutdown signals as cancellation ([KOVA](KOVA.md)). An `Html` text type that can't be built from raw strings ([U](U.md)). JSON decoding that reports every wrong value with its path ([THERA](THERA.md), [BLOOD](BLOOD.md#libraries-they-ask-for)); today a wrong value is skipped silently. WebSocket, client and server ([BLOOD](BLOOD.md#libraries-they-ask-for)).

Two larger requests are on the same page: a database package outside the standard library, and a panic that ends one task instead of the process.

## What the languages agree on

- **Structured diagnostics.** At least a dozen print JSON errors. Several apply fixes too.
- **Contracts in signatures.** Checking the result against the body is the norm: by proof, at run time, or both. [Intent](INTENT.md) is a warning, since its `verify` never looks at the body.
- **"Didn't check" isn't "passed".** Alien, Aver, Brass, Chelis, Cinch, Mage, Nutria and Vera each make a point of reporting an empty or undecided check as such.
- **Limits on outside access.** Many have capabilities or effects, and no two designs match. The common first step is a report of what each dependency can reach, which is [BLOOD.md](BLOOD.md) item 5.
- **Values that must be used up.** At least six have some form of it.

They disagree about effects in signatures. Weir, Telos, Silk, Omega and others spell them out, and their own documents describe the cost to callers. Nothing here changes the advice in BLOOD.md item 6 to infer first and declare later.

## What not to take

- **Full effect or service lists on every function** (Weir, Telos, Silk, Blood). They colour every caller.
- **A proof language beside the code** (Rattle, Truss, Bend). Proofs can be as long as the code or longer. A guard is a better price for most programs.
- **Dense syntax to save tokens** (U, early Ultra). Ultra's own survey counted what it cost.
- **Giving up source text** (Zero's earlier graph form). It breaks git, editors and review.
- **Trapping by default instead of proving** (most of them). Nomen's rule is stricter and worth keeping. Item 4 adds a check behind it.
- **Goose's memory model.** It is the most original design here, but it rules out lists of growable lists and destructors.
- **Agents, prompts, databases or actors as syntax** (Alang, March). Libraries can do these jobs.
- **Hot reload** (Sweat, Sloppy, Ultra). Hard to make safe when structs own memory.

## Every language

Grouped by what they are mainly about. "Take" is the best idea on each page.

### Memory and systems

| Language                      | What it is                                                     | Main contrast with Nomen                         | Take                            |
| ----------------------------- | -------------------------------------------------------------- | ------------------------------------------------ | ------------------------------- |
| [Goose](GOOSE.md)             | Systems language with no heap, by the author of Lobster        | Data stacks assigned at compile time             | Index types                     |
| [Gig](GIG.md)                 | Zig fork with ownership and borrow checks                      | Safety added to manual allocation                | Audit by attack                 |
| [Mk](MK.md)                   | CPU and GPU language with loans in signatures                  | Exclusive borrows, no destructors                | Labelled, rechecked fixes       |
| [Weir](WEIR.md)               | Rust-like, every effect in the signature                       | Effects declared everywhere                      | Sanitizer runs                  |
| [Ent](ENT.md)                 | Entity-component language; the compiler owns storage           | No references                                    | Mutation testing                |
| [K1](K1.md)                   | Low-level, arenas, very fast builds                            | Use after free is undefined                      | Tests for what must fail        |
| [Iyi](IYI.md)                 | Crystal fork with separately compiled modules                  | Garbage collected                                | Seeded task orders              |
| [H](H.md)                     | Self-hosted, C-like                                            | Raw pointers                                     | No-allocation contract          |
| [Vx](VX.md)                   | Rust-like, for GPUs and accelerators                           | Data placement in types                          | Invariants that hold            |
| [Pomar](POMARLANG.md)         | C-like, with mutation marked at the call and capped arenas     | Stale pointers trapped only in debug builds      | Values in failed assertions     |
| [With](WITH.md)               | Python-like and self-hosted, with ownership and deep C interop | Moves aren't marked at the call                  | Lock checks through helpers     |
| [Dewdrop](DEWDROP.md)         | Arrays cleared when their function returns; no heap            | References checked at run time                   | Aim the generator at the prover |
| [BuildLang](BUILDLANG.md)     | Rust-like, for CPU, GPU and hardware design; very broad        | Ownership checks are partly lints                | Known-gaps list with tests      |
| [Ultraviolet](ULTRAVIOLET.md) | Specification first, permissions in types                      | Overflow panics                                  | A refused program per rule      |
| [Mojo](MOJO.md)               | Modular's Python-like language for CPUs and GPUs               | Bounds checked at run time; destroys at last use | Messages on constraints         |
| [Valen](VALEN.md)             | Successor to Vale; several mutable references to one group     | Shared mutation, tracked by group                | Borrow checks around loops      |
| [Blaze](BLAZE.md)             | Fast incremental Rust compiler with a language of its own      | Falls back to run-time checks                    | Skip and verify by exact inputs |
| [Rux](RUX.md)                 | Self-contained toolchain for eight targets, without LLVM       | Run-time checks and free raw pointers            | Explicit wrapping               |
| [Wyzer](WYZER.md)             | Checker for automatic region ownership; no code generator yet  | The compiler picks each owner                    | What a destructor may read      |
| [Copper](COPPER.md)           | One author's minimal replacement for C                         | Memory managed by hand                           | Iterators that yield            |

### Proof and contracts

| Language                  | What it is                                             | Main contrast with Nomen                    | Take                            |
| ------------------------- | ------------------------------------------------------ | ------------------------------------------- | ------------------------------- |
| [Truss](TRUSS.md)         | Contracts, with providers that carry proofs            | Separate proof checker                      | Result contracts                |
| [Milo](MILO.md)           | References only as parameters; contracts proved by Z3  | An unproved contract is checked at run time | Globals across a wait           |
| [Fire](FIRE.md)           | Contracts checked by Z3; nearest to Nomen's approach   | A general solver                            | Loop facts from shape           |
| [Rattle](RATTLE.md)       | Rust-like, proved down to x86 bytes                    | A separate proof language                   | Constraints on every write      |
| [Clever](CLEVER.md)       | Lean-based laws, constant-time checks                  | Laws beside code                            | Show a failing input            |
| [Bend](BEND.md)           | Pure functional, proofs as programs                    | No mutation                                 | Disjoint parallel writes        |
| [Zed](ZED.md)             | Dataflow language with ranges in types                 | No reading of current state                 | Prove `y * w + x`               |
| [Alien](ALIEN.md)         | Pure S-expressions with proved contracts               | Garbage collected, immutable                | Break rules on purpose          |
| [Cinch](CINCH.md)         | Dependent and refinement types                         | Hand-written proofs                         | Reject empty checks             |
| [Chelis](CHELIS.md)       | Tensors and derivatives, with `prove`                  | Numeric domain                              | Check prover arithmetic         |
| [Brass](BRASS.md)         | A spec and a Python prototype                          | No compiler                                 | List what must be proved        |
| [Omega](OMEGA.md)         | Systems language with proofs required by default       | Effects spread to every caller              | Rules across two fields         |
| [Millipede](MILLIPEDE.md) | Graydon Hoare's language inside Lean 4                 | No heap or unbounded loops                  | "A failed call changed nothing" |
| [Metal](METAL.md)         | Near-assembly, with proved integer functions           | No heap or general loops                    | Calls as writes to globals      |
| [Vow](VOW.md)             | Contracts checked by an outside model checker          | May answer "unknown"                        | Report empty constraints        |
| [Vera](VERA.md)           | Mandatory contracts, compiles to WebAssembly           | Undecided becomes a run-time check          | Compare accepted proofs         |
| [Aver](AVER.md)           | Pure, with examples beside each function               | Sampled and proved kept apart               | Long-running coroutine warning  |
| [Intent](INTENT.md)       | Contracts compiled to Rust, JavaScript and WebAssembly | Run-time assertions do the work             | `nomen test --arch all`         |
| [Quod](QUOD.md)           | Contracts must fully determine the result              | A contract is the whole specification       | API change report               |
| [Evergreen](EVERGREEN.md) | Systems language where memory safety is proved by hand | References may overlap freely               | Mark passes that rest on trust  |

### Agents, effects and concurrency

| Language                | What it is                                                     | Main contrast with Nomen                       | Take                               |
| ----------------------- | -------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------- |
| [Zero](ZERO.md)         | Vercel's agent language                                        | Moved away from readable source                | JSON and fixes                     |
| [Blood](BLOOD.md)       | Self-hosted, testing first                                     | Traps where Nomen proves                       | Property tests                     |
| [Ultra](ULTRA.md)       | Agent language with a model checker                            | Weak type and memory safety                    | Model checker                      |
| [Silk](SILK.md)         | C-like with a borrow checker and typed effects                 | Services in signatures                         | Skip unchanged tests               |
| [Kova](KOVA.md)         | Agent-oriented systems language, close to Nomen's goals        | One `io` value carries permission and deadline | Endless-receive check              |
| [Hale](HALE.md)         | Checked effect assertions                                      | Message-passing design                         | Opt-in promises                    |
| [Janus](JANUS.md)       | Capability and effect promises                                 | Rights in the language                         | Two kinds of failure               |
| [Koru](KORU.md)         | Event flows over Zig or JavaScript                             | Obligations in types                           | Must-finish values                 |
| [March](MARCH.md)       | Functional actors, session types                               | A crash ends one actor                         | Full-channel policy                |
| [Telos](TELOS.md)       | Embedded scripts with effect handlers                          | Effects on every function                      | Planted compiler bugs              |
| [Alang](ALANG.md)       | Interpreted scripts that run agents                            | A different job                                | Little                             |
| [Mage](MAGE.md)         | Very broad agent language, much of it only described           | Scope                                          | Units of measure                   |
| [Kujo](KUJO.md)         | Scripting for agent tools                                      | Permissions at run time                        | `Secret` type                      |
| [Calor](CALOR.md)       | Contracts and effects, compiled to C#                          | Failed proofs become run-time checks           | Grid of generated programs         |
| [Lom](LOM.md)           | Scripting around diagnose, fix, recheck                        | Type errors are warnings                       | Panic positions                    |
| [NanoLang](NANOLANG.md) | Tests attached to functions                                    | Garbage collected                              | List functions no test reaches     |
| [Jacquard](JACQUARD.md) | Research language for code that models write and people review | Effects in every signature                     | Test every combination of outcomes |

### Applications and other

| Language              | What it is                                                | Main contrast with Nomen       | Take                        |
| --------------------- | --------------------------------------------------------- | ------------------------------ | --------------------------- |
| [Maxon](MAXON.md)     | Native, with ranged types                                 | Ranges checked at run time     | List breaking changes       |
| [Sweat](SWEAT.md)     | Broad native toolchain                                    | Breadth                        | Real-time contract          |
| [Sloppy](SLOPPY.md)   | Game language with hot reload                             | Copy-on-write values           | Unread-copy warning         |
| [U](U.md)             | Single-letter keywords, compiles to C                     | Density                        | Safe text types             |
| [Thera](THERA.md)     | Garbage-collected scripting for agents                    | Bytecode                       | Hints for wrong guesses     |
| [Polar](POLAR.md)     | Functional, browser and Node                              | Effects decide where code runs | Better assertions           |
| [Nutria](NUTRIA.md)   | Plain-language checked programs                           | Dynamic                        | Constraint as test range    |
| [Mech](MECH.md)       | Reactive arrays; the oldest here (2018)                   | Values recompute               | Array patterns              |
| [MoonBit](MOONBIT.md) | Garbage-collected, for WebAssembly, JavaScript and native | Proof is optional and separate | Coverage and symbol queries |

## Suggested order

1. Items 31 and 2, so every later change to the checker is watched.
2. The bugs above, starting with result constraints (item 1) and globals (29), then the loop and view holes (39, 40), lost constraints (30), wrap (with 48) and races (5). Add each as a rejected program (item 3).
3. Item 32, to find the ones nobody has thought of.
4. Items 9, 11 and 13. They are small and help at once.
5. Items 15 to 17, then property tests (18).
6. Items 21 and 22, once the prover handles wrap.
7. Item 24, then named constrained types. **Done.**
8. A design note for item 26 before anything larger on effects.
9. Item 51, which needs no language change, then item 52.

## Keeping this current

Most of these projects are weeks or months old, so the pages will date quickly. Each gives the commit it was read at.
