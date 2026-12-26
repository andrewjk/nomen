# Ultra

What [UltraLang](https://ultra.leostera.dev/) does differently from Nomen, and
what is worth taking from it. Written 2026-12-24 against v0.83.0; updated
2026-12-25 against v0.88.2 (`fccd15c`) and Nomen `213c5d78c`. A companion to
[BLOOD.md](BLOOD.md), which covers some of the same ground.

Repo: <https://github.com/leostera/ultralang> | 79 stars, created 2026-12-17 |
MIT | Written in Ultra (GitHub labels it JavaScript)

**Sources.** Ultra's site, README, agent manual, language spec, design documents
(RFDs), benchmark report and issue list. I didn't install Ultra. Its speed and
size figures are its own claims, except where marked _(ran)_: those I tried in
the browser playground on its site, then at v0.83.0. Nomen results marked _(ran)_ come from the
current source of this repository, not the installed CLI.

## Summary

The two languages have little in common. Nomen is a typed language with
ownership, for people and agents to write. Ultra is a small, low-level language
for agents to write and people to supervise. It has weak type safety and mostly
doesn't free memory, but it has unusually good tools for checking and observing a
program.

**So take the tools, not the language.** In order:

| #   | Idea                                                  | Effort | Why                                                                   | Status      |
| --- | ----------------------------------------------------- | ------ | --------------------------------------------------------------------- | ----------- |
| 1   | A model checker in `System::Test`                     | S–M    | Library code; we already have a list of state machines to point it at | Not started |
| 2   | Built-in tracing: time and allocations per function   | M      | Finding a slow or allocating function took outside tools              | **Built**   |
| 3   | Measure how well agents write Nomen                   | S      | We ship an agent guide and have never tested it                       | Not started |
| 4   | Simulated faults: torn writes, lost and late messages | M      | Builds on Blood items 1 and 2                                         | Not started |
| 5   | Scan our own code for repeated patterns               | S      | Evidence for which language feature to do next                        | Not started |
| 6   | Restart policies for long-running tasks               | M      | Small library piece; needs a use case first                           | Not started |

Trying item 1 also turned up [a compiler bug, now fixed](#found-on-the-way-a-compiler-bug-now-fixed).

## Status of Ultra

- The repository was created on 2026-12-17. It went from v0.83.0 on 20 December
  to v0.88.2 on the 24th, with three releases on that day alone.
- The compiler is written in Ultra and emits machine code itself, with no C
  compiler, assembler or linker. It has ten targets across macOS, Linux,
  Windows and WebAssembly.
- It is now MIT licensed. It had no license when this was first written.
- Twenty issues have been filed. Several of the closed ones were wrong results:
  a silently skipped `else` assignment, and arithmetic that reused the wrong
  register. Two of the open ones are about [the model checker](#where-the-two-can-disagree).
- It keeps adding what its own survey found missing: enums with data, exhaustive
  `match`, `Result`, struct layout control, and a UI library modelled on Blood's.

As with Blood, treat it as a source of ideas, not as proof that they last.

## Side by side

| Area              | Ultra                                                                | Nomen                                                   |
| ----------------- | -------------------------------------------------------------------- | ------------------------------------------------------- |
| Written by        | Agents; its first design made human readability a non-goal           | People and agents                                       |
| Kinds of function | `fn`, `tx` (state change), `fiber`; `io` is now an old name for `fn` | `func`                                                  |
| Types             | Mostly 64-bit integers; structs, and since v0.83 enums with data     | Structs, enums, generics, traits, nullables             |
| Strings           | A pointer to zero-ended text; a pointer-and-length form is proposed  | `string` carries its length                             |
| Errors            | Mostly sentinel numbers such as `-1`; `Result` exists, little used   | `T ! E`, `checked` enums, exhaustive `match`            |
| Memory            | Bump allocation; most memory is kept until the program ends          | Ownership, freed at a known point                       |
| Raw pointers      | Any function whose declared effects allow it                         | System library only                                     |
| Array bounds      | Checked at run time; `bytes` reads outside the range give 0          | `.at(i)` must be proved at compile time                 |
| State rules       | `state` / `inv` / `tx`, explored by a built-in model checker         | Constraints on parameters, fields and variables         |
| Side effects      | Part of every signature: `effects(read, io)`; programs can add names | Not visible in signatures                               |
| Concurrency       | Fibers, OS threads, actors with supervisors                          | `async { }`, `Coroutine`, `Thread`, `Channel`, `Locked` |
| A task that dies  | A supervisor can restart it                                          | `panic` ends the whole program _(ran)_                  |
| Live updates      | Saved state moves to a new version, with rollback                    | None                                                    |
| Tracing           | `--trace`, `probe "name" a b`                                        | `nomen run --trace`; `--audit` checks memory            |
| Tests             | Inline `test` blocks, fault simulation with replay and shrinking     | `*.test.nm` files, benchmarks, leak audit               |
| Backends          | Own machine code and linker for all ten targets                      | Own AArch64 assembly, C, JavaScript; links with `clang` |
| UI                | Draws its own controls, for macOS, Linux and browsers                | Native AppKit controls                                  |

## What the site says and what the docs say

Three places where Ultra's own documents are more modest than its home page:

- **Live updates.** The site says "update native apps while they run". The agent
  manual says `ultra live` works on saved checkpoint files that hold plain
  numbers, and that no attaching to a running process "is implied".
- **Memory.** The spec used to say that handles are reclaimed on return. RFD0023
  calls that "incorrect for the self-hosted toolchain". Only small functions
  that make no ordinary calls and return no allocation get their memory back.
  RFD0024, a draft, extends this to large temporaries under the same conditions.
- **Safety.** A function that reads memory at an address computed from its input
  compiles and runs in the playground without a warning _(ran)_.

The documents are frank about these limits, which makes the rest easier to trust.

[Issue 15](https://github.com/leostera/ultralang/issues/15) is an outside view: one
app written in both Ultra and Blood. On v0.83.0, a number passed as `bytes`
compiled and crashed, and an out-of-range list access was silently ignored. The
issue is closed; I didn't check whether each part was fixed.

## Where Nomen is ahead

RFD0020 is Ultra's survey of its own 176,000 lines. It lists the features whose
absence cost the most, some of which Ultra has added since. Nomen has nearly all
of them:

| What Ultra found missing                                       | Nomen today                         |
| -------------------------------------------------------------- | ----------------------------------- |
| Strings that know their length (4,774 lengths counted by hand) | Built in                            |
| Typed struct fields (all 1,846 fields were `i64`)              | Built in                            |
| Enums and `match` with data (904 long `if` chains)             | Built in                            |
| Results that must be handled (1,066 hand-written error checks) | `T ! E`, postfix `!`, `try / catch` |
| Handles that can't be leaked or mixed up                       | `mv struct` with `#destroy`         |
| Generic containers                                             | Built in                            |
| Loops unrolled at compile time                                 | `#for`                              |
| Tables computed at compile time                                | **Missing**: no compile-time calls  |
| `defer`                                                        | **Missing**: in CODE_REVIEW Tier 2  |

This is useful evidence. A project that began with minimal syntax for agents
concluded, by counting, that agents need types, enums, results and ownership.

## 1. A model checker

**Ultra.** You describe state, the steps that change it and the rules that must
always hold. The checker tries every order of steps and prints the shortest one
that breaks a rule:

```
state TicketBooth
reg sold 0..3 0
inv capacity expr sold <= 2
tx SELL ()
  guard sold <= 2
  sold += 1
```

The playground answers `init → SELL → SELL → SELL` in 0.3 ms _(ran)_. A model too
large to finish is reported as "Limited", with the number of states checked, not
as a pass _(ran)_. `ultra check` reads the same `tx` source that the program
runs, so there is no separate model to keep up to date.

### Where the two can disagree

Reading the same source isn't enough, because the checker and the compiled program
each have their own idea of what it means. Two open issues show the checker
reporting `exhaustive:true` for a rule the program then breaks:

- [Issue 17](https://github.com/leostera/ultralang/issues/17): the checker treats a
  failed `guard` as undoing the whole step. The running program keeps the writes
  made before it.
- [Issue 18](https://github.com/leostera/ultralang/issues/18): the checker tries only
  arguments inside the declared range. The running program accepts any.

A third, [issue 16](https://github.com/leostera/ultralang/issues/16), was the same
kind of bug in operator grouping, and is closed. A checker in Nomen avoids this by
calling the compiled `step` function. Don't add a separate evaluator for speed.

**Nomen today.** Nothing, but it needs no language support. A 50-line breadth-first
search in plain Nomen finds the same bug and passes the corrected version, on
both backends _(ran)_. BLOOD.md put model checking under "Later, if at all". I'd
move it up, for two reasons:

- It is much smaller than it looked.
- [STATE_MACHINES.md](../STATE_MACHINES.md) already lists fifteen runtime
  state machines, several with the kind of bug this finds: a second `start()`, a
  double close, a flag that is never reset.

**Take it** as library code:

```nomen
// proposed
enum Event { start, finish, cancel, take }

func step = (TaskState s, Event e, out TaskState?) { ... }   // null: not allowed now
func rule = (TaskState s, out bool) { ... }

pub func test_task_lifecycle = (ref Tester t) {
	t.check_model(TaskState(), [.start, .finish, .cancel, .take], step, rule)
}
```

- Print the shortest list of events that breaks the rule.
- Always say whether the search finished. A search that hit its limit is not a
  pass.
- Report events that never applied. They usually mean the model is wrong. Ultra
  does this too.
- Name the events that were tried. The search covers only the ones you list, which
  is the gap behind issue 18.
- Encourage programs to call the same `step` function that the test checks.
  Then what was checked is what runs.

Start with a state machine written in Nomen. The `Task` runtime is generated C and
assembly, so a model of it would be a separate copy.

**Don't** add `state`, `inv` and `tx` to the language. Ultra needs the keywords
because it has no structs or enums good enough to hold a model. Nomen does.

## 2. Built-in tracing

**Built:** `nomen run --trace` covers all three stages below (docs/CLI.md,
"Tracing"). Coroutines show their parked time, not separate start and finish
events.

**Ultra.** Build with `--trace`, then choose the output when you run:

| `ULTRA_TRACE=`  | Result                                          |
| --------------- | ----------------------------------------------- |
| `time`          | The ten slowest functions, printed at exit      |
| `alloc`         | The ten that allocate most, with bytes per call |
| `<name>.json`   | A timeline to open in Perfetto                  |
| `<name>.folded` | Input for a flame graph                         |

`probe "name" a b` adds your own events. Events go into a fixed-size buffer that
overwrites the oldest, so tracing itself doesn't allocate.

**Nomen before this.** Function names survive into the binary, so `sample` works
_(ran)_, and FOLLOWUP explains how to use `xctrace`. Both are macOS tools that
need explaining. Neither says which function allocates. `--audit` wraps every
allocation already, but it reports leaks, not who allocated.

**The plan was three stages,** all now built:

1. **Allocations per function,** on top of `--audit`. The wrapper is there; it
   needs to know which function called it. This is the part no outside tool
   gives us, and it is what performance work here keeps needing.
2. **`nomen run --trace`,** recording function entry and exit, and printing a
   top-ten table or a Perfetto file. Perfetto's JSON is simple to write.
3. **Coroutine events:** start, park, resume, finish. docs/ASYNC.md wants
   `Coroutine.dump_all()` for the same reason. A timeline of parked tasks would
   show more.

Leave out patching the program's own instructions at startup. macOS forbids it
for signed programs, and Ultra needs a fallback there. A build flag is enough.

## 3. Measure how well agents write Nomen

**Ultra.** `evals/` gives a model a short spec and a few tasks, compiles and runs
what comes back, and records whether it passed first time or within three tries.
A second script counts tokens and can fail the build if the total grows.

**Nomen today.** `NOMEN_AGENTS.md` is about 3,250 words and is copied into every
new project. Nothing checks that it helps. It also has at least one wrong
statement (it says there is no `try`/`catch`).

I hit this myself while writing this document. My first small Nomen programs
failed on struct field syntax (`int sold` needs `var`), a `pub` on a field
without `var`, and a trait bound on
a function's type parameter, which only structs allow. Those are
the mistakes a test like this would count.

**Take it:**

- 15 to 20 small tasks with hidden tests, covering ownership, errors, constraints
  and concurrency.
- Record first-try passes, passes within three tries, and **which error code
  stopped each failure**. We have stable error codes, so this ranks the
  diagnostics and guide sections that need work. Ultra doesn't have that.
- Run it by hand before a release, not in CI. It costs money and the results vary.

**Use the same method to choose features.** Before adding enums with data, Ultra
compared three designs: it wrote reference solutions, planted four bugs, and ran 72
trials across three models
([report](https://github.com/leostera/ultralang/blob/main/evals/sum-types/REPORT.md)).
It reports that data-carrying enums caught 4 of 4 planted bugs at compile time,
against 1 of 4 for the others. The planted bugs are the useful part: they need no
model, cost nothing to rerun and give a clear answer. For the next open syntax
question (`defer`, named constrained types), write five tasks in each form, plant
the mistakes it should prevent, and count what the checker catches. Treat the model
results as a hint. Trials per design were few, and on first-try passes the new enums
only tied with the old design.

Don't chase token counts. Ultra's five programs take 1,717 tokens against 1,731
for Python, but the model must first read a spec to write them, as Ultra's own
report points out. The survey above also shows how much the terse style cost later.

## 4. Simulated faults

**Ultra.** `std/dst` has a clock that only moves when told to, a network that
drops, repeats, reorders and splits, and a disk that loses or half-writes data
that wasn't flushed. A seed replays any run exactly, and a failing run is reduced
to the few events that matter. The site's example goes from 24 events to 2.

**Nomen today.** Nothing. BLOOD.md items 1 (property tests) and 2 (virtual time)
are the base for this.

**Take it** as the step after those two:

- Shrinking a list of events is the same job as shrinking Blood's tape. Build one
  shrinker and use it for both.
- Do the disk first. "Crash after the Nth write, then reopen" is a good test for
  any program that saves files, and needs no scheduler.
- Leave network simulation until someone writes a protocol in Nomen.

## 5. Scan our own code

**Ultra.** RFD0020 counted every repeated pattern in its code, then ranked
language features by how much each would remove. It rejected general macros on
that evidence.

**Take the method.** `core/` and `demos/` are large enough. Useful things to count:
the same constraint written in many signatures (supports named constrained types,
Blood item 4), cleanup repeated before each `return` (supports `defer`), `.copy()`
calls that only satisfy the checker, and hand-written lookup tables (supports
compile-time calls). A script over the parsed AST would do it, and could be rerun
after each feature lands.

## 6. Restart policies

**Ultra.** Its actor library copies Erlang: a supervisor restarts a failed worker,
or its whole group, and gives up after too many failures in a period.

**Nomen today.** `async { }` waits for its tasks, and a failed task returns its
error. Nothing restarts it. A `panic` ends the program _(ran)_, and that should
stay: after a panic, memory shared with the task can't be trusted.

**Take a small version, once a program needs it:** a helper that reruns a task
when it returns an _error_, with a limit and a delay.

```nomen
// proposed
Task.retry(run_worker, max_restarts = 5, within_ms = 60000)
```

Skip actors. docs/ASYNC.md already chose `Locked<T>` over them.

## Evidence for the effects question

BLOOD.md item 6 and CODE_REVIEW leave open whether signatures should declare side
effects. Ultra has just tried it on its whole compiler: every function declares
`pure` or a list from `read, write, alloc, io, state, trap`. This began as comments
and is now
[part of the signature](https://github.com/leostera/ultralang/blob/main/docs/rfds/RFD0025-scalar-call-effects.md),
and a program can add effects of its own, such as `effect net`. What it reports:

- **Checking is cheap:** about 0.14% more build time, within the noise.
- **It doesn't make programs faster.** Reusing the result of a repeated `pure`
  call saved 47% in a loop written to show it, and changed nothing in the
  compiler's own output.
- **It catches mistakes.** A clock read added to a pure helper was rejected.
- **It spreads.** Every caller must allow everything its callees declare. Of 1,557
  functions, 276 are `pure`.

So speed is no reason to do it. The case rests on catching mistakes, and the cost
is a longer list on every caller. That supports BLOOD.md's plan: work effects out
in the compiler and show them in hover and docs before asking anyone to write
them.

## Smaller things worth taking

- **Check the optimizer's output.** `--verify-opt` checks the compiler's
  intermediate code and register assignment after optimization.
  [Alien](ALIEN.md) does the same and calls it its best source of real bugs. For our
  AArch64 backend, start with one rule: no value that is live across a call sits in a
  register the call may overwrite. Run it in tests, not in user builds.
- **`nomen spec`.** `ultra spec` prints the language guide, so an agent can read
  the version that matches its compiler. Ours is copied at `init` and goes stale
  when the CLI is updated. `nomen spec` today prints the help _(ran, 0.17.4)_.
- **Say what wasn't checked.** Ultra reports "exhaustive: false" whenever a search
  was cut short. The same honesty would suit `--audit` and any future test tool.
- **List the losses.** Its benchmark report has a section on where Ultra is slower.
  `bench/README.md` could do the same.
- **Real tools as benchmarks.** It times a grep, a word count and a SHA-256 against
  the usual tools on a 100 MB file, and compares output before timing.
  BLOOD.md suggests the same.
- **Record the source commit in a release build.** Ultra embeds the whole source in
  each binary, with a hash. That is too much, and would leak private code, but a
  version and commit would help with bug reports.

## Later, if at all

- **No `clang`.** Ultra writes finished executables itself, and claims about
  16 ms for all ten targets. For us, `clang` is an install step and part of each
  build. Writing our own assembler and linker is a large job, and the AppKit
  code needs `clang` anyway.
- **WebAssembly.** BLOOD.md covers it. The playground already runs on the
  JavaScript backend.
- **Compile-time function calls.** Ultra plans only two forms, loops and tables.
  That is a sensible limit if we go past `#for`.

## Not worth taking

- **Syntax designed around tokens.** Its own survey shows the cost.
- **Live updates.** The working part moves saved numbers between versions. Nomen
  structs own memory, so doing this safely would be far harder, and nobody has
  asked for it.
- **Effect lists** required on every function.
- **Actors and typed message protocols.** `Channel` of an enum with an exhaustive
  `match` gives the same checks.
- **Its memory model.** Ours is the better answer.
- **Zero for an out-of-range read.** It hides the bug. We prove the index instead.

## About the speed claims

Ultra claims to beat `clang -O3` on `fib(38)` (126.5 ms against 126.7), ripgrep on
one 100 MB file (23 ms against 29), and a C server on one core. I reproduced none
of them. The first is a tie. The second is one file, and the report says ripgrep
still wins on large folders. Its new benchmark suite counts source length as a third of
the score, so its overall score isn't a speed result. They mostly show careful work on particular loops,
and say little about ordinary code, where memory that is never freed also makes
allocation look cheap.

## Found on the way: a compiler bug, now fixed

Passing a struct borrowed from a list to a function-typed parameter crashed on
AArch64 and didn't compile on the C backend. A function-typed parameter that
returned a `List<T>` didn't compile on C either. Both now work, so `step` and
`rule` in item 1 can be passed as functions.

## Suggested order

1. Item 1, starting with a state machine written in Nomen.
2. Item 3, before the next round of guide or diagnostic work.
3. Item 5, before choosing the next language feature.
4. Item 4, after Blood items 1 and 2.
5. Item 6, when a program needs it.
