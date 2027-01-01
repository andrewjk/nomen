# RUNTIME_PLAN — moving the C runtime into Nomen

> **About 0.19 and before.** This describes the compiler that was written in TypeScript. The reasoning may still be of use, but the
> files and tests that it names are gone. The compiler is in [`compiler/`](../compiler/README.md) now.

**Status: proposal, nothing started.** Written 2026-12-30.

The concurrency runtime is C text inside the compiler. This plan moves it into
the System library as Nomen, one piece at a time, with a point after each piece
where stopping is fine.

## What there is today

On aarch64, the compiler writes a program's assembly to one file and any C it
needs to a **companion file** that `clang` compiles beside it. The companion
holds three different things:

| Part                       | Where it comes from                                     | In this plan |
| -------------------------- | ------------------------------------------------------- | ------------ |
| The runtime                | C strings in `src/`                                     | Yes          |
| `#raw("c")` library bodies | `Tls.nm`, `CryptoOs.nm`, `Controls/`                    | Not directly |
| Helpers made per program   | Spawn constructors and trampolines, one per spawn shape | Yes, late    |

A release build of hello world has a 186-line companion: the string and free
helpers, and hidden console input. A program that starts one task has 2,944
lines and about 130 functions.

The runtime text is in:

- `src/build_c/build_spawn_node.ts` (`WEAK_HEADER`, `POOL_HEADER`, `FIBER_HEADER`)
- `src/build_aarch64/build_spawn_node.ts` (`POOL_HEADER_C`, `FIBER_HEADER_C`):
  a second copy of most of it, with small differences in linkage and layout
- `src/build_common/`: pieces both backends already share (`channel_set_runtime`,
  `cancel_tree_runtime`, `cancel_watch_runtime`, `race_runtime`, `fiber_mutex`,
  `fiber_runqueue`, `fiber_stack_guard`)

Library code calls it from raw blocks (`bl ___nomen_future_wait`), and a build
includes it when a raw block it compiles names one of its symbols.

The JS backend has its own implementation and isn't affected.

## Why move it

- **One copy.** The C and aarch64 copies have to be fixed together by hand.
- **Self-hosting.** Otherwise the self-hosted compiler carries thousands of lines
  of C text.
- **Smaller test builds.** In a split build, every user companion carries the
  whole pool and fiber runtime, because the assembly-only system object can't
  define it. Written in Nomen, it would be in the prebuilt system object.
- **No C compiler for ordinary aarch64 programs.** This needs the whole runtime
  moved, and the per-program helpers. Programs that use TLS, the C-backed crypto
  or the UI would still need one.

Speed is **not** a reason. `clang -O3` compiles this code today, so the aim is to
lose nothing.

## Out of scope

- **The coroutine context switch** stays assembly.
- **`Controls/`** stays `#raw("c")`. It is Objective-C calls into AppKit.
- **`Tls.nm` and `CryptoOs.nm`** are separate jobs.
- **Making any of this public.** Everything below is for System library source
  only, like `unsafe`.

## What the language needs

`unsafe` already covers pointers, indexing and casts. `foreign func` takes scalars
and strings, so an address can be passed as `uint64`; `ProcessOs.nm` calls `kevent`
that way. File-scope `var`s work as globals. The gaps:

### 1. Thread-local variables

The runtime has eight, including the current fiber, the current task's cancel flag
and the worker index. Proposed: a library-only modifier on a file-scope scalar or
`ptr`.

- **C:** `__thread`.
- **aarch64 macOS:** a TLV descriptor, whose accessor is a call.
- **aarch64 Linux:** an offset from `tpidr_el0`.

**The compiler must not reuse a thread-local's address across a park.** A
coroutine can resume on another worker, and reading the old worker's slot has
already caused crashes (docs/ASYNC.md). See "never inline" below.

### 2. The address of a function

`pthread_create`, `atexit` and `sigaction` take a C function pointer. A Nomen
function value is a pointer to a closure descriptor, so it can't be passed as one.
Proposed: a library-only expression that gives the code address of a
capture-free, file-scope function as a `uint64`. The function's parameters and
result must be scalars or `ptr`, so that it matches the C calling convention.

This is a small part of stage 2 of [INTEROP.md](INTEROP.md), without the public
design. A function whose address is taken must count as reachable, or it will be
dropped as dead code.

### 3. Never inline

A function that reads a thread-local must stay a real call wherever its caller
might park. C uses `__attribute__((noinline))`. Nomen needs the equivalent on both
backends, honoured by the AST inliner and by the assembly passes that inline
(`asm_leaf_call_inline.ts`).

### 4. Atomics on any field

`Atomic<T>` has sequentially consistent `load`, `store`, `fetch_add` and `swap`.
The runtime also uses compare-and-swap, fences, and acquire/release ordering, on
plain struct fields. Proposed: internal functions that take a `ptr uint64` (and a
32-bit form), written as raw blocks. Orderings can start as sequentially
consistent and be relaxed only where a measurement asks for it.

