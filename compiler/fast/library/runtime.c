// What the fast compiler's programs call for tasks, channels and such, added to the task runtime in
// `src/build_c/build_spawn_node.ts`. `runtime.mts` compiles both, once, into a file that programs are linked with.

#include <signal.h>
#include <sys/ioctl.h>

typedef unsigned long long u64;

// ---- Values for each thread (what clang calls for `__thread` with -femulated-tls)

#ifndef FAST_C
struct fast_tls { size_t size, align; void *at; void *start; };
static pthread_key_t fast_tls_key;
static pthread_once_t fast_tls_once = PTHREAD_ONCE_INIT;
static _Atomic long fast_tls_count = 1;
static void fast_tls_open(void) { pthread_key_create(&fast_tls_key, free); }
void *__emutls_get_address(struct fast_tls *c) {
	pthread_once(&fast_tls_once, fast_tls_open);
	char *mine = pthread_getspecific(fast_tls_key);
	if (!mine) {
		mine = (calloc)(32, 16); // (Not counted in an audit: it goes with its thread.)
		pthread_setspecific(fast_tls_key, mine);
	}
	long place = __atomic_load_n((long *)&c->at, __ATOMIC_ACQUIRE);
	if (!place) {
		long next = atomic_fetch_add(&fast_tls_count, 1);
		if (next >= 32) abort();
		if (__atomic_compare_exchange_n((long *)&c->at, &place, next, 0, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE)) place = next;
	}
	char *at = mine + place * 16;
	if (!at[8]) {
		at[8] = 1;
		if (c->start) memcpy(at, c->start, c->size);
	}
	return at;
}
#endif

#ifdef __linux__
/** A number of two words divided by one that is larger than the first: compiler-rt has it, which a linker would add. */
u64 fast_div128(u64 low, u64 high, u64 by) {
	const u64 half = 0xffffffffull;
	int shift = __builtin_clzll(by);
	by <<= shift;
	u64 top = shift ? (high << shift) | (low >> (64 - shift)) : high;
	low <<= shift;
	u64 by1 = by >> 32, by0 = by & half;
	u64 q1 = top / by1, left = top - q1 * by1;
	while (q1 > half || q1 * by0 > ((left << 32) | (low >> 32))) {
		q1--;
		left += by1;
		if (left > half) break;
	}
	u64 next = ((top << 32) | (low >> 32)) - q1 * by;
	u64 q0 = next / by1;
	left = next - q0 * by1;
	while (q0 > half || q0 * by0 > ((left << 32) | (low & half))) {
		q0--;
		left += by1;
		if (left > half) break;
	}
	return (q1 << 32) + q0;
}
#endif

// ---- Tasks

// A call to make later: the compiler writes this, with the arguments as they go in registers.
struct fast_call {
	void *code;
	long long count;      // of `words`
	long long result;     // its size if it comes in x0, 0 if it goes where x8 says, -1 if there is none
	void *slot;
	u64 *cancel;
	struct nomen_future *future;
	long long drops;      // how many pairs follow the words: what frees a value, and where that is from here
	void *env;
	u64 words[8];         // (at least)
};

#ifdef FAST_C
// (For a program made through C: everything as the arguments of a function of C, in the order of `Any` in src/cwrite.nm.)
struct fast_two { u64 a, b; };
static u64 fast_enter(struct fast_call *c) {
	u64 *w = c->words;
	return ((struct fast_two (*)(u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64))c->code)(
		w[0], w[1], w[2], w[3], w[4], w[5], w[6], w[7], (u64)c->slot, (u64)(w + 8), (u64)c->env).a;
}
#else
__attribute__((naked, noinline)) static u64 fast_enter(struct fast_call *c) {
	__asm__ volatile(
		"stp x29, x30, [sp, #-32]!\n\t"
		"mov x29, sp\n\t"
		"mov x17, x0\n\t"
		"ldr x8, [x17, #24]\n\t"
		"ldr x15, [x17, #56]\n\t"
		"add x9, x17, #128\n\t"
		"ldp x0, x1, [x17, #64]\n\t"
		"ldp x2, x3, [x17, #80]\n\t"
		"ldp x4, x5, [x17, #96]\n\t"
		"ldp x6, x7, [x17, #112]\n\t"
		"ldr x16, [x17]\n\t"
		"blr x16\n\t"
		"ldp x29, x30, [sp], #32\n\t"
		"ret\n\t");
}
#endif

