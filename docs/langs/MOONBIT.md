# MoonBit

MoonBit is a garbage-collected language in the ML family (type inference, pattern matching, immutable by default) from a Chinese research institute, the International Digital Economy Academy. One source compiles to WebAssembly, JavaScript and native code. It is aimed at application code and at people working with agents, and most of its interest for Nomen is in its tools. Of the languages getting attention now, it is among the most finished: a library, a build tool, a package registry, an editor extension and a large manual all exist.

**Facts.** [moonbitlang/core](https://github.com/moonbitlang/core) (the library, 1,292 stars, created 2024-01-29, Apache 2.0) and [moonbitlang/moonbit-docs](https://github.com/moonbitlang/moonbit-docs) (2,620 stars, created 2023-04-14, prose CC BY-SA 4.0). [Site](https://www.moonbitlang.com). Read at core `a70aab9` (2026-12-25) and docs `3646e7e` (2026-12-22). The docs mention v0.10.4, and core's README still calls itself experimental. Not run. Nomen results marked _(ran)_ come from this branch's compiler.

**What is open.** The library and the [build tool](https://github.com/moonbitlang/moon) are Apache 2.0. The [compiler repo](https://github.com/moonbitlang/moonbit-compiler) is OCaml under the MoonBit Public Source License, which its README describes as a relaxed SSPL. Its default branch was last committed to in September 2025. Judging by file names it holds the front end and the WebAssembly back end; I saw no native, JavaScript or proof code.

## How it differs from Nomen

| Area              | MoonBit                                                                  | Nomen                                                       |
| ----------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------- |
| Memory            | Host collector on Wasm GC and JavaScript; reference counts on Wasm and C | Ownership and borrows                                       |
| Backends          | Wasm, Wasm GC, JavaScript, C, own native code; LLVM experimental         | Own AArch64 code, C, JavaScript                             |
| Errors            | `raise` with checked error types, `try`/`catch`                          | `T ! E`                                                     |
| Async             | `async fn`, callable only from async code                                | Uncoloured                                                  |
| Proof             | Optional: `moon prove`, through Why3 and an outside solver               | Built into `check`, limited to constraints it knows         |
| Integers in proof | Unbounded; overflow is ignored                                           | Unbounded too, and that is [a known bug](../../FOLLOWUP.md) |
| Tests             | Inline blocks, snapshots, property tests, coverage, documentation tests  | `*.test.nm`, benchmarks, leak audit                         |
| Diagnostics       | JSON, `moon fix`, `moon explain`                                         | Text with a link; fixes in the editor                       |
| Public interface  | Written to a file that is committed                                      | `nomen docs --json` on request                              |

**Two layers of proof.** With [`moon prove`](https://github.com/moonbitlang/moonbit-docs/blob/3646e7e/next/language/verification.md), code stays in `.mbt` files with `proof_require`, `proof_ensure` and loop invariants. Predicates and lemmas go in `.mbtp` files that never run. It can state things Nomen can't, such as "if the search returns nothing, the key is not in the array".

The price shows in the manual's [binary search](https://github.com/moonbitlang/moonbit-docs/blob/3646e7e/next/sources/verification/src/top.mbt): about ten lines of code carry five invariants, three asserted facts and a result rule. Only the first three invariants are about staying in bounds. Nomen rejects the same search, `h = i + (j - i) / 2` included _(ran)_. [SUMMARY.md](SUMMARY.md) item 21 would accept it with nothing written, by learning those three facts from the loop's shape. That is the better trade for bounds.

**It says what it trusts.** The manual lists the assumptions: integers never overflow, anything marked `proof_axiomatized` is taken as given, and imported Why3 theories are described correctly. Proving one package assumes its dependencies. Nomen's prover ignores overflow in the same way, but we only say so in FOLLOWUP.md, and for us a wrong proof means a bad read. This is a good model for item 8, the page on what `nomen check` guarantees.

## A taste

A [snapshot test](https://github.com/moonbitlang/moonbit-docs/blob/3646e7e/next/language/tests.md). You may leave out `content`, and `moon test --update` writes it into the source.

```moonbit
#derive(Debug)
struct X {
  x : Int32
}

test "show snapshot test" {
  debug_inspect({ x: 10 }, content="{ x: 10 }")
}
```

The nearest Nomen test reports only the message on failure:

```nomen
t.expect(p.x == 10, "x should be 10")
```

## Worth adapting

**1. A committed file of the public interface.** _Small. Extends SUMMARY item 37._ `moon check` writes `pkg.generated.mbti` for each package: every public name with its full signature and no bodies ([example](https://github.com/moonbitlang/core/blob/a70aab9/quickcheck/pkg.generated.mbti)). It is committed, and [CI regenerates it and fails if it differs](https://github.com/moonbitlang/core/blob/a70aab9/.github/workflows/stable-check.yml). The project's [agent notes](https://github.com/moonbitlang/core/blob/a70aab9/AGENTS.md) use it as a test: if the file didn't change, the refactoring is probably safe for users.

Quod's version, a compatibility report, needs the prover to compare constraints. This needs only `git diff`. For Nomen: `nomen docs --api` writes signatures, constraints, field effects and `readonly` to one sorted text file. Commit one for `core/`. A loosened constraint or a widened `ref self { … }` set would then show up in review. The same file is a compact summary for an agent, much shorter than the source. Do this first and the report later.

**2. Line and branch coverage through clang.** _Small to medium. New._ `moon test --enable-coverage` counts branches and writes a summary, HTML, or the Cobertura and Coveralls formats. [NANOLANG.md](NANOLANG.md) proposed listing functions no test reaches, and called line coverage much more work. It may not be. I compiled the C backend's output with clang's `-fprofile-instr-generate -fcoverage-mapping`, and `llvm-cov` reported functions, lines and branches straight away _(ran)_.

One step is missing: the report was for the generated C file, not the `.nm` file, although the C carries `#line` directives. `src/build_common/debug_info.ts` already knows which Nomen line each C line came from. So `nomen test --coverage` would build with C, export `llvm-cov`'s data as JSON, translate the lines, and drop code with no Nomen line. Monomorphized copies of a generic need merging. Offer an "exclude this function" attribute, as MoonBit does.

**3. Ask the language server from the command line.** _Small to medium. New._ [`moon ide`](https://github.com/moonbitlang/moonbit-docs/blob/3646e7e/next/toolchain/moonide/index.md) gives agents the editor's answers by symbol name: `peek-def`, `find-references`, `outline`, `rename`, `doc "String::*rev*"`. `nomen lsp` already does definitions, references and hover, but an agent can't easily speak its protocol and has to search text instead. Two commands would cover most of it: `nomen find <Type.member>` (definition with source, then uses, with uses in tests marked) and `nomen docs <name or pattern>`, printed to the terminal. The second suits a library no model has been trained on. Take names, not positions, because agents don't know columns.

**4. Limits on `--fix`.** _Adds to SUMMARY item 10._ [`moon fix`](https://github.com/moonbitlang/moonbit-docs/blob/3646e7e/next/toolchain/moon/commands.md) applies a fix only if every backend that compiles the file proposes it. That matters for Nomen too: a fix that is right under `#if META.arch == "c"` can be wrong elsewhere. It also stops after four rounds, then checks the final files.

**5. Snapshots, with a rule for when.** _Adds to SUMMARY item 15._ There are three kinds: inline text, inline JSON, and a file. Core's agent notes say to use snapshots by default, and plain assertions inside loops, where each pass gives a different value. An `--update` flag also makes it easy to accept a wrong answer, so print the difference for every one it changes.

## Not worth adapting

- **An outside solver.** Why3 plus Z3, cvc5 or Alt-Ergo is a heavy install, and results depend on versions. It suits an optional command, not a check that every build relies on.
- **Separate proof files.** Useful once programs prove whole algorithms. Nomen proves indexes and divisors.
- **`moon check` on several backends as the default.** `nomen test --arch all` ([INTENT.md](INTENT.md)) covers this.
- **Tests whose name starts with "panic" must panic.** Renaming a test changes what it means. An explicit mark is better (SUMMARY item 17).
- **`///|` between top-level items.** It lets tools split a file without parsing it. Nomen's formatter doesn't need it.

## Evidence and gaps

- Read: both READMEs; core's agent notes, CI workflow and one interface file; the manual's chapters on verification, tests, coverage and `moon ide`; and parts of those on backends, errors, async and commands.
- I did not confirm that `moon prove` works on programs beyond the manual's. It is marked experimental. Its example collection, [moonbit-community/verified](https://github.com/moonbit-community/verified), has 20 stars.
- No speed claims are repeated here, and I did not check any.