The assembly passes must treat each one as a barrier: nothing may forward, reorder
or drop a load or store across it. Check this before relying on it, because the
passes were written for code whose shared state is behind calls.

### 5. C struct layouts

`pthread_mutex_t`, `struct kevent`, `struct epoll_event`, `struct sigaction` and
`struct timespec` differ by platform. Keep them out of the language: one library
file per platform, selected with `#if META.platform`, holding sizes and offsets as
constants. A test compiles a small C program that prints the real `sizeof` and
`offsetof` values and compares them.

### 6. Runtime code is not ordinary code

Some rules can't be inferred, so state them in the file and test them:

- **Allocation isn't counted.** Audit builds rewrite `malloc` and `free` to count
  the program's allocations. The registry and some tables must stay uncounted.
- **No parking.** A runtime function that waited on a Nomen `Mutex` would call back
  into itself. It uses the `pthread_*` functions directly.
- **No panics on a fiber's stack** inside the scheduler, and nothing at all that
  allocates inside the stack-overflow signal handler.
- **Manual lifetimes.** Futures and fibers are reference-counted by hand through
  `ptr`, so the ownership checker doesn't cover them.

## Steps

Each step is its own change, with both backends moved together and the old C text
deleted. Don't keep two versions behind a switch.

### Step 0: baseline

Record, before any change:

- the four `-mt` benchmarks (`binarytrees-mt`, `fannkuch-redux-mt`,
  `mandelbrot-mt`, `spectral-norm-mt`) on both backends
- a new small benchmark for what those hardly touch: starting and joining
  coroutines, channel hand-offs, contended `Mutex.lock`, and many sleeping tasks
- the build time of a program that starts one task, and its binary size
- the time of a cold full test run

### Step 1: the weak-handle registry

`WEAK_HEADER` is about 70 lines: a table, a free list and one mutex, behind
`WeakHandle<T>`. It has no thread-locals, no fibers and no waiting, and needs only
gaps 2 (one `atexit`) and 5 (one mutex). It does test the parts that are easy to
get wrong:

- compiler-emitted calls to a runtime function (every class `#destroy` calls
  `__nomen_weak_invalidate`)
- assembly that reads a runtime global directly (`__nomen_weak_slots`)
- split builds, dead-code removal and uncounted allocation

**Stop here if** the Nomen version needs so much `#raw` that it's no clearer than
the C, or if class-heavy benchmarks slow down.

### Step 2: timers and `ChannelSet`

`channel_set_runtime.ts` is about 460 lines and already shared by both backends.
Start with the timer heap, which is plain data structure code, then the select
lists, then the two waits. This needs all the gaps closed.

### Step 3: cancellation, races and the fiber mutex

`cancel_tree_runtime`, `cancel_watch_runtime`, `race_runtime` and `fiber_mutex`.
All are already shared, so each is one port.

### Step 4: the pool, scheduler and stacks

The pool, futures, run queues, stack allocation and guard, and deadlock detection.
This is where the duplicated text goes, and where the risk is. Before starting,
reconcile the C and aarch64 copies: list every difference, and decide which are
deliberate.

### Step 5: the I/O poller

`kqueue` and `epoll`, as two platform files behind the same functions.

### Step 6: the per-program helpers

Spawn constructors and trampolines are C text generated for each spawn shape. Emit
them as assembly on aarch64. After this, an ordinary aarch64 program has no
companion, and `nomen build` can skip compiling one.

## Checking each step

- The affected tests on both backends, with a full run before merging.
- The concurrent programs in a loop, on a busy machine. These bugs come and go,
  so one pass proves little.
- `npm run test:sanitize -- --thread` and `--address` at the end of **each step**.
  `AGENTS.md` asks for them only before a release; this work is an exception.
- The step 0 measurements, before and after in the same session. A slowdown over 3%
  on any of them is fixed before merging, or the step is dropped.
- Linux as well as macOS, from step 2 on.

ThreadSanitizer only sees the C backend. Both backends will share the same Nomen
source, so it covers the logic, but **not** the aarch64 atomics or what the
assembly passes do around them. Those need their own tests.

## Risks

- **Slower scheduling.** Our assembly passes aren't `clang -O3`. The hot paths are
  starting a coroutine, parking, waking and stealing work.
- **Reordering bugs on aarch64** that only show under load (gap 4).
- **Bootstrapping.** A miscompile can now break the runtime that every concurrent
  test uses. Keep the step 1 and 2 pieces covered by tests that start no tasks,
  where possible.
- **Debugging.** The runtime will show up in Nomen stack traces and stepping. It
  probably needs marking so debuggers skip it.

## Open questions

- **When?** After the self-hosting port settles, or as part of it? Doing it first
  means porting less C text. Doing it after avoids changing the runtime while the
  compiler moves.
- **Where should the runtime live?** A folder such as `core/System/Runtime/` whose
  names user code can't reach.
- **Spelling** of the thread-local and never-inline markers.
- **Is step 6 worth it alone?** It pays off only when everything before it is done.
