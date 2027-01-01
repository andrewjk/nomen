# Async / Concurrency Design

> **The design, as it was made for 0.19.** The files and tests that this names were those of a compiler in TypeScript, and are
> gone. [SPEC.md](../SPEC.md) says what the language does now, and the compiler is in [`compiler/`](../compiler/README.md).

Documents the concurrency model as shipped and the open questions remaining.
For the user-facing contract, see SPEC.md's "Concurrency" section; for the
closure machinery the spawn seam is built on, see [CLOSURE.md](CLOSURE.md).

## Implementation status

Shipped on both the C and aarch64 backends (Mutex, Task, Channel all have
aarch64 raw-asm arms (selected by the `#if META.arch` fold); the `Spawnable` construction and `async` build
phases emit aarch64 assembly + C companion, and the launch methods are
library code with raw bodies). End-to-end usable for concurrency on both
targets.

- **`Sendable` trait** — marker, enforced on every spawn arg and every value
  moved into an `async` block. Primitives are always Sendable; structs
  auto-derive it when every field is Sendable (recursive), or opt in with
  `: Sendable`. A trait-typed value is NOT Sendable — a trait handle cannot
  cross a task boundary (move the concrete struct instead, or mediate the
  share through `Mutex` / `Channel` / `Atomic<T>`).
- **`Task<T>`** — generic, heap-allocated (with `#destroy` cleanup),
  pthread-backed handle parameterised by the spawned function's return type. Methods: `wait()` (idempotent), `result()` (blocks, moves the value out —
  a `mv out T ! Cancelled`, failing with `.cancelled` when the waiter is
  cancelled first; a fallible task's own errors join `Cancelled` in one set, so a fat string result arrives whole and an unconsumed one
  is freed by destroy), `result_uint64()` (deprecated — warns, use
  `result()`), `is_done()` (never blocks — the poll that lets an event loop
  notice a finished task without parking the UI thread; see `demos/async`),
  `cancel()`, `current_cancelled()` (static, thread-local), `check_cancelled()`
  (static, `! Cancelled`), `sleep_ms(ms)` (static, `! Cancelled`: `Time.sleep_ms`
  that fails once the task is cancelled).
  Monomorphized per instantiation (e.g. `Task_uint64`).
- **`Mutex`** — an atomic lock word with wait lists (not a pthread mutex: a
  holder that parks can resume and unlock on another worker; see
  `src/build_common/fiber_mutex.ts`); `#destroy` releases the resource. An
  **mv struct** (STRUCT_PLAN_3 Phase R tranche 3 — the shape menu: the
  handle field makes it movable, `#destroy` closes what the handle names). In
  cooperative mode a fiber try-locks and yields (the holder runs on the same
  thread); in the threaded model a fiber parks on the mutex's wait list
  instead of blocking its worker — unlock wakes the waiters. A cancelled
  waiter keeps waiting (returning without the lock would be unsound) and
  observes the cancel flag at its next checkpoint after acquiring.
  `with(mu) { … }` holds it for a block: the parser lowers the block to a
  `MutexHold` guard (`Mutex.hold()`) whose `#destroy` unlocks, so every exit
  releases it.
- **`Locked<T>`** — a `Mutex` plus the value it guards, stored in a one-slot
  `Buffer<T>`. `with(x) (ref v) { … }` holds the lock and binds `v` as a
  slot `ref` to the value (the element-borrow path, `is_with_slot`); the JS
  backend lowers it to a `{ value }` cell and no lock.
