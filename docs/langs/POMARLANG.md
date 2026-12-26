# Pomar

Pomar (the repository is `pomarlang`) is a small C-like language for games, tools and WebAssembly, written to be read and edited by both people and agents. It shares two of Nomen's instincts, marking mutation at the call site and tracking who owns a resource, and then makes the opposite choice about memory: nothing is freed implicitly, every allocation names an arena or heap, and stale pointers are the programmer's problem. It targets Linux, macOS, Windows, WebAssembly, the web and Android. Debug builds use the author's own backend; release builds go through C. It calls itself an early public release and expects library changes before 1.0.

[Repo](https://github.com/bbodi/pomarlang) · [site](https://bbodi.github.io/pomarlang/) · 82 stars · created 2026-11-02, last push 2026-12-18 · Zlib · compiler in C · read at `29f4d3b` (v0.1.2)

## How it differs from Nomen

| Area                     | Pomar                                                         | Nomen                                        |
| ------------------------ | ------------------------------------------------------------- | -------------------------------------------- |
| Cleanup                  | None is implicit; an `own` value must be passed on every path | `#destroy` at the end of the scope           |
| Allocation               | Every allocating call takes an allocator with a fixed cap     | `malloc`, freed by its owner                 |
| Use after free           | Not prevented; debug builds trap many cases                   | Compile error, apart from known gaps         |
| Mutation at the call     | Marked everywhere, receivers included: `mut xs.sort()`        | `ref` on arguments; `xs.push(1)` has no mark |
| Bounds, overflow         | Checked at run time, kept in release                          | Bounds proved; integers wrap                 |
| Errors                   | <code>T &#124; E</code>, must be handled                      | `T ! E`, must be handled                     |
| Data races               | Unchecked                                                     | `Sendable`, `Locked`                         |
| Asking the OS for memory | Marked `#alloc`, in every caller too                          | Not visible                                  |

### Resources: no destructor, so every exit is written out

An `own struct` is _linear_: it must be used up exactly once. Scope end, reassignment and panics never clean it up. If a path forgets, the compiler reports that the value wasn't consumed before the return, or that one branch consumed it and the other didn't.

The [checker](https://github.com/bbodi/pomarlang/blob/29f4d3b/doc/spec/ownership.md) is simple. It keeps one "still owned" bit for each binding and field path, branches must agree where they meet, and a loop must leave the bits as it found them. There is no fixed-point analysis. An `own` value can't be moved out through a pointer or an index; it has to be swapped, popped or drained.

The cost shows in the project's [own example](https://github.com/bbodi/pomarlang/blob/29f4d3b/examples/03_arenas_and_own.pmr). A function that opens one file and one scratch scope writes the pair of cleanup calls on the failure path and again on the success path. Pomar considers that a benefit, because the order of cleanup is visible. Nomen's `!` with `#destroy` needs neither copy.

### Memory: caps and traps in place of proof

A `Slice` or pointer into an arena may outlive the arena's reset. The compiler rejects only the direct case, a pointer to a local escaping its function. [Debug builds](https://github.com/bbodi/pomarlang/blob/29f4d3b/doc/spec/memory.md) do something more unusual: they record where pointers are stored, and when memory dies they overwrite those stored pointers with addresses that trap. A later read then reports three places: the read, where the pointer was stored, and where the memory was freed. Release builds have none of this, and WebAssembly gets only a fill pattern.

Nomen's approach is stronger wherever it works. Pomar's is relevant to the shapes Nomen still accepts by mistake (FOLLOWUP.md, "Views that outlive their data").

### Mutation: the rule is about the reader

Pomar promises that an unmarked call `f(x)` changes nothing reachable from `x`, apart from thread primitives. Nomen can't say that, because a method's receiver is unmarked. The language server also tags every mutation and allocation, so an editor can colour them.

## A taste

Counting words, adapted from the example above:

```text
fn count_words(allocator: *mut mem::Allocator, path: Str) -> int | os::FsError {
    let own file = os::File.open(path) orelse return
    let raw = mut file.read_all(mut allocator) orelse err {
        os::close(own file)
        return err
    }
    os::close(own file)
    ...
}
```

The Nomen version has no allocator and no `close`:

```nomen
func count_words = (string path, out int) {
	const text = File.read_all(path) !! return -1
	var words = 0
	for word of text.split(" ") {
		if word.length > 0 {
			words += 1
		}
	}
	return words
}
```

## Worth adapting

**1. Show the values inside a failed assertion (small to medium).** `assert((a + b) == 12)` prints the value of `a + b`, of `a` and of `b`, each as it was when evaluated. Parts skipped by `&&` are listed as not evaluated.

- [POLAR.md](POLAR.md) item 1 and [SWEAT.md](SWEAT.md) item 4 propose `t.equal(actual, expected)`, a library method. This goes further: existing tests improve without being rewritten, and it covers `<`, `&&` and method calls.
- In Nomen, the compiler would rewrite `t.expect(cond, message)` in test builds, saving each `Stringable` part of `cond` in a temporary and printing them on failure. The syntax doesn't change.
- Order of evaluation, short-circuiting and moved parts need care. Start with comparisons of plain values and strings.

**2. Colour mutating calls in the editor (small).** This gets the benefit of `mut xs.sort()` with no new syntax. Nomen's checker knows which methods take `ref self`, but the language server doesn't offer semantic tokens (the protocol's way to colour by meaning). Adding them with a `modification` modifier on `ref self` calls and assignments would make `xs.push(1)` stand out from `xs.length`. It touches `lsp/src/server.ts` and `features.ts`.

**3. Text parameters that don't build a string (medium).** A `#text` parameter receives an interpolated literal as pieces and writes them straight to the output, so logging allocates nothing. Such a parameter can't be stored or returned.

- In Nomen, `Console.write_line("row \{i} of \{i + 1}")` allocates one string per call; `--trace` counted 100 allocations for 100 calls _(ran)_.
- The least intrusive form is an optimisation inside the compiler: when a literal is passed directly to a known writer (`Console`, a string builder), emit one write per piece. A public parameter kind can wait until a library needs it.

**4. Evidence for values that must be finished (no new work).** [KORU.md](KORU.md) item 1 proposes `checked mv struct`. Pomar shows that the check can be cheap, and what it costs as the default: cleanup repeated on every early return. Keep `#destroy` as the norm, and use the checked form only where finishing can fail or has a choice, such as commit or roll back.

**5. Look up functions by type (small).** `pomar api std File` finds the type, then lists what creates it, takes it and returns it. `nomen docs` could offer the same, and agents would use it most.

## Not worth adapting

- **An allocator argument on every call.** It pays for control most Nomen programs don't need, and an arena's lifetime isn't checked.
- **Recording every stored pointer in debug builds.** The three-part report is excellent, but a sanitizer run ([WEIR.md](WEIR.md)) finds the same reads with far less work. Reconsider if its reports prove hard to act on.
- **`#alloc` on every caller.** This is a function colour. An opt-in promise ([HALE.md](HALE.md) item 1) covers the need.
- **Run-time bounds checks in place of proofs.** They belong only in the debug build that SUMMARY.md already lists.

## Evidence and gaps

- Read: the README, the guide, the specification's chapters on ownership, memory, mutation, threads and errors, two examples, the lint source, and the names of the compile-error tests. Nothing was built or run.
- Its README reports a debug build of 50,000 generated lines in about 48 ms on a 24-core Linux machine. I haven't checked this.
- The public history is three commits by one person, so its age and stability are hard to judge. Open issues include a linker failure on Apple Silicon ([#7](https://github.com/bbodi/pomarlang/issues/7)) and a line starting with `-` or `&` silently becoming its own statement ([#5](https://github.com/bbodi/pomarlang/issues/5)).
- The Nomen example and the allocation count were run on the AArch64 backend.
