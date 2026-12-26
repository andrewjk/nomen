# Kova

Kova is a systems language "for agents to write and humans to read". It has single ownership with borrow checking and no lifetime annotations, errors as `T!E`, and structured concurrency with no `async`/`await`. Input and output need a capability value, `io`, passed as an ordinary parameter. The compiler is written in Kova and has its own backend and linker. It targets Linux (x86-64, arm64) and macOS (Apple silicon), and is declared experimental. Of the languages in this group, its goals are the closest to Nomen's.

[Repo](https://github.com/kovalang-org/kova) · [site](https://kovalang.org) · 17 stars · created 2026-12-09, last commit 2026-12-25 · Apache-2.0 with the LLVM exception · written in Kova · read at `304bc5a`

## How it differs from Nomen

| Area           | Kova                                                                      | Nomen                                                         |
| -------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------- |
| I/O permission | A call with no `io` argument does no real I/O, except cleanup and C calls | Any function may do I/O                                       |
| Starting tasks | `taskgroup (io, limit: 8) { … spawn f(x) }`                               | `async(timeout = …) { Coroutine(f(x)).start() }`, or `Thread` |
| Task results   | Written to a place declared outside the block, at the `}`, in spawn order | A `Task<T>` read with `result()` inside the block             |
| Failure        | `try spawn` cancels the siblings and returns the error                    | The error stays in the task's result                          |
| Detached tasks | None                                                                      | `.detach()` for daemons                                       |
| Cancellation   | Through the `io` a task was given; `io.within(5s)`, `io.until(stop)`      | Ambient, follows the task tree; `Task.check_cancelled()!`     |
| Channels       | Two ends; closes when the last sender is dropped; bounded only            | One `Channel<T>`, closed by calling `close()`; bounded or not |
| Shared state   | `lock mut m { … }`                                                        | `with` on a `Locked<T>`                                       |
| Tests          | Simulated disk, network, clock and task order, replayed from a seed       | Real everything                                               |
| Local types    | The checker writes most of them into the source                           | Inferred types preferred, redundant ones removed              |

**The `io` parameter is the design's centre.** It is permission to do I/O, the scheduler choice, the cancellation token and the deadline in one value. That is why a test can swap in a simulated world, and why a timeout reads `client.send(request, io.within(5s))`. The price is a parameter on every function that touches the outside, plus rules to keep it honest: it can't be stored in a struct, returned, or captured by a lambda. This is function colouring by argument. Nomen's docs reject colouring, and Nomen gets cancellation without it.

**Results belong to the block, not to a handle.** `total += spawn sum(part)` adds at the closing brace, in spawn order, or not at all if a `try` task failed. There is no handle to forget, so Nomen's "kept `Task` whose error was never read" abort has no counterpart. The cost is that nothing can use a result before the brace.

## A taste

```rust
fn fetch_all(urls: []String, client: http::Client, io: std::Io) List<Page>!std::IoError {
    var pages = List<Page>.new()
    taskgroup (io, limit: 8) {
        for url in urls {
            pages->push(try spawn fetch(url, client, io))
        }
    }
    return pages
}
```

`.` reads and `->` changes the receiver. `try` marks the one place an error can leave.

## Worth adapting

**1. Catch the receive loop that can never end (small to medium).** The commonest channel bug is a forgotten `close()`. Kova rejects a `receive` while the same function still holds a sender, and the error says which sender and how to close it ([the test cases](https://github.com/kovalang-org/kova/blob/main/tests/cases/concurrency/err_receive_held_ends/expected.txt)). I tried the Nomen version:

```nomen
var c = Channel<int>()
c.send(1)
for v of c {
	Console.write_line("\{v}")
}
```

It compiles with no warning about the loop. Run from `main`, it hung until I stopped it after 60 seconds: a non-fiber thread blocked in `Channel.receive` is the known blind spot in docs/ASYNC.md, "Deadlock detection". The same mistake inside a coroutine is caught, with a good wait-graph message. Two separate steps:

- _A warning_ when `for v of ch` runs on a channel created in the same function, and the channel is neither closed there nor passed to anything that could close it. This is the certain case only, so no false alarms.
- _Let the detector see the main thread._ A wait in `Channel.receive` on a non-fiber thread could register like the nursery join does. That removes the most common form of the blind spot.

Splitting `Channel` into two ends that close on drop would fix the cause, but it breaks every use of channels. The warning gets most of the value.

**2. Know what people from other languages type (small).** Kova recognises foreign names and answers with the Kova call; `goroutine` finds the concurrency page in `kova doc`. Nomen today says only this for `println(s)`, `Console.log(s)` and `s.length()`:

```
Error: Function not found: println
```

A small table in the checker, consulted only after a lookup has already failed, could add "use `Console.write_line`". It can't reject a valid program. Add the nearest real names by spelling, at most three, as Kova does. Agents benefit most, since they guess from other languages. The entries should come from real failures, which is what ULTRA.md item 3 (measuring how well agents write Nomen) would collect.

**3. Apply every suggested fix in the test suite (small).** Kova's expected-output files end with lines such as `fix of main.kova:15:27 [receive-holds-sender]: clean`: the runner applies the edit and checks the result. A suggestion that doesn't compile is a failing test. Nomen's quick fixes are tested one by one in a few files (`test/mv.test.ts`, `test/ref_1.test.ts`). A shared helper that applies any `quick_fix` attached to an expected error and compiles the result would cover all of them, and it is needed before the `nomen check --fix` proposed in [SUMMARY.md](SUMMARY.md) (item 10).

**4. Shutdown signals as cancellation (small to medium).** `std::Stop.on([Interrupt, Terminate], io)` gives a stop that ends any wait joined to it. Nomen's `Signal` covers only Ctrl-C, and the program has to poll `Signal.interrupted()`; its own docs note that a waiting read keeps waiting. Nomen already has the harder half, cancellation that wakes parked waits. What is missing is the link:

```nomen
Signal.cancel_on_stop()      // proposed: SIGINT and SIGTERM cancel the main task tree
```

After that, `HttpServer.accept` returns `.cancelled`, handlers finish or stop at their next check, and `#destroy` runs. SIGTERM matters as much as Ctrl-C, because it is what service managers and containers send. The handler may only set a flag or write to a pipe the scheduler watches. A second signal should end the program at once.

**Already on the list.** `limit: n` and failure cancelling the siblings are both in BLOOD.md, "Smaller ideas"; Kova is another vote for each. Kova's detail worth copying is that extra spawns queue and `spawn` itself never waits, so a loop that spawns into a channel drained below it can't deadlock. Part of the second already works in Nomen: leaving the block early with `!` cancelled a sleeping sibling in 1 ms when I tried it. The gap is a failure in a task nobody is waiting on yet. The simulated world is BLOOD.md item 2, and reusing passed tests is item 7; Kova keys a pass on the compiled bytes the test can reach, which is finer than a hash of `src/`.

## Not worth adapting

- **`io` as a parameter.** It is colouring, as above. The useful question it answers, "can this dependency reach the network?", has a cheaper answer in BLOOD.md item 5.
- **`->` for calls that change the receiver.** Nomen shows this in the signature (`ref self`) and in the editor.
- **Types written into the source by the checker.** The opposite of Nomen's rule, and settled.
- **One form per job, enforced as errors.** Kova makes `return f()` an error where `return try f()` is meant. Nomen's formatter and warnings do this without failing the build.
- **Only bounded channels, and no way to wait on several.** `ChannelSet` is better than sending everything through one enum.

## Evidence and gaps

- Read: README, the design files on concurrency, effects, memory (start), tooling (start) and compiler builds (start), the user guides for tests, errors and concurrency, two compile-error cases for channels, and the benchmark method page. Nothing was built or run. The Nomen programs above were run with this worktree's compiler on AArch64.
- The README reports release builds that beat C in three programs and compile about 19 to 40 times faster than the C versions. The [method page](https://github.com/kovalang-org/kova/blob/main/bench/build_vs_run/README.md) compares different projects that do the same job (kjq against jq), on one machine, with Kova's entries written by the Kova project. Read it as "these programs are fast", not as a language comparison.
- The repo is two weeks old and very large (about 15,000 files). Much of the design text argues from "dry runs" with agents, whose programs and logs it says aren't published.
- The design files admit the remaining holes: a sender held by another function still hangs a receive, locks taken in opposite orders hang outside the simulation, and nothing stops waiting on a channel while holding a lock. Nomen warns about the last one.
