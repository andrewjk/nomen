# Janus

Janus is a systems language with Python-like block syntax (`do … end`), split into _profiles_: `:core`, `:script`, `:service` (nurseries and channels), `:cluster` (actors and supervision), `:compute` and `:sovereign` (security). A file picks a profile, which decides which features it may use. It aims at people reading code that agents write. It compiles through LLVM to native code, plus a JIT for scripts. It calls itself alpha; native execution is qualified only on Linux x86-64.

[Repo](https://git.sovereign-society.org/janus/janus-lang) ([GitHub copy](https://github.com/janus-lang/janus), not updated since February 2026) · [site](https://janus-lang.org) · creation date not published by the clone (its oldest dated design pages are from October 2025), last commit 2026-12-24 · own licence family (LCL / LSL / LUL 1.0) · written in Zig · version 2026.8.3-alpha · read at `59a6c04`

## How it differs from Nomen

| Area           | Janus                                                                          | Nomen                                                     |
| -------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------- |
| Memory         | Explicit allocators, regions, `defer`; ownership annotations checked in places | Ownership and `#destroy` everywhere; no visible allocator |
| Raw pointers   | `*T` in ordinary code; "safety:" comments state the contract                   | System library only                                       |
| Bounds         | Checked at run time in every profile and build                                 | `.at(i)` proved at compile time                           |
| Overflow       | Plain operators trap; `+%` wraps                                               | Wraps silently                                            |
| Errors         | `!T`, `fail`, `catch`, `?`                                                     | `T ! E`, `!`, `!!`, `try / catch`                         |
| Nursery        | `nursery do … end`; the first failure cancels the siblings                     | `async { }`; a failure stays in that task's result        |
| Cancellation   | A `CancelToken` value passed by hand, plus nursery cancellation in the runtime | Ambient; `Task.check_cancelled()!`                        |
| Function kinds | `async func` and `await` exist                                                 | No colouring                                              |
| Effects        | Three checked header pledges; `!{IO, Alloc}` rows on signatures                | Field effects only                                        |
| OS sandbox     | `std.os.pledge`: seccomp and Landlock on Linux, `pledge(2)` on OpenBSD         | None                                                      |
| Tooling        | Queryable syntax database, `janus migrate`, many lints                         | Language server, formatter fixes, `--trace`               |

**Concurrency is close to ours, with one real difference.** Both have nurseries that can't leak tasks and coroutines over a work-stealing pool. Janus chose fail-fast: the first child to fail claims the nursery's error and cancels the rest ([`nursery.zig`](https://git.sovereign-society.org/janus/janus-lang/src/branch/unstable/runtime/scheduler/nursery.zig)). Nomen decided the opposite in docs/ASYNC.md, because re-raising at the closing brace hides where an error is handled. That page leaves an opt-in mode open, and BLOOD.md lists the same idea. Janus is one more vote for the option, not for the default.

**The security model is less finished than the README suggests.** The README says there is no ambient authority and that capabilities are enforced. Capability tokens are ordinary structs, and a program can make one by calling `caps.unsafe_forge_cluster_local_cap()`, as [its own test does](https://git.sovereign-society.org/janus/janus-lang/src/branch/unstable/tests/cluster_capability_smoke.jan). The [pledge manual page](https://git.sovereign-society.org/janus/janus-lang/src/branch/unstable/docs/manual/pledge-name-admission.md) is candid: recognising a promise name proves nothing about transitive effects, and runtime enforcement is "unqualified".

## A taste

Adapted from the compiler's test fixtures. The function promises two things and the build fails if it can't prove them:

```janus
func add(a: i64, b: i64) -> i64
    pledge no_alloc
    pledge no_blocking
do
    return a +% b
end
```

## Worth adapting

**1. Two different failures for an unproved promise (small, once promises exist).** This is the same feature as item 1 in [HALE.md](HALE.md), found separately, so treat that as the main write-up. Janus adds two good details, both visible in its [enforcement tests](https://git.sovereign-society.org/janus/janus-lang/src/branch/unstable/compiler/qtjir/axis_verdicts/tests/pledge_enforcement.sh):

- "Disproved" and "can't be established" are separate errors. The first walks down to the line that allocates. The second names the call it couldn't see into, such as a foreign function. Under Nomen's stable error codes these would be two codes with two fixes.
- It offers only the three promises it can check (`no_alloc`, `no_blocking`, `total`). Other names in its spec, such as `no_panic` and `deterministic`, are rejected as unsupported instead of being accepted and ignored.

**2. Wipe secrets from memory (small to medium).** Janus recently changed key generation to [write into the caller's record](https://git.sovereign-society.org/janus/janus-lang/src/branch/unstable/CHANGELOG.md), because returning the key left copies on the stack that nobody could clear. Nomen has a wider version of the problem: `Ed25519.sign` and `ChaCha20Poly1305.seal` take keys as `view string`, `Ed25519` returns signatures and keys as strings, and nothing in `core/System/Crypto` clears memory.

- _In Nomen:_ a `mv struct SecretBytes` whose `#destroy` overwrites its buffer before freeing it. Moves already prevent stray copies, which is the part Janus can't guarantee. `SecureRandom`, `Scrypt.derive` and `Console.read_password` would return it, and the ciphers would take it.
- _Cost and conflicts:_ the overwrite must be one the C optimiser can't remove. Intermediate state in the cipher code needs the same treatment. `Crypto` is young, so a breaking change is cheaper now than later. FOLLOWUP.md's "Crypto residuals" doesn't mention this.

**3. Let a program drop its own rights (medium, Linux only at first).** `std.os.pledge` narrows what the process may do from that point on, for example "no network, read only this folder". It comes in pairs: `pledge` fails if the kernel can't enforce it, and `pledge_best_effort` carries on.

- _In Nomen:_ a `System::Process` call such as `Process.restrict(read = ["./data"], network = false)`, returning `! ProcessError`.
- _Why:_ it covers what BLOOD.md item 5 can't. A static capability list stops at a `foreign func`; the kernel doesn't.
- _Against:_ the coroutine runtime creates threads, pollers and timers on demand, so the filter must cover all threads and allow what the runtime needs. macOS has no supported equivalent, and it is Nomen's main platform. Worth it only when someone deploys Nomen servers on Linux.

**4. Rename by import, not by text (medium).** `janus migrate` rewrites code after a library rename. It edits a name only where the file's imports tie it to the library function, and lists the places it couldn't decide. Nomen makes breaking changes often (`!Fix`), and the checker already resolves every name, so a `nomen format`-style fixer driven by a rename table is feasible. It isn't urgent while there are few packages.

## Not worth adapting

- **Profiles.** Six dialects mean a library must say which ones it supports, and features move between them.
- **Allocator parameters and raw pointers in user code.** Against Nomen's design.
- **Cancel tokens passed by hand.** docs/ASYNC.md rejects this, and Nomen's checked `Cancelled` is stronger.
- **Actors, grains and supervisors as syntax.** docs/ASYNC.md prefers a library pattern first. One detail is useful for ULTRA.md item 6: Janus warns when a supervisor restarts a child after a deterministic failure, since it will fail again. A `Task.retry` should let the caller say which errors are worth retrying.
- **Runtime capability tokens.** Every signature grows a parameter, and here they can be forged.

## Evidence and gaps

- Read: README, changelog (start), known issues, nursery design, scheduler README and `nursery.zig` (start), pledge sources and tests, slice-safety and checked-execution specs, RFC-021, `cancel.jan`. Nothing was built or run.
- Many documents describe plans as if finished. The nursery design is marked "pre-implementation" and says the compiler inserts cancellation checks at loop boundaries. I found no confirmation that it does.
- `docs/design/SERVICE-ASYNC-CODEGEN.md` (March 2026) says nursery, spawn and channels parsed but did not run concurrently. The README now calls `:service` complete. The scheduler code is substantial, but I did not verify the compiler's use of it.
- The effect rows (`!{IO}`) are parsed and [ignored when generating code](https://git.sovereign-society.org/janus/janus-lang/src/branch/unstable/tests/regression/probe_effect_row_noop_2026_06_07.jan). I did not establish how strictly the checker compares them with the body.
- The signed-bundle, distributed actor and `:compute` features are marked as work in progress.
