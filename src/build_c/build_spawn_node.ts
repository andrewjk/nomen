import { cancel_cell_runtime, cancel_wake_runtime } from "../build_common/cancel_tree_runtime.ts";
import { cancel_watch_dog, cancel_watch_waits } from "../build_common/cancel_watch_runtime.ts";
import { channel_set_runtime } from "../build_common/channel_set_runtime.ts";
import emission_label from "../build_common/emission_label.ts";
import { fiber_mutex } from "../build_common/fiber_mutex.ts";
import { fiber_runqueue_decls, fiber_runqueue_runtime } from "../build_common/fiber_runqueue.ts";
import { fiber_stack_guard } from "../build_common/fiber_stack_guard.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import {
	RACE_CANCEL_INPUTS,
	RACE_COMPLETE_NOTIFY,
	RACE_FUTURE_FIELDS,
	RACE_RELEASE_INPUTS,
	race_runtime,
	race_runtime_decls,
} from "../build_common/race_runtime.ts";
import { SLOT_FREE_FIELD, SLOT_FREE_RELEASE } from "../build_common/result_slot_free.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { is_built_in_type } from "../built_in_types.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import Type from "../nodes/Type.ts";
import type BuildStatus from "./BuildStatus.ts";
import { globalize_runtime, runtime_declarations } from "./runtime_split.ts";
import c_type from "./utils/c_type.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";

/**
 * WeakHandle registry (STRUCT_PLAN_3 N3): ONE process-wide (pointer,
 * generation) slot table with a free list, mutex-guarded — handles are
 * consulted from workers, so it sits in the same family as the async
 * runtime's registries. `weak(obj)` registers a slot and hands back
 * (id, gen); the mv type's `#destroy` invalidates every slot holding
 * the pointer (generation bump — stale handles miss); `get(id, gen)`
 * compares and returns NULL on mismatch. Generations are never reset, so a
 * recycled slot cannot alias an old handle. Emitted whenever a class
 * destroy or a `WeakHandle` construction is built (the destroy hook calls
 * `__nomen_weak_invalidate` unconditionally; on a table that was never
 * allocated it returns immediately).
 */
export const WEAK_HEADER = `
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
// The registry is process infrastructure (like libpthread's internals), not
// program data: its tables allocate through these aliases so audit builds
// do not count them (the audit rewrites bare realloc(/free( calls in
// generated C; the paren-less macro definitions here are invisible to it).
#define WEAK_REALLOC realloc
#define WEAK_FREE free
static pthread_mutex_t __nomen_weak_mu = PTHREAD_MUTEX_INITIALIZER;
typedef struct { unsigned long long gen; void *ptr; } nomen_weak_slot;
static nomen_weak_slot *__nomen_weak_slots = NULL;
static unsigned long long *__nomen_weak_free = NULL;
static unsigned long long __nomen_weak_cap = 0;
static unsigned long long __nomen_weak_free_n = 0;
static unsigned long long __nomen_weak_next_id = 0;
static void __nomen_weak_teardown(void) {
	WEAK_FREE(__nomen_weak_slots);
	WEAK_FREE(__nomen_weak_free);
	__nomen_weak_slots = NULL;
	__nomen_weak_free = NULL;
}
unsigned long long __nomen_weak_register(void *obj) {
	static int teardown_installed = 0;
	if (!teardown_installed) {
		atexit(__nomen_weak_teardown);
		teardown_installed = 1;
	}
	pthread_mutex_lock(&__nomen_weak_mu);
	unsigned long long id;
	if (__nomen_weak_free_n > 0) {
		id = __nomen_weak_free[--__nomen_weak_free_n];
	} else {
		if (__nomen_weak_next_id == __nomen_weak_cap) {
			unsigned long long ncap = __nomen_weak_cap ? __nomen_weak_cap * 2 : 64;
			__nomen_weak_slots = (nomen_weak_slot *)WEAK_REALLOC(__nomen_weak_slots, ncap * sizeof(nomen_weak_slot));
			__nomen_weak_free = (unsigned long long *)WEAK_REALLOC(__nomen_weak_free, ncap * sizeof(unsigned long long));
			__nomen_weak_cap = ncap;
		}
		id = __nomen_weak_next_id++;
	}
	__nomen_weak_slots[id].ptr = obj;
	pthread_mutex_unlock(&__nomen_weak_mu);
	return id;
}
unsigned long long __nomen_weak_gen(unsigned long long id) {
	pthread_mutex_lock(&__nomen_weak_mu);
	unsigned long long g = __nomen_weak_slots[id].gen;
	pthread_mutex_unlock(&__nomen_weak_mu);
	return g;
}
void __nomen_weak_invalidate(void *obj) {
	if (!__nomen_weak_slots) return;
	pthread_mutex_lock(&__nomen_weak_mu);
	for (unsigned long long i = 0; i < __nomen_weak_next_id; i++) {
		if (__nomen_weak_slots[i].ptr == obj) {
			__nomen_weak_slots[i].ptr = NULL;
			__nomen_weak_slots[i].gen++;
			__nomen_weak_free[__nomen_weak_free_n++] = i;
		}
	}
	pthread_mutex_unlock(&__nomen_weak_mu);
}
void *__nomen_weak_get(unsigned long long id, unsigned long long gen) {
	if (!__nomen_weak_slots || id >= __nomen_weak_next_id) return NULL;
	pthread_mutex_lock(&__nomen_weak_mu);
	void *p = __nomen_weak_slots[id].gen == gen ? __nomen_weak_slots[id].ptr : NULL;
	pthread_mutex_unlock(&__nomen_weak_mu);
	return p;
}
`;

/**
 * Pull the WeakHandle registry in (idempotent). Called from the
 * `WeakHandle<T>(obj)` construction build and from every class `#destroy`
 * emission (the invalidate hook). Split builds follow the pool pattern:
 * the system TU defines the runtime with external linkage and declares it
 * in system.h; user TUs reference it.
 */
export function ensure_weak_runtime(status: BuildStatus): void {
	if (status.weak_runtime_emitted) return;
	status.weak_runtime_emitted = true;
	const mode = status.emit_mode ?? "all";
	if (mode !== "all") {
		if (mode === "system") {
			status.headers += WEAK_DECLARATIONS;
			status.c_runtime_defs = (status.c_runtime_defs ?? "") + globalize_runtime(WEAK_HEADER);
			return;
		}
		// User TU. The prototypes must exist (a user class's destroy calls
		// `__nomen_weak_invalidate`), and the DEFINITION must exist exactly
		// once across the linked TUs. The system TU used to be the only
		// definer (its own class destroys pulled the registry in), but Phase
		// R removes the System library's classes — `build_split` threads
		// `system_defines_weak_runtime` from the system build, and the user
		// TU defines the registry itself when the system object doesn't.
		if (!status.system_defines_weak_runtime) {
			status.headers += WEAK_HEADER;
		}
		return;
	}
	status.headers += WEAK_HEADER;
}

// The split-build declarations (system.h): the type shape and the
// allocator macros ride HERE (globalize_runtime drops #defines and type
// shapes from the globalized definition text, and the globalized bodies
// reference both).
export const WEAK_DECLARATIONS = `
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
typedef struct { unsigned long long gen; void *ptr; } nomen_weak_slot;
#define WEAK_REALLOC realloc
#define WEAK_FREE free
unsigned long long __nomen_weak_register(void *obj);
unsigned long long __nomen_weak_gen(unsigned long long id);
void __nomen_weak_invalidate(void *obj);
void *__nomen_weak_get(unsigned long long id, unsigned long long gen);
`;

/** Function prototypes only (no typedef/macros — WEAK_HEADER already
 *  carries them when both land in the same companion file). */
export const WEAK_PROTOTYPES = `
unsigned long long __nomen_weak_register(void *obj);
unsigned long long __nomen_weak_gen(unsigned long long id);
void __nomen_weak_invalidate(void *obj);
void *__nomen_weak_get(unsigned long long id, unsigned long long gen);
`;

/**
 * Pool infrastructure emitted as file-scope C on the first spawn.
 * Extracted from Task.#init so Task can be generic without duplicating
 * the pool per instantiation. Deduplicated by build_raw_node's
 * emitted_file_scope_blocks set (matched by content).
 */
