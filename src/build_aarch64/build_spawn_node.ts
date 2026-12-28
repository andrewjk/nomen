import { WEAK_HEADER } from "../build_c/build_spawn_node.ts";
import type BuildStatus from "../build_c/BuildStatus.ts";
import type_from_value_node from "../build_c/utils/type_from_value_node.ts";
import { cancel_cell_runtime, cancel_wake_runtime } from "../build_common/cancel_tree_runtime.ts";
import { cancel_watch_dog, cancel_watch_waits } from "../build_common/cancel_watch_runtime.ts";
import { channel_set_runtime } from "../build_common/channel_set_runtime.ts";
import { fiber_mutex } from "../build_common/fiber_mutex.ts";
import { fiber_runqueue_decls, fiber_runqueue_runtime } from "../build_common/fiber_runqueue.ts";
import { fiber_stack_guard } from "../build_common/fiber_stack_guard.ts";
import {
	RACE_CANCEL_INPUTS,
	RACE_COMPLETE_NOTIFY,
	RACE_FUTURE_FIELDS,
	RACE_RELEASE_INPUTS,
	race_runtime,
	race_runtime_decls,
} from "../build_common/race_runtime.ts";
import { SLOT_FREE_FIELD, SLOT_FREE_RELEASE } from "../build_common/result_slot_free.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import { emit_asm } from "./utils/code_buffer.ts";

/**
 * Pool infrastructure emitted as file-scope C on the first spawn.
 * Same as the C backend's POOL_HEADER — compiled as C in the companion file
 * and linked with the aarch64 assembly output.
 */
