# BuildLang

BuildLang is a Rust-like systems language with side effects in function signatures. It compiles mainly through C, with experimental GPU shader, WebAssembly, Verilog and direct machine-code targets. The same repository holds a database, an operating system kernel, a typesetter, a translator between 46 languages and much more, nearly all by one author. The front page claims far more than the reference pages do. The effect system and the project's habit of testing itself are real and worth a look; the ownership and proof claims need the reference pages beside them.

Repo: <https://github.com/HarperZ9/buildlang> | Site: <https://harperz9.github.io/buildlang.html> | 9 stars, created 2026-03-23, last commit 2026-12-21 | AGPL-3.0 | Compiler written in Rust (GitHub labels the repo Lean) | Read at `1512ad9`, v2.11.2

## How it differs from Nomen

| Area           | BuildLang                                                                           | Nomen                                                  |
| -------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Effects        | `~ FileSystem`, `~ Network`, `~ Console` in each signature; users can add their own | Not in signatures                                      |
| Function types | Carry effects: a callback that reads files doesn't fit a pure `fn` parameter        | Parameters and result only                             |
| Ownership      | Rust-style references; stricter checks behind `--strict-ownership`                  | Always on, no lifetimes                                |
| Freeing memory | `Box` contents stay until exit; `Vec` has a manual `release()`                      | Freed at a known point                                 |
| Contracts      | `requires`, `ensures`, `law`; answers are proved, refuted or unknown                | Must be proved; only one result form is checked        |
| Overflow       | Stops the program                                                                   | Wraps                                                  |
| Backends       | C is the main one; most others are marked experimental                              | C, AArch64 and JavaScript                              |
| Tooling        | Test, format, lint, package manager, editor and MCP servers, signed "receipts"      | Test, format, docs, editor server, packages, `--trace` |

### What the source supports