- **`Channel<T>`** — typed blocking FIFO queue, unbounded (`Channel<T>()`)
  or bounded (`Channel<T>(n)`: a full channel's `send` parks a coroutine on
  `send_waiters` / blocks a thread on `not_full_cv` until a receive or close
  makes room) (`send` / `receive`, checked
  against `T`: a number type, `bool`, `char`, an enum, `string`, a
  struct, an array, a nullable or a `Box<T>`; a string, enum or plain struct
  is copied in and moved out, a `mv` struct or a `Box` moves in and out, and
  an undelivered one is destroyed by the drain). An **mv struct**
  (Phase R tranche 3 — handle/counter fields, movable, `#destroy` drains).
  Fibers do not block on
  it: an empty `receive` parks the fiber on the channel's wait list
  (park-before-signal under the channel's mutex) and `send` wakes the parked
  receivers; other contexts still block on the condvar. `receive` returns
  `T ! ChannelError`: `.closed` once the sender has called `close()` and
  the queue is drained (buffered values still arrive first), `.cancelled`
  when a cancelled coroutine was waiting on an empty channel. `close()`
  wakes every waiter; a `send` after it aborts (close is the sending side's
  "done"). `for v of ch` drains until closed (checker desugar to a
  `while true` + `!! break` receive, `check_for_loop_node.ts`). On the JS backend (no scheduler) an empty channel reads as
  closed.
- **`ChannelSet`** — waits on several channels (`core/System/ChannelSet.nm`,
  runtime in `src/build_common/channel_set_runtime.ts`): `ch.add_to(set)`
  registers a channel, `set.wait()` returns the index of one holding a
  message (`int ! ChannelError`). While waiting, the set links itself into
  each open, empty channel's `selects` list; a send or close there signals
  it (channel mutex, then set mutex). `set.wait_for(ms)` adds a deadline
  (`int ! ChannelTimeoutError`): a thread waits in slices of at most 100ms
  up to it; a coroutine parks with a `nomen_timer` on its stack, kept in a
  binary min-heap of deadlines (O(log n) to add, cancel or fire), which a
  lazily started timer thread fires by unlinking the coroutine from the
  wait list and scheduling it. `Time.sleep_ms` parks the same way. Pending timers keep the deadlock detector
  quiet. `ch.receive_for(ms)` is the one-channel form: it parks on the
  channel's own wait list with the same timer (`__nomen_channel_take_for`).
- **`Process` / `ChildProcess`** — child-process waits park a coroutine
  (`core/System/ProcessOs.nm`). The parent's pipe ends are non-blocking and
  every read, write and wait goes through the netpoller, as Tcp's do.
  `wait_output` drains both streams by parking on one descriptor that stands
  for them (a kqueue, an epoll set on Linux), and `wait` parks on the child's
  exit (a kqueue `EVFILT_PROC`, a pidfd on Linux; before Linux 5.3 it falls
  back to a blocking `waitpid`). On a thread the same waits block in poll().
  A cancelled wait fails with `ProcessError.cancelled`; `output` and `status`
  own their child and kill and reap it first, while a `spawn`ed child keeps
  running.
- **`Thread`** — the thread spawnable (`core/System/Thread.nm`), a plain
  library mv struct (STRUCT_PLAN_3 Phase R tranche 2 — the shape menu:
  handle fields only) whose launch surface is real methods, not compiler
  dispatch.
  `Thread(fn(args)).start()` is a statement (fire-and-forget) or expression
  yielding `Task<T>`; the arguments are evaluated EAGERLY, at the
  construction. The construction is a real, storable value:
  `var t = Thread(work(n))` binds the arguments now and `t.start()` runs
  later — and destroying an unstarted value is a programming error that its
  `#destroy` reports and aborts on (must-start). Tasks run on a global
  worker pool. `.start()`'s body drives the runtime through the packed
  handles the construction stored on the instance (submit, register with the
  captured nursery, build the `Task<T>` through `Task`'s internal `#init`)
  and transfers the handles out, so a started value's `#destroy` is a no-op;
  a statement-form `.start()` is the same call — the discarded `Task` is a
  hoisted temporary destroyed at scope exit, releasing its share of the
  future's references.
  `Thread(fn(args)).detach()` is the daemon form: the call runs on its own
  dedicated pthread (never a pool worker), nobody joins it, and process exit
  kills it mid-execution by design — see "Daemon tasks" below.
- **`async { ... }`** — nursery block. Waits on every spawned task at scope
  exit. The join runs before block-scoped locals are destroyed, so a running
  task can safely hold pointers to nursery-local values. Registration is
  **lexical at construction**: a `Thread`/`Coroutine` built inside the block
  captures the block's tracking-slot pointers in its own fields, and
  `.start()` registers the future from the stored pointers — the deferred
  call belongs to the scope that CREATED it, not wherever the launch happens,
  and registration works through an indirect (e.g. trait-typed) receiver.
- **`Coroutine`** — stackful coroutines over the worker pool
  (`core/System/Coroutine.nm`). `Coroutine(fn(args)).start()` returns the same
  `Task<T>` handle as a thread spawn, but the call runs on a 1 MB
  coroutine stack (`Coroutine.set_stack_size` before the first spawn; mmap'd
  with `MAP_NORESERVE`, so only touched pages use memory — measured at one
  16 KB page per idle coroutine on Apple Silicon, whatever the size — and
  above a 64 KB `PROT_NONE` guard region, so an
  overflow faults and a SIGSEGV/SIGBUS handler on a per-thread alternate
  signal stack reports "coroutine stack overflow" and exits with code 134 —
  `src/build_common/fiber_stack_guard.ts`); a fiber that waits (`Task.result`/`wait`) **parks** —
  freeing its worker — and the completion wakes it (park-before-signal under
  the future's mutex, kept in a per-future waiter list; the resumer frees
  the stack at DONE). Freed stacks go to a 64-entry cache the next spawn
  takes from, skipping mmap/mprotect/munmap. Guards are budgeted: each
  guarded stack is two kernel mappings, and Linux caps a process at
  `vm.max_map_count` (65530 by default), so on Linux the budget is half of
  what that limit leaves after a reserve (about 28k stacks by default;
  unlimited elsewhere, and `NOMEN_GUARDED_STACKS` overrides it). Past the
  budget, stacks come from unguarded slabs of 64 per mapping, laid out the
  same with the 64 KB gap left writable; a canary at each stack's lowest word
  is checked whenever the coroutine switches out, so an overflow is
  reported then ("coroutine stack overflow (on a stack without a guard
  page)"). The gap absorbs up to 64 KB of overrun, so the neighbouring stack
  survives that much; the canary keeps each slab stack's bottom page
  resident (one page more per coroutine). Freed slab stacks go to a free
  list and are madvise'd, never unmapped; everything below a cached
  stack's top 64 KB is madvise'd back first, so the cache pins at most
  4 MB however deep its last coroutines recursed. Like `Thread`, the
  construction is a storable value with must-start `#destroy`, `.start()` is a real method over the same
  seam, and `Coroutine.detach()` is the fire-and-forget form (launch and drop
  the handle). `Coroutine.yield()` yields cooperatively,
  and `Coroutine.is_coroutine()` reports fiber context. (`start_on(buf)`, a
  caller-provided stack, was removed — it ran on a heap stack anyway; see
  FOLLOWUP.md, "Caller-provided coroutine stacks".)
  `Coroutine.set_cooperative(true)` runs fibers on the
  calling thread and starts no worker threads: they execute at would-block
  waits or process exit (single-threaded/bare-metal mode). A fiber spawned
  in an `async` block is joined at block exit — the `Thread`/`Coroutine` forms
  share one future, Task, and nursery.
  Cancellation reaches parked fibers: `Task.cancel` (and the nursery
  timeout/race paths) set the flag and schedule the mv fiber, which
  resumes from whatever wait queue it was parked on and observes
  `Task.current_cancelled()` at its next checkpoint. Every time a worker
  resumes a fiber it restores that fiber's task-local cancel flag — a worker
  runs many tasks, so the trampoline's entry-time value cannot be relied on.
  Channel waits in non-fiber contexts poll the cancel flag in bounded
  slices, so a cancelled thread task's `receive` also returns the zero
  value.
- **Spawn arguments are owned by the task env** — string arguments are
  deep-copied at pack (the env destructor frees its copy), and mv
  value-struct arguments are copied and destroyed — a raw copy would alias
  the donor's heap fields and dangle at the donor's scope exit. On the C
  backend a mv value-struct arg is a malloc'd copy whose top-level
  string fields are strdup'd, then `<T>_destroy`ed and freed by the env
  destructor. Donors are copied, not moved (visibility unchanged);
  migrating the packing onto the capture machinery proper is the recorded
  "3e" migration (see CLOSURE.md). aarch64 staging passes one word per
  non-string arg: by-value struct args do not reach the env intact there —
  a pre-existing limitation. Trait-typed arguments are rejected (a trait
  handle is not Sendable). See [CLOSURE.md](CLOSURE.md) for the packing
  machinery.
- **The boundary moves, copies, or borrows — never shares a reference.**
  Moved arguments (a `mv T` parameter) take exclusive ownership; copied
  values (primitives, strings, plain-data structs) arrive independent;
  inside an `async` block a mv struct passed bare or a `view`-typed
  argument BORROWS (the join bounds the alias — see the lifetime rules in
  SPEC.md's "Concurrency"). Outside a nursery a mv struct cannot cross
  bare (no join to bound the borrow): spawn inside a block as a borrowed
  read, or move it in. A trait-typed value cannot cross at all — move the
  concrete struct, or mediate the share through `Mutex` / `Channel` (mv
  structs; Phase R tranche 3) or `Atomic<T>`.
- **Function-value constructions** — `Thread(() => work(base))` takes a
  zero-argument function value in place of the unevaluated call: the
  lambda's CAPTURES are the eager arguments (Sendable-validated; mv
  captures move into the task, which owns and disposes the closure). A
  func-typed binding handed to a construction is moved (use-after-move
  afterwards). Also accepted by a nursery's `.start(...)`. The task closure
  is a per-site ADAPTER over the given value — env: { user closure, result
  slot, cancel flag, future }; the code calls the value through the
  descriptor ABI and completes the future. String results are alias-checked
  against a literal's captured strings (transfer fresh, strdup an alias —
  balanced); an opaque moved closure duplicates and leaks the original on a
  string result (leak-never-dangle, bounded at one per run); boxed/trait/
  value-struct results skip the dispose (they may alias the env).
- **`Awaitable`** — the consumption-side trait (`core/System/Awaitable.nm`):
  park-flavored `func wait = (self)` — the receiver is a bare VALUE self
  (waiting parks on the future the handle names; it never mutates the
  handle), which makes the bare `Awaitable` parameter — the T3 stack-copy
  box, caller keeps ownership — the sanctioned dispatch form (Phase R
  tranche 2). `Task<T>` conforms, so a generic
  helper over `Awaitable` waits on any task — thread, fiber, or
  nursery-spawned. Must-start is deliberately not a trait rule; it is each
  spawnable's own `#destroy` contract.
- **`Spawnable<T>`** — the production-side trait
  (`core/System/Spawnable.nm`): `func start = (ref self, mv out Task<T>)`
  and `func detach = (ref self)`, both required. `Thread<T>` and `Coroutine<T>`
  conform (Coroutine's `detach` launches and drops the handle), and `Task<T>`
  conforms to `Awaitable` — so each type carries exactly one role: the
  spawnables are spawnable, the handle is awaitable. The split is
  deliberate: `Spawnable` produces an awaitable, `Awaitable` consumes one;
  merging them would force both roles onto every type (the self-handle
  mistake at the trait level). `Spawnable` is generic because `start`'s
  return type mentions `T`; `Awaitable` stays non-generic (`wait` does not).
  A generic helper over `Spawnable<T>` can `start` any spawnable type; the
  await half is guaranteed by the return type, so an author cannot forget it.
- **Extension: a user `Spawnable`** — the construction special
  form belongs to any type that conforms to `Spawnable<T>` (and writes no
  `#init`), not to the names `Thread`/`Coroutine` (see "The construction
  special form" below). A user type that conforms gains the `X(fn(args))`
  construction and packs
  the wrapped call's machinery into its own uint64 fields (`task` /
  `result_slot` / `cancel_flag` / `future` — the handles the `Task.*` seam's
  statics drive); its own launch methods consume them exactly like the
  library's, so it parks fibers, participates in deadlock detection, and
  frees like a library spawn. A heap-backed construction builds a heap
  instance;
  a mv struct's yields the inline value (same fields, written
  directly). No `#init` runs (the conformance suppresses the default): the construction is compiler-generated and the
  handles written directly, so field defaults stay zero-valid. Must-start is
  the type's own `#destroy` contract.
- **Runtime dependency is the library's own** — the concurrency runtime
  (pool, futures, fiber scheduler, netpoller, nursery tracking) is emitted
  into a build when any library method's raw `#arch` body references its
  `__nomen_*` symbols, keyed on body CONTENT, never on a type-name list;
  the async block's join loop pulls it unconditionally. Type-level
  dependencies are declared by the library files themselves (`import Task`
  in Thread.nm/Coroutine.nm rides the ordinary dependency extraction;
  `Sendable`/`Spawnable` come from the conformance lists). The one
  keyword-driven import left: `async` implies `Nursery`, because the
  capability binding is compiler syntax a token scan cannot see.
- **Unified `Task<T>` handle** — the future behind every spawn is
  reference-counted and shared between the trampoline, the returned Task, and
  the tracking nursery. Join-once semantics, so a Task captured inside a
  nursery is fully usable (explicit `wait()`/`result()`), and the nursery's
  join at block exit is a no-op if the user already joined.
- **Worker pool** — starts at a configurable size (default 4, via
  `Task.set_pool_size(n)` before the first spawn) and grows on demand up to 64 workers when every worker is busy, preventing deadlocks from nested
  spawns. Drains and joins all workers at process exit;
  `Task.shutdown_pool()` does this explicitly.
- **Coroutine scheduling** (`src/build_common/fiber_runqueue.ts`) — each
  worker owns a run queue. A coroutine woken by another one (a send, an
  unlock, a finished task) goes on the waker's worker queue and usually
  runs next on that thread, when the waker parks; a ping-pong pair stays on
  one thread instead of bouncing between cores. Spawns and wakes from
  outside a coroutine (main, a timer, the netpoller, cancellation) go on a
  global queue, which a worker checks after its own (and first, every 61st
  pick, so a busy worker cannot starve it). An idle worker steals half of a
  queue holding two or more coroutines. A lone queued coroutine is left for
  its owner unless the owner is stuck: one idle worker "watches" in 1 ms
  slices while coroutines are queued, and takes a lone coroutine whose
  owner has not moved on since its last look. So a coroutine woken by one
  that then computes for a long time waits about a millisecond, not until
  the computation ends. Idle workers are signalled only for surplus work or
  when no watcher is awake, which keeps a wake from costing a cross-thread
  handoff. A wake claims the coroutine with an atomic PARKED → READY
  exchange, so of several racing wakers (a send, a cancel, a timer) exactly
  one queues it.
- **Cancellation scopes** — `async(timeout = N)` where N is milliseconds.
  Deadline computed before the nursery body runs; `__nomen_future_timedwait()`
  uses `pthread_cond_timedwait` with an absolute deadline. On expiry,
  remaining tasks are cancelled (cancel_flag set) and then waited on to
  completion — unconditionally, because releasing a future under a still-
  running task would let the block exit free its resources beneath it
  (a Channel torn down under a still-blocked receiver). A task that never
  observes cancellation hangs its join instead: the documented
  kill-trampoline gap (see FOLLOWUP.md), a liveness hole, not a soundness
  one.
- **Racing tasks** — there is no race mode: `Task.race(a, b, ...)` combines
  started tasks into one that finishes with the first, cancelling the rest
  (`Task.any` with the first to succeed: a failed input wins only by
  finishing last — `race_any` in `race_runtime.ts`), and an `async` value (`const v = async { let Task.race(...) } !! d`) waits
  for it inside the block. The block's deadline also cancels its own waits
  (`__nomen_deadline_enter` gives the body a cancel cell that reads as
  cancelled once the deadline passes).
- **Scoped tasks** — a started `Task` is `AsyncScoped` (a marker trait in
  `core/System/AsyncScoped.nm`, derived through fields): `.start()` needs an
  enclosing `async` block (`main` is not implicitly async), and the value can't
  be assigned to a variable outside the block, returned out of it, or handed
  to a detached task. The checks are in `check_access_node.ts` (start),
  `check_assignment_node.ts`, `check_return_node.ts` and `spawn_region.ts`
  (detach); `is_sendable_type` rejects `AsyncScoped` types.
- **Nursery escape hatch** — a named `async` block (`async pool { }`) binds a
  `Nursery`-typed variable the caller passes with `ref`;
  `name.start(Thread(fn(args)))` spawns into that nursery. Config rides on
  the declaration: `async pool = Nursery(timeout = N) { }`.

## Foundations

Nomen's concurrency model is **structured concurrency via nurseries**, drawing on
https://vorpus.org/blog/notes-on-structured-concurrency-or-go-statement-considered-harmful/.

The fit with Nomen is clean because the invariants structured concurrency
requires are the ones Nomen already enforces:

- **Black-box control flow.** Every existing construct (if/while/for/func) has
  one arrow in, one arrow out. The nursery requires the same of concurrent
  splits.
- **Scope-bound cleanup.** `#destroy` + auto-free already guarantee "this
  resource is alive for exactly this block, then torn down." A nursery is the
  same idea applied to tasks.
- **`mv` ownership** (see MEMORY.md). The natural primitive for "transfer this
  value to a new owner (a task)" — already implemented, already checked.

The one responsibility the nursery keeps on the caller is liveness: the join at
the closing brace is unconditional, so code after the block cannot help a task
inside finish — a task waiting on a producer outside the block deadlocks
(receive inside the block, or pass the consumer in). Rust's `thread::scope`
carries the identical hazard; its docs resolve it the same way, with the
choreography inside the closure. At runtime, a total deadlock is caught by
the wait-graph detector (see "Deadlock detection" below).

## Daemon tasks

The one legitimate `std::thread::spawn` use case — a process-lifetime service
(log flusher, metrics loop, watchdog) that must NOT block exit — is the
daemon form:

```
Thread(flusher(out)).detach()
```

- **Its own pthread, never a pool worker** — a daemon that never returns
  cannot starve or pin the pool, and `__nomen_pool_shutdown` (the atexit
  join) never waits on it.
- **The std detached-thread contract**: nobody joins the daemon; process
  exit kills it mid-execution, by design. A daemon that must stop cleanly
  owns its own shutdown (a stop channel or flag), not process exit.
- **No handle, no future, no cancellation** — statement form only;
  `Task.current_cancelled()` is always false inside.
- **Detach owns its captures** (STRUCT_PLAN_3 N2/R4): a daemon has no join to
  bound a shared reference, so `.detach()` rejects every shared (non-`mv`)
  capture at the construction — Sendable or not (Sendable gates
  aliasability, not lifetime). Copyable/scalar/string/mv-struct arguments
  are packed by copy and fine; a `mv T` parameter takes ownership. The
  app-lifetime share — a daemon draining a channel main also holds — is
  spelled with the channel at the ROOT scope (globals are exempt:
  process lifetime). A construction stored in a variable and detached later
  is not flow-tracked (the chained form `Thread(fn(x)).detach()` is the
  enforced spelling).

This is the deliberate exception to structured concurrency, kept honest by
being explicit: `.start()` creates a bounded, joined task; `.detach()`
creates an unbounded one and says so at the call site.

## The construction special form: `Spawnable`

`Thread(fn(args))` is a **special form**: the argument is an _unevaluated
call_. The compiler resolves the function, evaluates and packs its arguments
eagerly, and defers the call into a per-site trampoline. A closure form also
exists — `Thread(() => work(n))`, whose captures become the eager arguments.

The form is spelled with an explicit marker: conformance to `Spawnable<T>`.
The compiler treats `X(...)` on a conforming type that writes no `#init` as
the special form; the conformance also suppresses the default `#init`, so the
type is not ordinarily constructible. The compiler matches the CONFORMANCE,
never a type's name: a user struct that happens to be named `Thread` does
not gain the sugar, and a user struct that conforms does. A conformer that
writes its own `#init` (a wrapper over a `Thread`) constructs ordinarily.
(Heap-backed constructions build a heap instance; mv-struct constructions
yield the inline value.) An earlier design marked the type with an empty
`#spawn` member instead; the conformance said the same thing twice, so the
member was dropped.

The design property this upholds:

> **The compiler may know a construct is special; it must not know a library
> type's name. Special forms are spelled with a marker the user can see.**

The construction takes no ordinary parameters. Its single argument is,
by syntax:

- a **deferred call** — `Thread(work(n))`: the arguments are evaluated and
  packed eagerly, the call runs later; or
- a **zero-argument function value** — `Thread(() => work(n))` (captures are
  the eager arguments), or a func-typed local (moved into the task).

Anything else — a plain value, or a lambda with parameters — is a compile
error anchored at the argument: `'Thread' expects a call or a
zero-argument function value (bind arguments in the lambda's captures)`.
Selection is by syntax, not overload resolution: the call form's argument is
not a value, so there is no type for an overload to match.

**Why the call form is kept** (not closure-only): eager argument evaluation
is semantics a closure cannot recover — `Thread(fetch(next_id()))` evaluates
`next_id()` at the spawn site and packs it, while
`Thread(() => fetch(next_id()))` runs it on the task (Go's `go f(x)` is
eager for the same reason; Rust/C#/Swift chose closures and force hoisting
into a `const`). And the direct-call trampoline stores a string result with
no aliasing question, where the closure path must reason about whether a
returned string aliases the closure env (the reason the opaque-closure form
leaks — see FOLLOWUP.md). A third historical reason — the closure form's
captures are moves, so it could not express the nursery's borrowed-class
exception — fell away when that exception was retired (see "Design
decisions").

## Design decisions (and the alternatives rejected)

The concurrency surface was reworked once, from compiler magic keyed on
library type names to the library-owned shape described above. The
decisions, with the paths not taken:

- **`Task<T>` stays the returned handle; `start` yields it.** A spawnable
  implements only `Spawnable<T>`; the handle supplies `Awaitable`, so the
  consumption half cannot be forgotten and each type carries one role.
  `Task<T>`'s `#init` is internal: `start` builds the handle through it,
  users cannot construct a bare handle that references no task.
  (`Task<T>` is a mv struct since Phase R tranche 2 — it moves, and
  its `#destroy` releases the future reference.)
  _Rejected:_ the self-handle shape (`Thread<T>` implementing both traits,
  `.start()` returning `self`) — one type, but it forces both roles onto
  every type and loses the guaranteed await surface.
- **`Spawnable<T>` is a separate trait, not rolled into `Awaitable`.** The
  two are duals — produce an awaitable, consume one — so merging would
  force both roles onto every type. Keeping the trait also documents the
  required methods instead of relying on magic method names.
- **Nursery registration is lexical at construction** — captured into the
  instance where the special form already knows the enclosing block, and
  registered by `.start()` from the stored pointers.
  _Rejected:_ **lexical at start** (the compiler injects registration at
  the `.start()` call site) — it breaks under trait dispatch, where the
  compiler sees a `Spawnable<T>` method rather than a concrete launch, so
  the task would silently escape the nursery. **Dynamic** (an ambient
  current-nursery read by `.start()`) — mechanically plain, but captures a
  helper's internal spawns and can turn a detached task into a joined one.
- **`Sendable` gates the boundary; trait handles cannot cross.** Structs
  auto-derive Sendable (every field Sendable, recursive) or opt in with
  `: Sendable`; primitives are always Sendable. A trait-typed value is not
  Sendable — a handle would alias an instance the task can neither own nor
  join-bound — so it is rejected outright; move the concrete struct
  instead. Two rules retired en route: the nursery-borrow exception (a
  non-Sendable class crossing as a join-bounded borrow inside
  `async { }`), and — with Phase R's class retirement — the shared
  class/trait reference argument itself (the surviving borrows are the
  mv-struct-bare and `view` shapes, which the join and the freeze bound).
  _Rejected:_ keeping the class borrow as an explicit unchecked
  convenience (a second marker trait) or keeping it silent — both preserve
  a second, quieter path across the boundary for the one case `Sendable`
  exists to police.
- **The generalized `Awaitable` construction sugar was removed.** An
  earlier design gave `X(fn(args))` to any class conforming to `Awaitable`
  carrying the four-field contract. It was dropped: its contract was a
  compile-time field layout rather than an interface (invisible coupling —
  exactly what the marker-based design removes), its only example
  re-derived `Thread`, and the plausible use (policy wrappers) is served by
  a plain struct conforming to `Awaitable` over a `Thread`. Extension is now
  explicit: conform to `Spawnable<T>`. _Downside accepted:_ a user
  `Spawnable<T>` type cannot be passed to a nursery's `.start(...)` /
  `.detach()` escape hatch (those take the `Thread` construction); it is
  `.start()`ed explicitly. _Path not taken:_ keep the sugar and re-motivate
  it with a real wrapper example.
- **`Nursery.current()` stays internal.** The current nursery is captured
  at construction and stored in the instance, so no ambient accessor is
  needed; `async pool { }` + `ref pool` remains the user-facing way to
  spawn into a caller's nursery. _Rejected:_ exposing it as a capability —
  redundant once construction captures it, and it reintroduces an ambient
  grab.
- **The opaque-closure string leak is kept** (the function-value form with
  a moved func-typed local or a named function: the result is duplicated
  and the original leaked — leak-never-dangle, bounded at one per run).
  _Rejected:_ extending the closure descriptor ABI with result ownership,
  or rejecting the opaque case with a diagnostic. See FOLLOWUP.md.
- **The runtime dependency is content-keyed.** A build pulls the runtime in
  when a library method's raw body references its symbols — never via a
  type-name list. _Rejected:_ moving the runtime text itself into the
  library's companion C file; the emission is compiler-owned text, but
  keyed on the library's bodies, which achieves the goal (link/emission is
  the library's concern) without relocating the runtime.

## No function coloring

The async "function color" problem
(https://journal.stuffwithstuff.com/2015/02/01/what-color-is-your-function/)
is avoided by **putting concurrency at the call site, not on the function.**

Functions are uncolored. `fetch_users(id)` is an ordinary function returning
`User[]`. The caller chooses whether to run it concurrently:

```
// sync
const users = fetch_users(id)

// concurrent — inside an async block:
async {
    let t1 = Thread(fetch_users(id)).start()
    let t2 = Thread(fetch_orders(id)).start()
    const users = t1.result() !! []
    const orders = t2.result() !! []
}
```

- `Thread(fn(args)).start()` runs the call on the shared worker pool
  (tracked by the enclosing nursery, if any), returns `Task<T>`. The runner
  is implicit, the way `return` implicitly targets the enclosing function.
- No `async` keyword on functions. Any function can be spawned.
- `Task<T>.result()` blocks the current thread until the task finishes. No
  `await` keyword is required for the thread-pool model (see "Next steps").

This works because Nomen's runtime is **thread-pool based**, not
state-machine/coroutine based — there is no function-body transform that would
require an annotation. A `TaskRunner` parameter was considered and rejected:
it reintroduces coloring via return-type ambiguity (`User[]` vs `Task<User[]>`)
and plumbing explosion, and its only sensible variant is just
`Thread(...).start()` at the call site.

### Escape hatch: passing the nursery

A function that genuinely needs to spawn into its caller's scope takes the
nursery explicitly (the Trio escape hatch). This is a _capability_, not a
required parameter:

```
func handle_connection = (Connection conn, ref Nursery pool) {
    pool.start(Thread(parse(conn)))
    pool.start(Thread(respond(conn)))
}

async pool {
    handle_connection(conn, ref pool)
}
```

## Cancellation

Cancellation is **ambient**, not threaded through parameters. A task queries
its own cancellation state via `Task.current_cancelled()`; cancellation
reaches the whole task tree automatically.

Each task's cancel cell records the cell of the task that constructed it
(`src/build_common/cancel_tree_runtime.ts`), so a cancel check walks the
chain up, and `__nomen_future_cancel` requeues every parked fiber below the
cancelled task. A cancelled task's `result()`/`wait()` stops waiting (`result()` fails with
`Cancelled.cancelled`, built per Task mono by `src/check/utils/task_result.ts`), but a
nursery join (`__nomen_future_join`) waits for its tasks regardless — the
join-before-exit contract holds inside a cancelled task too. `Time.sleep_ms`
parks a coroutine on the timer (a thread task sleeps in cancel-checked
slices), so a sleeping task observes cancellation.

A coroutine can resume on a different worker thread than it parked on, and
compilers compute a thread-local's address once per function (clang does it
even at -O0). Code that can run across a park therefore reads and writes the
task thread-locals only through non-inlined helpers (`__nomen_cancelled`,
`__nomen_set_cancel_flag`, `__nomen_fiber_pause`), or reads them once before
the first park. Before this rule, a coroutine finishing on a new worker
cleared the cancel cell of whatever task its first worker was running. The
rule covers every runtime helper a coroutine can call that reads
`__nomen_current_fiber` (the wait-list park, yield, sleep, future and I/O
waits, `Mutex.lock`): release builds inline the runtime into user code, so
one such helper inlined into a loop that parked reads the old worker's
slot. `Mutex.lock` crashed that way in release C builds.

Two distinct concerns, both parameter-free:

### Resource cleanup is automatic via `#destroy`

When a task exits — normally, by panic, or due to cancellation — its stack
unwinds and every `#destroy` runs, exactly like a normal scope exit. Cleanup is
tied to resource lifetime (RAII), not to how the task ended. No cancellation
plumbing is required for cleanup.

### Cooperative response via `Task.check_cancelled()`

Long-running tasks check their own cancellation flag at their own checkpoints.
`Task.check_cancelled()` returns `! Cancelled`, so the exit is a checked early
return that runs `#destroy` like any other, and the caller sees `Cancelled` in
the error set (Swift's `checkCancellation()`):

```
func fetch_users = (int id, out User[] ! Cancelled) {
    const db = Database.connect(...)
    for page of pages {
        Task.check_cancelled()!
        db.fetch_page(page)
    }
}
```

`Task.current_cancelled()` is the plain `bool` poll, for a task with nothing
to report.

`Task.sleep_ms(ms)!`, or `Task.sleep(length)!` with a `Duration`, is the sleep for task code: it returns early in a
cancelled task, like `Time.sleep_ms`, and then fails with `Cancelled.cancelled`.

A `while` loop that can run in a task and never checks (directly or through a
callee) gets a compiler warning (`src/check/utils/cancel_loops.ts`). A call counts
as a check by its result type: its error can be a cancellation (`Cancelled`,
an error with a `cancelled` case, or a set holding one), or it is the
`current_cancelled()` poll — and only when its failure is acted on (`!`, a
`match`, `!! break`/`!! return`), not thrown away or swallowed by a `!!`
fallback. The I/O waits report it too (`Tcp.accept` and
`HttpServer.accept` fail with `Cancelled.cancelled`, `read_request` with
`.cancelled`). `wait()` and `Time.sleep_ms` return early without saying so,
so a loop around them spins on; for a `Time.sleep_ms`
loop the warning suggests `Task.sleep_ms(ms)!`.

`Task.current_cancelled()` is a runtime query — "which task am I running in?" —
the same shape as how `return` knows which function to return from. Go's
`context.Context` threads cancellation through every signature and is widely
considered a mistake; Trio (cancellation scopes) and Swift (`Task.isCancelled`)
both use ambient cancellation, and so does Nomen.

### Responsibilities

- The task checks `Task.current_cancelled()` → knows about _its own_
  cancellation.
- The nursery handles "cancel everyone below me" → propagates down the tree.
- `#destroy` handles cleanup → runs on any exit path.

None of these require a cancellation parameter.

## Deadlock detection

A total runtime deadlock aborts with a wait-graph dump instead of hanging
silently (Go's "all goroutines are asleep - deadlock!" model):

```
fatal error: all tasks are asleep - deadlock! (waiting on a task)
  task 0x… parked on channel receive (waiters 0x…)
  task 0x… parked on mutex 0x… (held by task 0x…)
```

The check runs at the moments a thread commits to blocking forever — an
indefinite task wait (`Task.result`/`wait`, the nursery join on a raw
thread) and an idle pool worker's wait when some thread is so committed. It
fires only when nothing can run: every run queue is empty and no
coroutine is ready (one a worker has just taken off a queue is still ready
until it runs), no pool task is queued or executing, no fd is registered
with the netpoller, and at least one fiber is parked. Both check paths re-verify after a short sleep,
so a wake mid-delivery is never misjudged; each parked fiber is dumped with
its park site (future / channel / mutex / io) and, for a mutex, the
current holder.

Known blind spot (the same one Go's detector has): a raw blocking call
holds no node in the wait graph — blocking FFI, a `Thread`-model task
parked on a `Channel`/`Mutex` condvar (which blocks its worker), or a
non-fiber thread blocked in `Channel.receive`. A program kept alive only by
such calls cannot be distinguished from a deadlock and may not be flagged.
Timeouts never trip the detector: a deadline can still rescue
the graph, so timed waits are exempt by design.

## Sharing data between tasks

Argument shapes at the task boundary (STRUCT_PLAN_3 N1a R1). Ownership
crossings are spelled `mv`; borrows and copies ride the ordinary call
flavors (read-only default for owning types, value copy for the rest) —
what is task-specific is the region, not the spelling:

- **Move in** (`mv T` parameter): exclusive ownership — the caller gives up
  its access. This is the shape a mv struct uses to cross outside a
  nursery.
- **Borrow** (inside `async { }` only): a mv struct passed bare, or a
  `view`-typed argument — the env aliases the donor, exactly like the
  read-only borrow an ordinary call takes. Two checked rules
  make the alias sound: the ROOT must outlive the join (declared in the
  block's own scope or outside it), and the freeze keeps the donor const
  until the block exits (a conflicting write names the spawn that lent
  it). Outside a nursery there is no join — mv structs
  cannot cross bare at all (compile error: spawn it inside a block as a
  borrowed read, or move it in).
- **Lend** (`ref T`, inside `async { }` only): a mutable borrow. The same root
  rule applies, and the root is that one task's until the block exits: no
  other task may take it (by `ref` or as a borrow, or by the same spawn on a
  loop's next pass), and the block itself may not read, write or pass it on.
  Coroutines get the same rule, since the pool runs them on any worker.
  Disjoint fields are separate roots, and two spawns that can't both run
  (arms of one `if`, or a spawn before a `break` or `return`) don't
  conflict. Waiting on the first task doesn't end the lend: use two `async`
  blocks. Self-synchronised types (`Atomic`, `Locked`, `Mutex`, `Channel`,
  `Task`, `Nursery`, and structs made only of them) are exempt. Writes to a
  global from inside a task aren't lends: two at once get a warning, and a
  call that waits ends the borrows of, and the facts about, a global another
  task can write (`writes_meanwhile` in `callee_effects.ts`). Which library
  functions wait is worked out from the runtime calls in their bodies
  (`library_waits.ts`): add a new waiting runtime function to its list.
- **Copy** (everything else): scalars, strings (deep-copied at pack), and
  plain-data value structs (byte-copied) — the task holds independent
  values.
- **Trait handles cannot cross.** A trait-typed value is not Sendable —
  move the concrete struct instead, or mediate the share through the
  primitives below.
- **`Channel`**: one-way queue; ownership transfers per message.
- **`Locked<T>` / `Mutex` / `Atomic`**: explicit shared mutable state. Opt-in,
  never the default. Reach for `Locked<T>` first; `Mutex` and `Atomic` are
  the low-level layer (see "Shared mutable state: actors vs. Mutex" below).

Default stance: **no shared mutable state.** Tasks communicate by moving
values (directly or through channels); anything actually shared is a
checked borrow (inside a nursery) or a mediated `Mutex`/`Atomic` slot.

## Roadmap (remaining)

The coroutine-scale arc (fibers, park-aware blocking, the netpoller) is
shipped; what remains, in rough value order:

- **Coroutine stack growth.** Mostly addressed by lazy commit: stacks are 1 MB
  of address space (configurable) and cost only their touched pages, so a
  million idle coroutines fit in about 16 GB of RAM (one 16 KB page each).
  True growth (relocating stacks) needs stack maps and is not planned.
- **10k-connection acceptance run.** The netpoller is validated to N = 64
  concurrent connections (`test/tcp.test.ts`); the coroutine-scale
  acceptance target has not been attempted.
- **Parking-reachability lint.** Advisory ("this parks") diagnostics
  scoped to fiber-reachable code: a baseline of park-capable calls
  (`Task.result`/`wait`, `Channel.receive`, `Mutex.lock`,
  `wait_for_io`-backed primitives) plus a channel-end advisory. Explicitly
  never a rule — see "No function coloring".
- **`Runtime` trait.** The single-threaded mode is a global flag
  (`Coroutine.set_cooperative`); the planned WorkerRuntime/CooperativeRuntime
  trait abstraction (custom schedulers without retrofitting) is not built.
- **io_uring backend.** Linux completion-based I/O alongside the
  readiness-based kqueue/epoll poller.
- **Forced-unwind kill trampoline.** Cancellation is cooperative; a task
  that never polls its flag hangs its nursery's join. The full fix — push a
  teardown frame onto the parked stack and let `#destroy` unwinding run —
  needs forced stack unwinding of suspended frames (see FOLLOWUP.md).
  Meanwhile the hang is reported: the first cancellation starts a watchdog
  thread (`src/build_common/cancel_watch_runtime.ts`) that aborts, naming
  the task, once a waiter — a thread in a future wait, or a coroutine parked
  on a future — has waited on a cancelled, unfinished task past
  `NOMEN_CANCEL_GRACE_MS` (default 10 s; 0 disables).
- **FFI reentry.** An `foreign` C callback that calls back into Nomen gets
  no fiber context (Go's cgo problem).
- **Windows.** x86-64 `switch_context` plus an IOCP-shaped
  `wait_for_io` (or a wepoll-style shim).
- **`Coroutine.dump_all()`.** Debug aid: backtrace-per-fiber, scheduler
  visibility.
- **Caller-provided stacks.** An embedded/no-heap `start_on(buf)` needs
  no-init `T[N]` storage and a parameter's compile-time byte size first
  (see FOLLOWUP.md, "Caller-provided coroutine stacks").
- **`await` sugar.** Shelved by design — `.result()` inside a fiber IS the
  await point; a keyword would be decorative (see "No function coloring").
  Valid only as `await <Awaitable>` ≡ `.wait()` if grep-ability is ever
  missed.

Open questions, intentionally not yet in scope:

- **Effect handlers.** A future effect system (a la Koka/OCaml 5) could give
  colorless concurrency without OS-thread-per-task — and `switch_context`
  quietly makes handlers a possible library/stdlib feature later, without
  committing to effect rows in the type system. Large language feature;
  not planned.
- **Sibling cancellation on failure.** Settled: a fallible task's `Result`
  is its result, handled at `result()` (SPEC, "Fallible Tasks") — never
  re-raised at the nursery's closing brace, which would be the "handled
  somewhere up the chain" model the error design rejects. A kept `Task`
  whose error is never read is reported at runtime: `Task.#destroy` arms a
  watch on the future, whose last release aborts if the `Result` cell still
  holds `fail` (tag 1 — `result()` zeroes the cell) and the task wasn't
  cancelled. `Task.discard()` (inserted after `var _ = ...`) disarms it. Open: an opt-in
  nursery mode that cancels the siblings once one task fails (the runtime
  would need to read the `Result` tag the trampoline stores).

## Shared mutable state: actors vs. Mutex

`Locked<T>` and the `with` block are the default for shared mutable state: the
value lives inside its lock, so it can only be reached while the lock is held,
and the borrow `with` hands out can't outlive the block (SPEC, "Locked"). The
compiler warns when code waits on a channel or a task while holding a lock.
The bare `Mutex` is the low-level primitive underneath, for cases where the
guarded data isn't one value (FFI, lock-free structures, the runtime's own
queues).

Actors remain the other answer, and fit the "no shared mutable state" stance
best: a task drains a mailbox and is the only thing that touches the state.
No locks, no discipline required from the caller. Nomen already has the
building blocks — an actor is essentially "an `mv struct` holding state + a
`Channel` + a `spawn`ed processor loop" — and channels carry structs, floats,
`Box<T>` and owning `mv` values.

### Plan

1. **Pattern first, no new keyword.** Codify the actor idiom in stdlib/docs
   (an `mv struct` + `Channel` + processor task, possibly with a small `Actor`
   base helper) as the choice when state should be owned by one task rather
   than guarded by a `Locked<T>`.
2. **Promote to a first-class `actor` type only if needed.** A keyword earns
   its keep only when we want the _compiler_ to enforce isolation — reject
   direct field access from outside the actor, guarantee all mutation goes
   through the mailbox. That's the real value of Swift-style actors, and also
   the real cost (a new type kind, isolated vs. nonisolated reasoning). The
   signal to promote: users keep foot-gunning shared `mv struct` state under
   the pure-pattern approach.

### Caveats to resolve before committing to a design

- **No-await means actor calls block.** In a thread-pool runtime, calling an
  actor method is a synchronous RPC — the caller blocks until the actor
  processes the message. Fine and deadlock-free _as long as the actor never
  synchronously calls back into a caller that is waiting on it_ (reentrancy).
  Swift's actor reentrancy rules exist for exactly this; Nomen would need an
  equivalent rule, or a documented "don't call back synchronously" contract.
- **Locks stay regardless.** Even actor-first languages need a lock for
  low-level cases; `Locked<T>` and `Mutex` remain alongside any actor support.
