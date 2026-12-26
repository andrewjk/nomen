/**
 * Coroutine run queues with work stealing, shared by the C and aarch64
 * runtimes. `linkage` is `static ` on the C backend and empty on aarch64
 * (whose companion runtime has external linkage).
 *
 * Each pool worker owns a run queue. A coroutine that wakes another while
 * running on a worker puts it on that worker's queue: the waker usually
 * parks soon after (a send then a receive), and the worker then runs the
 * woken coroutine next, on the same thread with warm caches. Everything
 * else (spawns and wakes from outside a coroutine, timer and netpoller
 * wakes, a yield, cancellation) goes on the global queue `__nomen_fq_head`.
 * A worker looks in its own queue, then the global one (first, every 61st
 * time, so a busy local queue cannot starve it), and finally steals from
 * another worker.
 *
 * Waking idle workers is what makes a cross-thread handoff slow, so a local
 * push signals one only for surplus work (the queue already held a fiber)
 * or when no idle worker is "watching". The watcher is an idle worker that
 * waits in 1 ms slices while coroutines are queued anywhere, and steals a
 * queue's lone fiber only when the queue's owner has not moved on since
 * the last look (it is running something long) — so a coroutine woken by
 * one that keeps running waits about a millisecond at most, and a
 * ping-pong pair stays on one thread. Surplus (two or more queued) is
 * always stealable, half at a time.
 *
 * A fiber is claimed for queuing by an atomic PARKED -> READY exchange: of
 * several racing wakers (a send, a cancel, a timer), exactly one queues it.
 * `__nomen_runnable` counts fibers on any queue.
 */

/**
 * Types and globals, spliced near the top of the runtime (the pool worker
 * loop, before the fiber section, reads them).
 */
export function fiber_runqueue_decls(linkage: string): string {
	return `#define NOMEN_RUNQ_MAX 64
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
${linkage}struct nomen_runq __nomen_runqs[NOMEN_RUNQ_MAX];
// The pool worker this thread is (-1: not a worker).
${linkage}__thread int __nomen_worker_index = -1;
${linkage}__thread unsigned int __nomen_worker_ticks = 0;
// The worker's last-seen gen of every queue (an array on its stack).
${linkage}__thread unsigned long long *__nomen_steal_seen = NULL;
${linkage}long long __nomen_runnable = 0;
// Workers in the idle wait, and how many of them are watching (0 or 1).
${linkage}int __nomen_pool_idle = 0;
${linkage}int __nomen_pool_watching = 0;
${linkage}void __nomen_runq_init_all(void);
`;
}

/** The queue operations, spliced into the fiber section. */
export function fiber_runqueue_runtime(linkage: string): string {
	return `${linkage}void __nomen_runq_init_all(void) {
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
${linkage}void __nomen_runq_notify(void) {
	if (__atomic_load_n(&__nomen_pool_idle, __ATOMIC_SEQ_CST) > 0) {
		pthread_mutex_lock(&__nomen_pool_mu);
		pthread_cond_signal(&__nomen_pool_cv);
		pthread_mutex_unlock(&__nomen_pool_mu);
	}
}
// Append to the global queue. The caller holds __nomen_fq_mu and has
// claimed the fiber.
${linkage}void __nomen_runq_push_global_locked(struct nomen_fiber *f) {
	f->next = NULL;
	if (__nomen_fq_tail) __nomen_fq_tail->next = f;
	else __atomic_store_n(&__nomen_fq_head, f, __ATOMIC_RELEASE);
	__nomen_fq_tail = f;
	__atomic_fetch_add(&__nomen_runnable, 1, __ATOMIC_SEQ_CST);
}
// Claim a parked fiber for queuing: 1 if this caller won.
${linkage}int __nomen_fiber_claim(struct nomen_fiber *f) {
	int parked = NOMEN_FIBER_PARKED;
	return __c11_atomic_compare_exchange_strong(&f->state, &parked, NOMEN_FIBER_READY,
		__ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE);
}
// Queue a parked fiber (a wake, a spawn, a yield). Only a parked fiber is
// queued (spawn, yield and every park set PARKED first), so a second wake,
// or a stale wait-list entry, is a no-op. Not inlined: it reads
// thread-locals from coroutine code (see __nomen_set_cancel_flag).
${linkage}__attribute__((noinline)) void __nomen_fiber_schedule(struct nomen_fiber *f) {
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
${linkage}struct nomen_fiber *__nomen_runq_pop_global(void) {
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
${linkage}struct nomen_fiber *__nomen_runq_pop_local(int w) {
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
${linkage}struct nomen_fiber *__nomen_runq_steal(int self) {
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
${linkage}__attribute__((noinline)) struct nomen_fiber *__nomen_fiber_try_pop(void) {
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
${linkage}int __nomen_fiber_pending(void) {
	return __atomic_load_n(&__nomen_fq_head, __ATOMIC_SEQ_CST) != NULL;
}
`;
}