export const POOL_HEADER_C = `
#include <pthread.h>
#include <stdio.h>
#include <time.h>
// The spawn runtime speaks the closure descriptor ABI (CLOSURE.md):
// a submitted task IS a "struct nomen_closure *" whose code receives the
// closure itself ("void (*)(struct nomen_closure *)" — env is reachable
// through it). Guarded so a companion that already carries the definition
// (e.g. from a future preamble) stays single-definition.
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
void __nomen_closure_dispose(struct nomen_closure *c) {
	if (!c || !c->owned) return;
	if (c->destroy_env) c->destroy_env(c->env);
	free(c->env);
	free(c);
}
// The library must-start contract (Thread/Coroutine #destroy) — see the C
// backend's POOL_HEADER. Non-static: raw asm branches into it.
void __nomen_spawn_must_start_abort(void) {
	fprintf(stderr, "error: a Thread(fn(args)) / Coroutine(fn(args)) value was never started - append .start() (or .detach()) or pass it to a nursery's .start()\\n");
	abort();
}
// The library single-launch contract (Thread/Coroutine .start/.detach) — see the
// C backend's POOL_HEADER. Non-static: raw asm branches into it.
void __nomen_spawn_double_start_abort(void) {
	fprintf(stderr, "error: a Thread(fn(args)) / Coroutine(fn(args)) value was started more than once - .start()/.detach() launch exactly one task per construction\\n");
	abort();
}
// The Channel close contract: sending on a closed channel is a programming
// error (no receiver will ever take the message) — report why and abort.
// Non-static: raw asm branches
// into it.
void __nomen_channel_send_closed_abort(void) {
	fprintf(stderr, "error: send on a closed Channel - close() is for the sending side, once it is done sending\\n");
	abort();
}
static __thread unsigned long long *__nomen_current_cancel_flag = NULL;
${cancel_cell_runtime()}// Coroutine runtime (ASYNC.md Phase 1). The pool and the fiber scheduler
// share one companion text: this block owns the future machinery and
// declares the fiber seam; FIBER_HEADER_C (appended immediately after)
// defines it. A worker drains runnable fibers between pool tasks, so a
// parked fiber frees its worker instead of blocking it. The switch
// primitive is a naked-asm function in FIBER_HEADER_C — no ucontext. Only
// pointers to struct nomen_fiber appear here; the full type lives in
// FIBER_HEADER_C.
struct nomen_fiber;
static __thread struct nomen_fiber *__nomen_current_fiber = NULL;
static struct nomen_fiber *__nomen_fiber_try_pop(void);
static int __nomen_fiber_pending(void);
${fiber_runqueue_decls("")}static void __nomen_fiber_run_here(struct nomen_fiber *f);
struct nomen_future {
	// Assembly reads the fields after these at fixed offsets, so both take
	// the same room everywhere (a mutex is 64 bytes on macOS, 48 on Linux).
	union { pthread_mutex_t mu; char mu_room[64]; };
	union { pthread_cond_t cv; char cv_room[48]; };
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
	// Appended LAST: raw bodies read refs/result_slot/owner_args at fixed
	// offsets (#116/#128/#136), which must not shift.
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
void __nomen_task_error_dropped_abort(void) {
	fprintf(stderr, "error: a task failed and its error was never read - call .result() on its Task and handle the error, or .discard() it (var _ = ...) to ignore it\\n");
	abort();
}
// Task.#destroy of a fallible task: watch for an unread fail Result.
void __nomen_future_watch_fail(struct nomen_future *f) {
	if (f && f->watch_fail == 0) f->watch_fail = 1;
}
// Task.discard(): never report this task's error.
void __nomen_future_ignore_fail(struct nomen_future *f) {
	if (f) f->watch_fail = -1;
}
${cancel_watch_waits()}// Coroutine seam (defined in FIBER_HEADER_C, appended after this block).
// Declared here — after struct nomen_future is complete — so the
// prototypes bind to the file-scope type.
static void __nomen_fiber_schedule(struct nomen_fiber *f);
static void __nomen_fiber_park_on_future(struct nomen_future *f, int join);
static void __nomen_fiber_wake_waiters(struct nomen_fiber *w);
static void __nomen_cancel_wake_tree(unsigned long long *cell);
static void __nomen_fiber_coop_drain(void);
static int __nomen_fiber_help(void);
// Tentative; the fiber header defines it with an initializer.
static int __nomen_fiber_coop;
// Non-fiber threads currently committed to a blocking wait — see the C
// backend's POOL_HEADER: the worker-side deadlock check only fires when
// this is nonzero, because a non-fiber thread not blocked here may be
// mid-statement about to send/wake (invisible to the runtime).
static int __nomen_block_waiters = 0;
// Defined (initialized) in the pool section below — see the C backend's
// POOL_HEADER for the tentative-declaration note. Non-static here to match
// the pool section's external linkage (a static declaration followed by a
// non-static definition is a linkage error).
pthread_mutex_t __nomen_pool_mu;
pthread_cond_t __nomen_pool_cv;
// Deadlock detector (defined at the end of FIBER_HEADER_C) — see the C
// backend's FIBER_HEADER for the full model: commit-point check from the
// indefinite future waits, worker-side check from the idle pool loop.
static void __nomen_deadlock_check(const char *site);
static int __nomen_deadlock_check_worker(void);
static void __nomen_pool_ensure(void);
static __attribute__((noinline)) void __nomen_future_wait_mode(struct nomen_future *f, int join) {
	// Inside a fiber: park the fiber instead of blocking the worker thread.
	// Park-before-signal (under the future's mutex) — see the C backend.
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
		// Block-forever commit — see the C backend's __nomen_future_wait.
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
void __nomen_future_wait(struct nomen_future *f) {
	__nomen_future_wait_mode(f, 0);
}
// A nursery join waits for the task to finish even when the joining task is
// cancelled: the join-before-exit contract. The children are descendants, so
// that cancellation has reached them too.
void __nomen_future_join(struct nomen_future *f) {
	__nomen_future_wait_mode(f, 1);
}
// Mark the future done and wake every fiber parked on it. Called by the
// generated trampolines instead of the inline done-signaling sequence, so
// fiber waiters rejoin the scheduler. The waiter list walk lives in
// FIBER_HEADER_C (full nomen_fiber type).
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
int __nomen_future_timedwait(struct nomen_future *f, long long deadline_ms) {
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
			// Indefinite wait — see the C backend's __nomen_future_timedwait:
			// finite deadlines self-wake and are skipped on purpose.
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
	ts.tv_nsec = (long)((deadline_ms % 1000) * 1000000);
	while (!f->done) {
		if (__nomen_cancelled()) {
			pthread_mutex_unlock(&f->mu);
			return 0;
		}
		int rc = pthread_cond_timedwait(&f->cv, &f->mu, &ts);
		if (rc != 0) {
			pthread_mutex_unlock(&f->mu);
			return 0;
		}
	}
	pthread_mutex_unlock(&f->mu);
	return 1;
}
// Non-blocking completion peek (Task.is_done) — non-static: raw asm
// branches into it.
int __nomen_future_is_done(struct nomen_future *f) {
	if (!f) return 0;
	pthread_mutex_lock(&f->mu);
	int done = f->done;
	pthread_mutex_unlock(&f->mu);
	return done;
}
void __nomen_future_release(struct nomen_future *f) {
	// (What the assembly in core/System relies on.)
	_Static_assert(__builtin_offsetof(struct nomen_future, refs) == 116, "refs moved");
	_Static_assert(__builtin_offsetof(struct nomen_future, result_slot) == 128, "result_slot moved");
	_Static_assert(__builtin_offsetof(struct nomen_future, owner_args) == 136, "owner_args moved");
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
		// The task closure is owned by the future — disposed at the last
		// release (see __nomen_closure_dispose above for the lifetime note).
		__nomen_closure_dispose((struct nomen_closure *)f->owner_args);
${RACE_RELEASE_INPUTS}		free(f);
	}
}
struct nomen_pool_task {
	struct nomen_closure *task;
	struct nomen_pool_task *next;
};
pthread_mutex_t __nomen_pool_mu = PTHREAD_MUTEX_INITIALIZER;
pthread_cond_t __nomen_pool_cv = PTHREAD_COND_INITIALIZER;
struct nomen_pool_task *__nomen_pool_head = NULL;
struct nomen_pool_task *__nomen_pool_tail = NULL;
#define ECHO_POOL_DEFAULT_SIZE 4
#define ECHO_POOL_MAX_SIZE 64
int __nomen_pool_size = ECHO_POOL_DEFAULT_SIZE;
pthread_t *__nomen_pool_workers = NULL;
int __nomen_pool_nworkers = 0;
int __nomen_pool_busy = 0;
int __nomen_pool_init = 0;
int __nomen_pool_quitting = 0;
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
void __nomen_pool_shutdown(void) {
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
void __nomen_pool_ensure(void) {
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
void __nomen_pool_submit(struct nomen_closure *task) {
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
void __nomen_future_cancel(struct nomen_future *f) {
	__nomen_cwatch_start();
	if (f->cancel_flag) __atomic_store_n(f->cancel_flag, 1, __ATOMIC_SEQ_CST);
	__atomic_thread_fence(__ATOMIC_SEQ_CST);
	// A parked fiber is not running, so the flag alone would never be
	// observed — requeue any fiber waiting on this future so it resumes and
	// sees the cancellation at its next checkpoint.
	pthread_mutex_lock(&f->mu);
	struct nomen_fiber *w = f->fiber_waiters;
	f->fiber_waiters = NULL;
	pthread_mutex_unlock(&f->mu);
	if (w) __nomen_fiber_wake_waiters(w);
	// The fiber that owns this task may be parked on a primitive waitq;
	// schedule it so it resumes and observes the flag (idempotent).
	if (f->cancel_flag) __nomen_cancel_wake_tree(f->cancel_flag);
${RACE_CANCEL_INPUTS}}
${race_runtime("")}
// Register a future with a nursery's growable list — see the C backend's
// POOL_HEADER. "slots" points at the list's storage slot (NULL, grown by
// realloc); shared by the direct and escape-hatch registration sites.
void __nomen_nursery_track(void **slots, int *count, int *cap, struct nomen_future *f) {
	if (*count >= *cap) {
		*cap = *cap ? *cap * 2 : 16;
		*slots = realloc(*slots, (size_t)*cap * sizeof(struct nomen_future *));
	}
	((struct nomen_future **)*slots)[(*count)++] = f;
}
// ---- detached daemon tasks: the Thread(fn(args)).detach() form ----
// Mirror of the C backend's POOL_HEADER section — the std::thread::spawn
// contract: the call runs on its OWN pthread, never a pool worker, and
// nobody joins it; process exit kills it mid-execution by design. The
// daemon takes over the construction's one reference to the future, and
// the trampoline's release at the end frees everything.
// Daemons still running. main's exit path checks it (__nomen_daemon_exit)
// before its scope-exit frees: a live daemon may still be reading a global
// (or anything else main owns) that those frees would release under it.
static long __nomen_detached_live = 0;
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
void __nomen_daemon_exit(void) {
	if (__atomic_load_n(&__nomen_detached_live, __ATOMIC_SEQ_CST) > 0) exit(0);
}
// Non-static: raw asm (Thread.nm's #destroy/detach bodies) branches into it.
__attribute__((noinline)) void __nomen_task_detach(struct nomen_future *f) {
	if (!f) return;
	pthread_attr_t attr;
	pthread_attr_init(&attr);
	pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
	pthread_t t;
	__atomic_fetch_add(&__nomen_detached_live, 1, __ATOMIC_SEQ_CST);
	if (pthread_create(&t, &attr, __nomen_detached_run, f->owner_args) != 0) {
		__atomic_fetch_sub(&__nomen_detached_live, 1, __ATOMIC_SEQ_CST);
		__nomen_future_release(f);
		fprintf(stderr, "warning: Thread(fn(args)).detach() could not start a thread\\n");
	}
	pthread_attr_destroy(&attr);
}
`;
/**
 * aarch64 companion counterpart of the C backend's
 * ensure_concurrency_runtime: appends the pool + fiber runtime text to
 * status.file_scope_c exactly once. Every aarch64 build ends up with it —
 * the precompiled system object references the fiber symbols, so every
 * linked program must define them.
 */