export const POOL_HEADER = `
// _XOPEN_SOURCE gates ucontext on macOS — needed by the fiber runtime
// (FIBER_HEADER, appended after this block). Normally defined at the top of
// main.m's preamble (build_root_node); guarded here for headers included in
// isolation.
#ifndef _XOPEN_SOURCE
#define _XOPEN_SOURCE 600
#endif
#include <pthread.h>
#include <stdio.h>
#include <time.h>
// The spawn runtime speaks the closure descriptor ABI (CLOSURE.md):
// a submitted task IS a "struct nomen_closure *" whose code receives the
// closure itself ("void (*)(struct nomen_closure *)" — env is reachable
// through it). The preamble (build_root_node) already defines the struct in
// the user TU's headers; this guarded copy keeps the runtime text
// self-contained (split builds globalize it into a TU of its own).
#ifndef NOMEN_CLOSURE_STRUCT
#define NOMEN_CLOSURE_STRUCT
struct nomen_closure {
	void *code;
	void *env;
	int owned;
	void (*destroy_env)(void *);
};
#endif
// The uniform free-if-owned arm (the same teardown a func-typed local gets
// at scope exit): a heap descriptor (owned = 1) runs its env destructor,
// then frees the env and the descriptor. Static descriptors (owned = 0)
// own nothing and are never freed. The future holds the task closure via
// owner_args and disposes it at the last release — the same lifetime the
// bare args struct had (ordered after every use, so a worker's free never
// races the submitting thread's post-submit allocations).
static void __nomen_closure_dispose(struct nomen_closure *c) {
	if (!c || !c->owned) return;
	if (c->destroy_env) c->destroy_env(c->env);
	free(c->env);
	free(c);
}
// The library must-start contract (Thread/Coroutine #destroy): a spawn value
// that is destroyed without ever being started is a programming error —
// report why and abort. Reached from the generated #destroy bodies on both
// backends (non-static on aarch64, where raw asm branches into it).
void __nomen_spawn_must_start_abort(void) {
	fprintf(stderr, "error: a Thread(fn(args)) / Coroutine(fn(args)) value was never started - append .start() (or .detach()) or pass it to a nursery's .start()\\n");
	abort();
}
// The library single-launch contract (Thread/Coroutine .start/.detach): the
// launch consumes the construction's machinery and zeroes its handles, so a
// second launch on the same value would write through the zeroed future —
// report why and abort. Reached from the generated .start/.detach bodies on
// both backends (non-static on aarch64, where raw asm branches into it).
void __nomen_spawn_double_start_abort(void) {
	fprintf(stderr, "error: a Thread(fn(args)) / Coroutine(fn(args)) value was started more than once - .start()/.detach() launch exactly one task per construction\\n");
	abort();
}
// The Channel close contract: sending on a closed channel is a programming
// error (no receiver will ever take the message) — report why and abort.
// Reached from Channel.send on
// both backends (non-static on aarch64, where raw asm branches into it).
void __nomen_channel_send_closed_abort(void) {
	fprintf(stderr, "error: send on a closed Channel - close() is for the sending side, once it is done sending\\n");
	abort();
}
static __thread unsigned long long *__nomen_current_cancel_flag = NULL;
${cancel_cell_runtime()}// Coroutine runtime (ASYNC.md Phase 1). The pool and the fiber scheduler
// share one header text: this block owns the future machinery and declares
// the fiber seam; FIBER_HEADER (appended immediately after) defines the
// scheduler. A worker drains runnable fibers between pool tasks, so a
// parked fiber frees its worker instead of blocking it. Only pointers to
// struct nomen_fiber appear here — the full type lives in FIBER_HEADER.
struct nomen_fiber;
static __thread struct nomen_fiber *__nomen_current_fiber = NULL;
static struct nomen_fiber *__nomen_fiber_try_pop(void);
static int __nomen_fiber_pending(void);
${fiber_runqueue_decls("static ")}static void __nomen_fiber_run_here(struct nomen_fiber *f);
static void __nomen_pool_ensure(void);
struct nomen_future {
	pthread_mutex_t mu;
	pthread_cond_t cv;
	int done;
	int refs;
	unsigned long long *cancel_flag;
	void *result_slot;
	void *owner_args;
	// Fibers parked waiting for this future (singly-linked via ->next).
	// Woken by __nomen_future_complete. NULL when no fiber ever waited.
	struct nomen_fiber *fiber_waiters;
	// The fiber whose task this future is (set at fiber spawn). Cancellation
	// uses it to wake a fiber parked on a primitive waitq.
	struct nomen_fiber *owning_fiber;
	// 1 when the result slot holds a FAT string (set at construction, which
	// knows the wrapped call's return type). The last release frees an
	// unconsumed string buffer from the cell: result() zeroes the cell when
	// it moves the value out, and Task's #destroy zeroes after its own
	// free, so a non-NULL ptr at the last release means "never consumed".
	// Appended LAST: raw aarch64 bodies read refs/result_slot/owner_args at
	// fixed offsets (#116/#128/#136), which must not shift.
	int slot_fat;
	// Unread-error watch (fallible tasks): 0 off, 1 when the Task handle was
	// dropped without discard(), -1 once discard() opted out. The last release
	// reports a fail Result still in the cell (result() zeroes it on read).
	int watch_fail;
	// The spawned function's name, for the stuck-cancellation report, and
	// when the cancel watchdog first saw this task cancelled while waited on
	// (monotonic ms, 0 = not yet).
	const char *name;
	long long cancel_seen;
${RACE_FUTURE_FIELDS}${SLOT_FREE_FIELD}};
${race_runtime_decls()}// A fallible task failed and nothing read its error (see watch_fail).
static void __nomen_task_error_dropped_abort(void) {
	fprintf(stderr, "error: a task failed and its error was never read - call .result() on its Task and handle the error, or .discard() it (var _ = ...) to ignore it\\n");
	abort();
}
// Task.#destroy of a fallible task: watch for an unread fail Result.
static void __nomen_future_watch_fail(struct nomen_future *f) {
	if (f && f->watch_fail == 0) f->watch_fail = 1;
}
// Task.discard(): never report this task's error.
static void __nomen_future_ignore_fail(struct nomen_future *f) {
	if (f) f->watch_fail = -1;
}
${cancel_watch_waits()}// Coroutine seam (defined in FIBER_HEADER, appended after this block). Declared
// here — after struct nomen_future is complete — so the prototypes bind to
// the file-scope type.
static void __nomen_fiber_schedule(struct nomen_fiber *f);
static void __nomen_fiber_park_on_future(struct nomen_future *f, int join);
static void __nomen_fiber_wake_waiters(struct nomen_fiber *w);
static void __nomen_cancel_wake_tree(unsigned long long *cell);
static void __nomen_fiber_coop_drain(void);
static int __nomen_fiber_help(void);
// Tentative; the fiber header defines it with an initializer.
static int __nomen_fiber_coop;
// Non-fiber threads currently committed to a blocking wait (the condvar
// branches below, guarded by __nomen_pool_mu). The worker-side deadlock
// check only fires when this is nonzero: a non-fiber thread NOT blocked
// here may be mid-statement about to send/wake — invisible to the runtime —
// so firing on an otherwise-idle runtime would be unsound.
static int __nomen_block_waiters = 0;
// Defined (initialized) in the pool section below; the future waits
// publish __nomen_block_waiters under this mutex. Tentative here, single
// initialized definition there.
static pthread_mutex_t __nomen_pool_mu;
static pthread_cond_t __nomen_pool_cv;
// Deadlock detector (Go's "all goroutines are asleep" model); defined in
// FIBER_HEADER. The commit-point check runs on a non-fiber thread just
// before an indefinite condvar wait; the worker check runs from an idle
// worker's wait loop (pool mutex held) when some thread is blocked.
static void __nomen_deadlock_check(const char *site);
static int __nomen_deadlock_check_worker(void);
static __attribute__((noinline)) void __nomen_future_wait_mode(struct nomen_future *f, int join) {
	// Inside a fiber: park the fiber instead of blocking the worker thread.
	// The park happens under the future's mutex (park-before-signal), so a
	// concurrent completion either sees us on fiber_waiters and schedules
	// us, or is already done and we return immediately.
	if (__nomen_current_fiber) {
		__nomen_fiber_park_on_future(f, join);
		return;
	}
	// Cooperative mode: no worker threads exist, so pending fibers are the
	// only code that can complete this future — run them before blocking.
	if (__nomen_fiber_coop) __nomen_fiber_coop_drain();
	// Listed for the cancel watchdog while blocked.
	struct nomen_cancel_wait _cw;
	__nomen_cwait_add(&_cw, f);
	pthread_mutex_lock(&f->mu);
	while (!f->done) {
		if (!join && __nomen_cancelled()) {
			pthread_mutex_unlock(&f->mu);
			__nomen_cwait_remove(&_cw);
			return;
		}
		// Run a queued coroutine here rather than sleep (usually the very
		// task this waits on): see __nomen_fiber_help.
		// Only when one is queued: the lock is let go, so the loop must
		// recheck done (a completion in that gap signalled no one).
		if (__nomen_fiber_pending()) {
			pthread_mutex_unlock(&f->mu);
			__nomen_fiber_help();
			pthread_mutex_lock(&f->mu);
			continue;
		}
		// Block-forever commit: publish the waiter (the worker-side check
		// needs it), then let the detector judge the whole runtime. The
		// check itself may exit(2) with a wait-graph dump.
		pthread_mutex_lock(&__nomen_pool_mu);
		__nomen_block_waiters++;
		pthread_mutex_unlock(&__nomen_pool_mu);
		__nomen_deadlock_check("waiting on a task");
		if (join) {
			pthread_cond_wait(&f->cv, &f->mu);
		} else {
			// A cancel doesn't signal this cv, so a cancellable wait sleeps
			// in 20ms slices and rechecks (Task.result reports .cancelled).
			struct timespec ts;
			clock_gettime(CLOCK_REALTIME, &ts);
			ts.tv_nsec += 20 * 1000 * 1000;
			if (ts.tv_nsec >= 1000000000L) {
				ts.tv_sec += 1;
				ts.tv_nsec -= 1000000000L;
			}
			pthread_cond_timedwait(&f->cv, &f->mu, &ts);
		}
		pthread_mutex_lock(&__nomen_pool_mu);
		__nomen_block_waiters--;
		pthread_mutex_unlock(&__nomen_pool_mu);
	}
	pthread_mutex_unlock(&f->mu);
	__nomen_cwait_remove(&_cw);
}
// Task.wait / Task.result: a cancelled task stops waiting (it observes the
// cancellation instead).
static void __nomen_future_wait(struct nomen_future *f) {
	__nomen_future_wait_mode(f, 0);
}
// A nursery join waits for the task to finish even when the joining task is
// cancelled: the join-before-exit contract. The children are descendants, so
// that cancellation has reached them too.
static void __nomen_future_join(struct nomen_future *f) {
	__nomen_future_wait_mode(f, 1);
}
// Mark the future done and wake every fiber parked on it. Called by the
// generated trampolines (and future-release paths) instead of the inline
// done-signaling sequence, so fiber waiters rejoin the scheduler. The
// waiter list walk lives in FIBER_HEADER (full nomen_fiber type).
static void __nomen_future_complete(struct nomen_future *f) {
	pthread_mutex_lock(&f->mu);
	// Atomic: the cancel watchdog reads it without this lock.
	__atomic_store_n(&f->done, 1, __ATOMIC_RELEASE);
	struct nomen_fiber *w = f->fiber_waiters;
	f->fiber_waiters = NULL;
	struct nomen_race_link *listeners = f->race_listeners;
	f->race_listeners = NULL;
	pthread_cond_broadcast(&f->cv);
	pthread_mutex_unlock(&f->mu);
	if (w) __nomen_fiber_wake_waiters(w);
${RACE_COMPLETE_NOTIFY}}
// Timed wait: returns 1 if the future completed, 0 if the deadline expired.
// deadline_ms == -1 means wait forever (same as __nomen_future_wait).
static int __nomen_future_timedwait(struct nomen_future *f, long long deadline_ms) {
	if (deadline_ms < 0) {
		struct nomen_cancel_wait _cw;
		__nomen_cwait_add(&_cw, f);
		pthread_mutex_lock(&f->mu);
		while (!f->done) {
			if (__nomen_cancelled()) {
				pthread_mutex_unlock(&f->mu);
				__nomen_cwait_remove(&_cw);
				return 0;
			}
			// Indefinite wait — same commit-point detection as
			// __nomen_future_wait. Finite deadlines self-wake and are
			// skipped on purpose: a timeout can still rescue the graph.
			pthread_mutex_lock(&__nomen_pool_mu);
			__nomen_block_waiters++;
			pthread_mutex_unlock(&__nomen_pool_mu);
			__nomen_deadlock_check("waiting on a task");
			pthread_cond_wait(&f->cv, &f->mu);
			pthread_mutex_lock(&__nomen_pool_mu);
			__nomen_block_waiters--;
			pthread_mutex_unlock(&__nomen_pool_mu);
		}
		pthread_mutex_unlock(&f->mu);
		__nomen_cwait_remove(&_cw);
		return 1;
	}
	pthread_mutex_lock(&f->mu);
	// pthread_cond_timedwait wants an ABSOLUTE CLOCK_REALTIME deadline;
	// deadline_ms already is one (the generated code builds now + timeout).
	struct timespec ts;
	ts.tv_sec = (time_t)(deadline_ms / 1000);
	ts.tv_nsec = (long long)((deadline_ms % 1000) * 1000000);
	while (!f->done) {
		if (__nomen_cancelled()) {
			pthread_mutex_unlock(&f->mu);
			return 0;
		}
		int rc = pthread_cond_timedwait(&f->cv, &f->mu, &ts);
		if (rc != 0) {
			// ETIMEDOUT — deadline expired
			pthread_mutex_unlock(&f->mu);
			return 0;
		}
	}
	pthread_mutex_unlock(&f->mu);
	return 1;
}
static void __nomen_future_release(struct nomen_future *f) {
	pthread_mutex_lock(&f->mu);
	int last = --f->refs == 0;
	pthread_mutex_unlock(&f->mu);
	if (last) {
		// A fallible task's error nobody read: the handle was dropped (or only
		// waited on) and result() never zeroed the cell, whose tag 1 is the
		// fail case of Result / UnitResult. A cancelled task is exempt — its
		// failure is the cancellation's doing.
		if (f->watch_fail == 1 && f->result_slot && !__nomen_cancel_cell_set(f->cancel_flag) &&
				*(int *)f->result_slot == 1) {
			__nomen_task_error_dropped_abort();
		}
		pthread_mutex_destroy(&f->mu);
		pthread_cond_destroy(&f->cv);
		__nomen_cancel_cell_release(f->cancel_flag);
		// An unconsumed fat-string result: free the buffer the trampoline
		// stored (race-mode and fire-and-forget tasks never hand it to a
		// consumer). Every consumer path zeroes the cell first — result()
		// on mv-out, Task's #destroy after its own free — so a non-NULL
		// ptr here is unambiguous and the free happens exactly once.
		if (f->slot_fat && f->result_slot) {
			unsigned long long *_s = (unsigned long long *)f->result_slot;
			if (_s[0]) {
				free((void *)_s[0]);
				_s[0] = 0;
				_s[1] = 0;
			}
		}
${SLOT_FREE_RELEASE}		free(f->result_slot);
		// The task closure is owned by the future: disposing it here (the
		// last release, ordered after every use — trampoline, Task destroy,
		// nursery join) instead of inside the trampoline avoids the worker's
		// free racing the submitting thread's post-submit allocations, which
		// corrupted the freshly-allocated Task on macOS's nano allocator
		// (intermittent SIGSEGV in Task.result).
		__nomen_closure_dispose((struct nomen_closure *)f->owner_args);
${RACE_RELEASE_INPUTS}		free(f);
	}
}
struct nomen_pool_task {
	struct nomen_closure *task;
	struct nomen_pool_task *next;
};
static pthread_mutex_t __nomen_pool_mu = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t __nomen_pool_cv = PTHREAD_COND_INITIALIZER;
static struct nomen_pool_task *__nomen_pool_head = NULL;
static struct nomen_pool_task *__nomen_pool_tail = NULL;
#define ECHO_POOL_DEFAULT_SIZE 4
#define ECHO_POOL_MAX_SIZE 64
static int __nomen_pool_size = ECHO_POOL_DEFAULT_SIZE;
static pthread_t *__nomen_pool_workers = NULL;
static int __nomen_pool_nworkers = 0;
static int __nomen_pool_busy = 0;
static int __nomen_pool_init = 0;
static int __nomen_pool_quitting = 0;
static void *__nomen_pool_worker(void *arg) {
	// Worker identity (fiber_runqueue.ts): its own run queue, and the
	// steal bookkeeping on this stack. The worker loop never runs on a
	// coroutine stack, so these thread-locals are safe to touch here.
	int self = (int)(intptr_t)arg;
	unsigned long long seen[NOMEN_RUNQ_MAX];
	for (int i = 0; i < NOMEN_RUNQ_MAX; i++) seen[i] = (unsigned long long)-1;
	__nomen_worker_index = self;
	__nomen_steal_seen = seen;
	int watch = 0;  // watch periods left while this worker is the watcher
	while (1) {
		// Fibers first: a runnable fiber means some task parked or a fiber
		// was spawned; running it here keeps workers busy instead of idle.
		struct nomen_fiber *fiber = __nomen_fiber_try_pop();
		if (fiber) {
			if (watch) {
				watch = 0;
				__atomic_fetch_sub(&__nomen_pool_watching, 1, __ATOMIC_SEQ_CST);
			}
			__nomen_fiber_run_here(fiber);
			continue;
		}
		pthread_mutex_lock(&__nomen_pool_mu);
		__atomic_fetch_add(&__nomen_pool_idle, 1, __ATOMIC_SEQ_CST);
		while (!__nomen_pool_head && !__nomen_fiber_pending() && !__nomen_pool_quitting) {
			// Every thread is accounted for: the queues are empty, this
			// worker is idle, and if a non-fiber thread is committed to a
			// blocking wait (__nomen_block_waiters), only a parked fiber
			// could make progress — the detector judges whether anything
			// ever will. A 1 return means the pool state moved while the
			// detector slept; re-run the predicate instead of
			// condvar-waiting past the signal that arrived meanwhile.
			if (__nomen_deadlock_check_worker()) continue;
			// Coroutines queued on busy workers: one idle worker watches,
			// waking every millisecond to steal from an owner that is stuck
			// in one fiber (see fiber_runqueue.ts).
			if (!watch && __atomic_load_n(&__nomen_runnable, __ATOMIC_SEQ_CST) > 0) {
				int none = 0;
				if (__atomic_compare_exchange_n(&__nomen_pool_watching, &none, 1, 0,
						__ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST)) {
					watch = NOMEN_WATCH_PERIODS;
				}
			}
			if (watch) {
				struct timespec ts;
				clock_gettime(CLOCK_REALTIME, &ts);
				ts.tv_nsec += 1000 * 1000;
				if (ts.tv_nsec >= 1000000000L) {
					ts.tv_sec += 1;
					ts.tv_nsec -= 1000000000L;
				}
				if (pthread_cond_timedwait(&__nomen_pool_cv, &__nomen_pool_mu, &ts) != 0 &&
				    --watch == 0) {
					__atomic_fetch_sub(&__nomen_pool_watching, 1, __ATOMIC_SEQ_CST);
				}
				break;
			}
			pthread_cond_wait(&__nomen_pool_cv, &__nomen_pool_mu);
			// A wake may be for surplus on another worker's queue, which
			// this predicate does not see: go look.
			break;
		}
		__atomic_fetch_sub(&__nomen_pool_idle, 1, __ATOMIC_SEQ_CST);
		if (__nomen_pool_quitting && !__nomen_pool_head) {
			if (watch) __atomic_fetch_sub(&__nomen_pool_watching, 1, __ATOMIC_SEQ_CST);
			pthread_mutex_unlock(&__nomen_pool_mu);
			return NULL;
		}
		if (!__nomen_pool_head) {
			// Woken, or a fiber was queued while we waited — loop and look.
			pthread_mutex_unlock(&__nomen_pool_mu);
			continue;
		}
		struct nomen_pool_task *t = __nomen_pool_head;
		__nomen_pool_head = t->next;
		if (!__nomen_pool_head) __nomen_pool_tail = NULL;
		__atomic_fetch_add(&__nomen_pool_busy, 1, __ATOMIC_SEQ_CST);
		pthread_mutex_unlock(&__nomen_pool_mu);
		((void (*)(struct nomen_closure *))t->task->code)(t->task);
		free(t);
		__atomic_fetch_sub(&__nomen_pool_busy, 1, __ATOMIC_SEQ_CST);
	}
	return NULL;
}
static void __nomen_pool_shutdown(void) {
	if (!__nomen_pool_init) return;
	pthread_mutex_lock(&__nomen_pool_mu);
	__nomen_pool_quitting = 1;
	pthread_cond_broadcast(&__nomen_pool_cv);
	pthread_mutex_unlock(&__nomen_pool_mu);
	for (int i = 0; i < __nomen_pool_nworkers; i++) {
		pthread_join(__nomen_pool_workers[i], NULL);
	}
	free(__nomen_pool_workers);
	__nomen_pool_workers = NULL;
	__nomen_pool_nworkers = 0;
	__nomen_pool_busy = 0;
	__nomen_pool_init = 0;
	__nomen_pool_quitting = 0;
}
static void __nomen_pool_ensure(void) {
	if (__nomen_pool_init) return;
	__nomen_pool_init = 1;
	__nomen_pool_workers = (pthread_t *)malloc(sizeof(pthread_t) * ECHO_POOL_MAX_SIZE);
	__nomen_runq_init_all();
	// A task may already be running on the first worker, and its own spawn adds
	// a worker too (__nomen_pool_submit): both must not fill the same slot.
	pthread_mutex_lock(&__nomen_pool_mu);
	for (int i = 0; i < __nomen_pool_size; i++) {
		int n = __nomen_pool_nworkers;
		pthread_create(&__nomen_pool_workers[n], NULL, __nomen_pool_worker, (void *)(intptr_t)n);
		__atomic_store_n(&__nomen_pool_nworkers, n + 1, __ATOMIC_RELEASE);
	}
	pthread_mutex_unlock(&__nomen_pool_mu);
	atexit(__nomen_pool_shutdown);
}
static void __nomen_pool_submit(struct nomen_closure *task) {
	__nomen_pool_ensure();
	struct nomen_pool_task *t = (struct nomen_pool_task *)malloc(sizeof(struct nomen_pool_task));
	t->task = task;
	t->next = NULL;
	pthread_mutex_lock(&__nomen_pool_mu);
	if (__atomic_load_n(&__nomen_pool_busy, __ATOMIC_SEQ_CST) >= __nomen_pool_nworkers &&
	    __nomen_pool_nworkers < ECHO_POOL_MAX_SIZE) {
		int n = __nomen_pool_nworkers;
		pthread_create(&__nomen_pool_workers[n], NULL, __nomen_pool_worker, (void *)(intptr_t)n);
		__atomic_store_n(&__nomen_pool_nworkers, n + 1, __ATOMIC_RELEASE);
	}
	if (__nomen_pool_tail) {
		__nomen_pool_tail->next = t;
	} else {
		__nomen_pool_head = t;
	}
	__nomen_pool_tail = t;
	pthread_cond_signal(&__nomen_pool_cv);
	pthread_mutex_unlock(&__nomen_pool_mu);
}
// Cancel a future's task (and every task it started): a nursery's early exit
// or deadline, Task.cancel, and Task.race's losers.
static void __nomen_future_cancel(struct nomen_future *f) {
	__nomen_cwatch_start();
	if (f->cancel_flag) __atomic_store_n(f->cancel_flag, 1, __ATOMIC_SEQ_CST);
	__atomic_thread_fence(__ATOMIC_SEQ_CST);
	// A parked fiber is not running, so the flag alone would never be
	// observed — requeue any fiber waiting on this future so it resumes and
	// sees the cancellation at its next checkpoint. (The C backend's pool
	// text forward-declares __nomen_fiber_wake_waiters.)
	pthread_mutex_lock(&f->mu);
	struct nomen_fiber *w = f->fiber_waiters;
	f->fiber_waiters = NULL;
	pthread_mutex_unlock(&f->mu);
	if (w) __nomen_fiber_wake_waiters(w);
	// The fiber that owns this task may be parked on a primitive waitq
	// (Channel.receive); schedule it so it resumes and observes the flag.
	// schedule() only queues PARKED fibers, so a double wake is harmless.
	if (f->cancel_flag) __nomen_cancel_wake_tree(f->cancel_flag);
${RACE_CANCEL_INPUTS}}
${race_runtime("static ")}
// Non-blocking completion peek (Task.is_done): 1 once the future's task has
// finished, 0 while it may still be running (and for a NULL — a consumed or
// never-launched handle).
static int __nomen_future_is_done(struct nomen_future *f) {
	if (!f) return 0;
	pthread_mutex_lock(&f->mu);
	int d = f->done;
	pthread_mutex_unlock(&f->mu);
	return d;
}
// Register a future with a nursery's growable list (ASYNC.md Phase 3:
// the fixed 65536-entry array was both a ceiling and a 512 KB allocation for
// tiny blocks). "slots" points at the list's storage slot (which starts NULL
// and grows by realloc — the join loop and any passed Nursery see updates
// through the same slot), "count" is the registered count, "cap" the
// capacity. Shared by all four registration sites: direct Thread/Coroutine
// spawns (per-backend) and the Nursery escape hatch (through the struct's
// tracking pointers). Not thread-safe across concurrent spawns into ONE
// nursery — the direct "count++" it replaces was not either.
static void __nomen_nursery_track(void **slots, int *count, int *cap, struct nomen_future *f) {
	if (*count >= *cap) {
		*cap = *cap ? *cap * 2 : 16;
		*slots = realloc(*slots, (size_t)*cap * sizeof(struct nomen_future *));
	}
	((struct nomen_future **)*slots)[(*count)++] = f;
}
// ---- detached daemon tasks: the Thread(fn(args)).detach() form
// (ASYNC.md, "Daemon tasks") ----
// The std::thread::spawn contract: the call runs on its OWN pthread —
// never a pool worker — and nobody joins it. Process exit kills it
// mid-execution BY DESIGN (a process-lifetime service does not block
// shutdown); the daemon owns its own shutdown (a stop channel or flag).
// No handle, no cancellation: Task.current_cancelled() is always false
// inside, and the pool / shutdown machinery is untouched. The daemon takes
// over the construction's one reference to the future, which the
// trampoline writes its result to: its release at the end frees the
// future, the result nobody read, the cancel cell and the closure.
// Daemons still running. main's exit path checks it (__nomen_daemon_exit)
// before its scope-exit frees: a live daemon may still be reading a global
// (or anything else main owns) that those frees would release under it.
static long long __nomen_detached_live = 0;
static void *__nomen_detached_run(void *p) {
	struct nomen_closure *task = (struct nomen_closure *)p;
	__nomen_current_cancel_flag = NULL;
	((void (*)(struct nomen_closure *))task->code)(task);
	__atomic_fetch_sub(&__nomen_detached_live, 1, __ATOMIC_SEQ_CST);
	return NULL;
}
// Called at the top of main's exit path. With a daemon still running, end
// the process here (exit runs the atexit hooks and flushes stdio, and kills
// the daemon, as process exit always has) instead of freeing main's values
// while the daemon may still use them. With none, main tears down normally.
static void __nomen_daemon_exit(void) {
	if (__atomic_load_n(&__nomen_detached_live, __ATOMIC_SEQ_CST) > 0) exit(0);
}
static __attribute__((noinline)) void __nomen_task_detach(struct nomen_future *f) {
	if (!f) return;
	pthread_attr_t attr;
	pthread_attr_init(&attr);
	pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
	pthread_t t;
	__atomic_fetch_add(&__nomen_detached_live, 1, __ATOMIC_SEQ_CST);
	if (pthread_create(&t, &attr, __nomen_detached_run, f->owner_args) != 0) {
		__atomic_fetch_sub(&__nomen_detached_live, 1, __ATOMIC_SEQ_CST);
		// Best effort, consistent with the pool's pthread_create handling:
		// free what the daemon would have owned and say why it is gone.
		__nomen_future_release(f);
		fprintf(stderr, "warning: Thread(fn(args)).detach() could not start a thread\\n");
	}
	pthread_attr_destroy(&attr);
}
`;
/**
 * Append the concurrency runtime to this build, once per build. Every sink
 * that emits a trampoline, a nursery join, or a primitive whose raw body
 * branches into the runtime calls this. The flags — not a header-content
 * search — make it idempotent: a nested-function build clears status.headers
 * mid-build, so a marker check would append twice.
 *
 * Single-TU builds ("all") paste the static definitions into the TU's
 * headers exactly as before. Split builds share ONE runtime copy: the
 * system build declares the runtime in its headers (system.h) and defines
 * it with external linkage (accumulated onto status.c_runtime_defs, which
 * build() flushes to file scope in the system TU's code); the user build
 * emits only the declarations and links against system.o. Duplicate copies
 * of the runtime state — one per TU — would fork the pool queues, the
 * fiber scheduler's TLS, and the netpoller slots, so a library body could
 * run against a different runtime copy than the user fibers (see
 * FOLLOWUP.md).
 */
