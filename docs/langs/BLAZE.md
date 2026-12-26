# Blaze

Blaze is one program that compiles two languages: Rust, and a new language of its own, also called Blaze. It replaces `rustc`, `cargo`, LLVM and the linker, and it is built around one goal, which is to redo as little work as possible after an edit. It is for Rust teams who are tired of waiting for builds, and for people who want a Rust-like language with contracts and visible effects. It makes native code for macOS on ARM64, Linux on ARM64 and x86-64, and Windows on x86-64 (the newest), plus a small WebAssembly mode. It is under three months old. It doesn't build every crate, and its own language is documented as changing every day.

Repo: <https://github.com/indexable-inc/blaze> | Site: <https://ix.dev/blaze/> | 3,484 stars, created 2026-10-19, last commit 2026-12-24 | Apache-2.0 or MIT | Written in Zig (GitHub labels it Rust) | Read at `a1a295f`

**Does the substance match the attention?** Mostly. The incremental design is real, detailed and tested in unusual ways. The headline numbers need care: the README's chart was made with an earlier version of the compiler, and the test skipping it is known for is on `main` but not in the release I read about.

## How it differs from Nomen

| Area             | Blaze                                                                           | Nomen                                                             |
| ---------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Purpose          | Fast rebuilds of existing Rust, plus a new language                             | A new language                                                    |
| After an edit    | Rechecks only what the edit can affect, function by function                    | Checks all source again; the System library's object is cached    |
| Tests            | Skips a test that can't reach anything changed (`main` only)                    | Runs every test file                                              |
| Bounds           | Check removed when proved, otherwise the program stops                          | Must be proved, or the program is rejected                        |
| Integer overflow | Stops the program in the Blaze language, unless proved impossible               | Wraps                                                             |
| Contracts        | `requires` / `ensures`: proved, or checked at run time and reported as unproved | Constraints proved at the call; result constraints aren't checked |
| Effects          | Worked out by the compiler; a function may promise `never alloc`                | Declared field writes only                                        |
| Escape hatch     | `unsafe`, naming the hazard                                                     | `#raw` blocks and `foreign func`                                  |
| Couldn't decide  | Its own result: `check` exits with 2                                            | Rejected as an error                                              |

**What "safe" covers.** Blaze has its own borrow checker for Rust, and doesn't claim that it equals `rustc`'s. When it meets a construct it can't handle, it reports a named gap, and `blaze check` exits with 2 for "incomplete" instead of 0. Its documentation tells you to keep `rustc` in CI, and lists lints it ignores even when a crate forbids them, `unsafe_code` among them ([list](https://github.com/indexable-inc/blaze/blob/HEAD/compiler/src/rust/README.md)). So a clean Blaze build is a fast first answer, not the final one. A detector for undefined behaviour in `unsafe` code is [described](https://github.com/indexable-inc/blaze/blob/HEAD/compiler/src/rust/unsafe.md) but is still a plan.

**Contracts have a fallback.** A caller is never trusted: `requires` is checked on entry in every build. An `ensures` that can't be proved is checked at run time, and callers may rely on it only once it is proved. Nomen has the opposite gap. This passes `check` and prints 450 _(ran)_, because the result constraint is believed and never tested (item 1 in [SUMMARY.md](SUMMARY.md)):

```nomen
func half = (int x: x >= 0 && x < 1000, out int: out < 50) {
	return x / 2
}
```