/**
 * WeakHandle registry (STRUCT_PLAN_3 N3), aarch64: the runtime is C, so it
 * lives in the companion's file scope (compiled separately from main.h —
 * the same reason the spawn helper carries a guarded nomen_str_dup).
 * Guarded by the same status flag as the C backend; one copy per build.
 */
export function ensure_weak_runtime_a64(status: BuildStatus): void {
	if (status.weak_runtime_emitted) return;
	status.weak_runtime_emitted = true;
	if (status.emit_mode === "system") return;
	if (!status.file_scope_c) status.file_scope_c = "";
	// The slot table has external linkage here: class destroys test it
	// inline (`weak_invalidate_guard_a64`) and only call
	// `__nomen_weak_invalidate` once a handle has ever been made.
	status.file_scope_c += WEAK_HEADER.replace(
		"static nomen_weak_slot *__nomen_weak_slots",
		"nomen_weak_slot *__nomen_weak_slots",
	);
}

/**
 * The class `#destroy` invalidate hook (STRUCT_PLAN_3 N3), with the
 * registry's own empty-table early return hoisted inline: the call is
 * skipped while `__nomen_weak_slots` is NULL — no WeakHandle was ever
 * made — which is every destroy in a program that never makes one
 * (binarytrees' Box frees). x0 holds self on entry; x9 is scratch.
 */