static void fast_run(struct nomen_closure *closure) {
	struct fast_call *c = closure->env;
	__nomen_set_cancel_flag(c->cancel);
	u64 value = fast_enter(c);
	switch (c->result) {
	case 1: *(unsigned char *)c->slot = value; break;
	case 2: *(unsigned short *)c->slot = value; break;
	case 4: *(unsigned *)c->slot = value; break;
	case 8: *(u64 *)c->slot = value; break;
	}
	__nomen_set_cancel_flag(NULL);
	struct nomen_future *f = c->future;
	__nomen_future_complete(f);
	__nomen_future_release(f);
}

static void fast_drop_call(void *env) {
	struct fast_call *c = env;
	u64 *pairs = c->words + (c->count > 8 ? c->count : 8);
	for (long long i = 0; i < c->drops; i++) ((void (*)(void *))pairs[i * 2])((char *)c + pairs[i * 2 + 1]);
}

struct fast_nursery { u64 futures; int count, unused; int cap, unused2; long long deadline; };
struct fast_thread { u64 task, slot, cancel, future; unsigned char started; u64 futures, count, cap; };

void *fast_call_new(long long size) { return calloc(1, size); }

void fast_thread_new(struct fast_thread *to, struct fast_call *c, long long size, void (*drop)(void *), const char *name, struct fast_nursery *n) {
	struct nomen_future *f = calloc(1, sizeof *f);
	pthread_mutex_init(&f->mu, NULL);
	pthread_cond_init(&f->cv, NULL);
	c->slot = calloc(1, size < 16 ? 16 : size);
	c->cancel = __nomen_cancel_cell_new();
	c->future = f;
	f->cancel_flag = c->cancel;
	f->result_slot = c->slot;
	f->slot_free = drop;
	f->name = name;
	f->refs = 1;
	struct nomen_closure *closure = calloc(1, sizeof *closure);
	closure->code = (void *)fast_run;
	closure->env = c;
	closure->owned = 1;
	closure->destroy_env = fast_drop_call;
	f->owner_args = closure;
	memset(to, 0, sizeof *to);
	to->task = (u64)closure;
	to->slot = (u64)c->slot;
	to->cancel = (u64)c->cancel;
	to->future = (u64)f;
	if (n) {
		to->futures = (u64)&n->futures;
		to->count = (u64)&n->count;
		to->cap = (u64)&n->cap;
	}
}

// `in` is a Thread, or a Coroutine if `is_light`.
void fast_start(struct fast_thread *in, long long is_light) {
	if (in->started) __nomen_spawn_double_start_abort();
	struct nomen_future *f = (struct nomen_future *)in->future;
	f->refs = in->futures ? 3 : 2;
	if (is_light) __nomen_fiber_spawn((struct nomen_closure *)in->task, f);
	else __nomen_pool_submit((struct nomen_closure *)in->task);
	if (in->futures) __nomen_nursery_track((void **)in->futures, (int *)in->count, (int *)in->cap, f);
}
void fast_detach(struct fast_thread *in) {
	if (in->started) __nomen_spawn_double_start_abort();
	__nomen_task_detach((struct nomen_future *)in->future);
}
// The same, for the `async` block that `n` is of.
void fast_adopt(struct fast_thread *in, u64 *n) {
	in->futures = n[0];
	in->count = n[1];
	in->cap = n[2];
}

void fast_async_open(struct fast_nursery *n, long long limit) {
	memset(n, 0, sizeof *n);
	n->deadline = -1;
	if (limit >= 0) {
		struct timespec t;
		clock_gettime(CLOCK_REALTIME, &t);
		n->deadline = (long long)t.tv_sec * 1000 + t.tv_nsec / 1000000 + limit;
		__nomen_deadline_enter(n->deadline);
	}
}
void fast_async_close(struct fast_nursery *n, long long is_early) {
	struct nomen_future **futures = (struct nomen_future **)n->futures;
	for (int i = 0; i < n->count; i++) {
		struct nomen_future *f = ((struct nomen_future **)n->futures)[i];
		if (is_early) {
			__nomen_future_cancel(f);
			__nomen_future_join(f);
		} else if (n->deadline >= 0) {
			if (!__nomen_future_timedwait(f, n->deadline)) {
				__nomen_future_cancel(f);
				__nomen_future_join(f);
			}
		} else {
			__nomen_future_join(f);
		}
		__nomen_future_release(f);
	}
	free((void *)n->futures);
	n->futures = 0;
	n->count = n->cap = 0;
	if (n->deadline >= 0) __nomen_deadline_exit();
}

