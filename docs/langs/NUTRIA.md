# Nutria

Nutria is a small, dynamically typed language for command-line tools, CI checks and state machines, with Python-like values and Go-like packages. It has no classes or exceptions; failures are either a `Result` value or a fatal stop with a code. It is interpreted by a single Go binary with a step limit on every run, and also runs in the browser. Scripts get no file, network, environment or clock access unless the runner grants it. It is pre-1.0 (0.51.0), changes often, and keeps short, careful decision records.

Repo: [nutria-lang/nutriac](https://github.com/nutria-lang/nutriac) | Site: [nutrialang.org](https://nutrialang.org/) | 9 stars | created 2025-07-02, last commit 2026-12-24 | Apache-2.0 | written in Go | read at `4b801f0`

## How it differs from Nomen

| Area       | Nutria                                                                                           | Nomen                                         |
| ---------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| Typing     | Dynamic, with optional contracts checked at run time; the checker rejects only proven mismatches | Static                                        |
| Memory     | Go's garbage collector; lists and dictionaries are shared by reference                           | Ownership and borrows                         |
| Errors     | `Result` values, which can't be silently dropped; everything else stops the program              | `T ! E`, also undroppable                     |
| Arithmetic | Overflow and division by zero stop the program                                                   | Overflow wraps; division is proved safe       |
| Enums      | Named variants without payloads, exhaustive `match`                                              | Payloads, nested patterns, exhaustive `match` |
| Closures   | Snapshot scalars only; can't be returned or stored                                               | Can own captures and be stored                |
| Access     | Denied by default; exact files, hosts and variable names granted per run                         | None yet; BLOOD.md item 5                     |
| Effects    | Worked out by a tool, never written in source                                                    | None yet; BLOOD.md item 6                     |
| Tests      | `test` blocks, exhaustive and random inputs, replay, declared HTTP responses                     | `*.test.nm` functions, benchmarks, leak audit |
| Limits     | Step limit, input size limits                                                                    | None                                          |

**It catches at run time what Nomen proves.** A project measurement makes the gap concrete: of 176 deliberately broken programs, its checker rejected 13 before running, up from 3 ([ADR 0009](https://github.com/nutria-lang/nutriac/blob/4b801f0/docs/adr/0009-conservative-kind-proofs.md)). In exchange its test tools are better than Nomen's, and they don't depend on dynamic typing.

## A taste

From the [property testing example](https://github.com/nutria-lang/nutriac/blob/4b801f0/examples/property_testing/main.nutria) and the [testing guide](https://github.com/nutria-lang/nutriac/blob/4b801f0/docs/language/testing.md):

```
test "valid page sizes survive"(n := 2..100) {       // every value
    test.Equal(pageSize(n), n)
}

test "all transitions"(phase := Phase, event := Event, enabled := Bool) {
    ...                                              // every combination
}
```

## Worth adapting

1. **Exhaustive test parameters, with the constraint as the domain (small to medium).** BLOOD.md item 1 covers random inputs from a tape. Nutria adds the other half: when the inputs are few, run them all. A parameter ranges over an integer range, an enum or `Bool`, several parameters are combined, and the runner refuses more than 256 cases rather than quietly sampling. Nomen already has the notation, because a constraint states a domain:

   ```nomen
   // proposed
   pub func test_page_size = (ref Tester t, int n: n >= 2 && n <= 100) {
   	t.expect(page_size(n) == n, "a valid size is kept")
   }

   pub func test_step = (ref Tester t, Phase phase, Event event) { ... }
   ```

   The harness is generated Nomen, so this is nested loops around the call: `for n of 2..101`, and the enum's cases in order. Proving the constraint from the loop range is something the checker does already. An unconstrained `int` would mean "use the tape". Rules worth copying from [ADR 0002](https://github.com/nutria-lang/nutriac/blob/4b801f0/docs/adr/0002-mixed-radix-property-enumeration.md): never fall back to sampling; report the failing values, not an index, so that `--replay Phase.running,Event.stop` still works after the enum is reordered; and count the whole property as one test. It touches `cli/src/test.ts` only, plus docs. It is a smaller first step than the tape, and a natural companion to the model checker in ULTRA.md item 1.

2. **A test that checks nothing should fail (small).** In Nutria an input that never reaches an assertion fails with its own code. Nomen passes a test whose only `expect` sits behind a false `if` _(ran)_. The `done` record already carries the number of passed checks, so the runner can warn when passed and failed are both 0. Make it a warning at first, since a test may exist only to show that something doesn't crash.

   A related gap turned up while trying this. A `pub func test_x = (ref Tester t, bool b)` in a test file is skipped without a word _(ran)_. Until item 1 exists, the runner should say so.

3. **`inspect`: effects as a report, not syntax (medium).** This is what BLOOD.md item 6 suggests doing first, already built for a small language. [`nutria inspect`](https://github.com/nutria-lang/nutriac/blob/4b801f0/docs/language/effects.md) lists, for each function, the outside effects it and its callees can have, as text or JSON, without running anything. Details to reuse for BLOOD.md items 5 and 6:

   - One bit per effect. Each function is analysed once, then new bits are pushed to callers until nothing changes. Recursion needs no special case.
   - `unknown` is a separate answer for calls that can't be resolved. It never counts as safe, and the known effects are still listed.
   - "May fail" is kept apart from effects.
   - Reading a seeded generator is not the same as asking the system for randomness.

   In Nomen, calls through closures, function-typed fields and traits are the `unknown` cases, and `foreign func` is its own category. Nutria reports about 220 µs of extra time for a chain of 200 functions.

4. **Expected-failure programs (small).** A line marked `// want-error N3001` must stop with that code on that line. `nomen test` has no way to say "this must not compile" or "this must panic". Libraries that rely on constraints and `checked` need the first, to show that misuse is rejected. With stable error codes, `// want-error: unknown_variable` in a separate file is enough.

## Not worth adapting

- **Run-time permission flags.** See KUJO.md. The policy file is well designed (exact names, unknown keys rejected, never merged with flags), and is worth rereading when `package.jsonc` gets a capability list.
- **`ParallelMap` over proven-pure callbacks.** The idea is sound, and Nomen's `Sendable` and field effects could support it, but Nutria's own figures show it losing on cheap work. Wait for a program that needs it.
- **HTTP responses declared per test.** Useful, but KUJO.md's recorded form is less work to write. Take one of them.
- **Tuple patterns for state machines.** `match (phase, event)` reads well, but Nomen's struct patterns already do it: `case [phase = .idle, event = .start]` works on a struct or an anonymous struct _(ran)_.
- **Step limits.** They fit an interpreter running untrusted scripts.

## Evidence and gaps

- Read: README, most of the [specification](https://github.com/nutria-lang/nutriac/blob/4b801f0/docs/language/spec.md), the testing, effects, network, parallel and diagnostics guides, decision records 0002, 0008, 0009, 0010, 0011, 0016 and 0017, and two example programs. I did not run it.
- Timings and the 176-program figure are the project's own. Its records state the machine and the limits of each measurement.
- A bound on how much a program's collections can grow ([ADR 0016](https://github.com/nutria-lang/nutriac/blob/4b801f0/docs/adr/0016-symbolic-resource-inspection.md)) was tried and shelved. A bytecode machine and typed loops are experiments behind build tags, not part of the release.
- `nomen` results marked _(ran)_ come from this repository's source.
- `docs/TESTING.md` says `run`, `build` and `check` exit 0 on compile errors. `check` and `run` exit 1 now _(ran)_, so that sentence is out of date.