export function emit_weak_invalidate_a64(status: BuildStatus, func_label: string): void {
	ensure_weak_runtime_a64(status);
	const skip = `.Lnoweak_${func_label}`;
	emit_asm(
		status,
		`adrp x9, ___nomen_weak_slots@PAGE\n` +
			`add x9, x9, ___nomen_weak_slots@PAGEOFF\n` +
			`ldr x9, [x9]\n` +
			`cbz x9, ${skip}\n` +
			`bl ___nomen_weak_invalidate\n` +
			`${skip}:\n`,
	);
}

export function ensure_concurrency_runtime_a64(status: BuildStatus): void {
	// Every caller that pulls the runtime in also makes fiber/pool exit
	// hooks (main's drain_all / io_shutdown / pool_shutdown) meaningful —
	// mirror the C backend's ensure_concurrency_runtime, which sets the flag
	// for exactly this reason (ASYNC.md: the launch sites moved
	// into the library's raw bodies, so no per-call-site flag remains).
	status.used_fibers = true;
	// The system object is linked into every program next to that program's
	// own companion, which always defines the runtime; a copy here would
	// duplicate every symbol at link time. The system object's references
	// resolve against the user companion instead.
	if (status.emit_mode === "system") return;
	if (status.pool_runtime_emitted && status.fiber_runtime_emitted) return;
	if (!status.pool_runtime_emitted) {
		status.file_scope_c = (status.file_scope_c ?? "") + POOL_HEADER_C;
		status.pool_runtime_emitted = true;
	}
	if (!status.fiber_runtime_emitted) {
		status.file_scope_c += FIBER_HEADER_C;
		status.fiber_runtime_emitted = true;
	}
}

