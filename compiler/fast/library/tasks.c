// The pool of threads, coroutines and weak handles: part of library/runtime.c, which comes after it (see runtime.mts).

// _XOPEN_SOURCE gates ucontext on macOS — needed by the fiber runtime
// (FIBER_HEADER, appended after this block). Normally defined at the top of
// main.m's preamble (build_root_node); guarded here for headers included in
// isolation.
#ifndef _XOPEN_SOURCE
#define _XOPEN_SOURCE 600
#endif
#if defined(FAST_AUDIT)
void nomen_trace_switch(void *);
#define NOMEN_TRACE_SWITCH(fiber) nomen_trace_switch(fiber)
#else
#define NOMEN_TRACE_SWITCH(fiber)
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
void __nomen_closure_dispose(struct nomen_closure *c) {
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
	fprintf(stderr, "error: a Thread(fn(args)) / Coroutine(fn(args)) value was never started - append .start() (or .detach()) or pass it to a nursery's .start()\n");
	abort();
}
// The library single-launch contract (Thread/Coroutine .start/.detach): the
// launch consumes the construction's machinery and zeroes its handles, so a
// second launch on the same value would write through the zeroed future —
// report why and abort. Reached from the generated .start/.detach bodies on
// both backends (non-static on aarch64, where raw asm branches into it).
void __nomen_spawn_double_start_abort(void) {
	fprintf(stderr, "error: a Thread(fn(args)) / Coroutine(fn(args)) value was started more than once - .start()/.detach() launch exactly one task per construction\n");
	abort();
}
// The Channel close contract: sending on a closed channel is a programming
// error (no receiver will ever take the message) — report why and abort.
// Reached from Channel.send on
// both backends (non-static on aarch64, where raw asm branches into it).
void __nomen_channel_send_closed_abort(void) {
	fprintf(stderr, "error: send on a closed Channel - close() is for the sending side, once it is done sending\n");
	abort();
}
__thread unsigned long long *__nomen_current_cancel_flag = NULL;
// A new task's cancel cell { flag, parent cell, refs, deadline }, parented
// on the constructing task's cell. The deadline (absolute CLOCK_REALTIME ms,
// 0 for none) is an `async(timeout = N)` block's: past it the cell reads as
// cancelled. Not inlined: a coroutine that starts a task after a park would
// read a stale thread-local address (see __nomen_set_cancel_flag).
__attribute__((noinline)) unsigned long long *__nomen_cancel_cell_new(void) {
	unsigned long long *c = (unsigned long long *)malloc(4 * sizeof(unsigned long long));
	unsigned long long *parent = __nomen_current_cancel_flag;
	c[0] = 0;
	c[1] = (unsigned long long)parent;
	c[2] = 1;
	c[3] = 0;
	if (parent) __atomic_fetch_add(&parent[2], 1, __ATOMIC_SEQ_CST);
	return c;
}
// Drop a reference to a cell; the last one frees it and drops its parent's.
void __nomen_cancel_cell_release(unsigned long long *c) {
	while (c && __atomic_sub_fetch(&c[2], 1, __ATOMIC_ACQ_REL) == 0) {
		unsigned long long *parent = (unsigned long long *)c[1];
		free(c);
		c = parent;
	}
}
// Whether a cell, or any cell above it, has been cancelled or is past its
// deadline.
int __nomen_cancel_cell_set(unsigned long long *c) {
	for (; c; c = (unsigned long long *)c[1]) {
		if (__atomic_load_n(&c[0], __ATOMIC_ACQUIRE)) return 1;
		if (c[3]) {
			struct timespec ts;
			clock_gettime(CLOCK_REALTIME, &ts);
			if ((unsigned long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000 >= c[3]) return 1;
		}
	}
	return 0;
}
// Thread-locals and coroutines: a coroutine may resume on another worker
// thread, but a compiler may compute a thread-local's address once per
// function and reuse it after a call that parked (clang does, even at -O0).
// So code that can run across a park touches the task thread-locals only
// through these non-inlined functions, which find the address afresh on
// whichever thread is running.
__attribute__((noinline)) void __nomen_set_cancel_flag(unsigned long long *c) {
	__nomen_current_cancel_flag = c;
}
// Whether the running task, or a task above it, has been cancelled.
__attribute__((noinline)) int __nomen_cancelled(void) {
	return __nomen_cancel_cell_set(__nomen_current_cancel_flag);
}
// Coroutine runtime (ASYNC.md Phase 1). The pool and the fiber scheduler
// share one header text: this block owns the future machinery and declares
// the fiber seam; FIBER_HEADER (appended immediately after) defines the
// scheduler. A worker drains runnable fibers between pool tasks, so a
// parked fiber frees its worker instead of blocking it. Only pointers to
// struct nomen_fiber appear here — the full type lives in FIBER_HEADER.
struct nomen_fiber;
__thread struct nomen_fiber *__nomen_current_fiber = NULL;
struct nomen_fiber *__nomen_fiber_try_pop(void);
int __nomen_fiber_pending(void);
#define NOMEN_RUNQ_MAX 64
#define NOMEN_WATCH_PERIODS 8
struct nomen_runq {
	pthread_mutex_t mu;
	struct nomen_fiber *head;
	struct nomen_fiber *tail;
	long long count;
	// Bumped by each pop by the owning worker: a stealer that sees the
	// same value twice knows the owner is stuck in one fiber.
	unsigned long long gen;
};
struct nomen_runq __nomen_runqs[NOMEN_RUNQ_MAX];
// The pool worker this thread is (-1: not a worker).
__thread int __nomen_worker_index = -1;
__thread unsigned int __nomen_worker_ticks = 0;
// The worker's last-seen gen of every queue (an array on its stack).
__thread unsigned long long *__nomen_steal_seen = NULL;
long long __nomen_runnable = 0;
// Workers in the idle wait, and how many of them are watching (0 or 1).
int __nomen_pool_idle = 0;
int __nomen_pool_watching = 0;
void __nomen_runq_init_all(void);
void __nomen_fiber_run_here(struct nomen_fiber *f);
void __nomen_pool_ensure(void);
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
	// Task.race (see race_runtime.ts): races listening for this future's
	// completion, and for a race future its inputs, how many, whether one
	// has finished, and the result size.
	struct nomen_race_link *race_listeners;
	struct nomen_future **race_inputs;
	int race_cap;
	int race_count;
	int race_won;
	int race_any;
	int race_finished;
	long long race_size;
	// Frees what an unread result owns (see result_slot_free.ts); NULL when
	// the result owns nothing it can free.
	void (*slot_free)(void *);
};
// Task.race: an input's completion listener (see __nomen_race_add).
struct nomen_race_link {
	struct nomen_future *race;
	struct nomen_race_link *next;
};
void __nomen_race_notify(struct nomen_future *race, struct nomen_future *input);
// A fallible task failed and nothing read its error (see watch_fail).
void __nomen_task_error_dropped_abort(void) {
	fprintf(stderr, "error: a task failed and its error was never read - call .result() on its Task and handle the error, or .discard() it (var _ = ...) to ignore it\n");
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
// A plain thread blocked waiting on a future (see the cancel watchdog).
struct nomen_cancel_wait {
	struct nomen_future *f;
	struct nomen_cancel_wait *prev, *next;
};
pthread_mutex_t __nomen_cwait_mu = PTHREAD_MUTEX_INITIALIZER;
struct nomen_cancel_wait *__nomen_cwait_head = NULL;
void __nomen_cwait_add(struct nomen_cancel_wait *w, struct nomen_future *f) {
	w->f = f;
	w->prev = NULL;
	pthread_mutex_lock(&__nomen_cwait_mu);
	w->next = __nomen_cwait_head;
	if (w->next) w->next->prev = w;
	__nomen_cwait_head = w;
	pthread_mutex_unlock(&__nomen_cwait_mu);
}
void __nomen_cwait_remove(struct nomen_cancel_wait *w) {
	pthread_mutex_lock(&__nomen_cwait_mu);
	if (w->prev) w->prev->next = w->next;
	else __nomen_cwait_head = w->next;
	if (w->next) w->next->prev = w->prev;
	pthread_mutex_unlock(&__nomen_cwait_mu);
}
// Defined after the fiber registry (it walks parked coroutines too).
void __nomen_cwatch_start(void);
// Coroutine seam (defined in FIBER_HEADER, appended after this block). Declared
// here — after struct nomen_future is complete — so the prototypes bind to
// the file-scope type.
void __nomen_fiber_schedule(struct nomen_fiber *f);
void __nomen_fiber_park_on_future(struct nomen_future *f, int join);
void __nomen_fiber_wake_waiters(struct nomen_fiber *w);
void __nomen_cancel_wake_tree(unsigned long long *cell);
void __nomen_fiber_coop_drain(void);
int __nomen_fiber_help(void);
// Tentative; the fiber header defines it with an initializer.
int __nomen_fiber_coop;
// Non-fiber threads currently committed to a blocking wait (the condvar
// branches below, guarded by __nomen_pool_mu). The worker-side deadlock
// check only fires when this is nonzero: a non-fiber thread NOT blocked
// here may be mid-statement about to send/wake — invisible to the runtime —
// so firing on an otherwise-idle runtime would be unsound.
int __nomen_block_waiters = 0;
// Defined (initialized) in the pool section below; the future waits
// publish __nomen_block_waiters under this mutex. Tentative here, single
// initialized definition there.
pthread_mutex_t __nomen_pool_mu;
pthread_cond_t __nomen_pool_cv;
// Deadlock detector (Go's "all goroutines are asleep" model); defined in
// FIBER_HEADER. The commit-point check runs on a non-fiber thread just
// before an indefinite condvar wait; the worker check runs from an idle
// worker's wait loop (pool mutex held) when some thread is blocked.
void __nomen_deadlock_check(const char *site);
int __nomen_deadlock_check_worker(void);
__attribute__((noinline)) void __nomen_future_wait_mode(struct nomen_future *f, int join) {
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
// generated trampolines (and future-release paths) instead of the inline
// done-signaling sequence, so fiber waiters rejoin the scheduler. The
// waiter list walk lives in FIBER_HEADER (full nomen_fiber type).
void __nomen_future_complete(struct nomen_future *f) {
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
	while (listeners) {
		struct nomen_race_link *next = listeners->next;
		__nomen_race_notify(listeners->race, f);
		free(listeners);
		listeners = next;
	}
}
// Timed wait: returns 1 if the future completed, 0 if the deadline expired.
// deadline_ms == -1 means wait forever (same as __nomen_future_wait).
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
void __nomen_future_release(struct nomen_future *f) {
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
		if (f->slot_free && f->result_slot) f->slot_free(f->result_slot);
		free(f->result_slot);
		// The task closure is owned by the future: disposing it here (the
		// last release, ordered after every use — trampoline, Task destroy,
		// nursery join) instead of inside the trampoline avoids the worker's
		// free racing the submitting thread's post-submit allocations, which
		// corrupted the freshly-allocated Task on macOS's nano allocator
		// (intermittent SIGSEGV in Task.result).
		__nomen_closure_dispose((struct nomen_closure *)f->owner_args);
		if (f->race_inputs) {
			for (int i = 0; i < f->race_count; i++) __nomen_future_release(f->race_inputs[i]);
			free(f->race_inputs);
		}
		free(f);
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
void *__nomen_pool_worker(void *arg) {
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
		// (A worker may be what ends the process, as for a deadlock. musl has one that joins itself wait for ever.)
		if (!pthread_equal(__nomen_pool_workers[i], pthread_self())) pthread_join(__nomen_pool_workers[i], NULL);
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
// Cancel a future's task (and every task it started): a nursery's early exit
// or deadline, Task.cancel, and Task.race's losers.
void __nomen_future_cancel(struct nomen_future *f) {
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
	if (f->race_inputs) {
		pthread_mutex_lock(&f->mu);
		int n = f->race_count;
		pthread_mutex_unlock(&f->mu);
		for (int i = 0; i < n; i++) __nomen_future_cancel(f->race_inputs[i]);
	}
}
// Task.race: a future that finishes with the first of count inputs, each
// result size bytes (fat when it is a string); Task.any with `any`.
struct nomen_future *__nomen_race_new(long long count, long long size, int fat, int any) {
	struct nomen_future *r = (struct nomen_future *)calloc(1, sizeof(struct nomen_future));
	pthread_mutex_init(&r->mu, NULL);
	pthread_cond_init(&r->cv, NULL);
	r->cancel_flag = __nomen_cancel_cell_new();
	r->result_slot = calloc(1, size < 16 ? 16 : (size_t)size);
	r->slot_fat = fat;
	r->name = "Task.race";
	r->refs = 1;
	r->race_inputs = (struct nomen_future **)calloc(count > 0 ? (size_t)count : 1, sizeof(struct nomen_future *));
	r->race_cap = (int)count;
	r->race_size = size;
	r->race_any = any;
	// Nothing to wait for: finished at once, with the zero value.
	if (count <= 0) __nomen_future_complete(r);
	return r;
}
// Task.race's handle: a new race future written into a Task's three fields.
// `any` (Task.any, Result inputs): a failed input wins only if it finishes last.
void __nomen_race_start(unsigned long long *slot, unsigned long long *cancel, unsigned long long *future, long long count, long long size, int fat, int any) {
	struct nomen_future *r = __nomen_race_new(count, size, fat, any);
	*slot = (unsigned long long)r->result_slot;
	*cancel = (unsigned long long)r->cancel_flag;
	*future = (unsigned long long)r;
}
// Add an input. The race takes over the reference the input's handle held.
// Added after the race was already won, the input is cancelled at once.
void __nomen_race_add(struct nomen_future *r, struct nomen_future *in) {
	if (!r || !in) return;
	pthread_mutex_lock(&r->mu);
	int won = r->race_won;
	if (r->race_count < r->race_cap) r->race_inputs[r->race_count++] = in;
	// The inputs share one result type: the race frees an unread result as
	// they would.
	if (!r->slot_free) r->slot_free = in->slot_free;
	r->refs++; // the listener's reference
	pthread_mutex_unlock(&r->mu);
	pthread_mutex_lock(&in->mu);
	int done = in->done;
	if (!done) {
		struct nomen_race_link *l = (struct nomen_race_link *)malloc(sizeof(struct nomen_race_link));
		l->race = r;
		l->next = in->race_listeners;
		in->race_listeners = l;
	}
	pthread_mutex_unlock(&in->mu);
	if (done) {
		__nomen_race_notify(r, in);
	} else if (won) {
		__nomen_future_cancel(in);
	}
}
// An input finished: the first one wins. Its result moves into the race's
// slot (its own cell is zeroed, so neither its release nor an unread-error
// check sees it again), the other inputs are cancelled, and the race
// completes. Under Task.any a failed input (a Result's `fail`, tag 1) wins
// only as the last to finish; an earlier one keeps its result, which its own
// release frees. Drops the listener's reference either way.
void __nomen_race_notify(struct nomen_future *r, struct nomen_future *in) {
	pthread_mutex_lock(&r->mu);
	r->race_finished++;
	int failed = r->race_any && in->result_slot && *(int *)in->result_slot == 1;
	int first = !r->race_won && (!failed || r->race_finished >= r->race_cap);
	if (first) r->race_won = 1;
	int n = r->race_count;
	pthread_mutex_unlock(&r->mu);
	if (first) {
		if (in->result_slot && r->result_slot && r->race_size > 0) {
			memcpy(r->result_slot, in->result_slot, (size_t)r->race_size);
			memset(in->result_slot, 0, (size_t)r->race_size);
		}
		for (int i = 0; i < n; i++) {
			if (r->race_inputs[i] != in) __nomen_future_cancel(r->race_inputs[i]);
		}
		__nomen_future_complete(r);
	}
	__nomen_future_release(r);
}

// Non-blocking completion peek (Task.is_done): 1 once the future's task has
// finished, 0 while it may still be running (and for a NULL — a consumed or
// never-launched handle).
int __nomen_future_is_done(struct nomen_future *f) {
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
void __nomen_nursery_track(void **slots, int *count, int *cap, struct nomen_future *f) {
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
long long __nomen_detached_live = 0;
void *__nomen_detached_run(void *p) {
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
__attribute__((noinline)) void __nomen_task_detach(struct nomen_future *f) {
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
		fprintf(stderr, "warning: Thread(fn(args)).detach() could not start a thread\n");
	}
	pthread_attr_destroy(&attr);
}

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
		"stp x19, x20, [x0, #0]\n\t"
		"stp x21, x22, [x0, #16]\n\t"
		"stp x23, x24, [x0, #32]\n\t"
		"stp x25, x26, [x0, #48]\n\t"
		"stp x27, x28, [x0, #64]\n\t"
		"stp x29, x30, [x0, #80]\n\t"
		"mov x2, sp\n\t"
		"str x2, [x0, #96]\n\t"
		"stp d8, d9, [x0, #104]\n\t"
		"stp d10, d11, [x0, #120]\n\t"
		"stp d12, d13, [x0, #136]\n\t"
		"stp d14, d15, [x0, #152]\n\t"
		"ldp x19, x20, [x1, #0]\n\t"
		"ldp x21, x22, [x1, #16]\n\t"
		"ldp x23, x24, [x1, #32]\n\t"
		"ldp x25, x26, [x1, #48]\n\t"
		"ldp x27, x28, [x1, #64]\n\t"
		"ldp x29, x30, [x1, #80]\n\t"
		"ldp d8, d9, [x1, #104]\n\t"
		"ldp d10, d11, [x1, #120]\n\t"
		"ldp d12, d13, [x1, #136]\n\t"
		"ldp d14, d15, [x1, #152]\n\t"
		"ldr x2, [x1, #96]\n\t"
		"mov sp, x2\n\t"
		"ret\n\t"
	);
}
// First entry into a fiber: the spawn built a frame holding the fiber at
// [sp] and the body function at [sp, #8]. Never returns.
__attribute__((naked, noinline)) static void __nomen_fiber_start(void) {
	__asm__ volatile(
		"ldp x0, x1, [sp]\n\t"
		"blr x1\n\t"
		"brk #1\n\t"
	);
}
#define NOMEN_FIBER_SWAP(from, to) __nomen_fiber_switch((from), (to))
#elif defined(__x86_64__)
#define NOMEN_FIBER_ASM_SWITCH 1
// The registers that a function has to leave as they were: rbx, rbp, r12 to r15, and rsp, with the way back on top of its
// stack. (ucontext would swap the signal mask as well.)
typedef struct { void *regs[7]; } nomen_fiber_ctx;
__attribute__((naked, noinline)) static void __nomen_fiber_switch(nomen_fiber_ctx *from, nomen_fiber_ctx *to) {
	__asm__ volatile(
		"movq %rbx, 0(%rdi)\n\t"
		"movq %rbp, 8(%rdi)\n\t"
		"movq %r12, 16(%rdi)\n\t"
		"movq %r13, 24(%rdi)\n\t"
		"movq %r14, 32(%rdi)\n\t"
		"movq %r15, 40(%rdi)\n\t"
		"movq %rsp, 48(%rdi)\n\t"
		"movq 0(%rsi), %rbx\n\t"
		"movq 8(%rsi), %rbp\n\t"
		"movq 16(%rsi), %r12\n\t"
		"movq 24(%rsi), %r13\n\t"
		"movq 32(%rsi), %r14\n\t"
		"movq 40(%rsi), %r15\n\t"
		"movq 48(%rsi), %rsp\n\t"
		"ret\n\t"
	);
}
// As above: the fiber and the body function are on the stack.
__attribute__((naked, noinline)) static void __nomen_fiber_start(void) {
	__asm__ volatile(
		"popq %rdi\n\t"
		"popq %rax\n\t"
		"andq $-16, %rsp\n\t"
		"callq *%rax\n\t"
		"ud2\n\t"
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
	// The innermost deadline cell of an `async(timeout = N)` block this
	// coroutine is in (__nomen_deadline_enter), restored on resume in place
	// of the task's own cell; NULL outside one.
	unsigned long long *scope_flag;
};
#include <signal.h>
#include <sys/mman.h>
#include <unistd.h>
#define NOMEN_FIBER_GUARD_SIZE (64 * 1024)
#define NOMEN_STACK_CACHE_MAX 64
#define NOMEN_STACK_KEEP (64 * 1024)
#define NOMEN_SLAB_STACKS 64
#define NOMEN_STACK_CANARY 0x6e6f6d656e5ff1beULL
#include <fcntl.h>
#include <limits.h>
#ifndef MAP_NORESERVE
#define MAP_NORESERVE 0
#endif
int __nomen_stack_guard_installed = 0;
size_t __nomen_fiber_stack_size = 1024 * 1024;
// Set once the first stack is mapped: every stack is freed with the size it
// was mapped with, so the size is fixed from then on.
int __nomen_fiber_stack_size_fixed = 0;
// Coroutine.set_stack_size: kb rounded up to whole 16 KB pages, at least
// 16 KB. Returns 1 when set, 0 once a coroutine has started (too late) or
// for a size outside 1 KB..1 GB.
int __nomen_fiber_set_stack_kb(long long kb) {
	if (kb < 1 || kb > 1024 * 1024) return 0;
	if (__atomic_load_n(&__nomen_fiber_stack_size_fixed, __ATOMIC_ACQUIRE)) return 0;
	size_t bytes = ((size_t)kb * 1024 + 16383) & ~(size_t)16383;
	__nomen_fiber_stack_size = bytes;
	return 1;
}
__thread int __nomen_altstack_ready = 0;
// Not ours (or not in a coroutine): restore the default action and return,
// so the faulting instruction runs again and the process dies as before.
void __nomen_stack_fault(int sig, siginfo_t *info, void *uctx) {
	(void)uctx;
	struct nomen_fiber *f = __nomen_current_fiber;
	uintptr_t addr = (uintptr_t)info->si_addr;
	if (f && f->stack) {
		uintptr_t hi = (uintptr_t)f->stack;
		if (addr < hi && addr >= hi - NOMEN_FIBER_GUARD_SIZE) {
			static const char msg[] = "error: coroutine stack overflow - raise Coroutine.set_stack_size (1 MB by default), or move deep recursion or large locals to a Thread\n";
			ssize_t w = write(2, msg, sizeof(msg) - 1);
			(void)w;
			_exit(134);
		}
	}
	signal(sig, SIG_DFL);
}
// Process-wide handler, installed with the first coroutine stack. Called
// under no lock: a racing double install sets the same handler twice.
void __nomen_stack_guard_install(void) {
	if (__nomen_stack_guard_installed) return;
	__nomen_stack_guard_installed = 1;
	struct sigaction sa;
	sa.sa_sigaction = __nomen_stack_fault;
	sigemptyset(&sa.sa_mask);
	sa.sa_flags = SA_SIGINFO | SA_ONSTACK;
	sigaction(SIGSEGV, &sa, NULL);
	sigaction(SIGBUS, &sa, NULL);
}
// Give the calling thread an alternate signal stack, once, before it first
// runs a coroutine. It lives as long as the thread (never freed: worker
// threads are pooled, and the main thread outlives every coroutine), so it
// is mmap'd rather than malloc'd — the audit allocator would report it.
void __nomen_altstack_ensure(void) {
	if (__nomen_altstack_ready) return;
	__nomen_altstack_ready = 1;
	stack_t ss;
	ss.ss_size = 64 * 1024;
	ss.ss_sp = mmap(NULL, ss.ss_size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
	ss.ss_flags = 0;
	if (ss.ss_sp != MAP_FAILED) sigaltstack(&ss, NULL);
}
pthread_mutex_t __nomen_stack_cache_mu = PTHREAD_MUTEX_INITIALIZER;
void *__nomen_stack_cache[NOMEN_STACK_CACHE_MAX];
int __nomen_stack_cache_count = 0;
// How many guarded stacks may be mapped at once (cached ones included); -1
// until first computed.
int __nomen_stack_guard_budget = -1;
int __nomen_stack_guarded_live = 0;
// Free unguarded stacks, linked through the word above each one's canary.
void *__nomen_stack_slab_free = NULL;
int __nomen_stack_guard_budget_init(void) {
	// NOMEN_GUARDED_STACKS overrides the computed budget (0: no guards).
	const char *forced = getenv("NOMEN_GUARDED_STACKS");
	if (forced && *forced) {
		long long n = strtol(forced, NULL, 10);
		return n < 0 ? 0 : n > INT_MAX ? INT_MAX : (int)n;
	}
	int budget = INT_MAX;
#ifdef __linux__
	int fd = open("/proc/sys/vm/max_map_count", O_RDONLY);
	if (fd >= 0) {
		char buf[32];
		ssize_t n = read(fd, buf, sizeof(buf) - 1);
		close(fd);
		if (n > 0) {
			buf[n] = 0;
			long long max = strtol(buf, NULL, 10);
			// Keep an eighth (at least 4096) for the heap, libraries, thread
			// stacks and slabs; two mappings per guarded stack.
			long long reserve = max / 8 > 4096 ? max / 8 : 4096;
			budget = max > reserve ? (int)((max - reserve) / 2) : 0;
		}
	}
#endif
	return budget;
}
// Take an unguarded stack from the free list, carving a new slab when it is
// empty. Caller holds __nomen_stack_cache_mu.
void *__nomen_stack_slab_take_locked(void) {
	if (!__nomen_stack_slab_free) {
		size_t span = NOMEN_FIBER_GUARD_SIZE + __nomen_fiber_stack_size;
		char *slab = (char *)mmap(NULL, span * NOMEN_SLAB_STACKS, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON | MAP_NORESERVE, -1, 0);
		if (slab == (char *)MAP_FAILED) {
			fprintf(stderr, "error: out of memory allocating a coroutine stack\n");
			abort();
		}
		for (int i = NOMEN_SLAB_STACKS - 1; i >= 0; i--) {
			void **stack = (void **)(slab + span * i + NOMEN_FIBER_GUARD_SIZE);
			stack[1] = __nomen_stack_slab_free;
			__nomen_stack_slab_free = stack;
		}
	}
	void **stack = (void **)__nomen_stack_slab_free;
	__nomen_stack_slab_free = stack[1];
	return stack;
}
// (Re)write an unguarded stack's canary. The C backend calls it again after
// makecontext, which on macOS zeroes the region it is given — all of a
// 16 KB stack.
void __nomen_stack_stamp(void *stack, int unguarded) {
	if (unguarded) *(unsigned long long *)stack = NOMEN_STACK_CANARY;
}
// Whether an unguarded stack's canary is intact (always true for a guarded
// one, whose guard faults instead).
int __nomen_stack_intact(void *stack, int unguarded) {
	return !unguarded || *(unsigned long long *)stack == NOMEN_STACK_CANARY;
}
// Called by the worker each time a coroutine switches out: an overflow on an
// unguarded stack is reported here, as the guard's fault would report it.
void __nomen_stack_check(void *stack, int unguarded) {
	if (__nomen_stack_intact(stack, unguarded)) return;
	static const char msg[] = "error: coroutine stack overflow (on a stack without a guard page) - raise Coroutine.set_stack_size (1 MB by default), or move deep recursion or large locals to a Thread\n";
	ssize_t w = write(2, msg, sizeof(msg) - 1);
	(void)w;
	_exit(134);
}
// A stack for a new coroutine. Sets *unguarded when it came from a slab
// (pass it back to __nomen_stack_free and __nomen_stack_check).
void *__nomen_stack_alloc(int *unguarded) {
	*unguarded = 0;
	if (__atomic_load_n(&__nomen_stack_cache_count, __ATOMIC_RELAXED) > 0) {
		void *cached = NULL;
		pthread_mutex_lock(&__nomen_stack_cache_mu);
		int n = __nomen_stack_cache_count;
		if (n > 0) {
			cached = __nomen_stack_cache[n - 1];
			__atomic_store_n(&__nomen_stack_cache_count, n - 1, __ATOMIC_RELAXED);
		}
		pthread_mutex_unlock(&__nomen_stack_cache_mu);
		if (cached) return cached;
	}
	__nomen_stack_guard_install();
	__atomic_store_n(&__nomen_fiber_stack_size_fixed, 1, __ATOMIC_RELEASE);
	pthread_mutex_lock(&__nomen_stack_cache_mu);
	if (__nomen_stack_guard_budget < 0) __nomen_stack_guard_budget = __nomen_stack_guard_budget_init();
	if (__nomen_stack_guarded_live >= __nomen_stack_guard_budget) {
		void *stack = __nomen_stack_slab_take_locked();
		pthread_mutex_unlock(&__nomen_stack_cache_mu);
		*unguarded = 1;
		__nomen_stack_stamp(stack, 1);
		return stack;
	}
	__nomen_stack_guarded_live++;
	pthread_mutex_unlock(&__nomen_stack_cache_mu);
	size_t total = NOMEN_FIBER_GUARD_SIZE + __nomen_fiber_stack_size;
	char *base = (char *)mmap(NULL, total, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON | MAP_NORESERVE, -1, 0);
	if (base == (char *)MAP_FAILED) {
		fprintf(stderr, "error: out of memory allocating a coroutine stack\n");
		abort();
	}
	mprotect(base, NOMEN_FIBER_GUARD_SIZE, PROT_NONE);
	return base + NOMEN_FIBER_GUARD_SIZE;
}
void __nomen_stack_free(void *stack, int unguarded) {
	if (unguarded) {
		// Hand back everything but the first page (the canary and the free-list
		// link), gap included; the address space stays with the slab.
		madvise((char *)stack - NOMEN_FIBER_GUARD_SIZE, NOMEN_FIBER_GUARD_SIZE, MADV_DONTNEED);
		if (__nomen_fiber_stack_size > 16384) {
#ifdef MADV_FREE
			madvise((char *)stack + 16384, __nomen_fiber_stack_size - 16384, MADV_FREE);
#else
			madvise((char *)stack + 16384, __nomen_fiber_stack_size - 16384, MADV_DONTNEED);
#endif
		}
		pthread_mutex_lock(&__nomen_stack_cache_mu);
		((void **)stack)[1] = __nomen_stack_slab_free;
		__nomen_stack_slab_free = stack;
		pthread_mutex_unlock(&__nomen_stack_cache_mu);
		return;
	}
	if (__atomic_load_n(&__nomen_stack_cache_count, __ATOMIC_RELAXED) < NOMEN_STACK_CACHE_MAX) {
		if (__nomen_fiber_stack_size > NOMEN_STACK_KEEP) {
#ifdef MADV_FREE
			madvise(stack, __nomen_fiber_stack_size - NOMEN_STACK_KEEP, MADV_FREE);
#else
			madvise(stack, __nomen_fiber_stack_size - NOMEN_STACK_KEEP, MADV_DONTNEED);
#endif
		}
		int cached = 0;
		pthread_mutex_lock(&__nomen_stack_cache_mu);
		int n = __nomen_stack_cache_count;
		if (n < NOMEN_STACK_CACHE_MAX) {
			__nomen_stack_cache[n] = stack;
			__atomic_store_n(&__nomen_stack_cache_count, n + 1, __ATOMIC_RELAXED);
			cached = 1;
		}
		pthread_mutex_unlock(&__nomen_stack_cache_mu);
		if (cached) return;
	}
	munmap((char *)stack - NOMEN_FIBER_GUARD_SIZE, NOMEN_FIBER_GUARD_SIZE + __nomen_fiber_stack_size);
	pthread_mutex_lock(&__nomen_stack_cache_mu);
	__nomen_stack_guarded_live--;
	pthread_mutex_unlock(&__nomen_stack_cache_mu);
}
pthread_mutex_t __nomen_fq_mu = PTHREAD_MUTEX_INITIALIZER;
struct nomen_fiber *__nomen_fq_head = NULL;
struct nomen_fiber *__nomen_fq_tail = NULL;
// All live fibers (guarded by __nomen_fq_mu): linked at spawn, unlinked
// when the body returns. The deadlock dump walks this because a parked
// fiber lives on no single list — futures, channels, mutexes, and the
// netpoller each hold their own waiters.
struct nomen_fiber *__nomen_fiber_all = NULL;
int __nomen_fiber_coop = 0;
__thread int __nomen_coop_running = 0;
__thread nomen_fiber_ctx *__nomen_fiber_ret = NULL;
void __nomen_runq_init_all(void) {
	for (int i = 0; i < NOMEN_RUNQ_MAX; i++) {
		pthread_mutex_init(&__nomen_runqs[i].mu, NULL);
		__nomen_runqs[i].head = NULL;
		__nomen_runqs[i].tail = NULL;
		__nomen_runqs[i].count = 0;
		__nomen_runqs[i].gen = 0;
	}
}
// Wake an idle worker, if there is one. A worker raises __nomen_pool_idle
// (under the pool mutex) before checking for work, and a waker queues
// before reading it, so one of the two always sees the other.
void __nomen_runq_notify(void) {
	if (__atomic_load_n(&__nomen_pool_idle, __ATOMIC_SEQ_CST) > 0) {
		pthread_mutex_lock(&__nomen_pool_mu);
		pthread_cond_signal(&__nomen_pool_cv);
		pthread_mutex_unlock(&__nomen_pool_mu);
	}
}
// Append to the global queue. The caller holds __nomen_fq_mu and has
// claimed the fiber.
void __nomen_runq_push_global_locked(struct nomen_fiber *f) {
	f->next = NULL;
	if (__nomen_fq_tail) __nomen_fq_tail->next = f;
	else __atomic_store_n(&__nomen_fq_head, f, __ATOMIC_RELEASE);
	__nomen_fq_tail = f;
	__atomic_fetch_add(&__nomen_runnable, 1, __ATOMIC_SEQ_CST);
}
// Claim a parked fiber for queuing: 1 if this caller won.
int __nomen_fiber_claim(struct nomen_fiber *f) {
	int parked = NOMEN_FIBER_PARKED;
	return __c11_atomic_compare_exchange_strong(&f->state, &parked, NOMEN_FIBER_READY,
		__ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE);
}
// Queue a parked fiber (a wake, a spawn, a yield). Only a parked fiber is
// queued (spawn, yield and every park set PARKED first), so a second wake,
// or a stale wait-list entry, is a no-op. Not inlined: it reads
// thread-locals from coroutine code (see __nomen_set_cancel_flag).
__attribute__((noinline)) void __nomen_fiber_schedule(struct nomen_fiber *f) {
	if (!__nomen_fiber_claim(f)) return;
	int w = __nomen_worker_index;
	struct nomen_fiber *cur = __nomen_current_fiber;
	if (w >= 0 && cur && cur != f) {
		// Woken by a coroutine running on this worker: run it here next.
		struct nomen_runq *q = &__nomen_runqs[w];
		f->next = NULL;
		pthread_mutex_lock(&q->mu);
		if (q->tail) q->tail->next = f;
		else q->head = f;
		q->tail = f;
		long long before = q->count;
		__atomic_store_n(&q->count, before + 1, __ATOMIC_RELAXED);
		pthread_mutex_unlock(&q->mu);
		__atomic_fetch_add(&__nomen_runnable, 1, __ATOMIC_SEQ_CST);
		if (before > 0 || __atomic_load_n(&__nomen_pool_watching, __ATOMIC_SEQ_CST) == 0) {
			__nomen_runq_notify();
		}
		return;
	}
	pthread_mutex_lock(&__nomen_fq_mu);
	__nomen_runq_push_global_locked(f);
	pthread_mutex_unlock(&__nomen_fq_mu);
	__nomen_runq_notify();
}
struct nomen_fiber *__nomen_runq_pop_global(void) {
	if (!__atomic_load_n(&__nomen_fq_head, __ATOMIC_ACQUIRE)) return NULL;
	pthread_mutex_lock(&__nomen_fq_mu);
	struct nomen_fiber *f = __nomen_fq_head;
	if (f) {
		__atomic_store_n(&__nomen_fq_head, f->next, __ATOMIC_RELAXED);
		if (!__nomen_fq_head) __nomen_fq_tail = NULL;
		__atomic_fetch_sub(&__nomen_runnable, 1, __ATOMIC_SEQ_CST);
		f->next = NULL;
	}
	pthread_mutex_unlock(&__nomen_fq_mu);
	return f;
}
struct nomen_fiber *__nomen_runq_pop_local(int w) {
	struct nomen_runq *q = &__nomen_runqs[w];
	if (__atomic_load_n(&q->count, __ATOMIC_ACQUIRE) == 0) return NULL;
	pthread_mutex_lock(&q->mu);
	struct nomen_fiber *f = q->head;
	if (f) {
		q->head = f->next;
		if (!q->head) q->tail = NULL;
		__atomic_store_n(&q->count, q->count - 1, __ATOMIC_RELAXED);
		q->gen++;
		__atomic_fetch_sub(&__nomen_runnable, 1, __ATOMIC_SEQ_CST);
		f->next = NULL;
	}
	pthread_mutex_unlock(&q->mu);
	return f;
}
// Take work from another worker's queue: half of it when it holds two or
// more, its lone fiber only when its owner has not popped since this
// worker last looked. Returns the first fiber taken and keeps the rest on
// this worker's queue; never holds two queue locks at once.
struct nomen_fiber *__nomen_runq_steal(int self) {
	int n = __atomic_load_n(&__nomen_pool_nworkers, __ATOMIC_ACQUIRE);
	if (n <= 1) return NULL;
	unsigned long long *seen = __nomen_steal_seen;
	int start = (int)(++__nomen_worker_ticks % (unsigned int)n);
	for (int k = 0; k < n; k++) {
		int v = (start + k) % n;
		if (v == self) continue;
		struct nomen_runq *q = &__nomen_runqs[v];
		if (__atomic_load_n(&q->count, __ATOMIC_ACQUIRE) == 0) continue;
		pthread_mutex_lock(&q->mu);
		long long take = q->count / 2;
		if (q->count == 1) {
			int stale = seen[v] == q->gen;
			seen[v] = q->gen;
			if (stale) take = 1;
		}
		if (take == 0) {
			pthread_mutex_unlock(&q->mu);
			continue;
		}
		struct nomen_fiber *first = q->head;
		struct nomen_fiber *last = first;
		for (long long i = 1; i < take; i++) last = last->next;
		q->head = last->next;
		if (!q->head) q->tail = NULL;
		__atomic_store_n(&q->count, q->count - take, __ATOMIC_RELAXED);
		pthread_mutex_unlock(&q->mu);
		last->next = NULL;
		struct nomen_fiber *rest = first->next;
		first->next = NULL;
		if (rest) {
			struct nomen_runq *mine = &__nomen_runqs[self];
			pthread_mutex_lock(&mine->mu);
			if (mine->tail) mine->tail->next = rest;
			else mine->head = rest;
			mine->tail = last;
			__atomic_store_n(&mine->count, mine->count + take - 1, __ATOMIC_RELAXED);
			pthread_mutex_unlock(&mine->mu);
		}
		__atomic_fetch_sub(&__nomen_runnable, 1, __ATOMIC_SEQ_CST);
		return first;
	}
	return NULL;
}
// The next fiber for this thread to run, or NULL. Not inlined (thread-locals).
__attribute__((noinline)) struct nomen_fiber *__nomen_fiber_try_pop(void) {
	int w = __nomen_worker_index;
	struct nomen_fiber *f;
	if (w < 0) return __nomen_runq_pop_global();
	if (++__nomen_worker_ticks % 61 == 0 && (f = __nomen_runq_pop_global())) return f;
	if ((f = __nomen_runq_pop_local(w))) return f;
	if ((f = __nomen_runq_pop_global())) return f;
	return __nomen_runq_steal(w);
}
// Work on the global queue (what an idle worker's wait checks for; a
// worker's own queue is empty when it waits, and only its owner pushes to
// it).
int __nomen_fiber_pending(void) {
	return __atomic_load_n(&__nomen_fq_head, __ATOMIC_SEQ_CST) != NULL;
}
// An `async(timeout = N)` block runs under a cell of its own carrying the
// deadline, so the block's own waits (`let t`, `t.result()`) stop at it, as
// do its tasks (their cells are parented on it). A coroutine keeps the cell
// across a park (scope_flag: resume restores it). Entered at the block's
// start, left after its join, innermost first.
__attribute__((noinline)) void __nomen_deadline_enter(long long deadline_ms) {
	unsigned long long *c = __nomen_cancel_cell_new();
	c[3] = (unsigned long long)deadline_ms;
	__nomen_current_cancel_flag = c;
	if (__nomen_current_fiber) __nomen_current_fiber->scope_flag = c;
}
__attribute__((noinline)) void __nomen_deadline_exit(void) {
	unsigned long long *c = __nomen_current_cancel_flag;
	unsigned long long *parent = (unsigned long long *)c[1];
	__nomen_current_cancel_flag = parent;
	if (__nomen_current_fiber) __nomen_current_fiber->scope_flag = parent;
	__nomen_cancel_cell_release(c);
}
void __nomen_cancel_wake_tree(unsigned long long *cell) {
	int woke = 0;
	pthread_mutex_lock(&__nomen_fq_mu);
	for (struct nomen_fiber *f = __nomen_fiber_all; f; f = f->all_next) {
		if (f->state != NOMEN_FIBER_PARKED || !f->owning_future) continue;
		unsigned long long *c = f->owning_future->cancel_flag;
		while (c && c != cell) c = (unsigned long long *)c[1];
		if (!c) continue;
		if (!__nomen_fiber_claim(f)) continue;
		__nomen_runq_push_global_locked(f);
		woke = 1;
	}
	pthread_mutex_unlock(&__nomen_fq_mu);
	if (woke) {
		pthread_mutex_lock(&__nomen_pool_mu);
		pthread_cond_broadcast(&__nomen_pool_cv);
		pthread_mutex_unlock(&__nomen_pool_mu);
	}
}
long long __nomen_cwatch_grace = 0;
// Set while the watchdog reads the futures parked fibers wait for.
int __nomen_cwatch_scanning = 0;
// A fiber is back from its wait and may free the future. A scan that began
// first may have read park_obj, so let it finish; one that begins later reads
// NULL. (Waking a fiber doesn't take fq_mu, so being PARKED under it doesn't
// mean that it stays so.)
void __nomen_fiber_unpark_future(struct nomen_fiber *self) {
	self->park_kind = NULL;
	self->park_obj = NULL;
	if (__atomic_load_n(&__nomen_cwatch_scanning, __ATOMIC_SEQ_CST)) {
		pthread_mutex_lock(&__nomen_fq_mu);
		pthread_mutex_unlock(&__nomen_fq_mu);
	}
}
long long __nomen_cwatch_now_ms(void) {
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}
// A waited-on future that is cancelled and unfinished: start its clock on
// first sight; past the grace period it is the stuck one.
int __nomen_cwatch_overdue(struct nomen_future *f, long long now) {
	if (__atomic_load_n(&f->done, __ATOMIC_ACQUIRE)) return 0;
	if (!__nomen_cancel_cell_set(f->cancel_flag)) return 0;
	if (!f->cancel_seen) {
		f->cancel_seen = now;
		return 0;
	}
	return now - f->cancel_seen >= __nomen_cwatch_grace;
}
void *__nomen_cwatch_main(void *arg) {
	(void)arg;
	long long period = __nomen_cwatch_grace / 10;
	if (period < 5) period = 5;
	if (period > 250) period = 250;
	for (;;) {
		struct timespec ts = { (time_t)(period / 1000), (long long)((period % 1000) * 1000000) };
		nanosleep(&ts, NULL);
		long long now = __nomen_cwatch_now_ms();
		const char *stuck = NULL;
		// A waiter keeps its future alive while it is listed: a thread drops
		// its record before returning, and a woken fiber clears park_obj and
		// then waits for this scan (__nomen_fiber_unpark_future).
		pthread_mutex_lock(&__nomen_cwait_mu);
		for (struct nomen_cancel_wait *w = __nomen_cwait_head; w && !stuck; w = w->next) {
			if (__nomen_cwatch_overdue(w->f, now)) stuck = w->f->name;
		}
		pthread_mutex_unlock(&__nomen_cwait_mu);
		if (!stuck) {
			pthread_mutex_lock(&__nomen_fq_mu);
			__atomic_store_n(&__nomen_cwatch_scanning, 1, __ATOMIC_SEQ_CST);
			for (struct nomen_fiber *fb = __nomen_fiber_all; fb && !stuck; fb = fb->all_next) {
				// Read once: a woken fiber clears it.
				const char *kind = fb->park_kind;
				if (fb->state != NOMEN_FIBER_PARKED || !kind) continue;
				if (kind[0] != 'f' || kind[1] != 'u') continue;
				struct nomen_future *f = (struct nomen_future *)fb->park_obj;
				if (f && __nomen_cwatch_overdue(f, now)) stuck = f->name;
			}
			__atomic_store_n(&__nomen_cwatch_scanning, 0, __ATOMIC_SEQ_CST);
			pthread_mutex_unlock(&__nomen_fq_mu);
		}
		if (stuck) {
			fprintf(stderr,
				"error: task '%s' was cancelled but has not stopped after %lld ms, and something is waiting for it - call Task.check_cancelled()! (or check Task.current_cancelled()) in its long long-running loops (NOMEN_CANCEL_GRACE_MS sets the wait)\n",
				stuck, __nomen_cwatch_grace);
			abort();
		}
	}
	return NULL;
}
// The first cancellation starts the watchdog (once), unless the grace
// period is 0.
void __nomen_cwatch_start(void) {
	static int started = 0;
	if (__atomic_exchange_n(&started, 1, __ATOMIC_ACQ_REL)) return;
	long long grace = 10000;
	const char *env = getenv("NOMEN_CANCEL_GRACE_MS");
	if (env && *env) grace = atoll(env);
	if (grace <= 0) return;
	__nomen_cwatch_grace = grace;
	pthread_t t;
	pthread_attr_t attr;
	pthread_attr_init(&attr);
	pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
	pthread_attr_setstacksize(&attr, 64 * 1024);
	pthread_create(&t, &attr, __nomen_cwatch_main, NULL);
	pthread_attr_destroy(&attr);
}
// Suspend the current fiber: its continuation lands in f->ctx and the
// runner's frame resumes. The state is set by the caller BEFORE suspending
// (PARKED under the future's mutex for park-before-signal; DONE in the
// entry trampoline; the runner frees DONE fibers when it observes them).
__attribute__((noinline)) void __nomen_fiber_pause(void) {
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
__attribute__((noinline)) void __nomen_fiber_pause_cancellable(void) {
	__atomic_thread_fence(__ATOMIC_SEQ_CST);
	if (__nomen_cancelled()) __nomen_fiber_schedule(__nomen_current_fiber);
	__nomen_fiber_pause();
}
// Wake a list of fibers collected by __nomen_future_complete: requeue each
// onto the run queue. Defined here (not in the pool text) because walking
// the list needs the full nomen_fiber type.
void __nomen_fiber_wake_waiters(struct nomen_fiber *w) {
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
__attribute__((noinline)) void __nomen_fiber_park_on_future(struct nomen_future *f, int join) {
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
void __nomen_fiber_entry(uint32_t lo, uint32_t hi);
// Run a fiber on the calling thread until it suspends or finishes. Counted
// as pool-busy so nested Thread spawns grow the pool instead of deadlocking.
void __nomen_fiber_run_here(struct nomen_fiber *f) {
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
	NOMEN_TRACE_SWITCH(f);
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
	NOMEN_TRACE_SWITCH(NULL);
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
void __nomen_fiber_body(struct nomen_fiber *self) {
#ifdef NOMEN_FIBER_ASAN
	__sanitizer_finish_switch_fiber(NULL, &self->san_ret_bottom, &self->san_ret_size);
#endif
	__nomen_current_fiber = self;
	NOMEN_TRACE_SWITCH(self);
	((void (*)(struct nomen_closure *))self->task->code)(self->task);
	self->state = NOMEN_FIBER_DONE;
	__nomen_fiber_pause();
}
void __nomen_fiber_entry(uint32_t lo, uint32_t hi) {
	__nomen_fiber_body((struct nomen_fiber *)(((uintptr_t)hi << 32) | (uintptr_t)lo));
}
// Park the current fiber on a primitive's wait queue. The caller holds the
// primitive's mutex (*mu) and has just checked its predicate false. The
// fiber registers on *head, releases the mutex, parks, and on resume
// re-acquires the mutex and unlinks itself (the waker may have cleared the
// whole list already). Returns 0 when the fiber has been cancelled (it
// resumes from the park to observe that — the cooperative contract), 1
// otherwise. Outside a fiber it blocks on the condvar exactly as before.
__attribute__((noinline)) int __nomen_fiber_waitq_park(struct nomen_fiber **head, void *mu, void *cv) {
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
#ifndef NOMEN_SELECT_STRUCTS
#define NOMEN_SELECT_STRUCTS
struct nomen_channel_hdr {
	unsigned long long mu, not_empty_cv, head, tail, waiters, closed;
	unsigned long long capacity, count, not_full_cv, send_waiters, selects;
};
struct nomen_select {
	unsigned long long mu, cv, waiters, signalled, chans, len, cap, start;
};
struct nomen_select_link {
	struct nomen_select_link *next;
	struct nomen_select *sel;
};
struct nomen_timer {
	struct nomen_fiber *fiber;
	struct nomen_fiber **head;  // the wait list the coroutine is parked on
	pthread_mutex_t *mu;        // that list's mutex
	long long deadline;         // monotonic ms
	int fired;                  // the timer, not a waker, woke the coroutine
	int linked;                 // still in the timer heap
	long long idx;              // its slot in the heap while linked
};
#endif
// Called by Channel.send / Channel.close under the channel's mutex.
void __nomen_channel_notify(unsigned long long *selects) {
	for (struct nomen_select_link *l = (struct nomen_select_link *)*selects; l; l = l->next) {
		struct nomen_select *s = l->sel;
		pthread_mutex_lock((pthread_mutex_t *)s->mu);
		s->signalled = 1;
		pthread_cond_broadcast((pthread_cond_t *)s->cv);
		__nomen_fiber_waitq_wake((struct nomen_fiber **)&s->waiters);
		pthread_mutex_unlock((pthread_mutex_t *)s->mu);
	}
}
void __nomen_select_open(struct nomen_select *s) {
	s->mu = (unsigned long long)malloc(sizeof(pthread_mutex_t));
	s->cv = (unsigned long long)malloc(sizeof(pthread_cond_t));
	pthread_mutex_init((pthread_mutex_t *)s->mu, NULL);
	pthread_cond_init((pthread_cond_t *)s->cv, NULL);
	s->waiters = 0;
	s->signalled = 0;
	s->chans = 0;
	s->len = 0;
	s->cap = 0;
	s->start = 0;
}
long long __nomen_select_push(struct nomen_select *s, unsigned long long chan) {
	if (s->len == s->cap) {
		s->cap = s->cap ? s->cap * 2 : 4;
		s->chans = (unsigned long long)realloc((void *)s->chans, s->cap * sizeof(unsigned long long));
	}
	((unsigned long long *)s->chans)[s->len] = chan;
	return (long long)s->len++;
}
void __nomen_select_close(struct nomen_select *s) {
	if (!s->mu) return;
	pthread_mutex_destroy((pthread_mutex_t *)s->mu);
	pthread_cond_destroy((pthread_cond_t *)s->cv);
	free((void *)s->mu);
	free((void *)s->cv);
	free((void *)s->chans);
	s->mu = 0;
	s->cv = 0;
	s->chans = 0;
	s->len = 0;
	s->cap = 0;
}
// ---- timed parks (ChannelSet.wait_for, Time.sleep_ms) ----
// A timed park links a timer, kept on the parked task's own stack, into a
// binary min-heap of deadlines a timer thread watches (adding, removing and
// firing are O(log n), so many sleepers don't cost a scan each). On expiry the thread unlinks the coroutine
// from the primitive's wait list under that primitive's mutex: whichever of
// the timer and a waker unlinks it first schedules it, so it wakes once.
// Lock order is the timer list, then the primitive's mutex. The parker adds
// its timer only after releasing the primitive's mutex, and a resumed
// coroutine removes its timer before re-taking that mutex, so the thread
// never touches a primitive whose waiter has moved on.
pthread_mutex_t __nomen_timer_mu = PTHREAD_MUTEX_INITIALIZER;
pthread_cond_t __nomen_timer_cv = PTHREAD_COND_INITIALIZER;
struct nomen_timer **__nomen_timer_heap = NULL;
long long __nomen_timer_len = 0;
long long __nomen_timer_cap = 0;
int __nomen_timer_started = 0;
// Wakes the timer thread and the netpoller have begun and finished. Between the
// two, a wake is no longer pending and its coroutine isn't READY yet, so the
// deadlock detector would see nothing left to run (a loaded machine can keep a
// waker there for longer than the detector waits).
long long __nomen_wakes_begun = 0;
long long __nomen_wakes_done = 0;
// Heap helpers; all run under __nomen_timer_mu.
void __nomen_timer_put(long long i, struct nomen_timer *t) {
	__nomen_timer_heap[i] = t;
	t->idx = i;
}
void __nomen_timer_sift_up(long long i) {
	struct nomen_timer *t = __nomen_timer_heap[i];
	while (i > 0) {
		long long parent = (i - 1) / 2;
		struct nomen_timer *p = __nomen_timer_heap[parent];
		if (p->deadline <= t->deadline) break;
		__nomen_timer_put(i, p);
		i = parent;
	}
	__nomen_timer_put(i, t);
}
void __nomen_timer_sift_down(long long i) {
	long long n = __nomen_timer_len;
	struct nomen_timer *t = __nomen_timer_heap[i];
	for (;;) {
		long long c = 2 * i + 1;
		if (c >= n) break;
		if (c + 1 < n && __nomen_timer_heap[c + 1]->deadline < __nomen_timer_heap[c]->deadline) c++;
		if (t->deadline <= __nomen_timer_heap[c]->deadline) break;
		__nomen_timer_put(i, __nomen_timer_heap[c]);
		i = c;
	}
	__nomen_timer_put(i, t);
}
void __nomen_timer_unlink(struct nomen_timer *t) {
	long long i = t->idx;
	long long last = __nomen_timer_len - 1;
	__atomic_store_n(&__nomen_timer_len, last, __ATOMIC_RELEASE);
	t->linked = 0;
	if (i == last) return;
	__nomen_timer_put(i, __nomen_timer_heap[last]);
	if (i > 0 && __nomen_timer_heap[(i - 1) / 2]->deadline > __nomen_timer_heap[i]->deadline) {
		__nomen_timer_sift_up(i);
	} else {
		__nomen_timer_sift_down(i);
	}
}
// Milliseconds on the monotonic clock, for wait deadlines.
long long __nomen_timer_now_ms(void) {
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}
// An absolute CLOCK_REALTIME time ms from now (pthread_cond_timedwait's clock).
void __nomen_timer_abs(struct timespec *ts, long long ms) {
	clock_gettime(CLOCK_REALTIME, ts);
	ts->tv_sec += (time_t)(ms / 1000);
	ts->tv_nsec += (long long)((ms % 1000) * 1000000);
	if (ts->tv_nsec >= 1000000000L) {
		ts->tv_sec += 1;
		ts->tv_nsec -= 1000000000L;
	}
}
void *__nomen_timer_thread(void *arg) {
	(void)arg;
	pthread_mutex_lock(&__nomen_timer_mu);
	for (;;) {
		long long now = __nomen_timer_now_ms();
		while (__nomen_timer_len > 0 && __nomen_timer_heap[0]->deadline <= now) {
			struct nomen_timer *t = __nomen_timer_heap[0];
			__atomic_fetch_add(&__nomen_wakes_begun, 1, __ATOMIC_SEQ_CST);
			__nomen_timer_unlink(t);
			pthread_mutex_lock(t->mu);
			struct nomen_fiber **w = t->head;
			while (*w && *w != t->fiber) w = &(*w)->wait_next;
			if (*w) {
				*w = t->fiber->wait_next;
				t->fiber->wait_next = NULL;
				t->fiber->park_head = NULL;
				t->fired = 1;
				__nomen_fiber_schedule(t->fiber);
			}
			pthread_mutex_unlock(t->mu);
			__atomic_fetch_add(&__nomen_wakes_done, 1, __ATOMIC_SEQ_CST);
		}
		long long next = __nomen_timer_len > 0 ? __nomen_timer_heap[0]->deadline : 0;
		if (!next) {
			pthread_cond_wait(&__nomen_timer_cv, &__nomen_timer_mu);
		} else {
			struct timespec ts;
			__nomen_timer_abs(&ts, next - now);
			pthread_cond_timedwait(&__nomen_timer_cv, &__nomen_timer_mu, &ts);
		}
	}
	return NULL;
}
void __nomen_timer_add(struct nomen_timer *t) {
	pthread_mutex_lock(&__nomen_timer_mu);
	if (!__nomen_timer_started) {
		__nomen_timer_started = 1;
		pthread_t th;
		pthread_create(&th, NULL, __nomen_timer_thread, NULL);
		pthread_detach(th);
	}
	if (__nomen_timer_len == __nomen_timer_cap) {
		long long cap = __nomen_timer_cap ? __nomen_timer_cap * 2 : 64;
		// A process-lifetime table, never freed: `(realloc)` keeps the audit
		// build's allocator rewrite (and its leak count) away from it.
		struct nomen_timer **heap = (struct nomen_timer **)(realloc)(__nomen_timer_heap, (size_t)cap * sizeof(*heap));
		if (!heap) abort();
		__nomen_timer_heap = heap;
		__nomen_timer_cap = cap;
	}
	long long i = __nomen_timer_len;
	__atomic_store_n(&__nomen_timer_len, i + 1, __ATOMIC_RELEASE);
	__nomen_timer_put(i, t);
	__nomen_timer_sift_up(i);
	t->linked = 1;
	// Only a new earliest deadline changes how long the thread should wait.
	if (t->idx == 0) pthread_cond_signal(&__nomen_timer_cv);
	pthread_mutex_unlock(&__nomen_timer_mu);
}
// Any timed park outstanding: the deadlock detector treats it as a pending
// wake. A racy read is enough — the detector re-verifies before firing.
int __nomen_timers_pending(void) {
	return __atomic_load_n(&__nomen_timer_len, __ATOMIC_ACQUIRE) != 0;
}
// __nomen_fiber_waitq_park with a deadline (monotonic ms). Returns 0 when
// cancelled, 1 when woken, 2 when the deadline passed first.
__attribute__((noinline)) int __nomen_fiber_waitq_park_until(struct nomen_fiber **head, void *mu, void *cv, long long deadline) {
	if (__nomen_cancelled()) return 0;
	long long left = deadline - __nomen_timer_now_ms();
	if (left <= 0) return 2;
	struct nomen_fiber *self = __nomen_current_fiber;
	if (!self) {
		// A plain thread: wait in slices of at most 100 ms, so cancellation
		// is still noticed (as __nomen_fiber_waitq_park does).
		struct timespec ts;
		__nomen_timer_abs(&ts, left < 100 ? left : 100);
		pthread_cond_timedwait((pthread_cond_t *)cv, (pthread_mutex_t *)mu, &ts);
		if (__nomen_cancelled()) return 0;
		return __nomen_timer_now_ms() >= deadline ? 2 : 1;
	}
	struct nomen_timer t;
	t.fiber = self;
	t.head = head;
	t.mu = (pthread_mutex_t *)mu;
	t.deadline = deadline;
	t.fired = 0;
	t.linked = 0;
	t.idx = -1;
	self->wait_next = *head;
	*head = self;
	self->park_head = head;
	self->park_kind = cv ? "channel" : "sleep";
	self->park_obj = head;
	self->state = NOMEN_FIBER_PARKED;
	pthread_mutex_unlock((pthread_mutex_t *)mu);
	__nomen_timer_add(&t);
	__nomen_fiber_pause_cancellable();
	pthread_mutex_lock(&__nomen_timer_mu);
	if (t.linked) __nomen_timer_unlink(&t);
	int fired = t.fired;
	pthread_mutex_unlock(&__nomen_timer_mu);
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
	if (__nomen_cancelled()) return 0;
	return fired ? 2 : 1;
}
// Time.sleep_ms: a coroutine parks on the timer (its worker runs other
// fibers meanwhile); a thread task sleeps in slices of at most 100 ms. Either
// way, a cancelled task stops sleeping early. Cooperative mode and code
// outside any task sleep the plain way.
__attribute__((noinline)) void __nomen_sleep_ms(unsigned long long ms) {
	if (__nomen_current_fiber && !__nomen_fiber_coop) {
		pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
		struct nomen_fiber *head = NULL;
		long long deadline = __nomen_timer_now_ms() + (long long)ms;
		pthread_mutex_lock(&mu);
		// 1: woken before the deadline with nothing to wake for — park again.
		while (__nomen_fiber_waitq_park_until(&head, (void *)&mu, NULL, deadline) == 1) {
		}
		pthread_mutex_unlock(&mu);
		pthread_mutex_destroy(&mu);
		return;
	}
	if (__nomen_current_cancel_flag) {
		long long deadline = __nomen_timer_now_ms() + (long long)ms;
		for (;;) {
			if (__nomen_cancelled()) return;
			long long left = deadline - __nomen_timer_now_ms();
			if (left <= 0) return;
			if (left > 100) left = 100;
			struct timespec ts = {(time_t)(left / 1000), (long long)(left % 1000) * 1000000};
			nanosleep(&ts, NULL);
		}
	}
	struct timespec ts = {(time_t)(ms / 1000), (long long)(ms % 1000) * 1000000};
	nanosleep(&ts, NULL);
}
// The index of a watched channel holding a message (scanning from the one
// after the last pick, so no channel starves), -1 when every watched channel
// is closed and drained, -2 when the waiting task is cancelled, or -3 when
// ms (>= 0) passed first. A negative ms waits with no deadline.
long long __nomen_select_wait_for(struct nomen_select *s, long long ms) {
	struct nomen_channel_hdr **chans = (struct nomen_channel_hdr **)s->chans;
	unsigned long long n = s->len;
	long long found = -1;
	long long deadline = ms >= 0 ? __nomen_timer_now_ms() + ms : 0;
	int timed_out = 0;
	// Whether this wait linked into any channel: a channel that is ready
	// on the first scan (the common case) leaves nothing to unlink.
	int linked = 0;
	while (n) {
		// Clear the signal before a rescan (a send after this point sets it
		// again). The first scan skips the lock: a signal left over from an
		// earlier wait at worst costs one more scan, which clears it.
		if (linked) {
			pthread_mutex_lock((pthread_mutex_t *)s->mu);
			s->signalled = 0;
			pthread_mutex_unlock((pthread_mutex_t *)s->mu);
		}
		unsigned long long open = 0;
		for (unsigned long long k = 0; k < n; k++) {
			unsigned long long i = (s->start + k) % n;
			struct nomen_channel_hdr *c = chans[i];
			pthread_mutex_lock((pthread_mutex_t *)c->mu);
			if (c->head) {
				pthread_mutex_unlock((pthread_mutex_t *)c->mu);
				found = (long long)i;
				break;
			}
			if (!c->closed) {
				open++;
				linked = 1;
				// Link in (once) so a send or close signals this ChannelSet.
				struct nomen_select_link *l = (struct nomen_select_link *)c->selects;
				while (l && l->sel != s) l = l->next;
				if (!l) {
					l = (struct nomen_select_link *)malloc(sizeof(struct nomen_select_link));
					l->sel = s;
					l->next = (struct nomen_select_link *)c->selects;
					c->selects = (unsigned long long)l;
				}
			}
			pthread_mutex_unlock((pthread_mutex_t *)c->mu);
		}
		if (found >= 0 || !open) break;
		// The deadline passed during the last wait, and the rescan found
		// nothing ready.
		if (timed_out) {
			found = -3;
			break;
		}
		int cancelled = 0;
		pthread_mutex_lock((pthread_mutex_t *)s->mu);
		while (!s->signalled) {
			int r = deadline
				? __nomen_fiber_waitq_park_until((struct nomen_fiber **)&s->waiters, (void *)s->mu, (void *)s->cv, deadline)
				: __nomen_fiber_waitq_park((struct nomen_fiber **)&s->waiters, (void *)s->mu, (void *)s->cv);
			if (r == 0) {
				cancelled = 1;
				break;
			}
			if (r == 2) {
				// Rescan once more: a message that raced the deadline wins.
				timed_out = 1;
				break;
			}
		}
		pthread_mutex_unlock((pthread_mutex_t *)s->mu);
		if (cancelled) {
			found = -2;
			break;
		}
	}
	// Unlink from every channel: a ChannelSet is only linked while it waits.
	for (unsigned long long i = 0; linked && i < n; i++) {
		struct nomen_channel_hdr *c = chans[i];
		pthread_mutex_lock((pthread_mutex_t *)c->mu);
		struct nomen_select_link **p = (struct nomen_select_link **)&c->selects;
		while (*p) {
			if ((*p)->sel == s) {
				struct nomen_select_link *d = *p;
				*p = d->next;
				free(d);
				break;
			}
			p = &(*p)->next;
		}
		pthread_mutex_unlock((pthread_mutex_t *)c->mu);
	}
	if (found >= 0) s->start = (unsigned long long)found + 1;
	return found;
}
// Channel.receive_for's wait: unlink and return the head node, or 0 when the
// channel is closed and drained, 1 when the waiting task is cancelled, or 2
// when ms (>= 0) passed first (a node is a malloc'd pointer, never 0-2).
unsigned long long __nomen_channel_take_for(struct nomen_channel_hdr *c, long long ms) {
	long long deadline = __nomen_timer_now_ms() + (ms > 0 ? ms : 0);
	pthread_mutex_lock((pthread_mutex_t *)c->mu);
	while (!c->head) {
		if (c->closed) {
			pthread_mutex_unlock((pthread_mutex_t *)c->mu);
			return 0;
		}
		int r = __nomen_fiber_waitq_park_until(
			(struct nomen_fiber **)&c->waiters, (void *)c->mu, (void *)c->not_empty_cv, deadline);
		if (r == 0) {
			pthread_mutex_unlock((pthread_mutex_t *)c->mu);
			return 1;
		}
		// Timed out: a message that raced the deadline still wins.
		if (r == 2 && !c->head) {
			unsigned long long code = c->closed ? 0 : 2;
			pthread_mutex_unlock((pthread_mutex_t *)c->mu);
			return code;
		}
	}
	struct nomen_channel_node_hdr {
		struct nomen_channel_node_hdr *next;
	} *n = (struct nomen_channel_node_hdr *)c->head;
	c->head = (unsigned long long)n->next;
	if (!c->head) c->tail = 0;
	c->count--;
	if (c->capacity) {
		// Room for a waiting sender.
		pthread_cond_signal((pthread_cond_t *)c->not_full_cv);
		__nomen_fiber_waitq_wake((struct nomen_fiber **)&c->send_waiters);
	}
	pthread_mutex_unlock((pthread_mutex_t *)c->mu);
	return (unsigned long long)n;
}
long long __nomen_select_wait(struct nomen_select *s) {
	return __nomen_select_wait_for(s, -1);
}
void __nomen_fiber_yield(void);
// Defined under a guard: the runtime and the Mutex class body compile into
// the same TU in single-TU builds.
#ifndef NOMEN_MUTEX_STRUCT
#define NOMEN_MUTEX_STRUCT
struct nomen_mutex {
	int locked;           // the lock: 0 free, 1 held (atomic)
	int thread_waiters;   // plain threads waiting on cv (under wmu)
	pthread_mutex_t wmu;  // wait-list guard (held only for bookkeeping)
	pthread_cond_t cv;    // plain-thread waiters
	struct nomen_fiber *waiters;
	void *owner;  // current holder (fiber handle; NULL for a non-fiber task) —
	              // deadlock-dump diagnostics only, read without its own lock
};
#endif
// Allocate and initialize a Mutex handle (Mutex.#init).
void *__nomen_mutex_create(void) {
	struct nomen_mutex *m = (struct nomen_mutex *)malloc(sizeof(struct nomen_mutex));
	m->locked = 0;
	m->thread_waiters = 0;
	pthread_mutex_init(&m->wmu, NULL);
	pthread_cond_init(&m->cv, NULL);
	m->waiters = NULL;
	m->owner = NULL;
	return m;
}
int __nomen_mutex_try(struct nomen_mutex *m) {
	int expected = 0;
	return __atomic_compare_exchange_n(&m->locked, &expected, 1, 0, __ATOMIC_ACQUIRE, __ATOMIC_RELAXED);
}
// Unlock and wake the waiters (Mutex.unlock). Any thread may unlock.
void __nomen_mutex_unlock_wake(void *mp) {
	struct nomen_mutex *m = (struct nomen_mutex *)mp;
	m->owner = NULL;
	__atomic_store_n(&m->locked, 0, __ATOMIC_SEQ_CST);
	pthread_mutex_lock(&m->wmu);
	__nomen_fiber_waitq_wake(&m->waiters);
	if (m->thread_waiters > 0) pthread_cond_signal(&m->cv);
	pthread_mutex_unlock(&m->wmu);
}
// Destroy and free the Mutex handle (Mutex.#destroy).
void __nomen_mutex_dispose(void *mp) {
	struct nomen_mutex *m = (struct nomen_mutex *)mp;
	pthread_mutex_destroy(&m->wmu);
	pthread_cond_destroy(&m->cv);
	free(m);
}
// Lock a Nomen mutex (Mutex.lock) — see the contract above.
__attribute__((noinline)) void __nomen_mutex_lock(void *mp) {
	struct nomen_mutex *m = (struct nomen_mutex *)mp;
	// Read once: after a park this coroutine may be on another thread.
	struct nomen_fiber *self = __nomen_current_fiber;
	if (__nomen_mutex_try(m)) {
		m->owner = self;
		return;
	}
	if (self && __nomen_fiber_coop) {
		while (!__nomen_mutex_try(m)) {
			__nomen_fiber_yield();
		}
		m->owner = self;
		return;
	}
	if (self) {
		for (;;) {
			pthread_mutex_lock(&m->wmu);
			// Re-try under the guard: the holder may have unlocked and woken
			// (and cleared) the wait list before we registered.
			if (__nomen_mutex_try(m)) {
				pthread_mutex_unlock(&m->wmu);
				m->owner = self;
				return;
			}
			// The cv argument is NULL: it marks the park as a mutex wait for
			// the deadlock dump, and the non-fiber branch is unreachable.
			__nomen_fiber_waitq_park(&m->waiters, &m->wmu, NULL);
			pthread_mutex_unlock(&m->wmu);
			if (__nomen_cancelled()) {
				__nomen_fiber_yield();
			}
			if (__nomen_mutex_try(m)) {
				m->owner = self;
				return;
			}
		}
	}
	pthread_mutex_lock(&m->wmu);
	while (!__nomen_mutex_try(m)) {
		m->thread_waiters++;
		pthread_cond_wait(&m->cv, &m->wmu);
		m->thread_waiters--;
	}
	pthread_mutex_unlock(&m->wmu);
	m->owner = NULL;
}
__attribute__((noinline)) void __nomen_fiber_yield(void) {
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
int __nomen_coop_atexit = 0;
void __nomen_fiber_drain_all(void) {
	if (__nomen_coop_running) return;
	__nomen_coop_running = 1;
	struct nomen_fiber *f;
	while ((f = __nomen_fiber_try_pop()) != NULL) {
		__nomen_fiber_run_here(f);
	}
	__nomen_coop_running = 0;
}
void __nomen_fiber_coop_drain(void) {
	__nomen_fiber_drain_all();
}
// A plain thread about to block (a channel wait, a task result, a nursery
// join) runs one queued coroutine itself first, then rechecks what it waits
// for. The coroutine it waits on is usually the one just queued (it was
// spawned or woken by this thread), so the handoff stays on this thread
// instead of paying two cross-thread wakes (an idle worker's, then this
// thread's). 1 when it ran one. The coroutine runs until it suspends; the
// thread's own cancellation cell is restored after.
int __nomen_fiber_help(void) {
	if (__nomen_current_fiber) return 0;
	struct nomen_fiber *f = __nomen_runq_pop_global();
	if (!f) return 0;
	unsigned long long *flag = __nomen_current_cancel_flag;
	__nomen_fiber_run_here(f);
	__nomen_current_fiber = NULL;
	NOMEN_TRACE_SWITCH(NULL);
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
void __nomen_fiber_spawn_common(struct nomen_closure *task, struct nomen_future *future) {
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
#if defined(NOMEN_FIBER_ASM_SWITCH) && defined(__x86_64__)
	{
		void **sp = (void **)(((uintptr_t)f->stack + __nomen_fiber_stack_size) & ~(uintptr_t)15) - 4;
		sp[0] = (void *)__nomen_fiber_start;
		sp[1] = f;
		sp[2] = (void *)__nomen_fiber_body;
		for (int i = 0; i < 6; i++) f->ctx.regs[i] = 0;
		f->ctx.regs[6] = sp;
	}
#elif defined(NOMEN_FIBER_ASM_SWITCH)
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
__attribute__((noinline)) int *__nomen_errno_location(void) {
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
pthread_mutex_t __nomen_io_mu = PTHREAD_MUTEX_INITIALIZER;
int __nomen_io_init = 0;
volatile int __nomen_io_quitting = 0;
int __nomen_io_pipe[2] = { -1, -1 };
pthread_t __nomen_io_thread;
#if defined(__APPLE__)
int __nomen_io_kq = -1;
#else
int __nomen_io_epfd = -1;
#endif
struct nomen_io_waiter **__nomen_io_slots = NULL;
int __nomen_io_slots_cap = 0;
// Milliseconds on the monotonic clock, for I/O deadlines.
long long __nomen_io_now_ms(void) {
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}
// Caller holds io_mu: the earliest deadline of an active waiter, or 0.
long long __nomen_io_next_deadline_locked(void) {
	long long next = 0;
	for (int i = 0; i < __nomen_io_slots_cap; i++) {
		struct nomen_io_waiter *w = __nomen_io_slots[i];
		if (w && w->active && w->deadline && (!next || w->deadline < next)) next = w->deadline;
	}
	return next;
}
// Wake every active waiter whose deadline has passed, marking it timed out.
void __nomen_io_expire(void) {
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
void *__nomen_io_poller(void *arg) {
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
struct nomen_io_waiter *__nomen_io_register(int fd, int want_write, struct nomen_fiber *fiber, long long deadline) {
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
int __nomen_io_unregister(int fd, struct nomen_io_waiter *w) {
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
int __nomen_deadlock_fired = 0;
// Caller holds __nomen_pool_mu (it stays held): evaluate everything except
// the pool counters under fq_mu (+ io_mu), and count parked fibers.
int __nomen_deadlock_stuck_locked(int *parked_out) {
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
void __nomen_deadlock_dump(const char *site) {
	fprintf(stderr, "fatal error: all tasks are asleep - deadlock! (%s)\n", site);
	for (struct nomen_fiber *f = __nomen_fiber_all; f; f = f->all_next) {
		const char *kind = f->park_kind;
		if (f->state != NOMEN_FIBER_PARKED || !kind) continue;
		if (kind[0] == 'f') {
			struct nomen_future *fu = (struct nomen_future *)f->park_obj;
			if (fu && fu->owning_fiber) {
				fprintf(stderr, "  task %p parked on future %p (awaiting task %p)\n",
					(void *)f, (void *)fu, (void *)fu->owning_fiber);
			} else {
				fprintf(stderr, "  task %p parked on future %p\n", (void *)f, (void *)fu);
			}
		} else if (kind[0] == 'c') {
			fprintf(stderr, "  task %p parked on channel receive (waiters %p)\n",
				(void *)f, f->park_obj);
		} else if (kind[0] == 'm') {
			struct nomen_mutex *m =
				(struct nomen_mutex *)((char *)f->park_obj - offsetof(struct nomen_mutex, waiters));
			if (m->owner) {
				fprintf(stderr, "  task %p parked on mutex %p (held by task %p)\n",
					(void *)f, (void *)m, m->owner);
			} else {
				fprintf(stderr, "  task %p parked on mutex %p (held by a non-fiber task)\n",
					(void *)f, (void *)m);
			}
		} else {
			fprintf(stderr, "  task %p parked on io (fd %d)\n",
				(void *)f, (int)(intptr_t)f->park_obj);
		}
	}
}
// Commit-point check: a non-fiber thread is about to condvar-wait forever
// (future mutex held). Fire when the runtime is fully idle with parked
// fibers; otherwise sleep-and-reverify catches wakes mid-delivery.
__attribute__((noinline)) void __nomen_deadlock_check(const char *site) {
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
int __nomen_deadlock_check_worker(void) {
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

#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
// The registry is process infrastructure (like libpthread's internals), not
// program data: its tables allocate through these aliases so audit builds
// do not count them (the audit rewrites bare realloc(/free( calls in
// generated C; the paren-less macro definitions here are invisible to it).
#define WEAK_REALLOC realloc
#define WEAK_FREE free
pthread_mutex_t __nomen_weak_mu = PTHREAD_MUTEX_INITIALIZER;
typedef struct { unsigned long long gen; void *ptr; } nomen_weak_slot;
nomen_weak_slot *__nomen_weak_slots = NULL;
unsigned long long *__nomen_weak_free = NULL;
unsigned long long __nomen_weak_cap = 0;
unsigned long long __nomen_weak_free_n = 0;
unsigned long long __nomen_weak_next_id = 0;
void __nomen_weak_teardown(void) {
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