u64 fast_result_slot(u64 future) { return (u64)((struct nomen_future *)future)->result_slot; }
void fast_set_refs(u64 future, long long refs) { ((struct nomen_future *)future)->refs = refs; }
long long fast_is_cancelled(void) { return __nomen_cancelled(); }
long long fast_set_pool_size(long long n) {
	if (__nomen_pool_init || n <= 0) return 0;
	__nomen_pool_size = n;
	return 1;
}
struct fast_task { u64 slot, cancel, future; };
void fast_task_cancel(u64 future, u64 cancel) {
	if (future) __nomen_future_cancel((struct nomen_future *)future);
	else if (cancel) *(u64 *)cancel = 1;
}
void fast_race_start(struct fast_task *t, long long count, long long size, long long is_any) {
	__nomen_race_start(&t->slot, &t->cancel, &t->future, count, size, 0, is_any);
}
void fast_race_add(struct fast_task *t, struct fast_task *other) {
	__nomen_race_add((struct nomen_future *)t->future, (struct nomen_future *)other->future);
	memset(other, 0, sizeof *other);
}
// What the end of main does, and a `return` from it.
void fast_main_done(void) {
	__nomen_daemon_exit();
}

// ---- Channels (the messages are in nodes: where the next is, then the value)

struct fast_channel {
	u64 mu, not_empty_cv, head, tail, waiters, closed, capacity, count, not_full_cv, send_waiters, selects, spare;
};
void fast_channel_open(struct fast_channel *c) {
	memset(c, 0, sizeof *c);
	c->mu = (u64)malloc(sizeof(pthread_mutex_t));
	c->not_empty_cv = (u64)malloc(sizeof(pthread_cond_t));
	c->not_full_cv = (u64)malloc(sizeof(pthread_cond_t));
	pthread_mutex_init((pthread_mutex_t *)c->mu, NULL);
	pthread_cond_init((pthread_cond_t *)c->not_empty_cv, NULL);
	pthread_cond_init((pthread_cond_t *)c->not_full_cv, NULL);
}
u64 fast_channel_node(struct fast_channel *c, long long size) {
	u64 n = __atomic_exchange_n(&c->spare, 0, __ATOMIC_ACQUIRE);
	return n ? n : (u64)malloc(8 + (size < 16 ? 16 : size));
}
void fast_channel_spare(struct fast_channel *c, u64 n) {
	free((void *)__atomic_exchange_n(&c->spare, n, __ATOMIC_RELEASE));
}
void fast_channel_push(struct fast_channel *c, u64 *n) {
	*n = 0;
	pthread_mutex_lock((pthread_mutex_t *)c->mu);
	for (;;) {
		if (c->closed) {
			pthread_mutex_unlock((pthread_mutex_t *)c->mu);
			__nomen_channel_send_closed_abort();
		}
		if (!c->capacity || c->count < c->capacity) break;
		if (!__nomen_fiber_waitq_park((struct nomen_fiber **)&c->send_waiters, (void *)c->mu, (void *)c->not_full_cv)) break;
	}
	if (c->tail) *(u64 *)c->tail = (u64)n;
	else c->head = (u64)n;
	c->tail = (u64)n;
	c->count++;
	pthread_cond_signal((pthread_cond_t *)c->not_empty_cv);
	if (c->selects) __nomen_channel_notify(&c->selects);
	__nomen_fiber_waitq_wake((struct nomen_fiber **)&c->waiters);
	pthread_mutex_unlock((pthread_mutex_t *)c->mu);
}
u64 fast_channel_take(struct fast_channel *c) {
	pthread_mutex_lock((pthread_mutex_t *)c->mu);
	while (!c->head) {
		if (c->closed) {
			pthread_mutex_unlock((pthread_mutex_t *)c->mu);
			return 0;
		}
		if (!__nomen_fiber_waitq_park((struct nomen_fiber **)&c->waiters, (void *)c->mu, (void *)c->not_empty_cv)) {
			pthread_mutex_unlock((pthread_mutex_t *)c->mu);
			return 1;
		}
	}
	u64 *n = (u64 *)c->head;
	c->head = *n;
	if (!c->head) c->tail = 0;
	c->count--;
	if (c->capacity) {
		pthread_cond_signal((pthread_cond_t *)c->not_full_cv);
		__nomen_fiber_waitq_wake((struct nomen_fiber **)&c->send_waiters);
	}
	pthread_mutex_unlock((pthread_mutex_t *)c->mu);
	return (u64)n;
}
u64 fast_channel_take_for(struct fast_channel *c, long long ms) {
	return __nomen_channel_take_for((struct nomen_channel_hdr *)c, ms);
}
void fast_channel_close(struct fast_channel *c) {
	pthread_mutex_lock((pthread_mutex_t *)c->mu);
	c->closed = 1;
	pthread_cond_broadcast((pthread_cond_t *)c->not_empty_cv);
	__nomen_fiber_waitq_wake((struct nomen_fiber **)&c->waiters);
	pthread_cond_broadcast((pthread_cond_t *)c->not_full_cv);
	__nomen_fiber_waitq_wake((struct nomen_fiber **)&c->send_waiters);
	if (c->selects) __nomen_channel_notify(&c->selects);
	pthread_mutex_unlock((pthread_mutex_t *)c->mu);
}
void fast_channel_free(struct fast_channel *c) {
	free((void *)c->spare);
	if (c->mu) {
		pthread_mutex_destroy((pthread_mutex_t *)c->mu);
		free((void *)c->mu);
	}
	if (c->not_empty_cv) {
		pthread_cond_destroy((pthread_cond_t *)c->not_empty_cv);
		free((void *)c->not_empty_cv);
	}
	if (c->not_full_cv) {
		pthread_cond_destroy((pthread_cond_t *)c->not_full_cv);
		free((void *)c->not_full_cv);
	}
	memset(c, 0, sizeof *c);
}