| Front page says                                           | The repository says                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linear ownership "enforces memory and resource linearity" | [The linear types page](https://github.com/HarperZ9/buildlang/blob/HEAD/docs/LINEAR-TYPES.md) calls it "a best-effort no-cloning LINT" with a known hole. That page is from July. A newer [ownership audit](https://github.com/HarperZ9/buildlang/blob/HEAD/compiler/src/codegen/analysis/ownership_safety_audit.rs) also checks for unused values, and is opt-in |
| No garbage collector needed                               | True, but [the specification](https://github.com/HarperZ9/buildlang/blob/HEAD/SPECIFICATION.md) (7.5) says boxed memory isn't freed until exit and `Rc` is rejected                                                                                                                                                                                               |
| Self-hosted                                               | A compiler written in BuildLang reproduces itself. [STATUS.md](https://github.com/HarperZ9/buildlang/blob/HEAD/STATUS.md) says the production compiler is still the Rust one                                                                                                                                                                                      |
| Matches or beats `gcc -O3` on all five PolyBench programs | [One results file](https://github.com/HarperZ9/buildlang/blob/HEAD/reproduce/LATEST_VERIFIED_RESULTS.md) shows 1.00 to 1.04 times. STATUS.md, dated a day later, says these loops "currently trail" at 0.25 to 0.85 times                                                                                                                                         |
| A formal verifier with six engines                        | [The verifier page](https://github.com/HarperZ9/buildlang/blob/HEAD/docs/VERIFY.md) covers `buildc verify`: integers and booleans, no heap values, and loops are only tested on sample inputs                                                                                                                                                                     |

The gap is mostly one of tone. The reference pages are candid, and the front page doesn't pass that on.

## A taste

```build
fn load() -> str ~ FileSystem {
    read_file("ops.toml")
}

fn main() ~ Console, FileSystem {
    println!("{}", load());
}
```

Leave `~ FileSystem` off either function and `buildc check` rejects it. Nomen has nothing to compare: any function may read a file.

## Worth adapting

### 1. Count programs that pass `check` and then fail to build (small)

**BuildLang.** It gives an agent tasks written in advance and grades the answers. One number is kept apart from the pass rate: answers that `check` accepts but that then fail to build or crash. The bar for that is zero. [The October run](https://github.com/HarperZ9/buildlang/blob/HEAD/bench/heldout-2026-10-15/RESULTS.md) found 4 in 27, sorted them by cause and gave each a small program. [The November run](https://github.com/HarperZ9/buildlang/blob/HEAD/bench/heldout-2026-11-08/RESULTS.md) found none in 34.

**In Nomen** the same number matters, because "`nomen check` passes" is what [NOMEN_AGENTS.md](../../NOMEN_AGENTS.md) tells agents to look for. Two small programs written for these pages pass `check` and run on AArch64, but fail in clang on the C backend _(ran)_:

```nomen
var string? name = "hello"                      // at file scope: "statement expression not allowed"

func div = (int a, int b: b != 0, out int) => a / b   // "conflicting types for 'div'"
```

The second is the constraint example in NOMEN_AGENTS.md. `div` is also a function in the C standard library, so user functions need a prefix or a list of reserved names in the generated C.

Add this count to the agent test in [ULTRA.md](ULTRA.md) item 3, and build every answer with both native backends. A cheaper start needs no model: build each complete program in SPEC, README and NOMEN_AGENTS.md with both, since the spec tests mostly stop at checking.

### 2. A list of known gaps that expires (small)

[`tests/features/GAPS.txt`](https://github.com/HarperZ9/buildlang/blob/HEAD/tests/features/GAPS.txt) names each unsupported feature as `rejected` (refused by the checker) or `broken` (accepted, then wrong). The test fails when a line stops being true, so a fixed gap has to be removed.

Nomen's spec tests already do this for missing features, by writing tests that fail for now. The bugs in [FOLLOWUP.md](../../FOLLOWUP.md) have no such link: nothing says when an entry is out of date. Put each accepted-but-wrong program in a file, have a test assert that it is _still_ accepted, and name the FOLLOWUP heading. When someone fixes the bug, the test fails and tells them to delete the entry and move the program to the rejected folder ([SUMMARY.md](SUMMARY.md) item 3).

### 3. Allow outside access by profile (adds to BLOOD item 5)

`buildc check --profile console-only` fails if the program can reach anything but the console, and lists each function that touches the outside. [BLOOD.md](BLOOD.md) item 5 proposes such a list per dependency. BuildLang shows two details to plan for:

- **Function values.** Its [guide](https://github.com/HarperZ9/buildlang/blob/HEAD/docs/EFFECTS_GUIDE.md) spends pages following callbacks through fields, tuples and branches. An inferred report can be coarser: count a capability where the function is _named_, not where it is called.
- **Compile-time reads count.** `include_str!` needs `FileSystem`. Nomen's `#embed_file` in a dependency should appear in the report too.

## Not worth adapting

- **Effects in every signature.** The cost to callers is the reason Nomen avoids it ([SUMMARY.md](SUMMARY.md)).
- **Users' own effects with handlers.** Blood's `needs` and `provide` covers the useful part, testing with substitutes.
- **Signed receipts for each check.** Useful for audits, and nothing in Nomen needs one.
- **Many targets and a 46-language translator.** Breadth is the main reason the claims here are hard to trust.
- **A manual `release()` on containers.** Nomen's ownership already frees at the right point.

## Evidence and gaps

- Read: README, status, effects guide, linear types, contracts, memory plan, parts of the specification, the two agent test reports, benchmark results, and the headers of the two ownership checkers. BuildLang was not run.
- The June memory plan says compiled programs never freed heap memory. Later notes describe automatic frees for some values. I couldn't tell how much is covered now.
- Its [write-up](https://github.com/HarperZ9/buildlang/blob/HEAD/docs/LANGUAGE-INDEX-V2.11.md) puts it first in the language index, ahead of Metal. Metal's author runs that index; I didn't confirm the current order.
- Both agent samples came from one model, and the same agent wrote the tasks and the fixes. The report says so.
- The licence is AGPL, so take ideas and not code.
- Results marked _(ran)_ used Nomen at `213c5d78c`.
