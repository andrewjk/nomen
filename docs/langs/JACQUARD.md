# Jacquard

Jacquard is a research language for programs that models write and people review. Every function's type lists the outside effects it may have (network, files, clock), and the runtime refuses any effect you didn't allow on the command line. It is small and functional, with immutable data and no operators except a pipe. It has an interpreter, and a compiler for part of the language that goes through C.

**Facts.** [FriendMachine/jacquard-lang](https://github.com/FriendMachine/jacquard-lang), [jacquardlang.org](https://jacquardlang.org/), 123 stars, created 2026-07-06, last commit 2026-12-18, Apache 2.0, written in OCaml. Read at `07add54`, version 0.4. Not run. Nomen results marked _(ran)_ come from this branch's compiler.

**Does the substance match the attention?** Yes, for a prototype. The attention is modest, the scope is large, and the project is unusually careful about what it claims. Each release has a [limits page](https://github.com/FriendMachine/jacquard-lang/blob/07add54/docs/release/0.4/LIMITS.md) and a [claims table](https://github.com/FriendMachine/jacquard-lang/blob/07add54/docs/release/0.4/CLAIMS.md) naming the test behind each claim. The main idea, that people review this code more easily, is untested. The repo has a [study plan](https://github.com/FriendMachine/jacquard-lang/blob/07add54/docs/research/readability-benchmark/PROTOCOL.md) and says no results have been collected.

## How it differs from Nomen

| Area           | Jacquard                                                                         | Nomen                               |
| -------------- | -------------------------------------------------------------------------------- | ----------------------------------- |
| Memory         | Immutable values; reference counts in native code                                | Ownership, borrows, mutation        |
| Effects        | In every function type, inferred; `(Text) ->{Net} Text`                          | Not in signatures                   |
| Outside access | Refused at run time unless `--allow net`                                         | Unrestricted                        |
| Handlers       | Code can answer an effect itself, and may continue zero, one or many times       | Pass a value or a function          |
| Contracts      | None                                                                             | Constraints, proved                 |
| Integers       | 63-bit, wrapping                                                                 | Sized, wrapping                     |
| Concurrency    | Interpreter only, one thread; test schedules can be seeded or tried exhaustively | Threads and coroutines              |
| Tests          | Try every outcome, properties, record and replay, cached results                 | `*.test.nm`, benchmarks, leak audit |
| Identity       | A definition is the hash of its structure; names and comments don't count        | Files and names                     |
| Packages       | Local only                                                                       | Yes                                 |

**Effects answer a reviewer's first question.** Reading `normalize-name : (Text) ->{Net} Text` tells you the change can reach the network, without opening what it calls. [`jac diff`](https://github.com/FriendMachine/jacquard-lang/blob/07add54/docs/effect-review.md) goes further and reports "authority `{}` → `{Net}`" when a change gains an effect. The cost is the usual one: the effect appears in the type of every caller. [SUMMARY.md](SUMMARY.md) advises against that for Nomen, and nothing here changes it. The useful part is the difference between two versions, which can be computed from inferred effects with nothing in the signatures.

**Handlers that continue more than once.** When code asks for something, the handler receives the rest of the program as a value and may run it several times with different answers. That makes "try every outcome" a library function. It needs immutable data, or a copy of the paused program each time. In Nomen the paused program may own a `Box` or a lock, so it can't be copied. Jacquard meets the same problem, and marks operations [`once` or `multi`](https://github.com/FriendMachine/jacquard-lang/blob/07add54/docs/effect-linearity.md) so that a payment can't be continued twice.

**Speed.** Its [benchmark page](https://github.com/FriendMachine/jacquard-lang/blob/07add54/docs/benchmarks.md) reports native code at 1.3 to 3.8 times hand-written C on comparable programs, and the interpreter as far slower. It describes its method, and says single-digit timings are noisy.

## A taste

Adapted from the [testing guide](https://github.com/FriendMachine/jacquard-lang/blob/07add54/docs/skill/warp.md). `enter` scans a badge and retries once after a timeout. The test runs it for every possible reply.

```text
enter(person) =
  match scan(person) {
    | Granted -> True
    | Denied -> False
    | Timeout -> match scan(person) { | Granted -> True | _ -> False }
  }

badge-world(body) = handle body() {
  | return v -> v
  | scan(_) resume k -> k(explore.branch("scan", [Granted, Denied, Timeout]))
}
```

## Worth adapting

**1. Run a test for every combination of outcomes.** _Small. New._ The guide's example finds all five paths through `enter`, and a failure names the path: `[scan=2, scan=1]`, a timeout and then a denial. Nomen can do this without handlers by **running the test again from the start** with a different list of choices. I wrote the core as a 35-line struct in plain Nomen. The first run answers 0 everywhere and records how many options each choice had. `next` moves the last choice on by one, dropping those that are used up. With it, the same function gives the same five paths on aarch64 and C _(ran)_:

```nomen
func scan = (ref Choices c, out Reply) {
	return match c.choose(3) {
		case 0 -> .granted
		case 1 -> .denied
		case _ -> .timeout
	}
}

func enter = (ref Choices c, out bool) {
	return match scan(ref c) {
		case .granted -> true
		case .denied -> false
		case .timeout -> scan(ref c) == .granted
	}
}
```

As a `System::Test` feature:

```nomen
// proposed
pub func test_enter = (ref Tester t) {
	t.explore(check_enter)      // func check_enter = (ref Tester t, ref Choices c)
}
```

- It suits code that asks for things and must cope with every answer: retries, partial reads, a closed channel, a failed allocation.
- It differs from the model checker ([ULTRA.md](ULTRA.md) item 1). That one explores states you describe. This one runs the real function, and you only list the answers.
- `Choices` is also the "tape" that property tests need ([BLOOD.md](BLOOD.md) item 1), so build it once for both.
- Stop at a limit (Jacquard's is 10,000 runs) and **fail** when it is reached. Print the number of runs. Accept a path on the command line to rerun one failure.
- The test must be repeatable. If a rerun asks for a different number of options than the record holds, say so. Real threads and clocks are out until there is a seeded scheduler (item 19).

**2. Rules about what happened, not only the result.** _Small, after 1. New._ In the project's [walkthrough](https://github.com/FriendMachine/jacquard-lang/blob/07add54/docs/skill/walkthrough.md), a heater is left on when a sensor reading is lost. The return value looks fine on every path. What catches it is a rule over the recorded calls: every lost reading is followed by `heater-off`. A few helpers over a `List<Event>` that a fake fills in would do: `each_followed(a, b)`, `at_most(a, n)`, `never_after(a, b)`. "Every `open` is followed by a `close`" is a common case.

**3. "Unfinished" as a test result.** _Small. Adds to SUMMARY item 16._ `jac test --scaffold` writes a test with placeholders for the inputs and the rule. Under `--strict`, a test that still uses a placeholder is `UNFINISHED`, and so is one that explored nothing. Nomen already has `todo("…")`. A test generator should use it, and `nomen test` should count those tests separately from passes.

**4. Compare two versions of a function.** _Medium. New; later._ [`jac review branches`](https://github.com/FriendMachine/jacquard-lang/blob/07add54/docs/behavior-review.md) runs the old and new code over the same choices and lists where they differ. You then declare the differences you meant, each limited to its condition, and can save one as a test. It would suit refactoring and compiler work. Item 1 gives most of the machinery, but building two versions into one program needs a design.

## Not worth adapting

- **Effects in every function type, and `--allow` flags.** A Nomen program can declare a `foreign func`, so a run-time refusal could be stepped around ([KUJO.md](KUJO.md) makes the same point). Limits on dependencies at compile time are the honest version (BLOOD.md item 5).
- **General effect handlers.** Copying a paused program conflicts with ownership.
- **Naming code by its hash.** It allows excellent test caching. It also means a store beside the source, and a companion record for things the hash leaves out, such as argument names.
- **Probabilities in the language.** A library at most.
- **No operators.** `int.lt?(a, b)` for `a < b` is hard on the reviewers it is meant to help.

## Evidence and gaps

- Read: the README, limits, claims, walkthrough and agent guide (first part); the testing guide and parts of the full testing manual; and the openings of the documents on effect review, `once`/`multi`, behaviour review, benchmarks, native builds, concurrency and recording.
- The limits page says there is no proof that the type system or the handlers are sound, and that the permission checks are not a sandbox.
- "Written by models and reviewed by people" describes the programs it is for. Most commits are from one account. I didn't look into how much of the compiler a model wrote.
