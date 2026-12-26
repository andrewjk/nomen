# Polar

Polar is a small, statically typed functional language for web applications whose browser and server code live in one program. Values are immutable, a record type may mean "these fields and any others" (row polymorphism), and every function signature lists the outside effects it uses. The compiler uses those effects to decide where a function can run. It compiles to JavaScript for the browser and Node; since 0.4 it can also produce a single executable, which is a Rust evaluator with the typed program attached rather than compiled code. It is by one author, describes itself as experimental, and is tidy and well documented for its size.

Repo: [stepanvanzuriak/polar](https://github.com/stepanvanzuriak/polar) | Site: [polar-lang.vercel.app](https://polar-lang.vercel.app/) | 3 stars | created 2024-07-03, last commit 2026-10-23 | MIT | written in Rust | read at `9bc614d`

## How it differs from Nomen

| Area              | Polar                                                                                   | Nomen                                                   |
| ----------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Memory            | Garbage collected by the JavaScript host; immutable values, mutable cells through `Ref` | Ownership, borrows, in-place mutation                   |
| Effects           | In every signature: `-> String / {Clock}`; no list means pure                           | Not in signatures; see BLOOD.md item 6                  |
| Errors            | `throw` tracked as an effect, `Throws<Missing>`, or a `Result` value                    | `T ! E`, passed on with a visible `!`                   |
| Records           | Structural, open to extra fields                                                        | Named structs; anonymous structs; generics and traits   |
| Generics          | Type variables and row variables, traits, `derive`                                      | Specialized generics, traits, derives through `META`    |
| Targets           | Browser, Node, evaluator-based executable                                               | AArch64, C, JavaScript                                  |
| Choosing a target | Worked out per function from its effects                                                | `#if META.arch` / `META.platform`, chosen by the author |
| Metaprogramming   | Rust plugins that add new sections to a source file                                     | `#for` and `META`, attributes                           |
| Tests             | Mocks, output capture, snapshots, expected compile errors                               | Assertions, benchmarks, leak audit                      |

**Effects decide where code runs.** An effect belongs to a host: `Dom` to the browser, `Fs` to Node. A pure function runs anywhere; one that uses `Clock` runs where `Clock` has an implementation; one that needs two effects with no host in common is an [error](https://github.com/stepanvanzuriak/polar/blob/9bc614d/website/docs/hosts.html) that points at both uses. One line, `Visits in Browser from Node`, makes a server effect callable from the browser over HTTP with typed arguments and errors. This is the best argument for effects in signatures I found in this group: they do a job, instead of only documenting.

**Errors pass through silently.** Because throwing is an effect, `withdraw` can call `balance` and let its error through with only the signature to show for it. Nomen marks the call with `!`. Polar's version is shorter to write; Nomen's shows where a function can leave.

## A taste

A test that fixes the clock, condensed from [projects/deadlines](https://github.com/stepanvanzuriak/polar/blob/9bc614d/projects/deadlines/src/deadline_test.px):

```
test_mocked_clock() -> {} / {Async, Clock, Throws<Failed>} {
  Test.mock(
    Clock,
    { now: function() { at("2026-10-10T12:00:00Z") } },
    function() { Assert.equal(Deadline.status(task, Clock.now()), "overdue") },
  )
}
```

`List.map` shows how callbacks are handled: `map(xs, f: function(a) -> b / {| e}) -> List<b> / {| e}`. The variable `e` stands for whatever effects `f` has.

## Worth adapting

1. **Better assertions: compare, show both sides, snapshot (small).** Nomen's `t.expect(cond, message)` prints only the message, so authors write out the values by hand or leave them out. Polar has `Assert.equal`, a text comparison that prints a line diff of what changed, and `assert_snapshot(name, text)` against a file under `snapshots/`. `polar test --bless` rewrites the files after an intended change.

   The first part needs no language work. This compiles today and prints `got Point(x=1, y=2), expected Point(x=1, y=3)` _(ran)_:

   ```nomen
   func same = (ref Tester t, type T, T actual, T expected) {
   	t.expect(actual == expected, "got \{actual}, expected \{expected}")
   }

   pub func test_point = (ref Tester t) {
   	same(ref t, Point, Point(1, 2), Point(1, 3))
   }
   ```

   In the library it should be a generic method, `t.equal(actual, expected)`, so the type is inferred; a small `equal<T>` method on a struct compiled and ran. `docs/TESTING.md` and a comment in `Test.nm` still say Nomen has no generic methods, and give that as the reason `assert` (the not-null check) has one overload per type. SPEC now documents them, so those overloads could probably go too. Snapshots then need a file helper and a `--bless` flag. They suit code that produces text: formatters, `Json`, reports.

2. **Expected compile errors, updated by the tool (small).** A line `// expect-error: POLAR0504 "no action"` applies to the next line of code, and the file passes when the errors match. `--bless` rewrites the annotations. NUTRIA.md item 4 is the same idea for run-time stops. Polar's additions are the two worth having: the runner maintains the comments, and such files are left out of `build`, `check` and `format`. Nomen's own suite could use it too, in place of hand-counted line and column numbers in `test_error(...)`.

3. **Three answers for BLOOD.md item 6 (large, design input only).** If Nomen ever declares effects:
   - **Callbacks.** A row variable (`{| e}`) lets a higher-order function pass effects through without naming them. It answers CODE_REVIEW's question about lambdas, and it is the piece a Nomen design would need most.
   - **Partial inference.** `/ {..}` keeps the written return type and infers the effects, while a signature with no list is still a promise of purity. Tools always show the inferred list.
   - **What is exempt.** `Log.info` is not in any signature. A language that counts printing gets it on almost every function.

   The cost is visible too: the test above lists three effects to make one comparison.

4. **"Which targets can this run on?" (small to medium).** `--emit=hosts` prints the possible hosts for each function. Nomen has the same question for three backends and six platforms, answered now by building for each. The information is in the source already: a raw-only function with no arm for a target is an error when built for it. A report over the call graph ("`save` can't run on js: it calls `File.write`") would help library authors, and it uses the same walk as an effects report (NUTRIA.md item 3).

## Not worth adapting

- **Open records.** `{ title: String | rest }` is pleasant with a garbage collector. Nomen would have to specialize for each shape, which traits and generics already do with names attached. FIELD_EFFECTS.md covers the other use, saying which fields a function touches.
- **Calling the server as if it were local.** Good for this niche. In Nomen a `#for` over a trait's methods could generate the same client and server stubs as a library, if anyone writes web applications in it.
- **Fixed section order in every file.** `types`, then `effects`, then `functions`, each at most once. It splits a type from its functions.
- **Grammar plugins in Rust.** Too much power for the benefit; Nomen's compile-time generation stays inside the language. One detail is right, though: generated code keeps the position of the text it came from, so errors point at what the user wrote. Check that `#for`-generated declarations do the same.
- **Stopping on integer overflow at 2^53.** This follows from JavaScript numbers.

## Evidence and gaps

- Read: README, changelog for 0.1 to 0.4, the site pages on effects, hosts, bridges, zones, errors, records, mutable state and plugins, the `deadlines` project with its tests, the start of `Std.Test`, and part of the [host checker](https://github.com/stepanvanzuriak/polar/blob/9bc614d/compiler/src/check/hosts.rs). I did not run it.
- That the executable is an evaluator is stated in the changelog, and the `runtime-native` crate contains an `interp.rs`.
- Only 3 stars and one author, with no commit since October. The effect system has test fixtures but no large program behind it that I could find.
- The claim that logging is outside the effect system comes from the examples, where functions that call `Log.info` don't list it. I didn't find it stated.
