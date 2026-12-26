# Maxon

Maxon is a statically typed, compiled language with single ownership, no garbage collector and no null. Its project describes it as "written by AI, for AI": agents write the code, so the language spends its syntax on making code easy to review. Every block names what it closes, numeric types carry their range, and a call that can fail says `try`. The compiler is written in Maxon and emits machine code and executables itself, for x64 Windows, x64 and arm64 Linux, arm64 macOS and `wasm32-wasi`. It is pre-1.0 and breaks compatibility freely, by policy.

Repo: [maxon-lang/maxon](https://github.com/maxon-lang/maxon) · Site: [maxon.dev](https://maxon.dev) · 8 stars · created 2025-11-13, last push 2026-12-24 · MIT or Apache-2.0 · written in Maxon (GitHub labels it TypeScript) · read at `9f52240` (after 0.7.0)

## How it differs from Nomen

This is the closest relative to Nomen in this group. Both have one owner per value, borrow by default, explicit copies, borrows that end at the last use, no exceptions, and rejection instead of a run-time trap.

| Area                  | Maxon                                                                                                           | Nomen                                                                   |
| --------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Parameters            | borrow by default; `mutates`, `consumes`, `sets`. The caller writes no marker.                                  | borrow by default; `ref`, `mv`. The caller writes the marker too.       |
| Copies and moves      | `let b = a` moves; `.clone()` copies                                                                            | a named owner needs `mv` or `.copy()`                                   |
| Numbers               | Every `int` or `float` in a type position is a named range: `typealias Port = int(0 to 65535)`                  | Plain sized types, with constraints on parameters, fields and variables |
| Overflow              | On ranged quantities, arithmetic that may leave the range must be proved or wrapped in `try`. `bits(64)` wraps. | Wraps silently                                                          |
| Fallible indexing     | `try xs.get(i) otherwise …` unless proved                                                                       | `.at(i)` must be proved; `at_or` and others handle the rest             |
| Missing values        | `Option`; no null                                                                                               | `T?` with static tracking                                               |
| Errors                | `throws E`, `try … otherwise`                                                                                   | `T ! E`, `!`, `!!`, `try … catch`                                       |
| Must-end values       | A type with a `destructs self` method can't be dropped silently                                                 | `#destroy` always runs; `checked` enums can't be discarded              |
| Shared state          | `service`: a value that owns its state and handles one message at a time                                        | `Locked<T>`, `Channel<T>`                                               |
| Shared read-only data | `freeze(x)` gives a counted, immutable `frozen with T`                                                          | Read-only borrows inside an `async` block                               |
| Data parallelism      | `parallel x in xs`                                                                                              | Tasks started by hand                                                   |
| Tests                 | Markdown specs holding programs with expected output or diagnostics; `*.maxtest` files                          | `*.test.nm`; SPEC and README examples are compiled in CI                |
| Tooling               | `fix`, `rename`, coverage, CPU and heap profiles, debugger, agent server                                        | `format`, quick fixes, `--trace`, `--audit`, `debug`, `docs`            |

**Verbosity is the point.** Maxon labels blocks and bans bare `int` because it treats typing as free and review as expensive. Nomen shares the "visible on the page" goal but aims at people as well, and puts the marks where ownership or mutation happens. In one place Nomen shows more: a Maxon call site doesn't reveal that `bump(a)` changes `a`.

**Ranges against constraints.** Maxon attaches the range to a named type, so it follows a value into fields, arrays and results. Nomen attaches the fact to a slot, and can relate two values (`i < s.length`), which a range can't.

## A taste

Adapted from the README and [memory guide](https://github.com/maxon-lang/maxon/blob/main/docs/MEMORY_MANAGEMENT.md):

```maxon
typealias Port = int(0 to 65535)

function toPort(n Count) returns Port
	return try n as Port otherwise 0
end 'toPort'
```

The nearest Nomen, where the range has to be restated on each signature that wants it:

```nomen
func listen = (int port: port >= 0 && port <= 65535) { ... }
```

## Worth adapting

1. **Tell people what broke since they last built (small).** A Maxon project records the compiler release that last built it. The first build with a newer one lists each breaking change in between, every one with a `Fix:` line taken from the release notes. `maxon breaking-changes --since=X.Y.Z` prints the same list ([CLI reference](https://github.com/maxon-lang/maxon/blob/main/docs/CLI_REFERENCE.md)).

   Nomen already writes the raw material: bump files carry a `BREAKING:` line saying what to use instead, and the changelog collects them. The missing parts are a version recorded in the project (`package.lock.jsonc` is a natural place), the changelog shipped with the CLI, and a short printer. This helps agents most, since they know an older Nomen from training or a stale `AGENTS.md`. It goes well with `nomen spec` in [ULTRA.md](ULTRA.md).

2. **Types that must be ended on purpose (medium).** A Maxon type with a method on `destructs self` can't just fall out of scope. The owner has to call one of its enders (`commit` or `rollback`), or move the value on. It credits Vale for the idea. Nomen's `#destroy` picks one ending for you, which is wrong for a transaction, a file whose close can fail, or a half-written reply.

   `checked` already means "you can't drop this silently" for enums, so it could extend to `checked mv struct`:

   ```
   checked mv struct Transaction {          // proposed
   	pub func commit = (mv self, out ! DbError) { … }
   	pub func rollback = (mv self) { … }
   }
   ```

   It needs a consuming receiver, since SPEC shows only `self` and `ref self`, and a check at every scope exit, including `!` and task cancellation. Containers and generics are the hard part: Maxon had to add `Droppable` and `Copyable` bounds. BLOOD.md lists Blood's `linear` types in its comparison table without a recommendation, so this is a second data point.

3. **Table keys with their own type (medium).** `Table with (NodeKey, Node)` is a grow-only array whose `push` returns a `NodeKey`. Reading with a key the compiler knows came from that table needs no check, and a `SideTable` stores further values under the same keys. `Table`, a compiler-writer's structure, fits parsers, graphs and entity lists.

   Nomen's `StableList` is already grow-only, but it is indexed by a plain `int`, so an index from one list can be used on another. A typed key would stop that mix-up. Going further and dropping the bounds proof needs a rule for "this key came from this list", which field stores make difficult. The first half could be a library type today; the second overlaps with named constrained types ([BLOOD.md](BLOOD.md) item 4).

4. **A `parallel` loop (large).** Each iteration may write only its own element, so the check is local and needs no `Sendable` reasoning by the user. An error in the body becomes the error of the lowest failing index, which keeps the result deterministic. In Nomen it could start as `Task.for_each(ref xs, f)` on the worker pool, with the element passed as `ref`. [GROUP_BORROWING.md](../GROUP_BORROWING.md) ("Shortfalls") notes that Nomen can't state exclusivity outside a nursery. Handing out disjoint elements avoids the question. Wait for a program that needs it.

5. **Expected errors written in Markdown (small).** Maxon's specs put a program and its exact diagnostic side by side. Nomen compiles every non-error example straight from SPEC.md, but error examples are kept in step by hand. A hidden comment naming the expected code (for example `<!-- error: unknown_variable -->` before the fence) would let the same runner cover them.

Maxon also adds evidence for ideas already listed: ranged types that travel with the value (BLOOD.md item 4), exhaustive handling of overflow (BLOOD.md, "checked arithmetic methods"), and hash seeds, which its unreleased notes extend to numbers as well as strings (BLOOD.md, "a seeded map").

## Not worth adapting

- **Labelled block ends and mandatory ranges on every number.** They cost every reader and writer something. Constraints where they matter do the same work.
- **Moving on `let b = a`.** Nomen makes the author write `mv`, which is clearer in review.
- **Services.** They bring stop policies, backlog policies, owners, handles and rules about which messages may wait. [ASYNC.md](../ASYNC.md) already prefers `Locked<T>` over actors.
- **Frozen values.** One reference count per value, thread-safe, is a modest price, but Nomen's nurseries already let tasks read shared data without one. Reconsider only if long-lived tasks need to share a large table.
- **Its own linker and object writer.** Same conclusion as in ULTRA.md.

## Evidence and gaps

Read: README, [PHILOSOPHY](https://github.com/maxon-lang/maxon/blob/main/docs/PHILOSOPHY.md), about half of [QUICK_REFERENCE](https://github.com/maxon-lang/maxon/blob/main/docs/QUICK_REFERENCE.md), much of the memory guide, the first part of [SPECS](https://github.com/maxon-lang/maxon/blob/main/docs/SPECS.md) and of [DIFFERENCES](https://github.com/maxon-lang/maxon/blob/main/docs/DIFFERENCES.md), two spec files, the top of the release notes, and the start of `examples/maxgrep.maxon`.

- I did not run the compiler, so ownership soundness is its own claim. The release notes are candid about failures: 0.7.0 could index out of bounds through a badly decoded code point, because the compiler had trusted a type's range and removed the check. That risk applies to any prover that removes checks, including ours.
- The compiler was recently rewritten. DIFFERENCES.md, over 400 KB, lists where the new one departs from the old, so web documentation may describe either.
- Its benchmarks compare with Go. I read the method, not the results.