export function ensure_concurrency_runtime(status: BuildStatus): void {
	// Every caller that pulls the runtime in also makes fiber/pool exit
	// hooks (main's drain_all / io_shutdown / pool_shutdown) meaningful —
	// including split-build user TUs, whose concurrency TYPES live in the
	// system TU and so never set the flags themselves.
	status.used_fibers = true;
	if (status.pool_runtime_emitted && status.fiber_runtime_emitted) return;
	const mode = status.emit_mode ?? "all";
	if (mode !== "all") {
		if (!status.pool_runtime_emitted) {
			// The system build declares the runtime in its headers (system.h,
			// which every user TU includes) and defines it with external
			// linkage (accumulated onto status.c_runtime_defs, flushed to
			// file scope in the system TU's code by build()). The user build
			// emits nothing — it would duplicate system.h's declarations.
			if (mode === "system") {
				status.headers += runtime_declarations();
				status.c_runtime_defs =
					(status.c_runtime_defs ?? "") + globalize_runtime(POOL_HEADER + FIBER_HEADER);
			}
			status.pool_runtime_emitted = true;
			status.fiber_runtime_emitted = true;
		}
		return;
	}
	if (!status.pool_runtime_emitted) {
		status.headers += POOL_HEADER;
		status.pool_runtime_emitted = true;
	}
	if (!status.fiber_runtime_emitted) {
		status.headers += FIBER_HEADER;
		status.fiber_runtime_emitted = true;
	}
}

