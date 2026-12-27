import type BaseNode from "../nodes/BaseNode.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type ValueNode from "../nodes/ValueNode.ts";

/**
 * The stuck-cancellation report, shared by the C and aarch64 runtimes (both
 * spliced into their POOL_HEADER / FIBER_HEADER texts).
 *
 * Cancellation is cooperative: a cancelled task that never checks
 * `Task.current_cancelled()` (a tight loop, a loop around a receive that
 * keeps returning the zero value) never finishes, and whatever waits for it
 * — a nursery's join, a `wait()` after `cancel()` — would hang silently.
 * The watchdog turns that hang into a report: once something has waited on
 * a cancelled, unfinished task for longer than the grace period
 * (`NOMEN_CANCEL_GRACE_MS`, default 10 s; 0 turns the report off), it names
 * the task and aborts.
 *
 * The watchdog thread starts on the first cancellation, so a program that
 * never cancels pays nothing. It finds the waiters in two places: parked
 * coroutines are already in the all-fibers registry (parked on a future,
 * `park_kind` "future"), and plain threads blocked in a future wait add a
 * stack record to a short list here for the length of the wait.
 */

/** The thread-wait list: spliced after `struct nomen_future` is complete. */
export function cancel_watch_waits(): string {
	return `// A plain thread blocked waiting on a future (see the cancel watchdog).
struct nomen_cancel_wait {
	struct nomen_future *f;
	struct nomen_cancel_wait *prev, *next;
};
static pthread_mutex_t __nomen_cwait_mu = PTHREAD_MUTEX_INITIALIZER;
static struct nomen_cancel_wait *__nomen_cwait_head = NULL;
static void __nomen_cwait_add(struct nomen_cancel_wait *w, struct nomen_future *f) {
	w->f = f;
	w->prev = NULL;
	pthread_mutex_lock(&__nomen_cwait_mu);
	w->next = __nomen_cwait_head;
	if (w->next) w->next->prev = w;
	__nomen_cwait_head = w;
	pthread_mutex_unlock(&__nomen_cwait_mu);
}
static void __nomen_cwait_remove(struct nomen_cancel_wait *w) {
	pthread_mutex_lock(&__nomen_cwait_mu);
	if (w->prev) w->prev->next = w->next;
	else __nomen_cwait_head = w->next;
	if (w->next) w->next->prev = w->prev;
	pthread_mutex_unlock(&__nomen_cwait_mu);
}
// Defined after the fiber registry (it walks parked coroutines too).
static void __nomen_cwatch_start(void);
`;
}

/** The watchdog: spliced after the fiber registry and the cancel wake. */
export function cancel_watch_dog(): string {
	return `static long long __nomen_cwatch_grace = 0;
// Set while the watchdog reads the futures parked fibers wait for.
static int __nomen_cwatch_scanning = 0;
// A fiber is back from its wait and may free the future. A scan that began
// first may have read park_obj, so let it finish; one that begins later reads
// NULL. (Waking a fiber doesn't take fq_mu, so being PARKED under it doesn't
// mean that it stays so.)
static void __nomen_fiber_unpark_future(struct nomen_fiber *self) {
	self->park_kind = NULL;
	self->park_obj = NULL;
	if (__atomic_load_n(&__nomen_cwatch_scanning, __ATOMIC_SEQ_CST)) {
		pthread_mutex_lock(&__nomen_fq_mu);
		pthread_mutex_unlock(&__nomen_fq_mu);
	}
}
static long long __nomen_cwatch_now_ms(void) {
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}
// A waited-on future that is cancelled and unfinished: start its clock on
// first sight; past the grace period it is the stuck one.
static int __nomen_cwatch_overdue(struct nomen_future *f, long long now) {
	if (__atomic_load_n(&f->done, __ATOMIC_ACQUIRE)) return 0;
	if (!__nomen_cancel_cell_set(f->cancel_flag)) return 0;
	if (!f->cancel_seen) {
		f->cancel_seen = now;
		return 0;
	}
	return now - f->cancel_seen >= __nomen_cwatch_grace;
}
static void *__nomen_cwatch_main(void *arg) {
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
				"error: task '%s' was cancelled but has not stopped after %lld ms, and something is waiting for it - call Task.check_cancelled()! (or check Task.current_cancelled()) in its long long-running loops (NOMEN_CANCEL_GRACE_MS sets the wait)\\n",
				stuck, __nomen_cwatch_grace);
			abort();
		}
	}
	return NULL;
}
// The first cancellation starts the watchdog (once), unless the grace
// period is 0.
static void __nomen_cwatch_start(void) {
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
`;
}

/**
 * The C string literal naming a spawned task in the report: the called
 * function's name, or the function value's binding (`Thread(work)`).
 */
export function task_label_c(node: BaseNode): string {
	let name = "a function value";
	if (node.node_type === "func_call") name = (node as FunctionCallNode).name;
	if (node.node_type === "value") name = String((node as ValueNode).value);
	return JSON.stringify(name.replace(/[^A-Za-z0-9_:.]/g, "_"));
}
