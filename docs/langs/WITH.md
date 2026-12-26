# With

With is a native systems language with Python-like indentation, ownership without lifetime annotations, and unusually deep C support. One binary contains the compiler, Clang, LLVM and the linker, so a raylib program needs no C toolchain and no bindings. It is written in itself and targets macOS (arm64), Linux (x86-64, arm64), Windows (x86-64) and WebAssembly. It is at 0.x and moving fast: the last release had eight breaking changes.

[Repo](https://github.com/withlang-dev/with) · 53 stars · created 2026-02-18, last push 2026-12-24 · MIT · compiler in With · read at `61486f0` (latest release v0.16.1, 2026-12-10)

## How it differs from Nomen

| Area                        | With                                                          | Nomen                                           |
| --------------------------- | ------------------------------------------------------------- | ----------------------------------------------- |
| Move or borrow              | The signature decides; the call looks the same                | The call says `mv` or `ref`                     |
| Views returned by functions | Origins inferred per function and carried to the caller       | Missed for free functions (known gap)           |
| After a move                | The source is blanked, so a second drop does nothing          | A static record of what has moved               |
| Bounds                      | Checked at run time                                           | Proved, or a named alternative                  |
| Waiting                     | Inferred for every function, never written on `async` callers | Known only for calls to certain library methods |
| Lock held while waiting     | Error through any depth of calls, for marked guards           | Warning, only when written directly in `with`   |
| C libraries                 | Reads the header; contracts add ownership                     | `foreign func` with scalars and strings         |

### Moves: the checker is not the safety net

When With moves a value it blanks the source, and dropping a blank value does nothing. The [specification](https://github.com/withlang-dev/with/blob/61486f0/docs/spec/002_ownership.md) says what follows from this: static move analysis exists for error messages and for removing the blanking where it is provably unneeded. A mistake in that analysis should cost speed, not memory safety. Nomen relies on the static answer alone. That is faster and simpler, but a bug in it is a double free.

The idea hasn't made With bug-free: its [1.0 checklist](https://github.com/withlang-dev/with/blob/61486f0/docs/v1.0.md) records three double frees found in safe code in November and a miscompile of shared lists in v0.16.0.

### Waiting: inferred, not coloured

Tasks have real stacks, so any function may wait and no caller is marked. The compiler still works out, for each function, whether it _may suspend_. It uses that to [reject](https://github.com/withlang-dev/with/blob/61486f0/docs/spec/014_concurrency.md) a call that could wait while certain guards are held, even when the wait is several calls down. The inferred fact appears only in error messages.

### C: say what the header can't

`use c_import("raylib.h")` reads the real header. A header doesn't say who frees a pointer, so a separate [contract language](https://github.com/withlang-dev/with/blob/61486f0/docs/spec/031_contract-language.md) does: which type wraps which handle, what releases it, which parameter holds a buffer's length, how a callback gets its data. Each statement is either proved from the library's source or recorded as a claim with a citation. Pointers nobody has described stay `unsafe`.

## A taste

A move in With looks like any other call:

```text
fn archive(xs: List[i32]):
    print(xs.len())

fn main:
    var xs = List.new()
    xs.push(1)
    archive(xs)
    archive(xs)      // error: xs was moved
```

In Nomen the mark is visible at the call, and the same mistake reports `Variable 'xs' used after mv` _(ran)_:

```nomen
var xs = List<int>()
xs.push(1)
archive(mv xs)
archive(mv xs)
```

## Worth adapting

**1. Let the two lock checks see through calls (small to medium).** Nomen makes locking the same thing twice an error, and warns about waiting under a lock. Both look only at code written directly inside the `with` block. This compiles with no warning, then hangs _(ran, AArch64 and C)_:

```nomen
func add = (Locked<List<int>> jobs) {
	with(jobs) (ref q) {
		q.push(1)
	}
}

pub func main = (Init init) {
	const jobs = Locked(List<int>())
	with(jobs) (ref q) {
		q.push(2)
		add(jobs)
	}
}
```

- For each function, infer two facts: may it wait, and which of its parameters does it lock? Join them over the calls it makes, and check them at calls inside `with`.
- Nothing is written in source and no function is coloured. Trait and closure calls would be "unknown" and stay silent. Relocking through a helper could start as a warning, because a helper may lock only on some paths.
- It touches `check_with_block.ts` and `utils/lock_parking.ts`; `utils/cancel_loops.ts` already walks callees. The same facts are the groundwork for `@no_wait` in [HALE.md](HALE.md) item 1.

**2. Blank moved values in audit builds (medium).** Under `--audit`, write zeros over a variable after `mv`, and have its cleanup report a value that should already be gone.

- This checks the move checker using something that doesn't share its code, like the kept bounds checks in [ZERO.md](ZERO.md) item 3. It would name the variable, where a plain double-free report names only an address. Release builds stay as they are.
- It touches both native backends, at each move and each cleanup point.

**3. A fixed shape for borrow errors (small to medium).** With's specification requires every borrow error to show where the borrow began, what broke it, where it is used later, and one way to fix it. [MK.md](MK.md) already suggests pointing at the mutation. The addition is the rule itself, which a test can enforce for each borrow error code.

**4. Ownership notes for `nomen bind` (part of a large item).** [SILK.md](SILK.md) item 2 proposes reading C headers. With shows the missing half: "freed by", "length is in" and "callback data is" cover most of what a header leaves out. Its registry reports contracts for thirty libraries, a useful sample of what such notes must express.

**5. Known failures that must stay failing (small).** A With test can be marked with an open issue number. It may fail, but if it passes the run fails until the mark is removed. Nomen's `test/spec/` gaps are ordinary failing tests, so a red run doesn't say whether the failure is new. Vitest's `test.fails` gives the same behaviour.

## Not worth adapting

- **Moves with no mark at the call.** Nomen's `mv` is better for the reader.
- **Shorter code through implicit rules:** bare field names, mixed-type arithmetic, scripts without `main`. Each hides something Nomen shows.
- **Bundling Clang and LLVM.** That is how the C support works, at the price of a very large toolchain.

## Evidence and gaps

- Read: the README, parts of the specification (ownership, borrowing, concurrency, contracts), the 1.0 checklist, the v0.16.1 release notes, and the debug allocator and acceptance test pages. Nothing was built or run, and the With example above is mine, written from its documentation.
- An open issue ([#4036](https://github.com/withlang-dev/with/issues/4036)) reports that a one-line program takes 0.4 s to compile, most of it checking.
- On Nomen: waiting inside a helper called under a lock also gives no warning, while the same `receive()` written directly does _(ran)_. The runtime deadlock detector didn't report the hang above within 60 seconds.
