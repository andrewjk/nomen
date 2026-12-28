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
	return `// A new task's cancel cell { flag, parent cell, refs, deadline }, parented
// on the constructing task's cell. The deadline (absolute CLOCK_REALTIME ms,
// 0 for none) is an \`async(timeout = N)\` block's: past it the cell reads as
// cancelled. Not inlined: a coroutine that starts a task after a park would
// read a stale thread-local address (see __nomen_set_cancel_flag).
static __attribute__((noinline)) unsigned long long *__nomen_cancel_cell_new(void) {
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
static void __nomen_cancel_cell_release(unsigned long long *c) {
	while (c && __atomic_sub_fetch(&c[2], 1, __ATOMIC_ACQ_REL) == 0) {
		unsigned long long *parent = (unsigned long long *)c[1];
		free(c);
		c = parent;
	}
}
// Whether a cell, or any cell above it, has been cancelled or is past its
// deadline.
static int __nomen_cancel_cell_set(unsigned long long *c) {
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
static __attribute__((noinline)) void __nomen_set_cancel_flag(unsigned long long *c) {
	__nomen_current_cancel_flag = c;
}
// Whether the running task, or a task above it, has been cancelled.
static __attribute__((noinline)) int __nomen_cancelled(void) {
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
export function cancel_wake_runtime(linkage: string = "static "): string {
	return `// An \`async(timeout = N)\` block runs under a cell of its own carrying the
// deadline, so the block's own waits (\`let t\`, \`t.result()\`) stop at it, as
// do its tasks (their cells are parented on it). A coroutine keeps the cell
// across a park (scope_flag: resume restores it). Entered at the block's
// start, left after its join, innermost first.
${linkage}__attribute__((noinline)) void __nomen_deadline_enter(long long deadline_ms) {
	unsigned long long *c = __nomen_cancel_cell_new();
	c[3] = (unsigned long long)deadline_ms;
	__nomen_current_cancel_flag = c;
	if (__nomen_current_fiber) __nomen_current_fiber->scope_flag = c;
}
${linkage}__attribute__((noinline)) void __nomen_deadline_exit(void) {
	unsigned long long *c = __nomen_current_cancel_flag;
	unsigned long long *parent = (unsigned long long *)c[1];
	__nomen_current_cancel_flag = parent;
	if (__nomen_current_fiber) __nomen_current_fiber->scope_flag = parent;
	__nomen_cancel_cell_release(c);
}
static void __nomen_cancel_wake_tree(unsigned long long *cell) {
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
