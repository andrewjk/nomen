# iyi

iyi ("good" in Turkish) is a garbage-collected, Ruby-like language that began as a fork of the Crystal compiler. It keeps Crystal's syntax and type inference and removes open classes, so that each module can be compiled against the declarations of the others without reading their bodies. It is aimed at application and web developers who want fast rebuilds, with tools meant for coding agents. Version 0.22 says its syntax isn't stable. Native targets are Linux, macOS and Windows, with several kinds of WebAssembly.

[Repo](https://github.com/iyilang/iyi) · [site](https://iyi.dev) · 178 stars · created 2026-08-03, last push 2026-12-24 · Apache-2.0 · compiler in Crystal, derived from Crystal's · read at `6a15994`

## How it differs from Nomen

| Area           | iyi                                                              | Nomen                                                            |
| -------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- |
| Memory         | Its own tracing garbage collector, marking alongside the program | Ownership, no collector                                          |
| References     | Everything on the heap is shared freely                          | `mv`, `ref`, `view`, checked borrows                             |
| Unchecked code | Any module that says `@[Unsafe("why")]` at the top               | `unsafe` and `#raw`, System only                                 |
| Data races     | Compile error, by a `Share` rule that covers globals             | `Sendable`, plus a freeze on borrowed values. It has gaps, below |
| Tasks          | `group do … end`, joined at the end of the block                 | `async { }`, joined at the end of the block                      |
| Errors         | Members of a union: `Int32 \| IOError`, passed up with `!`       | `T ! E`, passed up with `!`                                      |
| Bounds         | Checked at run time                                              | Proved, or a named alternative                                   |
| Build unit     | One artifact per module, holding declarations and machine code   | Whole program, with the System library cached                    |
| Closed types   | An implementation lives with the trait or the type               | A file-scope `#for` can add members to a type                    |

The languages share more than the syntax suggests. Both start tasks in a block that waits for them, cancel by scope and treat errors as typed values that `!` passes on.

### Memory safety

With a collector, a reference can't dangle, so the borrow rules Nomen is built on have no counterpart. What remains is raw memory. Until recently any iyi file could reach a `Pointer` through a string's buffer. [The specification](https://github.com/iyilang/iyi/blob/master/SPEC.md) (III.13) says plainly that the earlier claim of safety was false, and shows the program that broke it.

The rule now: unchecked operations are allowed only in a file that starts with `@[Unsafe("reason")]`. The check runs on types, so an alias or a generic argument can't hide a pointer. A mark that nothing needs is a warning.

### Data races

iyi's rule has two parts. A value a parallel task captures must be `Share`: immutable all the way down, or a type that does its own locking. And the compiler walks every function the task can call, and refuses if one reaches a **module-level variable** that isn't `Share`.

The second part was a warning until 0.22 and is now an error.

## Found on the way: a data race in Nomen

Comparing those two rules with Nomen's turned up two ways to race. Both compile on the current source (`213c5d78c`), and neither gives a warning about sharing.

**Two tasks given the same `ref`:**

```nomen
import System

func add = (ref List<string> names, int n) {
	for i of 0 .. n {
		names.push("n\{i}")
	}
}

pub func main = (Init init) {
	var names = List<string>()
	async {
		Thread(add(ref names, 20000)).start()
		Thread(add(ref names, 20000)).start()
	}
	Console.write("\{names.length}\n")
}
```

It crashed on each of three runs. ThreadSanitizer, run on the generated C, reports a data race in `List.push`. A version that adds to an `int` field two million times printed 1015355.

**Two tasks using a global.** With `var names` at file scope and no parameter, the result is the same: a crash with a list, a wrong total with a counter.

What the freeze covers today, for a value passed as `ref` to a task:

| Use inside the same `async` block                  | Rejected |
| -------------------------------------------------- | -------- |
| The owner writes to it (`names.push`, `names = …`) | Yes      |
| A second task takes it by `ref`                    | **No**   |
| The owner reads it while the task writes           | **No**   |

[SPEC.md](../../SPEC.md) describes a `ref` argument to a task only for `Atomic`, where it is safe. It also recommends globals for an app-wide `Channel`, which is safe too. The rule needs to follow the type:

- **For `ref` arguments:** once a task has a value by `ref`, no other task may borrow it and the owner may not read it until the block ends. Types that do their own locking are exempt: `Atomic`, `Mutex`, `Locked`, `Channel`. This extends the freeze that already exists, so it is a small to medium change.
- **For globals:** a function run by a task may not reach a mutable global, unless its type is one of those. This needs a walk over the functions a task can call, as iyi does. Medium. A warning first would show how much code it affects.

A marker trait for the exempt types, next to `Sendable`, would keep the list out of the compiler.

## A taste

```crystal
pub def load(path : String) : Int32 | IOError | ParseError
  text = read(path)!        # passes an IOError up
  to_number(text)!
end

case load("config")
in Int32      then puts "read #{it}"
in IOError    then puts "io: #{it.message}"
in ParseError then puts "parse: #{it.message}"
end
```

The Nomen version of `load`:

```nomen
func load = (string path, out int ! IOError, ParseError) {
	const text = read(path)!
	return to_number(text)!
}
```

## Worth adapting

### 1. Close the two races above (medium)

It is first because it is a correctness fix. iyi's error text is a good model: it names the variable, its type and the field that isn't safe to share.

### 2. Run a test under many task orders (medium, a smaller step towards ULTRA.md item 1)

**iyi.** `iyi test --chaos` runs each test 100 times on one thread. A seed decides which ready task goes next, and whether to switch at each lock, channel or atomic operation. A failure prints the seed, and `--chaos=6` runs that order again.

Its argument for switching only at those points: in a program without data races, a switch anywhere else changes nothing. So the cheap version is enough once item 1 holds.

**In Nomen.** The coroutine scheduler already chooses the next fiber. Give that choice to a seeded generator, run on one worker, and add a possible yield inside `Channel`, `Mutex`, `Locked` and `Atomic`. `Thread` bodies would have to run on fibers in this mode.

BLOOD.md item 2 (a repeatable scheduler) and ULTRA.md item 1 (checking every order) ask for more. This is the first step of both, and useful by itself.

### 3. Compare a pack of signatures with whole files, using a model (small, extends ULTRA.md item 3)

**iyi.** `iyi mod context FILE` prints the declarations a file imports, with no bodies. The project then measured whether that helps a model, and published the runs where it didn't. Over 26 calls the prompts were 31 to 43% smaller. The number of attempts didn't improve, and was worse in three of the six runs.

Reading the failures was the useful part. One came from a missing import line in the pack. Another was a guess about the standard library that better grounding couldn't fix, and a "did you mean" in the compiler could.

**In Nomen.** `nomen docs --json` holds most of the data. A `nomen docs --for FILE` that prints only what a file imports is a small addition. Do it as part of ULTRA.md item 3, so there is something to measure it with.

### 4. Say why, on every `unsafe` (small)

**iyi.** The reason is required, and an unneeded mark is a warning.

**In Nomen.** `unsafe` and `#raw` are limited to System, so the reader is whoever audits `core/`. Requiring a reason, `unsafe("the slot is initialised by push")`, would give that audit its checklist. Warn when a block contains nothing unsafe.

## Not worth adapting

- **A garbage collector.** It is the opposite of Nomen's design. iyi's notes are a good record of the cost: the design document alone runs to 185 KB, and covers dead values kept alive by stale stack slots.
- **Compiling against declarations.** The headline result, a 0.13 s rebuild of a 7,200-line project, comes from it. Nomen specialises generics and tracks constraints across the whole program, so most of the gain would be lost. BLOOD.md item 7 (reuse of checks and test results) suits it better.
- **Letting the compiler decide whether a task runs in parallel.** iyi's `spawn` moves between threads depending on the types it captures. It then needed a flag, an editor hint and a build message to explain itself. Nomen's explicit `Thread` and `Coroutine` are clearer.
- **Reusing test results by hashing the code a test reaches.** Well designed ([STALE_TESTS_DESIGN.md](https://github.com/iyilang/iyi/blob/master/STALE_TESTS_DESIGN.md)), but it is a hundred pages for a project with a very slow suite.
- **Union types for errors.** `T ! E` already does the job with a fixed layout.

## Evidence and gaps

- **Read:** README, BENCHMARKS.md, AI_FIRST.md, the opening of the collector and test-reuse designs, and the parts of the specification on tasks, `Share`, chaos testing and unsafe code. The specification is over a megabyte; I read a small part. I did not build or run iyi.
- **Speed** is its own measurement. It reports being slower than Go on a full build (0.24 s against 0.09 s), and up to 1.8 times slower than Crystal at building strings.
- **`std/tls`** has a published review that calls itself automated and says the module is not to be treated as secure.
- **The Nomen programs** were run on this Mac: the crashes on the AArch64 backend, ThreadSanitizer on the C backend.