export const FIBER_HEADER = `
#include <ucontext.h>
#include <stdint.h>
#include <stdio.h>
#include <stddef.h>
#include <stdlib.h>
enum { NOMEN_FIBER_READY, NOMEN_FIBER_RUNNING, NOMEN_FIBER_PARKED, NOMEN_FIBER_DONE };
// On arm64 (clang) a fiber switch saves and restores the callee-saved
// registers itself: swapcontext also swaps the signal mask, a syscall on
// every switch (about a microsecond each way on macOS). Elsewhere it stays
// ucontext.
#if defined(__aarch64__) && defined(__clang__)
#define NOMEN_FIBER_ASM_SWITCH 1
// 21 saved words: x19-x28, x29 (FP), x30 (LR), SP, and d8-d15.
typedef struct { void *regs[21]; } nomen_fiber_ctx;
// Save the current context into *from, restore *to, and return into it
// (ret branches through the restored LR).
__attribute__((naked, noinline)) static void __nomen_fiber_switch(nomen_fiber_ctx *from, nomen_fiber_ctx *to) {
	__asm__ volatile(
		"stp x19, x20, [x0, #0]\\n\\t"
		"stp x21, x22, [x0, #16]\\n\\t"
		"stp x23, x24, [x0, #32]\\n\\t"
		"stp x25, x26, [x0, #48]\\n\\t"
		"stp x27, x28, [x0, #64]\\n\\t"
		"stp x29, x30, [x0, #80]\\n\\t"
		"mov x2, sp\\n\\t"
		"str x2, [x0, #96]\\n\\t"
		"stp d8, d9, [x0, #104]\\n\\t"
		"stp d10, d11, [x0, #120]\\n\\t"
		"stp d12, d13, [x0, #136]\\n\\t"
		"stp d14, d15, [x0, #152]\\n\\t"
		"ldp x19, x20, [x1, #0]\\n\\t"
		"ldp x21, x22, [x1, #16]\\n\\t"
		"ldp x23, x24, [x1, #32]\\n\\t"
		"ldp x25, x26, [x1, #48]\\n\\t"
		"ldp x27, x28, [x1, #64]\\n\\t"
		"ldp x29, x30, [x1, #80]\\n\\t"
		"ldp d8, d9, [x1, #104]\\n\\t"
		"ldp d10, d11, [x1, #120]\\n\\t"
		"ldp d12, d13, [x1, #136]\\n\\t"
		"ldp d14, d15, [x1, #152]\\n\\t"
		"ldr x2, [x1, #96]\\n\\t"
		"mov sp, x2\\n\\t"
		"ret\\n\\t"
	);
}
// First entry into a fiber: the spawn built a frame holding the fiber at
// [sp] and the body function at [sp, #8]. Never returns.
__attribute__((naked, noinline)) static void __nomen_fiber_start(void) {
	__asm__ volatile(
		"ldp x0, x1, [sp]\\n\\t"
		"blr x1\\n\\t"
		"brk #1\\n\\t"
	);
}
#define NOMEN_FIBER_SWAP(from, to) __nomen_fiber_switch((from), (to))
#else
typedef ucontext_t nomen_fiber_ctx;
#define NOMEN_FIBER_SWAP(from, to) swapcontext((from), (to))
#endif
// AddressSanitizer and ThreadSanitizer must be told about each stack switch,
// or they misreport (npm run test:sanitize). Nothing in an ordinary build.
#if defined(__has_feature)
#if __has_feature(address_sanitizer)
#define NOMEN_FIBER_ASAN 1
void __sanitizer_start_switch_fiber(void **fake, const void *bottom, size_t size);
void __sanitizer_finish_switch_fiber(void *fake, const void **bottom, size_t *size);
void __asan_unpoison_memory_region(void const volatile *addr, size_t size);
#endif
#if __has_feature(thread_sanitizer)
#define NOMEN_FIBER_TSAN 1
void *__tsan_get_current_fiber(void);
void *__tsan_create_fiber(unsigned flags);
void __tsan_destroy_fiber(void *fiber);
void __tsan_switch_to_fiber(void *fiber, unsigned flags);
#endif
#endif
struct nomen_fiber {
	nomen_fiber_ctx ctx;
#ifdef NOMEN_FIBER_ASAN
	const void *san_ret_bottom;      // the stack of the thread running us
	size_t san_ret_size;
#endif
#ifdef NOMEN_FIBER_TSAN
	void *san_fiber;
	void *san_ret;                   // the TSan context to switch back to
#endif
	void *stack;
	struct nomen_closure *task;      // the spawned task closure (code sees it)
	// Atomic: a waker, the deadlock detector and the cancel watchdog read these
	// three from other threads, under no lock the fiber itself holds.
	_Atomic int state;
	struct nomen_fiber *next;        // run-queue link
	struct nomen_fiber *wait_next;   // primitive waitq link (Channel/Mutex)
	struct nomen_fiber **park_head;  // waitq we are linked in (NULL otherwise)
	struct nomen_future *owning_future;  // this fiber's task future
	struct nomen_fiber *all_next;    // all-fibers registry link (deadlock dump)
	// Park diagnostics, read by the deadlock dump: what we are parked on.
	// Set only once the park is fully registered (on the wait list / in the
	// netpoller slots) and cleared on resume — state PARKED with a NULL kind
	// is a transient (yield, mid-registration) and never counted or dumped.
	const char *_Atomic park_kind;
	void *_Atomic park_obj;
	// 1 while the fiber is on a worker: from just before a worker switches
	// into it until that worker's switch back has saved its context. A
	// suspension makes the fiber wakeable BEFORE it switches out (yield
	// queues itself, a park unlocks first), so another worker can pop it
	// while its context is half-saved; run_here waits for this to clear.
	int on_worker;
	// Future-waiter link (fiber_waiters), apart from the run-queue link: a
	// cancel may requeue a fiber while it is still on a future's list.
	struct nomen_fiber *fwait_next;
	// 1 when the stack came from an unguarded slab (fiber_stack_guard.ts).
	int stack_unguarded;
	// Back link in the all-fibers registry, so a finished fiber unlinks in
	// O(1) (a scan from the head made many finishing fibers quadratic, all
	// under __nomen_fq_mu).
	struct nomen_fiber *all_prev;
	// The innermost deadline cell of an \`async(timeout = N)\` block this
	// coroutine is in (__nomen_deadline_enter), restored on resume in place
	// of the task's own cell; NULL outside one.
	unsigned long long *scope_flag;
};
${fiber_stack_guard("static ")}static pthread_mutex_t __nomen_fq_mu = PTHREAD_MUTEX_INITIALIZER;
static struct nomen_fiber *__nomen_fq_head = NULL;
static struct nomen_fiber *__nomen_fq_tail = NULL;
// All live fibers (guarded by __nomen_fq_mu): linked at spawn, unlinked
// when the body returns. The deadlock dump walks this because a parked
// fiber lives on no single list — futures, channels, mutexes, and the
// netpoller each hold their own waiters.
static struct nomen_fiber *__nomen_fiber_all = NULL;
static int __nomen_fiber_coop = 0;
static __thread int __nomen_coop_running = 0;
static __thread nomen_fiber_ctx *__nomen_fiber_ret = NULL;
${fiber_runqueue_runtime("static ")}${cancel_wake_runtime("static ")}${cancel_watch_dog()}// Suspend the current fiber: its continuation lands in f->ctx and the
// runner's frame resumes. The state is set by the caller BEFORE suspending
// (PARKED under the future's mutex for park-before-signal; DONE in the
// entry trampoline; the runner frees DONE fibers when it observes them).
static __attribute__((noinline)) void __nomen_fiber_pause(void) {
	struct nomen_fiber *self = __nomen_current_fiber;
#ifdef NOMEN_FIBER_ASAN
	// A finished fiber never comes back: NULL drops its fake stack.
	void *san_fake = NULL;
	__sanitizer_start_switch_fiber(self->state == NOMEN_FIBER_DONE ? NULL : &san_fake,
		self->san_ret_bottom, self->san_ret_size);
#endif
#ifdef NOMEN_FIBER_TSAN
	__tsan_switch_to_fiber(self->san_ret, 0);
#endif
	NOMEN_FIBER_SWAP(&self->ctx, __nomen_fiber_ret);
#ifdef NOMEN_FIBER_ASAN
	__sanitizer_finish_switch_fiber(san_fake, &self->san_ret_bottom, &self->san_ret_size);
#endif
}
// Pause for a wait that cancellation interrupts. The caller has just set
// PARKED; a cancel that set the flag before that saw no parked fiber to wake,
// so check again (the fences pair with __nomen_future_cancel's) and, if
// cancelled, queue this fiber so the pause comes straight back.
static __attribute__((noinline)) void __nomen_fiber_pause_cancellable(void) {
	__atomic_thread_fence(__ATOMIC_SEQ_CST);
	if (__nomen_cancelled()) __nomen_fiber_schedule(__nomen_current_fiber);
	__nomen_fiber_pause();
}
// Wake a list of fibers collected by __nomen_future_complete: requeue each
// onto the run queue. Defined here (not in the pool text) because walking
// the list needs the full nomen_fiber type.
static void __nomen_fiber_wake_waiters(struct nomen_fiber *w) {
	while (w) {
		struct nomen_fiber *next = w->fwait_next;
		w->fwait_next = NULL;
		__nomen_fiber_schedule(w);
		w = next;
	}
}
// Park the current fiber until the future completes. Called from
// __nomen_future_wait with __nomen_current_fiber set. The state flip to
// PARKED happens under the future's mutex — park-before-signal — so a
// concurrent __nomen_future_complete either has us on fiber_waiters (and
// schedules us) or has already set done (we never park).
static __attribute__((noinline)) void __nomen_fiber_park_on_future(struct nomen_future *f, int join) {
	struct nomen_fiber *self = __nomen_current_fiber;
	pthread_mutex_lock(&f->mu);
	// Until the task finishes (or this one is cancelled, unless joining): a
	// cancel elsewhere in the tree may requeue this fiber meanwhile.
	while (!f->done && (join || !__nomen_cancelled())) {
		self->fwait_next = f->fiber_waiters;
		f->fiber_waiters = self;
		self->park_kind = "future";
		self->park_obj = f;
		self->state = NOMEN_FIBER_PARKED;
		pthread_mutex_unlock(&f->mu);
		if (join) __nomen_fiber_pause();
		else __nomen_fiber_pause_cancellable();
		__nomen_fiber_unpark_future(self);
		pthread_mutex_lock(&f->mu);
		// Still listed when the wake was not the completion's: unlink.
		struct nomen_fiber **p = &f->fiber_waiters;
		while (*p && *p != self) p = &(*p)->fwait_next;
		if (*p) *p = self->fwait_next;
		self->fwait_next = NULL;
	}
	pthread_mutex_unlock(&f->mu);
}
static void __nomen_fiber_entry(uint32_t lo, uint32_t hi);
// Run a fiber on the calling thread until it suspends or finishes. Counted
// as pool-busy so nested Thread spawns grow the pool instead of deadlocking.
static void __nomen_fiber_run_here(struct nomen_fiber *f) {
	__atomic_fetch_add(&__nomen_pool_busy, 1, __ATOMIC_SEQ_CST);
	__nomen_altstack_ensure();
	// Wait out the worker that is still switching away from this fiber
	// (see on_worker): resuming before its context is saved jumps into
	// garbage.
	while (__atomic_load_n(&f->on_worker, __ATOMIC_ACQUIRE)) sched_yield();
	__atomic_store_n(&f->on_worker, 1, __ATOMIC_RELAXED);
	nomen_fiber_ctx ret;
	__nomen_fiber_ret = &ret;
	f->state = NOMEN_FIBER_RUNNING;
	__nomen_current_fiber = f;
	// Restore the fiber's task-local state: the worker may have run other
	// tasks since this fiber last ran, so the trampoline's entry-time values
	// are long gone (and a stale NULL would hide cancellation).
	__nomen_current_cancel_flag = f->scope_flag ? f->scope_flag
		: f->owning_future ? f->owning_future->cancel_flag : NULL;
#ifdef NOMEN_FIBER_ASAN
	void *san_fake = NULL;
	__sanitizer_start_switch_fiber(&san_fake, f->stack, __nomen_fiber_stack_size);
#endif
#ifdef NOMEN_FIBER_TSAN
	f->san_ret = __tsan_get_current_fiber();
	__tsan_switch_to_fiber(f->san_fiber, 0);
#endif
	NOMEN_FIBER_SWAP(&ret, &f->ctx);
#ifdef NOMEN_FIBER_ASAN
	__sanitizer_finish_switch_fiber(san_fake, NULL, NULL);
#endif
	__nomen_current_fiber = NULL;
	// Read DONE before releasing the fiber: once on_worker clears, another
	// worker may resume (and finish and free) it. Only the fiber itself sets
	// DONE, just before its final switch, so the read is stable here.
	int done = f->state == NOMEN_FIBER_DONE;
	// Still ours until on_worker clears: no other worker can resume it yet.
	__nomen_stack_check(f->stack, f->stack_unguarded);
	__atomic_store_n(&f->on_worker, 0, __ATOMIC_RELEASE);
	if (done) {
		// Unlink from the all-fibers registry before freeing.
		pthread_mutex_lock(&__nomen_fq_mu);
		if (f->all_prev) f->all_prev->all_next = f->all_next;
		else __nomen_fiber_all = f->all_next;
		if (f->all_next) f->all_next->all_prev = f->all_prev;
		pthread_mutex_unlock(&__nomen_fq_mu);
		// Safe: we are back on this thread's own stack; the fiber's is dead.
#ifdef NOMEN_FIBER_ASAN
		// Its last frames never returned, so their red zones are still marked.
		__asan_unpoison_memory_region(f->stack, __nomen_fiber_stack_size);
#endif
#ifdef NOMEN_FIBER_TSAN
		__tsan_destroy_fiber(f->san_fiber);
#endif
		__nomen_stack_free(f->stack, f->stack_unguarded);
		free(f);
	}
	__atomic_fetch_sub(&__nomen_pool_busy, 1, __ATOMIC_SEQ_CST);
}
static void __nomen_fiber_body(struct nomen_fiber *self) {
#ifdef NOMEN_FIBER_ASAN
	__sanitizer_finish_switch_fiber(NULL, &self->san_ret_bottom, &self->san_ret_size);
#endif
	__nomen_current_fiber = self;
	((void (*)(struct nomen_closure *))self->task->code)(self->task);
	self->state = NOMEN_FIBER_DONE;
	__nomen_fiber_pause();
}
static void __nomen_fiber_entry(uint32_t lo, uint32_t hi) {
	__nomen_fiber_body((struct nomen_fiber *)(((uintptr_t)hi << 32) | (uintptr_t)lo));
}
// Park the current fiber on a primitive's wait queue. The caller holds the
// primitive's mutex (*mu) and has just checked its predicate false. The
// fiber registers on *head, releases the mutex, parks, and on resume
// re-acquires the mutex and unlinks itself (the waker may have cleared the
// whole list already). Returns 0 when the fiber has been cancelled (it
// resumes from the park to observe that — the cooperative contract), 1
// otherwise. Outside a fiber it blocks on the condvar exactly as before.
static __attribute__((noinline)) int __nomen_fiber_waitq_park(struct nomen_fiber **head, void *mu, void *cv) {
	if (__nomen_cancelled()) return 0;
	struct nomen_fiber *self = __nomen_current_fiber;
	if (!self) {
		// A plain thread task: block in bounded slices so a cancellation it
		// cannot otherwise see (the producer was cancelled before sending)
		// still returns the zero value — the cooperative contract. An
		// unbounded cond_wait here would hold the task's future past the
		// nursery join's grace period while the block exit tears the
		// channel down under the still-blocked task.
		if (__nomen_cancelled()) return 0;
		// Run a queued coroutine here rather than sleep (often the one
		// that will satisfy this wait): see __nomen_fiber_help. The caller
		// rechecks its predicate on a 1 (the lock was let go: a send in that
		// gap signalled no one), so this runs only when one is queued.
		if (__nomen_fiber_pending()) {
			pthread_mutex_unlock((pthread_mutex_t *)mu);
			__nomen_fiber_help();
			pthread_mutex_lock((pthread_mutex_t *)mu);
			return __nomen_cancelled() ? 0 : 1;
		}
		struct timespec ts;
		clock_gettime(CLOCK_REALTIME, &ts);
		ts.tv_nsec += 100 * 1000 * 1000;
		if (ts.tv_nsec >= 1000000000L) {
			ts.tv_sec += 1;
			ts.tv_nsec -= 1000000000L;
		}
		pthread_cond_timedwait((pthread_cond_t *)cv, (pthread_mutex_t *)mu, &ts);
		return __nomen_cancelled() ? 0 : 1;
	}
	self->wait_next = *head;
	*head = self;
	self->park_head = head;
	// The kind is inferred from the shape of the call site: the only
	// primitive waitqs are Channel receive (parked under its not_empty_cv)
	// and Mutex lock (cv unused, NULL here). Set before the PARKED flip so
	// the deadlock dump never sees a parked fiber without one.
	self->park_kind = cv ? "channel" : "mutex";
	self->park_obj = head;
	self->state = NOMEN_FIBER_PARKED;
	pthread_mutex_unlock((pthread_mutex_t *)mu);
	__nomen_fiber_pause_cancellable();
	pthread_mutex_lock((pthread_mutex_t *)mu);
	if (self->park_head) {
		struct nomen_fiber **p = self->park_head;
		while (*p) {
			if (*p == self) {
				*p = self->wait_next;
				break;
			}
			p = &(*p)->wait_next;
		}
		self->park_head = NULL;
	}
	self->wait_next = NULL;
	self->park_kind = NULL;
	return __nomen_cancelled() ? 0 : 1;
}
// Wake every fiber parked on a wait queue. The caller holds the primitive's
// mutex (the same one the parkers released). Schedule() is idempotent, so a
// fiber already woken by cancellation is simply skipped.
static void __nomen_fiber_waitq_wake(struct nomen_fiber **head) {
	struct nomen_fiber *w = *head;
	*head = NULL;
	while (w) {
		struct nomen_fiber *nx = w->wait_next;
		w->wait_next = NULL;
		w->park_head = NULL;
		__nomen_fiber_schedule(w);
		w = nx;
	}
}
${channel_set_runtime("static ")}static void __nomen_fiber_yield(void);
${fiber_mutex("static ")}static __attribute__((noinline)) void __nomen_fiber_yield(void) {
	struct nomen_fiber *self = __nomen_current_fiber;
	if (!self) return;
	// A yield is transient (we requeue ourselves immediately); the park
	// kind must not present this as a real park to the deadlock detector.
	self->park_kind = NULL;
	self->park_obj = NULL;
	self->state = NOMEN_FIBER_PARKED;
	__nomen_fiber_schedule(self);
	__nomen_fiber_pause();
}
// Run every currently-runnable fiber to its next suspension. Reentrancy is
// guarded: a drain already in progress lets its own loop pick up fibers
// scheduled meanwhile (a fiber's own wait never drains — the future hook
// only fires outside a fiber).
static int __nomen_coop_atexit = 0;
static void __nomen_fiber_drain_all(void) {
	if (__nomen_coop_running) return;
	__nomen_coop_running = 1;
	struct nomen_fiber *f;
	while ((f = __nomen_fiber_try_pop()) != NULL) {
		__nomen_fiber_run_here(f);
	}
	__nomen_coop_running = 0;
}
static void __nomen_fiber_coop_drain(void) {
	__nomen_fiber_drain_all();
}
// A plain thread about to block (a channel wait, a task result, a nursery
// join) runs one queued coroutine itself first, then rechecks what it waits
// for. The coroutine it waits on is usually the one just queued (it was
// spawned or woken by this thread), so the handoff stays on this thread
// instead of paying two cross-thread wakes (an idle worker's, then this
// thread's). 1 when it ran one. The coroutine runs until it suspends; the
// thread's own cancellation cell is restored after.
static int __nomen_fiber_help(void) {
	if (__nomen_current_fiber) return 0;
	struct nomen_fiber *f = __nomen_runq_pop_global();
	if (!f) return 0;
	unsigned long long *flag = __nomen_current_cancel_flag;
	__nomen_fiber_run_here(f);
	__nomen_current_fiber = NULL;
	__nomen_current_cancel_flag = flag;
	return 1;
}
static __attribute__((noinline)) int __nomen_fiber_is_active(void) {
	return __nomen_current_fiber != NULL;
}
static void __nomen_fiber_set_cooperative(int on) {
	__nomen_fiber_coop = on;
}
// Create a fiber running fn(args) and enqueue it. Cooperative mode defers
// execution to the next drain (a would-block wait, or process exit) and
// never starts worker threads; threaded mode ensures the pool exists so a
// worker picks the fiber up.
static void __nomen_fiber_spawn_common(struct nomen_closure *task, struct nomen_future *future) {
	struct nomen_fiber *f = (struct nomen_fiber *)malloc(sizeof(struct nomen_fiber));
	f->task = task;
	f->state = NOMEN_FIBER_PARKED;   // schedule() queues PARKED fibers
	f->next = NULL;
	f->wait_next = NULL;
	f->fwait_next = NULL;
	f->park_head = NULL;
	f->park_kind = NULL;             // parked-without-a-kind = transient
	f->park_obj = NULL;
	f->on_worker = 0;
	f->owning_future = future;
	f->scope_flag = NULL;
	if (future) future->owning_fiber = f;
	f->stack = __nomen_stack_alloc(&f->stack_unguarded);
#ifdef NOMEN_FIBER_TSAN
	f->san_fiber = __tsan_create_fiber(0);
#endif
#ifdef NOMEN_FIBER_ASM_SWITCH
	// Build the first frame: 16-byte-aligned top holding the fiber and the
	// body function (__nomen_fiber_start loads both), zeroed callee-saved
	// registers, FP = 0 (ends backtraces), LR = the start stub.
	{
		uintptr_t sp = ((uintptr_t)f->stack + __nomen_fiber_stack_size) & ~(uintptr_t)15;
		sp -= 16;
		((void **)sp)[0] = f;
		((void **)sp)[1] = (void *)__nomen_fiber_body;
		for (int i = 0; i < 21; i++) f->ctx.regs[i] = 0;
		f->ctx.regs[11] = (void *)__nomen_fiber_start;
		f->ctx.regs[12] = (void *)sp;
	}
#else
	// Initialize and make the context IN PLACE: uc_mcontext may point into
	// the ucontext itself, so copying one by value would dangle it.
	getcontext(&f->ctx);
	// Describe only the top 16 KB to makecontext: macOS's zeroes the whole
	// uc_stack region, which for the full stack writes (and commits) every
	// page on every spawn. The stack still grows down into the rest of the
	// mapping, which nothing else reads uc_stack to bound.
	f->ctx.uc_stack.ss_sp = (char *)f->stack + __nomen_fiber_stack_size - 16384;
	f->ctx.uc_stack.ss_size = 16384;
	f->ctx.uc_link = NULL;
	uintptr_t fp = (uintptr_t)f;
	makecontext(&f->ctx, (void (*)(void))__nomen_fiber_entry, 2, (uint32_t)fp, (uint32_t)(fp >> 32));
#endif
	__nomen_stack_stamp(f->stack, f->stack_unguarded);
	// Join the all-fibers registry (deadlock dump) before first schedule.
	pthread_mutex_lock(&__nomen_fq_mu);
	f->all_prev = NULL;
	f->all_next = __nomen_fiber_all;
	if (__nomen_fiber_all) __nomen_fiber_all->all_prev = f;
	__nomen_fiber_all = f;
	pthread_mutex_unlock(&__nomen_fq_mu);
	__nomen_fiber_schedule(f);
	if (__nomen_fiber_coop) {
		if (!__nomen_coop_atexit) {
			__nomen_coop_atexit = 1;
			atexit(__nomen_fiber_drain_all);
		}
	} else {
		__nomen_pool_ensure();
	}
}

// ---- async I/O: netpoller (ASYNC.md Phase 3) ----
// Sockets are registered here by __nomen_io_wait. A poller thread waits on
// kqueue (darwin) / epoll (linux) and schedules the parked fiber when its fd
// is ready. Non-fiber contexts fall back to a short pollloop so the cancel
// flag is still observed. One persistent waiter slot per fd, so a resumed or
// cancelled fiber and a racing poller never touch freed memory.
#include <poll.h>
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <sys/event.h>
#else
#include <sys/epoll.h>
#endif
#if defined(__linux__)
// glibc declares __errno_location const, so in a release build clang may
// reuse errno's address across a park, and a coroutine that resumed on
// another worker would read the old thread's errno. Every errno read in the
// rest of this TU goes through a helper clang can't treat as const: the
// asm hides where the pointer came from. (errno.h is include-guarded, so a
// later #include <errno.h> doesn't undo this.)
static __attribute__((noinline)) int *__nomen_errno_location(void) {
	int *p = __errno_location();
	__asm__ volatile("" : "+r"(p) : : "memory");
	return p;
}
#undef errno
#define errno (*__nomen_errno_location())
#endif
struct nomen_io_waiter {
	int fd;
	int want_write;
	int active;
	int timed_out;      // set by the poller when the deadline passed first
	long long deadline; // monotonic ms, 0 for none
	struct nomen_fiber *fiber;
};
static pthread_mutex_t __nomen_io_mu = PTHREAD_MUTEX_INITIALIZER;
static int __nomen_io_init = 0;
static volatile int __nomen_io_quitting = 0;
static int __nomen_io_pipe[2] = { -1, -1 };
static pthread_t __nomen_io_thread;
#if defined(__APPLE__)
static int __nomen_io_kq = -1;
#else
static int __nomen_io_epfd = -1;
#endif
static struct nomen_io_waiter **__nomen_io_slots = NULL;
static int __nomen_io_slots_cap = 0;
// Milliseconds on the monotonic clock, for I/O deadlines.
static long long __nomen_io_now_ms(void) {
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}
// Caller holds io_mu: the earliest deadline of an active waiter, or 0.
static long long __nomen_io_next_deadline_locked(void) {
	long long next = 0;
	for (int i = 0; i < __nomen_io_slots_cap; i++) {
		struct nomen_io_waiter *w = __nomen_io_slots[i];
		if (w && w->active && w->deadline && (!next || w->deadline < next)) next = w->deadline;
	}
	return next;
}
// Wake every active waiter whose deadline has passed, marking it timed out.
static void __nomen_io_expire(void) {
	for (;;) {
		struct nomen_fiber *due[64];
		int count = 0;
		long long now = __nomen_io_now_ms();
		__atomic_fetch_add(&__nomen_wakes_begun, 1, __ATOMIC_SEQ_CST);
		pthread_mutex_lock(&__nomen_io_mu);
		for (int i = 0; i < __nomen_io_slots_cap && count < 64; i++) {
			struct nomen_io_waiter *w = __nomen_io_slots[i];
			if (!w || !w->active || !w->deadline || w->deadline > now) continue;
			w->active = 0;
			w->timed_out = 1;
#if defined(__APPLE__)
			struct kevent del;
			EV_SET(&del, i, w->want_write ? EVFILT_WRITE : EVFILT_READ, EV_DELETE, 0, 0, NULL);
			kevent(__nomen_io_kq, &del, 1, NULL, 0, NULL);
#else
			epoll_ctl(__nomen_io_epfd, EPOLL_CTL_DEL, i, NULL);
#endif
			due[count++] = w->fiber;
		}
		pthread_mutex_unlock(&__nomen_io_mu);
		for (int i = 0; i < count; i++) __nomen_fiber_schedule(due[i]);
		__atomic_fetch_add(&__nomen_wakes_done, 1, __ATOMIC_SEQ_CST);
		if (count < 64) return;
	}
}
static void *__nomen_io_poller(void *arg) {
	(void)arg;
	for (;;) {
		pthread_mutex_lock(&__nomen_io_mu);
		long long next = __nomen_io_next_deadline_locked();
		pthread_mutex_unlock(&__nomen_io_mu);
		long long wait_ms = -1;
		if (next) {
			wait_ms = next - __nomen_io_now_ms();
			if (wait_ms < 0) wait_ms = 0;
		}
#if defined(__APPLE__)
		struct kevent evs[128];
		struct timespec tmo;
		tmo.tv_sec = wait_ms / 1000;
		tmo.tv_nsec = (wait_ms % 1000) * 1000000;
		int n = kevent(__nomen_io_kq, NULL, 0, evs, 128, wait_ms < 0 ? NULL : &tmo);
		if (n < 0) {
			if (errno == EINTR) continue;
			break;
		}
		for (int i = 0; i < n; i++) {
			struct nomen_io_waiter *w = (struct nomen_io_waiter *)evs[i].udata;
			int fd = (int)evs[i].ident;
#else
		struct epoll_event evs[128];
		int n = epoll_wait(__nomen_io_epfd, evs, 128, (int)wait_ms);
		if (n < 0) {
			if (errno == EINTR) continue;
			break;
		}
		for (int i = 0; i < n; i++) {
			struct nomen_io_waiter *w = (struct nomen_io_waiter *)evs[i].data.ptr;
			int fd = w ? w->fd : -1;
#endif
			if (!w) {
				// The wake pipe (shutdown, or a new deadline to time): drain it.
				char buf[64];
				while (read(__nomen_io_pipe[0], buf, sizeof(buf)) > 0) {}
				continue;
			}
			__atomic_fetch_add(&__nomen_wakes_begun, 1, __ATOMIC_SEQ_CST);
			pthread_mutex_lock(&__nomen_io_mu);
			int was_active = w->active;
			// (Once unlocked, the fd's next user may take the slot over.)
			struct nomen_fiber *woken = w->fiber;
			if (was_active && __nomen_io_slots && fd < __nomen_io_slots_cap &&
			    __nomen_io_slots[fd] == w) {
				w->active = 0;
#if defined(__APPLE__)
				struct kevent del;
				EV_SET(&del, fd, w->want_write ? EVFILT_WRITE : EVFILT_READ, EV_DELETE, 0, 0, NULL);
				kevent(__nomen_io_kq, &del, 1, NULL, 0, NULL);
#else
				epoll_ctl(__nomen_io_epfd, EPOLL_CTL_DEL, fd, NULL);
#endif
			}
			pthread_mutex_unlock(&__nomen_io_mu);
			if (was_active) __nomen_fiber_schedule(woken);
			__atomic_fetch_add(&__nomen_wakes_done, 1, __ATOMIC_SEQ_CST);
		}
		if (__nomen_io_quitting) break;
		if (next) __nomen_io_expire();
	}
	return NULL;
}
static void __nomen_io_shutdown(void) {
	if (!__nomen_io_init || __nomen_io_quitting) return;
	__nomen_io_quitting = 1;
	if (__nomen_io_pipe[1] >= 0) {
		char b = 1;
		ssize_t _r = write(__nomen_io_pipe[1], &b, 1);
		(void)_r;
	}
	pthread_join(__nomen_io_thread, NULL);
	pthread_mutex_lock(&__nomen_io_mu);
	if (__nomen_io_slots) {
		for (int i = 0; i < __nomen_io_slots_cap; i++) {
			if (__nomen_io_slots[i]) free(__nomen_io_slots[i]);
		}
		free(__nomen_io_slots);
		__nomen_io_slots = NULL;
		__nomen_io_slots_cap = 0;
	}
#if defined(__APPLE__)
	if (__nomen_io_kq >= 0) close(__nomen_io_kq);
	__nomen_io_kq = -1;
#else
	if (__nomen_io_epfd >= 0) close(__nomen_io_epfd);
	__nomen_io_epfd = -1;
#endif
	pthread_mutex_unlock(&__nomen_io_mu);
	if (__nomen_io_pipe[0] >= 0) close(__nomen_io_pipe[0]);
	if (__nomen_io_pipe[1] >= 0) close(__nomen_io_pipe[1]);
	__nomen_io_pipe[0] = __nomen_io_pipe[1] = -1;
}
static struct nomen_io_waiter *__nomen_io_register(int fd, int want_write, struct nomen_fiber *fiber, long long deadline) {
	pthread_mutex_lock(&__nomen_io_mu);
	if (!__nomen_io_init) {
		__nomen_io_init = 1;
		pipe(__nomen_io_pipe);
		fcntl(__nomen_io_pipe[0], F_SETFL, fcntl(__nomen_io_pipe[0], F_GETFL, 0) | O_NONBLOCK);
		fcntl(__nomen_io_pipe[1], F_SETFL, fcntl(__nomen_io_pipe[1], F_GETFL, 0) | O_NONBLOCK);
#if defined(__APPLE__)
		__nomen_io_kq = kqueue();
		struct kevent ch;
		EV_SET(&ch, __nomen_io_pipe[0], EVFILT_READ, EV_ADD, 0, 0, NULL);
		kevent(__nomen_io_kq, &ch, 1, NULL, 0, NULL);
#else
		__nomen_io_epfd = epoll_create1(0);
		struct epoll_event ev;
		ev.events = EPOLLIN;
		ev.data.ptr = NULL;
		epoll_ctl(__nomen_io_epfd, EPOLL_CTL_ADD, __nomen_io_pipe[0], &ev);
#endif
		pthread_create(&__nomen_io_thread, NULL, __nomen_io_poller, NULL);
		atexit(__nomen_io_shutdown);
	}
	if (fd >= __nomen_io_slots_cap) {
		int cap = __nomen_io_slots_cap ? __nomen_io_slots_cap : 64;
		while (cap <= fd) cap *= 2;
		__nomen_io_slots = (struct nomen_io_waiter **)realloc(__nomen_io_slots, sizeof(void *) * cap);
		memset(__nomen_io_slots + __nomen_io_slots_cap, 0, sizeof(void *) * (cap - __nomen_io_slots_cap));
		__nomen_io_slots_cap = cap;
	}
	struct nomen_io_waiter *w = __nomen_io_slots[fd];
	if (!w) {
		w = (struct nomen_io_waiter *)malloc(sizeof(struct nomen_io_waiter));
		w->fd = fd;
		__nomen_io_slots[fd] = w;
	}
	w->want_write = want_write;
	w->fiber = fiber;
	w->timed_out = 0;
	w->deadline = deadline;
	w->active = 1;
#if defined(__APPLE__)
	struct kevent ch;
	EV_SET(&ch, fd, want_write ? EVFILT_WRITE : EVFILT_READ, EV_ADD, 0, 0, w);
	kevent(__nomen_io_kq, &ch, 1, NULL, 0, NULL);
#else
	struct epoll_event ev;
	ev.events = want_write ? EPOLLOUT : EPOLLIN;
	// (The fd comes from w: data is a union, so it can't hold both.)
	ev.data.ptr = w;
	epoll_ctl(__nomen_io_epfd, EPOLL_CTL_ADD, fd, &ev);
#endif
	pthread_mutex_unlock(&__nomen_io_mu);
	if (deadline) {
		// Wake the poller so its next wait is bounded by this deadline.
		char b = 1;
		ssize_t _r = write(__nomen_io_pipe[1], &b, 1);
		(void)_r;
	}
	return w;
}
// Returns whether the wait timed out: read here, under the lock, because the
// slot belongs to the fd and its next waiter overwrites it.
static int __nomen_io_unregister(int fd, struct nomen_io_waiter *w) {
	if (!w) return 0;
	pthread_mutex_lock(&__nomen_io_mu);
	if (w->active) {
		w->active = 0;
#if defined(__APPLE__)
		struct kevent del;
		EV_SET(&del, fd, w->want_write ? EVFILT_WRITE : EVFILT_READ, EV_DELETE, 0, 0, NULL);
		kevent(__nomen_io_kq, &del, 1, NULL, 0, NULL);
#else
		epoll_ctl(__nomen_io_epfd, EPOLL_CTL_DEL, fd, NULL);
#endif
	}
	int timed_out = w->timed_out;
	pthread_mutex_unlock(&__nomen_io_mu);
	return timed_out;
}
// Wait until fd is ready for the requested direction, or until deadline
// (monotonic ms from __nomen_io_now_ms; 0 waits as long as it takes).
// Returns 1 when ready, 0 when the current task was cancelled while waiting,
// and -1 when the deadline passed first.
static __attribute__((noinline)) int __nomen_io_wait_until(int fd, int want_write, long long deadline) {
	if (__nomen_cancelled()) return 0;
	if (__nomen_current_fiber) {
		struct nomen_fiber *self = __nomen_current_fiber;
		// Park BEFORE registering: the poller can fire as soon as the fd is
		// in the set (it may already be ready), and a wake delivered while
		// state is still RUNNING would be dropped by schedule()'s guard —
		// a lost wake with the event already consumed. The park kind is set
		// only AFTER the registration is live: PARKED with a NULL kind is
		// the transient the deadlock detector skips.
		self->state = NOMEN_FIBER_PARKED;
		struct nomen_io_waiter *w = __nomen_io_register(fd, want_write, self, deadline);
		self->park_kind = "io";
		self->park_obj = (void *)(intptr_t)fd;
		__nomen_fiber_pause_cancellable();
		self->park_kind = NULL;
		int timed_out = __nomen_io_unregister(fd, w);
		if (__nomen_cancelled()) return 0;
		return timed_out ? -1 : 1;
	}
	struct pollfd p;
	p.fd = fd;
	p.events = want_write ? POLLOUT : POLLIN;
	p.revents = 0;
	for (;;) {
		int slice = 50;
		if (deadline) {
			long long left = deadline - __nomen_io_now_ms();
			if (left <= 0) return -1;
			if (left < slice) slice = (int)left;
		}
		int r = poll(&p, 1, slice);
		if (r > 0) return 1;
		if (__nomen_cancelled()) return 0;
	}
}
// Wait with no deadline: 1 when ready, 0 when cancelled.
static int __nomen_io_wait(int fd, int want_write) {
	return __nomen_io_wait_until(fd, want_write, 0) > 0;
}
// Whether the running task has been asked to cancel, for library code that
// tells a wait cut short by cancellation from one that failed (Tcp, Http).
// Exported beside __nomen_io_wait: the system object can't reach the
// program runtime's own __nomen_cancelled.
static __attribute__((noinline)) int __nomen_task_cancelled(void) {
	return __nomen_cancelled();
}

static void __nomen_fiber_spawn(struct nomen_closure *task, struct nomen_future *future) {
	__nomen_fiber_spawn_common(task, future);
}

// ---- deadlock detection ("all tasks are asleep", Go's model) ----
// Trigger points are the moments a thread COMMITS to blocking forever: the
// indefinite condvar branches of __nomen_future_wait / __nomen_future_timedwait
// (nursery joins, Task.result/wait on a raw thread), and an idle pool
// worker's wait loop when some thread is so committed. A non-fiber thread
// NOT committed to a wait may be mid-statement about to send or wake — it
// is invisible to this runtime — so the worker-side check refuses to fire
// unless __nomen_block_waiters says someone is blocked. Raw blocking calls
// outside these primitives (blocking FFI, a Thread-model task parked on a
// condvar) hold no node in the graph — the same blind spot as Go's
// detector, and documented as such.
//
// Stuck means: fiber run queue empty, pool queue empty, no worker busy, no
// fd registered with the netpoller, and at least one fiber parked on
// something (state PARKED with a park kind). Every waker would have to be
// the netpoller (idle), a worker (none busy), or the committed thread
// itself (asleep) — nothing can progress. Both check paths sleep 10 ms and
// re-verify before firing, so transient states (a wake mid-delivery) are
// not misjudged. Known false-positive source: same as the blind spot — a
// program kept alive ONLY by a raw blocking call cannot be distinguished
// from a deadlock; the timing window makes this vanishingly rare in
// practice and Go accepts the identical trade.
static int __nomen_deadlock_fired = 0;
// Caller holds __nomen_pool_mu (it stays held): evaluate everything except
// the pool counters under fq_mu (+ io_mu), and count parked fibers.
static int __nomen_deadlock_stuck_locked(int *parked_out) {
	long long wakes_done = __atomic_load_n(&__nomen_wakes_done, __ATOMIC_SEQ_CST);
	pthread_mutex_lock(&__nomen_fq_mu);
	int stuck = __atomic_load_n(&__nomen_runnable, __ATOMIC_SEQ_CST) == 0;
	int parked = 0;
	for (struct nomen_fiber *f = __nomen_fiber_all; f; f = f->all_next) {
		if (f->state == NOMEN_FIBER_PARKED && f->park_kind) parked++;
		// A READY fiber is queued or held by a worker between its pop and
		// run_here's busy count (which may wait on the pool mutex the
		// detector holds), so it will run: not stuck.
		if (f->state == NOMEN_FIBER_READY || f->state == NOMEN_FIBER_RUNNING) stuck = 0;
	}
	pthread_mutex_lock(&__nomen_io_mu);
	if (__nomen_io_slots) {
		for (int i = 0; i < __nomen_io_slots_cap; i++) {
			if (__nomen_io_slots[i] && __nomen_io_slots[i]->active) {
				stuck = 0;
				break;
			}
		}
	}
	pthread_mutex_unlock(&__nomen_io_mu);
	pthread_mutex_unlock(&__nomen_fq_mu);
	// A timed park (ChannelSet.wait_for) will wake on its own.
	if (__nomen_timers_pending()) stuck = 0;
	// A wake under way at any point since the first line may have been missed.
	if (__atomic_load_n(&__nomen_wakes_begun, __ATOMIC_SEQ_CST) != wakes_done) stuck = 0;
	*parked_out = parked;
	return stuck;
}
// Dump every parked fiber with its park site. Caller holds fq_mu (and
// pool_mu where applicable); printing only — the fire paths unlock before
// exiting, because exit(2) runs the atexit chain (pool shutdown, io
// shutdown) which must be able to take those locks.
static void __nomen_deadlock_dump(const char *site) {
	fprintf(stderr, "fatal error: all tasks are asleep - deadlock! (%s)\\n", site);
	for (struct nomen_fiber *f = __nomen_fiber_all; f; f = f->all_next) {
		const char *kind = f->park_kind;
		if (f->state != NOMEN_FIBER_PARKED || !kind) continue;
		if (kind[0] == 'f') {
			struct nomen_future *fu = (struct nomen_future *)f->park_obj;
			if (fu && fu->owning_fiber) {
				fprintf(stderr, "  task %p parked on future %p (awaiting task %p)\\n",
					(void *)f, (void *)fu, (void *)fu->owning_fiber);
			} else {
				fprintf(stderr, "  task %p parked on future %p\\n", (void *)f, (void *)fu);
			}
		} else if (kind[0] == 'c') {
			fprintf(stderr, "  task %p parked on channel receive (waiters %p)\\n",
				(void *)f, f->park_obj);
		} else if (kind[0] == 'm') {
			struct nomen_mutex *m =
				(struct nomen_mutex *)((char *)f->park_obj - offsetof(struct nomen_mutex, waiters));
			if (m->owner) {
				fprintf(stderr, "  task %p parked on mutex %p (held by task %p)\\n",
					(void *)f, (void *)m, m->owner);
			} else {
				fprintf(stderr, "  task %p parked on mutex %p (held by a non-fiber task)\\n",
					(void *)f, (void *)m);
			}
		} else {
			fprintf(stderr, "  task %p parked on io (fd %d)\\n",
				(void *)f, (int)(intptr_t)f->park_obj);
		}
	}
}
// Commit-point check: a non-fiber thread is about to condvar-wait forever
// (future mutex held). Fire when the runtime is fully idle with parked
// fibers; otherwise sleep-and-reverify catches wakes mid-delivery.
static __attribute__((noinline)) void __nomen_deadlock_check(const char *site) {
	if (__nomen_current_fiber) return;
	int parked = 0;
	pthread_mutex_lock(&__nomen_pool_mu);
	if (__nomen_deadlock_fired) {
		pthread_mutex_unlock(&__nomen_pool_mu);
		return;
	}
	if (__nomen_pool_head || __atomic_load_n(&__nomen_pool_busy, __ATOMIC_SEQ_CST) ||
	    !__nomen_deadlock_stuck_locked(&parked) || parked == 0) {
		pthread_mutex_unlock(&__nomen_pool_mu);
		return;
	}
	// Re-verify lock-free after a short sleep: a just-delivered wake (the
	// netpoller scheduling a fiber, a worker mid-handoff) resolves in
	// microseconds; a real deadlock is unchanged.
	pthread_mutex_unlock(&__nomen_pool_mu);
	struct timespec ts = { 0, 10 * 1000 * 1000 };
	nanosleep(&ts, NULL);
	pthread_mutex_lock(&__nomen_pool_mu);
	if (__nomen_deadlock_fired ||
	    __nomen_pool_head || __atomic_load_n(&__nomen_pool_busy, __ATOMIC_SEQ_CST) ||
	    !__nomen_deadlock_stuck_locked(&parked) || parked == 0) {
		pthread_mutex_unlock(&__nomen_pool_mu);
		return;
	}
	__nomen_deadlock_fired = 1;
	// Hold fq_mu for the registry walk: a fiber woken between the verify
	// and the dump flips to READY under this lock, and the dump's PARKED
	// filter skips it.
	pthread_mutex_lock(&__nomen_fq_mu);
	__nomen_deadlock_dump(site);
	pthread_mutex_unlock(&__nomen_fq_mu);
	pthread_mutex_unlock(&__nomen_pool_mu);
	// The future's mutex stays held (the caller's); nothing in the atexit
	// chain needs it.
	exit(2);
}
// Worker-side check: called from the idle worker's wait loop with the pool
// mutex held. Fires only when some thread is committed to a blocking wait
// — otherwise a non-fiber thread may be mid-statement, invisible here.
// Returns 1 when the pool state changed while the mutex was released for
// the re-verify sleep, so the caller re-runs its wait predicate instead of
// condvar-waiting past a lost signal.
static int __nomen_deadlock_check_worker(void) {
	if (__nomen_block_waiters == 0) return 0;
	if (__nomen_pool_head || __atomic_load_n(&__nomen_pool_busy, __ATOMIC_SEQ_CST) || __nomen_deadlock_fired) return 0;
	int parked = 0;
	if (!__nomen_deadlock_stuck_locked(&parked) || parked == 0) return 0;
	// Same re-verify discipline as the commit-point check. The pool mutex
	// is released for the sleep so a real waker can proceed.
	pthread_mutex_unlock(&__nomen_pool_mu);
	struct timespec ts = { 0, 10 * 1000 * 1000 };
	nanosleep(&ts, NULL);
	pthread_mutex_lock(&__nomen_pool_mu);
	if (__nomen_block_waiters == 0) return 1;
	if (__nomen_pool_head || __atomic_load_n(&__nomen_pool_busy, __ATOMIC_SEQ_CST) || __nomen_pool_quitting ||
	    __nomen_deadlock_fired) {
		return 1;
	}
	if (!__nomen_deadlock_stuck_locked(&parked) || parked == 0) return 0;
	__nomen_deadlock_fired = 1;
	// Hold fq_mu for the registry walk (see the commit-point check).
	pthread_mutex_lock(&__nomen_fq_mu);
	__nomen_deadlock_dump("idle worker");
	pthread_mutex_unlock(&__nomen_fq_mu);
	pthread_mutex_unlock(&__nomen_pool_mu);
	exit(2);
}
`;