// ---- Small things

void fast_thread_free(struct fast_thread *t) {
	if (!t->future) return;
	__nomen_spawn_must_start_abort();
}
void fast_join_task(u64 future) { __nomen_future_join((struct nomen_future *)future); }
void fast_task_free(u64 future, long long can_fail) {
	struct nomen_future *f = (struct nomen_future *)future;
	if (can_fail) {
		__nomen_future_watch_fail(f);
		// A task that is done is looked at right here: its own thread may be the last to let go of it, and the program
		// can be over before that.
		pthread_mutex_lock(&f->mu);
		int lost = f->done && f->watch_fail == 1 && f->result_slot && !__nomen_cancel_cell_set(f->cancel_flag) &&
				*(int *)f->result_slot == 1;
		pthread_mutex_unlock(&f->mu);
		if (lost) __nomen_task_error_dropped_abort();
	}
	__nomen_future_release(f);
}
void fast_select_open(void *s) { __nomen_select_open(s); }
long long fast_select_push(void *s, u64 c) { return __nomen_select_push(s, c); }
long long fast_select_wait(void *s) { return __nomen_select_wait(s); }
long long fast_select_wait_for(void *s, long long ms) { return __nomen_select_wait_for(s, ms); }
void fast_select_close(void *s) { __nomen_select_close(s); }
u64 fast_atomic_load(u64 *at) { return __atomic_load_n(at, __ATOMIC_SEQ_CST); }
void fast_atomic_store(u64 *at, u64 v) { __atomic_store_n(at, v, __ATOMIC_SEQ_CST); }
u64 fast_atomic_add(u64 *at, u64 v) { return __atomic_fetch_add(at, v, __ATOMIC_SEQ_CST); }
u64 fast_atomic_swap(u64 *at, u64 v) { return __atomic_exchange_n(at, v, __ATOMIC_SEQ_CST); }
long long fast_io_wait(long long fd, long long want_write) { return __nomen_io_wait((int)fd, (int)want_write); }
void fast_sleep(long long ms) { __nomen_sleep_ms(ms); }