**The speed claims.** The README reports rebuild times after editing one function: ripgrep from 1.18 s to 62 ms, and Bevy from 22.81 s to 884 ms (median of five, 16-core ARM64 Linux). It says the chart used Blaze v1 and that the compiler on `main` is newer. Its [benchmark guide](https://github.com/indexable-inc/blaze/blob/HEAD/packages/site-web/guides/benchmarks.md) gives about 81 ms from edit to output for a two-function program, and warns against ranking compilers by such figures. I measured nothing.

## A taste

Adapted from its documentation. The errors, effects and contract are all part of the signature:

```blaze
fn half(x: u32) -> u32 ! Zero
    never alloc, block
    requires x < 1000
    ensures result < 500
{
    if x == 0 { fail Zero() }
    x / 2
}
```

## Worth adapting

### 1. Skip tests by what they could reach (medium for files, large for functions)

[SILK.md](SILK.md) item 1 suggests recording what a test touches while it runs. Blaze does it the other way: it works out before running everything the test _could_ reach ([source](https://github.com/indexable-inc/blaze/blob/HEAD/compiler/src/rust/mono/footprint.zig)). A test is skipped only if it passed before with an identical key. Its rules are a good checklist for any version Nomen builds:

- **The key** covers every function, constant and global the test can reach, plus the compiler version, operating system, processor, core count, build goal and relevant environment variables.
- **The outside world means "always run".** Anything that may reach the clock, random numbers, threads, files, the network or an unknown system call is never skipped, unless the test runner controls that source itself. What the analysis doesn't recognise counts as outside.
- **Tests that share a writable global form a group.** All of them pass together or all run again.
- **Old keys are kept,** so undoing an edit reruns nothing.
- **A test that passed and now fails with nothing changed** is flaky, and keeps running.

**In Nomen.** `nomen test` already runs each file as its own process, so shared globals only matter within a file. Start there: hash the test file, everything it imports, the compiler and the flags, and skip a file that passed. Mark the System functions that reach outside (`Time`, `Random`, `Env`, `Process`, `Stream`), and never skip a file that can call one. `foreign func` and `#raw` count as outside unless System vouches for them. This fills in stage 1 of [BLOOD.md](BLOOD.md) item 7. Going by function needs a stable hash of a checked function, which Nomen lacks. It touches the test runner and a new walk over calls, which items 5, 26 and 29 also need. Working it out ahead of time is safer than recording for branches the last run didn't take, but it skips fewer tests.

### 2. Test the cache against a fresh build (small)

An incremental compiler's worst bug is a wrong answer from the cache. Blaze applies random edits to a program, and after each one compares the cached result with a build from nothing. It also removes ingredients from the key on purpose, and requires that to cause a mismatch ([testing](https://github.com/indexable-inc/blaze/blob/HEAD/compiler/testing.md)). [RUX.md](RUX.md) has a simpler form, an environment variable that checks every reusing build against a full one.

**In Nomen.** Two caches exist now: the System library object, and the builds behind `output_batch`. A `NOMEN_VERIFY_CACHE=1` that rebuilds and compares would cover both. Do it before adding any cache from item 1 or 3. The second half, proving that each part of the key matters, is the part people forget.

### 3. Record what each check read (large)

This is how the rechecking works, and it is the design to copy if BLOOD.md item 7 reaches its last stage. Each question the checker answers is stored with everything it read, down to a hash of each definition ([source](https://github.com/indexable-inc/blaze/blob/HEAD/compiler/src/rust/reuse.zig)). After an edit, only answers that read something changed are worked out again. If a new answer equals the old one, nothing above it is revisited, so editing a body doesn't disturb callers that only needed the signature. Looking up a name that _doesn't_ exist counts as a read too, because adding it later could change the answer.

Nomen's signatures are complete enough to suit this. Its checker isn't: passes share status objects and write to them freely, so finding what a check read would mean restructuring it. Measure where the fixed second or so of a `check` goes first.

### 4. Two refinements to ideas already listed (small each)

- **Say when a promise is about callbacks (item 26).** A function that promises `never alloc` and takes a callback raises the question of who pays. Blaze charges the callback's effects to the caller that supplied it, and the error shows the shortest path to the allocation. That is a good answer for Nomen's function parameters.
- **Mutation testing that runs only what matters ([ENT.md](ENT.md) item 1).** `blaze test --weak` makes one small change at a time and runs only the tests that can reach it. It depends on item 1 here.

### 5. Notes that notice they are out of date (small)

A project note can state that a file contains some exact text. When it no longer does, [`blaze know`](https://github.com/indexable-inc/blaze/blob/HEAD/compiler/know.md) stops showing the note. Nomen's `FOLLOWUP.md` and design documents quote code and test names heavily. A script that checks those quotes would catch notes that outlived the code. It wouldn't catch a claim that was wrong from the start, like the one in [VALEN.md](VALEN.md) item 1.

## Not worth adapting

- **Compiling Rust.** It accounts for most of the project's size and most of its gaps.
- **Run-time checks where a proof fails.** Nomen's stricter rule is deliberate. Item 4 in SUMMARY.md adds a check behind it.
- **An exit code for "incomplete" as normal life.** It suits a checker catching up with `rustc`. Nomen can reject what it can't decide, though it should say which of the two happened (item 12).
- **Trusted claims about what a test touches.** Blaze lets code declare this with a reason. A false one hides a failing test.

## Evidence and gaps

- Read: the README, the usage, ownership and benchmark guides, about a dozen design documents, and the comments and parts of the source for test skipping, reuse, stored verdicts and mutation testing. The repository has several thousand files, so this is a small part of it.
- Nothing from Blaze was built or run. Speed figures are its own.
- Its documents mix what works with what is planned. I marked the plans I noticed. The release `0.20261222.2` runs every test, and Windows always does.
- The Nomen example was run at `213c5d78c`.