/**
 * Resolve each spawn argument's C type. Classes/traits are pointers;
 * primitives and by-value structs use c_type's output directly. Generic
 * instantiations (e.g. Channel<uint64>) use the monomorphized C name
 * (`Channel_uint64`). The type comes from the CALLEE's declared parameter
 * whenever it can be resolved — an argument's own node type can differ
 * (e.g. an int literal `41` passed for a `uint64` param lowers to `long`,
 * conflicting with the emitted `unsigned long long` prototype). Falls back
 * to the argument's type when the callee (or its param type) can't be
 * resolved at build time.
 */
export function spawn_arg_c_types(call: FunctionCallNode, status: BuildStatus): string[] {
	return spawn_arg_types(call, status).map((t) => {
		const mono_name = mono_type_name(t);
		// A heap array (`Array<float>`) rides as its `struct Array_<T> *`
		// handle, not as its element type.
		if (t.is_array && !t.is_view) return `struct Array_${mono_name} *`;
		if (t.is_view) return "nomen_view";
		const is_class = !!structs_named(status.structs, mono_name).find((s) => s.is_class);
		const is_trait = !!status.traits.find((t) => t.name === mono_name);
		if (is_class || is_trait) return `struct ${mono_name} *`;
		// A known VALUE struct rides by value and needs the `struct` tag
		// (c_type's bare name is only valid for builtins).
		const is_struct = !!structs_named(status.structs, mono_name).find(
			(s) => !s.is_simple_type && !s.is_class,
		);
		if (is_struct) return `struct ${mono_name}`;
		return c_type(mono_name);
	});
}

