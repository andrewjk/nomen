/**
 * The Nomen `Mutex` runtime, shared by the C and aarch64 fiber runtimes. The
 * Mutex class's raw bodies (core/System/Mutex.nm) call these helpers and
 * never dereference the handle themselves.
 *
 * The lock is an atomic `locked` word, not a pthread mutex: a coroutine that
 * parks while holding it can resume on another worker and unlock it there,
 * and unlocking a pthread mutex from a thread that doesn't own it is
 * undefined. `wmu` guards the wait lists only and is never held across a
 * critical section, so a waiter can always register behind a holder that
 * parked:
 *
 * - a coroutine that loses the compare-and-swap parks on `waiters` (woken by
 *   unlock); in cooperative mode it yields instead, since the holder runs on
 *   this thread;
 * - a plain thread waits on `cv`, counted in `thread_waiters`.
 *
 * Unlock clears the word and then takes `wmu` to wake waiters, and a waiter
 * re-tries the swap under `wmu` before sleeping, so a wake can't be lost: an
 * unlock either lands before the re-try (which then succeeds) or finds the
 * waiter registered. Waking every parked coroutine plus one thread is a
 * thundering herd on a hot lock, but each loser simply re-parks.
 *
 * Cancellation while waiting never returns without the lock (the caller's
 * matching unlock would be unsound): a cancelled waiter keeps waiting and
 * observes the flag at its next checkpoint after acquiring.
 *
 * Needs the fiber runtime (`__nomen_current_fiber`, `__nomen_fiber_coop`,
 * `__nomen_fiber_waitq_park`/`_wake`, `__nomen_cancelled`,
 * `__nomen_fiber_yield`) declared before it. `linkage` is "static " for the
 * C backend's blob and "" for the aarch64 blob.
 */
export function fiber_mutex(linkage: string): string {
	return `// Defined under a guard: the runtime and the Mutex class body compile into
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
${linkage}void *__nomen_mutex_create(void) {
	struct nomen_mutex *m = (struct nomen_mutex *)malloc(sizeof(struct nomen_mutex));
	m->locked = 0;
	m->thread_waiters = 0;
	pthread_mutex_init(&m->wmu, NULL);
	pthread_cond_init(&m->cv, NULL);
	m->waiters = NULL;
	m->owner = NULL;
	return m;
}
${linkage}int __nomen_mutex_try(struct nomen_mutex *m) {
	int expected = 0;
	return __atomic_compare_exchange_n(&m->locked, &expected, 1, 0, __ATOMIC_ACQUIRE, __ATOMIC_RELAXED);
}
// Unlock and wake the waiters (Mutex.unlock). Any thread may unlock.
${linkage}void __nomen_mutex_unlock_wake(void *mp) {
	struct nomen_mutex *m = (struct nomen_mutex *)mp;
	m->owner = NULL;
	__atomic_store_n(&m->locked, 0, __ATOMIC_SEQ_CST);
	pthread_mutex_lock(&m->wmu);
	__nomen_fiber_waitq_wake(&m->waiters);
	if (m->thread_waiters > 0) pthread_cond_signal(&m->cv);
	pthread_mutex_unlock(&m->wmu);
}
// Destroy and free the Mutex handle (Mutex.#destroy).
${linkage}void __nomen_mutex_dispose(void *mp) {
	struct nomen_mutex *m = (struct nomen_mutex *)mp;
	pthread_mutex_destroy(&m->wmu);
	pthread_cond_destroy(&m->cv);
	free(m);
}
// Lock a Nomen mutex (Mutex.lock) — see the contract above.
${linkage}__attribute__((noinline)) void __nomen_mutex_lock(void *mp) {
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
`;
}
