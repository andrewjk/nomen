/**
 * Cancellation that reaches the whole task tree, shared by the C and aarch64
 * runtimes (both spliced into their POOL_HEADER / FIBER_HEADER texts).
 *
 * A task's cancel cell is three words: { flag, parent cell, refs }. The
 * parent is the cell of the task that constructed this one
 * (`__nomen_current_cancel_flag` at construction; NULL outside any task),
 * so cancelling a task is seen by everything it started, and by what those
 * started in turn: a cancel check walks the chain up. A cell holds a
 * reference on its parent, so the chain stays readable even when a parent
 * task finishes (and releases its own future) before a descendant does.
 */

/** The cell helpers: spliced right after `__nomen_current_cancel_flag`. */
export function cancel_cell_runtime(): string {
	return `// Set (once, never cleared) by the first cancellation anywhere: until then
// no cell is cancelled, so __nomen_cancelled() answers without walking a
// chain — the compiler-inserted cancellation checkpoints (lower_cancel_unwind)
// sit on loop back-edges and must cost one load until something cancels.
static int __nomen_cancels_pending = 0;
// A new task's cancel cell { flag, parent cell, refs }, parented on the
// constructing task's cell.
static unsigned long long *__nomen_cancel_cell_new(void) {
	unsigned long long *c = (unsigned long long *)malloc(3 * sizeof(unsigned long long));
	unsigned long long *parent = __nomen_current_cancel_flag;
	c[0] = 0;
	c[1] = (unsigned long long)parent;
	c[2] = 1;
	if (parent) __atomic_fetch_add(&parent[2], 1, __ATOMIC_SEQ_CST);
	return c;
}
// Drop a reference to a cell; the last one frees it and drops its parent's.
static void __nomen_cancel_cell_release(unsigned long long *c) {
	while (c && __atomic_sub_fetch(&c[2], 1, __ATOMIC_ACQ_REL) == 0) {
		unsigned long long *parent = (unsigned long long *)c[1];
		free(c);
		c = parent;
	}
}
// Cancel one cell (and so everything below it). Every flag write goes
// through here, so __nomen_cancels_pending is set before any flag is.
static void __nomen_cancel_cell_cancel(unsigned long long *c) {
	__atomic_store_n(&__nomen_cancels_pending, 1, __ATOMIC_SEQ_CST);
	if (c) __atomic_store_n(&c[0], 1, __ATOMIC_SEQ_CST);
}
// Whether a cell, or any cell above it, has been cancelled.
static int __nomen_cancel_cell_set(unsigned long long *c) {
	for (; c; c = (unsigned long long *)c[1]) {
		if (__atomic_load_n(&c[0], __ATOMIC_ACQUIRE)) return 1;
	}
	return 0;
}
// Thread-locals and coroutines: a coroutine may resume on another worker
// thread, but a compiler may compute a thread-local's address once per
// function and reuse it after a call that parked (clang does, even at -O0).
// So code that can run across a park touches the task thread-locals only
// through these non-inlined functions, which find the address afresh on
// whichever thread is running.
static __attribute__((noinline)) void __nomen_set_cancel_flag(unsigned long long *c) {
	__nomen_current_cancel_flag = c;
}
// Whether the running task, or a task above it, has been cancelled.
static __attribute__((noinline)) int __nomen_cancelled(void) {
	if (!__atomic_load_n(&__nomen_cancels_pending, __ATOMIC_ACQUIRE)) return 0;
	return __nomen_cancel_cell_set(__nomen_current_cancel_flag);
}
`;
}

/**
 * The wake half: spliced after the fiber registry and run queue. A cancelled
 * task's fiber, and every descendant's, may be parked; requeue each so it
 * resumes and observes the cancellation. It runs under the run-queue mutex,
 * which also guards the all-fibers registry, so no fiber is freed mid-walk
 * (the runner unlinks a finished fiber under the same mutex before freeing
 * it). Every park re-checks its condition on resume and unlinks itself, so
 * waking a fiber from any wait is safe.
 */
export function cancel_wake_runtime(): string {
	return `static void __nomen_cancel_wake_tree(unsigned long long *cell) {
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
`;
}