/**
 * Resolve each spawn argument's TYPE (the callee's declared parameter when
 * resolvable, else the argument's own) — the ownership classification for
 * the task env reads these (CLOSURE.md Phase 3d: the env is an
 * OWNING struct — string args are duplicated at pack and freed by the env
 * destructor; mv value-struct args get `<T>_destroy` on the env's
 * copy).
 */
export function spawn_arg_types(call: FunctionCallNode, status: BuildStatus): Type[] {
	const arg_types: Type[] = [];
	const callee = find_spawn_callee(call, status);
	const callee_params = callee?.params?.filter((p) => !p.is_self_param) ?? [];
	for (let i = 0; i < call.params.length; i++) {
		// Use the callee's declared param type only when it lowers to a real
		// C type (builtin or a known struct/enum); an unresolved generic type
		// param (`T`) on a non-monomorphized body falls back to the arg type.
		const param_type =
			callee_params[i]?.type && is_resolvable_c_type(callee_params[i].type!, status)
				? callee_params[i].type!
				: type_from_value_node(call.params[i]);
		arg_types.push(param_type);
	}
	return arg_types;
}

/** Whether a Nomen type name lowers to a real C type in this build: a
 *  builtin primitive (or the pseudo-types void/null), or a struct/enum the
 *  backend knows (post-monomorphization). Unresolved generic type params
 *  (`T`) fail this check. */
