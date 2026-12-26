# Rux

Rux is a general-purpose compiled language that looks like a mix of Rust and C#. Its distinguishing feature is the toolchain: one program holds the compiler, both machine-code generators, the linkers, the formatter, the linter, the test runner and the package manager. No assembler, C compiler or LLVM is involved. It targets x86-64 and AArch64 on FreeBSD, Linux, macOS and Windows, and builds for all eight from any of them. It is at version 0.4.0, and warns that minor releases may break things.

Repo: <https://github.com/rux-lang/Rux> | Site: <https://rux-lang.dev> | 504 stars, created 2026-04-29, last commit 2026-11-23 | MIT | Written in C++26 | Read at `7bd4bc7`

**Does the substance match the attention?** Yes. This is one of the more complete projects in this set, with its own packages, many tests and careful documents. The language itself has few new ideas. The engineering is the interesting part.

## How it differs from Nomen

| Area                 | Rux                                                         | Nomen                                                        |
| -------------------- | ----------------------------------------------------------- | ------------------------------------------------------------ |
| Backends             | Its own for both processors, and its own linkers            | AArch64 assembly, C and JavaScript; `clang` assembles, links |
| Cross-compiling      | All eight targets, with nothing else installed              | Through `clang` or the C output                              |
| Borrowing            | Many readers or one writer; ends at last use                | Overlapping `ref`s allowed; a mutation ends stale ones       |
| References in fields | Not allowed; raw pointers are used instead                  | `view` fields, in types that can't outlive their source      |
| Raw pointers         | Usable anywhere, with **no marking**                        | None; only inside `#raw` blocks                              |
| Bounds               | Checked at run time; removed when the optimizer proves them | Must be proved, or the program is rejected                   |
| Integer overflow     | Stops the program in every build; `+%` `-%` `*%` wrap       | Wraps                                                        |
| Errors               | `T ! E` in the signature                                    | `T ! E` in the signature                                     |
| Closures             | A function literal can't capture anything                   | Can capture                                                  |

**Rux removed `unsafe`.** Reading through a raw pointer, casting an address or calling C needs no mark. A `// Safety:` comment is the convention, and its [language guide](https://github.com/rux-lang/Rux/blob/HEAD/Docs/Language.md) says nothing checks it. References are checked, but because they can't be stored in a field, any structure that points at something falls back to raw pointers. So "memory-safe" would be the wrong label, and there is no keyword to search for when looking for a program's risky parts. Nomen's `#raw` is much easier to audit.

**It chose run-time checks where Nomen chose proofs.** Bounds, overflow, division, shifts and narrowing casts all stop the program with the source position and the chain of calls. Release builds remove the checks they can prove. Nomen's rule catches more before running, but its panics give less (item 35 in [SUMMARY.md](SUMMARY.md)).

**The speed claims.** Its [changelog](https://github.com/rux-lang/Rux/blob/HEAD/CHANGELOG.md) reports a release build of 100,000 lines in 1.05 s, down from 21.2 s, and about 0.32 s after a one-line edit. It puts benchmark programs at about 1.4 times the time of C++ on x86-64 at one stage of the work. Much of this is listed as unreleased. I measured nothing.

## A taste

One step of a hash, where wrapping is intended and says so, and a sum where it isn't (written after its guide):

```rux
func Step(hash: uint32, byte: uint32) -> uint32 {
    return (hash ^ byte) *% 16777619;   // wraps on purpose
}

func Total(a: uint8, b: uint8) -> uint8? {
    return a.CheckedAdd(b);             // none if it doesn't fit
}
```

In Nomen both would use the plain operators, and both would wrap silently. Adding 1 to the largest `int` prints the smallest one _(ran)_.

## Worth adapting

### 1. A way to say that wrapping is intended (small to medium)

[BLOOD.md](BLOOD.md) already suggests `checked_add` and `wrapping_add` methods. Rux adds two things. The first is evidence that operators read better where wrapping is common: its hashes, random number generators and ciphers all use `+%` and `*%`. The second is a matching rule for casts, where `as` must keep the value and a separate `Truncate` drops bits on purpose.

This matters more in Nomen than convenience suggests. The prover ignores wrap today, which is a known hole. Fixing it means drawing no facts from a sum that might wrap, and some correct code will then be rejected. With a separate wrapping form, plain `+` can be the one that must be proved in range wherever an index depends on it, and the message can offer both ways out: add a guard, or say that it wraps.

**In Nomen.** Start with library methods and use them in `Crypto`, `Random` and hashing. Add operators only if those read badly. New operators touch the tokenizer, both native backends, the JavaScript backend, the grammar and the formatter. Don't take trapping as the default for `+`.

### 2. A switch that checks the cache (small)

Rux keeps an object for each source file and relinks the unchanged ones. Editing a function body recompiles one file, while changing a signature, type, constant or generic body recompiles all of them. Setting `RUX_VERIFY_MODULE_CACHE=1` makes every build that reuses anything also build from nothing and compare the two. That works because the output is meant to be identical byte for byte, whichever way it was made.

[BLAZE.md](BLAZE.md) item 2 describes the fuller version, with random edits. Nomen caches the System library's object and its shared test builds, and a switch like this would test both. It needs builds to be repeatable, which is worth checking for its own sake.

The coarse rule is also a useful middle step for [BLOOD.md](BLOOD.md) item 7. "Bodies are local, everything else rebuilds all" needs no record of what depends on what.

### 3. Turn off one optimization at a time (small)

`rux build --disable-pass <name>` skips a single optimizer step, and `--emit passes` writes the program out after each one. When a release build misbehaves, you can find the guilty step by halving. Nomen has several passes of its own on AArch64, and [ULTRA.md](ULTRA.md)'s idea of checking optimizer output finds _that_ something is wrong. This finds _where_. If the passes already have internal switches, exposing them by name is most of the work.

## Evidence for a Nomen bug

Rux treats a name used anywhere in a loop body as in use until the body ends ([source](https://github.com/rux-lang/Rux/blob/HEAD/Compiler/Semantic/Analysis/BorrowState.cpp)), so changing the owner later in the body should be an error. Nomen misses that case and reads freed memory. The program and a fix are in [VALEN.md](VALEN.md) item 1.

## Not worth adapting

- **Its own linkers and object format.** They are impressive and a large, permanent cost. Nomen gets linking from `clang`.
- **Unmarked raw pointers.** See above.
- **One writer or many readers.** Nomen's rule accepts more programs, and [GROUP_BORROWING.md](../GROUP_BORROWING.md) explains why.
- **Eight floating-point widths and integers up to 512 bits** in the language. A library can hold these.
- **Reference returns that need a single possible source.** Rux rejects a function that might return either of two references. Item 23, naming the source, is better.

## Evidence and gaps

- Read: the README, about a third of the language guide in full with searches over the rest, parts of the architecture guide and changelog, and the outline of the borrow checker. Nothing was built or run.
- The loop behaviour comes from reading the source. I found no test for it.
- The changelog's newest entries describe work after 0.4.0, so some features here may not be in a release.
- The Nomen result was run at `213c5d78c`.