long long fast_winsize(long long fd) {
	struct winsize ws;
	if (ioctl((int)fd, TIOCGWINSZ, &ws) != 0) return -1;
	return (long long)ws.ws_row | ((long long)ws.ws_col << 16);
}
void fast_set_winsize(long long fd, long long cols, long long rows) {
	struct winsize ws;
	memset(&ws, 0, sizeof ws);
	ws.ws_row = (unsigned short)rows;
	ws.ws_col = (unsigned short)cols;
	ioctl((int)fd, TIOCSWINSZ, &ws);
}
static volatile long long fast_interrupted;
static void fast_on_interrupt(int sig) { fast_interrupted = 1; }
void fast_catch_interrupt(void) { signal(SIGINT, fast_on_interrupt); }
long long fast_take_interrupt(void) { return __atomic_exchange_n(&fast_interrupted, 0, __ATOMIC_SEQ_CST); }

// ---- Handles to objects that may be gone (WeakHandle)

// One slot for each object that has a handle, in a table by address. A slot that is used again has another `gen`, so that
// an old handle can't mean a new object.
struct fast_weak { u64 object, gen; unsigned next; };
static struct fast_weak *fast_weaks;
static unsigned *fast_weak_heads;
static unsigned fast_weak_count = 1, fast_weak_cap, fast_weak_free;
static atomic_int fast_weak_lock;
static _Atomic unsigned fast_weak_live;
static void fast_weak_take(void) { while (atomic_exchange_explicit(&fast_weak_lock, 1, memory_order_acquire)) sched_yield(); }
static void fast_weak_give(void) { atomic_store_explicit(&fast_weak_lock, 0, memory_order_release); }
static unsigned *fast_weak_head(u64 object) { return &fast_weak_heads[((object >> 4) * 0x9E3779B97F4A7C15ull >> 32) & (fast_weak_cap - 1)]; }

// `handle` has the slot, its `gen`, and the object.
void fast_weak_note(u64 *handle, u64 object) {
	fast_weak_take();
	unsigned at = fast_weak_cap ? *fast_weak_head(object) : 0;
	while (at && fast_weaks[at].object != object) at = fast_weaks[at].next;
	if (!at) {
		if (!fast_weak_free && fast_weak_count >= fast_weak_cap) {
			unsigned cap = fast_weak_cap ? fast_weak_cap * 2 : 64;
			fast_weaks = (realloc)(fast_weaks, cap * sizeof *fast_weaks);
			(free)(fast_weak_heads);
			fast_weak_heads = (calloc)(cap, sizeof *fast_weak_heads);
			fast_weak_cap = cap;
			for (unsigned i = 1; i < fast_weak_count; i++) {
				unsigned *head = fast_weak_head(fast_weaks[i].object);
				fast_weaks[i].next = *head;
				*head = i;
			}
		}
		at = fast_weak_free;
		if (at) fast_weak_free = fast_weaks[at].next;
		else {
			at = fast_weak_count++;
			fast_weaks[at].gen = 1;
		}
		unsigned *head = fast_weak_head(object);
		fast_weaks[at].object = object;
		fast_weaks[at].next = *head;
		*head = at;
		fast_weak_live++;
	}
	handle[0] = at;
	handle[1] = fast_weaks[at].gen;
	handle[2] = object;
	fast_weak_give();
}
// An object goes: its handles are empty from here on.
void fast_weak_end(u64 object) {
	if (!fast_weak_live) return;
	fast_weak_take();
	unsigned *from = fast_weak_head(object);
	while (*from && fast_weaks[*from].object != object) from = &fast_weaks[*from].next;
	unsigned at = *from;
	if (at) {
		*from = fast_weaks[at].next;
		fast_weaks[at].object = 0;
		fast_weaks[at].gen++;
		fast_weaks[at].next = fast_weak_free;
		fast_weak_free = at;
		fast_weak_live--;
	}
	fast_weak_give();
}
long long fast_weak_is_live(u64 at, u64 gen) {
	fast_weak_take();
	long long is = at && at < fast_weak_count && fast_weaks[at].gen == gen;
	fast_weak_give();
	return is;
}

// ---- What `--audit` counts (src/audit_runtime.c)

#if defined(FAST_AUDIT)
long long fast_audit_size(void *at) {
	nomen_audit_header *header = audit_header(at);
	return header ? (long long)header->size : 0;
}
// What `main` is given isn't counted.
void fast_audit_start(void) { nomen_malloc_count = 0; }
// The program is over: what tasks had goes first.
void fast_audit_done(void) {
	__nomen_fiber_drain_all();
	__nomen_io_shutdown();
	__nomen_pool_shutdown();
	nomen_audit_check();
}
#else
long nomen_audit_count(void) { return 0; }
#endif