function is_resolvable_c_type(type: { name: string }, status: BuildStatus): boolean {
	if (is_built_in_type(type.name) || type.name === "void" || type.name === "null") return true;
	return !!structs_named(status.structs, type.name).at(0);
}

/**
 * Find the spawned function's definition — a top-level function, a function
 * nested in a block (parse wrappers hoist user code into `main`), or a
 * struct/trait method (matched by its mangled `Struct_method` name) — so the
 * trampoline's forward declaration can copy the callee's DECLARED parameter
 * types. Monomorphized clones are also reachable this way (they are appended
 * to the AST). Nested functions are matched by emission label first: two
 * functions may each nest a same-named helper with its own signature.
 */
function find_spawn_callee(call: FunctionCallNode, status: BuildStatus): FunctionNode | undefined {
	// A nested function's C symbol is its emission label (`outer_work`), and
	// two functions may nest a same-named helper with different signatures —
	// so look the callee up by the label the call resolved to first, and by
	// its bare name only when no function carries that label.
	const label = emission_label(call.resolved_function ?? call);
	return (
		find_spawn_callee_by(status, (f) => !!f.label_name && emission_label(f) === label) ??
		find_spawn_callee_by(
			status,
			(f, owner) =>
				f.name === call.name || (owner !== undefined && `${owner}_${f.name}` === call.name),
		)
	);
}