export const FIBER_HEADER_C = `
#include <stdint.h>
#include <stdio.h>
#include <stddef.h>
#include <stdlib.h>
enum { NOMEN_FIBER_READY, NOMEN_FIBER_RUNNING, NOMEN_FIBER_PARKED, NOMEN_FIBER_DONE };
// 21 saved words: x19-x28 (callee-saved), x29 (FP), x30 (LR), SP, and
// d8-d15 (callee-saved too: code keeps floats there across a call that
// may suspend the fiber).
typedef struct { void *regs[21]; } nomen_fiber_ctx;
struct nomen_fiber {
	nomen_fiber_ctx ctx;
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
	// Park diagnostics, read by the deadlock dump — see the C backend's
	// FIBER_HEADER: set only once the park is fully registered, cleared on
	// resume; PARKED with a NULL kind is a transient and never counted.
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
${fiber_stack_guard("")}static pthread_mutex_t __nomen_fq_mu = PTHREAD_MUTEX_INITIALIZER;
static struct nomen_fiber *__nomen_fq_head = NULL;
static struct nomen_fiber *__nomen_fq_tail = NULL;
// All live fibers (guarded by __nomen_fq_mu) — see the C backend's
// FIBER_HEADER: the deadlock dump walks this because a parked fiber lives
// on no single list.
static struct nomen_fiber *__nomen_fiber_all = NULL;
static int __nomen_fiber_coop = 0;
static __thread int __nomen_coop_running = 0;
static __thread nomen_fiber_ctx *__nomen_fiber_ret = NULL;
${fiber_runqueue_runtime("")}${cancel_wake_runtime("")}${cancel_watch_dog()}// Switch: save the current context into *from, restore *to, and return into
// it (ret branches through the restored LR). Suspension overwrites the
// fiber's own context slot — the resume point after the first suspension.
__attribute__((naked)) void ___nomen_fiber_switch(nomen_fiber_ctx *from, nomen_fiber_ctx *to) {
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
// First entry into a fiber: the make step built a frame whose [sp] holds the
// fiber pointer and whose LR is this function. Never returns.
__attribute__((naked)) void ___nomen_fiber_entry(void) {
	__asm__ volatile(
		"ldr x0, [sp]\\n\\t"
#if defined(__APPLE__)
		"bl _nomen_fiber_run_body\\n\\t"
#else
		"bl nomen_fiber_run_body\\n\\t"
#endif
		"brk #1\\n\\t"
	);
}
// Non-static: its only reference is the textual branch in the naked entry
// asm, so the compiler must always emit the symbol.
__attribute__((noinline)) void __nomen_fiber_pause(void);
void nomen_fiber_run_body(struct nomen_fiber *self) {
	__nomen_current_fiber = self;
	((void (*)(struct nomen_closure *))self->task->code)(self->task);
	self->state = NOMEN_FIBER_DONE;
	// Through the noinline pause: the body may have moved this fiber to
	// another worker, and a __nomen_fiber_ret read here could reuse the TLS
	// address computed on entry (the first worker's slot).
	__nomen_fiber_pause();
}
// Suspend the current fiber: its continuation lands in self->ctx (state is
// set by the caller BEFORE suspending — see the C backend's FIBER_HEADER).
__attribute__((noinline)) void __nomen_fiber_pause(void) {
	struct nomen_fiber *self = __nomen_current_fiber;
	___nomen_fiber_switch(&self->ctx, __nomen_fiber_ret);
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
// Park the current fiber until the future completes. Park-before-signal —
// see the C backend's FIBER_HEADER.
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
	___nomen_fiber_switch(&ret, &f->ctx);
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
		__nomen_stack_free(f->stack, f->stack_unguarded);
		free(f);
	}
	__atomic_fetch_sub(&__nomen_pool_busy, 1, __ATOMIC_SEQ_CST);
}
// Park the current fiber on a primitive's wait queue — see the C backend's
// FIBER_HEADER for the park-before-signal contract and the return value.
__attribute__((noinline)) int __nomen_fiber_waitq_park(struct nomen_fiber **head, void *mu, void *cv) {
	if (__nomen_cancelled()) return 0;
	struct nomen_fiber *self = __nomen_current_fiber;
	if (!self) {
		// A plain thread task: bounded waits so a cancellation it cannot
		// otherwise see still returns the zero value (the cooperative
		// contract) — see the C backend's FIBER_HEADER for the full note.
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
	// Park kind inferred from the call shape (channel passes its condvar;
	// the mutex site passes NULL) — see the C backend's FIBER_HEADER.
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
void __nomen_fiber_waitq_wake(struct nomen_fiber **head) {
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
${channel_set_runtime("")}void __nomen_fiber_yield(void);
${fiber_mutex("")}__attribute__((noinline)) void __nomen_fiber_yield(void) {
	struct nomen_fiber *self = __nomen_current_fiber;
	if (!self) return;
	// A yield is transient — never present it as a real park to the
	// deadlock detector (see the C backend's FIBER_HEADER).
	self->park_kind = NULL;
	self->park_obj = NULL;
	self->state = NOMEN_FIBER_PARKED;
	__nomen_fiber_schedule(self);
	__nomen_fiber_pause();
}
// Run every currently-runnable fiber to its next suspension. Reentrancy is
// guarded (see the C backend's FIBER_HEADER).
static int __nomen_coop_atexit = 0;
void __nomen_fiber_drain_all(void) {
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
__attribute__((noinline)) int __nomen_fiber_is_active(void) {
	return __nomen_current_fiber != NULL;
}
void __nomen_fiber_set_cooperative(int on) {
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
	// Build the initial frame: 16-byte-aligned top, fiber pointer at [sp],
	// zeroed callee-saved registers, FP = 0 (ends backtraces), LR = entry.
	void *stack_top = (void *)((uintptr_t)f->stack + __nomen_fiber_stack_size);
	uintptr_t sp = ((uintptr_t)stack_top) & ~(uintptr_t)15;
	sp -= 16;
	*(void **)sp = f;
	for (int i = 0; i < 10; i++) f->ctx.regs[i] = 0;
	f->ctx.regs[10] = 0;
	f->ctx.regs[11] = (void *)___nomen_fiber_entry;
	f->ctx.regs[12] = (void *)sp;
	for (int i = 13; i < 21; i++) f->ctx.regs[i] = 0;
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
long long __nomen_io_now_ms(void) {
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
void __nomen_io_shutdown(void) {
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
__attribute__((noinline)) int __nomen_io_wait_until(int fd, int want_write, long long deadline) {
	if (__nomen_cancelled()) return 0;
	if (__nomen_current_fiber) {
		struct nomen_fiber *self = __nomen_current_fiber;
		// Park BEFORE registering (see the C backend's FIBER_HEADER) — and
		// set the park kind only once the registration is live, so PARKED
		// with a NULL kind stays the transient the deadlock detector skips.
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
int __nomen_io_wait(int fd, int want_write) {
	return __nomen_io_wait_until(fd, want_write, 0) > 0;
}
// Whether the running task has been asked to cancel, for library code that
// tells a wait cut short by cancellation from one that failed (Tcp, Http).
// Exported beside __nomen_io_wait: the system object can't reach the
// program runtime's own __nomen_cancelled.
__attribute__((noinline)) int __nomen_task_cancelled(void) {
	return __nomen_cancelled();
}

void __nomen_fiber_spawn(struct nomen_closure *task, struct nomen_future *future) {
	__nomen_fiber_spawn_common(task, future);
}

// ---- deadlock detection ("all tasks are asleep", Go's model) ----
// Mirror of the C backend's FIBER_HEADER detector; read that for the full
// model. Trigger points are the moments a thread COMMITS to blocking
// forever: the indefinite future waits (nursery joins, Task.result/wait on
// a raw thread) and an idle pool worker's wait loop when
// __nomen_block_waiters says some thread is so committed. Stuck means: run
// queue empty, pool queue empty, no worker busy, no registered io, and at
// least one fiber parked with a park kind. Both paths sleep 10 ms and
// re-verify before firing, so transient states (a wake mid-delivery) are
// not misjudged. Raw blocking calls outside these primitives (blocking
// FFI, a Thread-model task parked on a condvar) hold no node in the graph
// — the same blind spot as Go's detector.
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
	// Re-verify lock-free after a short sleep: a just-delivered wake
	// resolves in microseconds; a real deadlock is unchanged.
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
// mutex held. Returns 1 when the pool state changed while the mutex was
// released for the re-verify sleep, so the caller re-runs its wait
// predicate instead of condvar-waiting past a lost signal.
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
 * Whether a spawn argument rides the fat-string (ptr, len) pair ABI: its
 * static type names `string`, or it is a string literal (whose ValueNode.type
 * may be unset). Mirrors arg_is_string in build_function_call_node.
 */
export function spawn_arg_is_string(node: BaseNode): boolean {
	const v = node as { value?: string };
	if (node.node_type === "value" && typeof v.value === "string" && v.value.startsWith('"')) {
		return true;
	}
	const t = type_from_value_node(node);
	return t?.name === "string" && !t.is_view && !t.is_array;
}

/**
 * Aarch64 backend: pull the concurrency runtime in
 * when this struct method's raw bodies reference it — keyed on body
 * content, never on a type name. See the C backend's
 * ensure_runtime_for_method.
 */
export function ensure_runtime_for_method_a64(func: FunctionNode, status: BuildStatus): void {
	// A `foreign func __nomen_*` names a runtime symbol directly.
	if (func.is_foreign && func.name.startsWith("__nomen_")) {
		ensure_concurrency_runtime_a64(status);
		return;
	}
	for (const stmt of func.statements ?? []) {
		if (raw_bodies_reference_runtime(stmt)) {
			ensure_concurrency_runtime_a64(status);
			return;
		}
	}
}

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