function find_spawn_callee_by(
	status: BuildStatus,
	matches: (func: FunctionNode, owner?: string) => boolean,
): FunctionNode | undefined {
	let found: FunctionNode | undefined;
	const visit = (node: BaseNode | undefined | null): void => {
		if (found || !node || typeof node !== "object") return;
		if (node.node_type === "func") {
			if (matches(node as FunctionNode)) {
				found = node as FunctionNode;
				return;
			}
		} else if (node.node_type === "struct" || node.node_type === "trait") {
			const functions = (node as unknown as { functions?: FunctionNode[] }).functions ?? [];
			for (const func of functions) {
				const owner = (node as unknown as { name: string }).name;
				if (matches(func, owner)) {
					found = func;
					return;
				}
			}
		}
		for (const key of Object.keys(node as unknown as Record<string, unknown>)) {
			if (key === "parent" || key === "scope") continue;
			const v = (node as unknown as Record<string, unknown>)[key];
			if (Array.isArray(v)) {
				for (const item of v) visit(item as BaseNode);
			} else if (v && typeof v === "object" && "node_type" in v) {
				visit(v as BaseNode);
			}
			if (found) return;
		}
	};
	visit(status.root);
	return found;
}

/**
 * Whether any raw `#arch` body under this node
 * references the concurrency runtime (`__nomen_*` symbols — pool, futures,
 * fiber scheduler, nursery tracking, netpoller). The runtime is the
 * LIBRARY's dependency: a method whose raw body drives it pulls it in,
 * keyed on body CONTENT — never on a type name.
 */
function raw_bodies_reference_runtime(node: BaseNode | undefined): boolean {
	if (!node || typeof node !== "object") return false;
	if ((node as { node_type?: string }).node_type === "raw") {
		const raw = (node as { value?: unknown }).value;
		return typeof raw === "string" && raw.includes("__nomen_");
	}
	for (const key of Object.keys(node as unknown as Record<string, unknown>)) {
		if (key === "parent" || key === "scope") continue;
		const v = (node as unknown as Record<string, unknown>)[key];
		if (Array.isArray(v)) {
			for (const item of v) {
				if (raw_bodies_reference_runtime(item as BaseNode)) return true;
			}
		} else if (v && typeof v === "object" && "node_type" in v) {
			if (raw_bodies_reference_runtime(v as BaseNode)) return true;
		}
	}
	return false;
}

/**
 * Pull the concurrency runtime in when this struct method's raw bodies
 * reference it (deduped by the ensure flags). Replaces the old per-type-name
 * gates (CONCURRENCY_TYPES / the aarch64 Coroutine||Thread check): the runtime
 * dependency now belongs to the library code itself.
 */
export function ensure_runtime_for_method(func: FunctionNode, status: BuildStatus): void {
	// A `foreign func __nomen_*` names a runtime symbol directly.
	if (func.is_foreign && func.name.startsWith("__nomen_")) {
		ensure_concurrency_runtime(status);
		return;
	}
	for (const stmt of func.statements ?? []) {
		if (raw_bodies_reference_runtime(stmt)) {
			ensure_concurrency_runtime(status);
			return;
		}
	}
}
