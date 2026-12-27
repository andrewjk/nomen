/**
 * The runtime behind `ChannelSet` (core/System/ChannelSet.nm): waiting on several
 * channels at once. Shared by the C and aarch64 backends, spliced after the
 * coroutine wait-list helpers it calls (`__nomen_fiber_waitq_park` /
 * `__nomen_fiber_waitq_wake`). `linkage` is `static ` on the C backend
 * (raw C bodies in the same TU call it) and empty on aarch64 (raw asm
 * branches into it).
 *
 * A ChannelSet is a notifier: a mutex, a condvar, a coroutine wait list and a
 * `signalled` flag. While it waits, it is linked into the `selects` list of
 * every open, empty channel it watches (guarded by that channel's mutex);
 * a channel's send and close signal each linked ChannelSet. Lock order is
 * always channel mutex, then ChannelSet mutex — `wait` never holds its own
 * mutex while it takes a channel's.
 *
 * Both structs are read through prefix views: every Nomen struct starts with
 * its vtable word, then its fields in order (core/System/Channel.nm and
 * core/System/ChannelSet.nm must keep these layouts).
 */
export function channel_set_runtime(linkage: string): string {
	// Only the struct shapes are guarded: a split build's declarations
	// (runtime_declarations) carry them into system.h, and a guard around the
	// functions would hide the definitions that follow in the same TU.
	return `#ifndef NOMEN_SELECT_STRUCTS
#define NOMEN_SELECT_STRUCTS
struct nomen_channel_hdr {
	void *_vt;
	unsigned long long mu, not_empty_cv, head, tail, waiters, closed;
	unsigned long long capacity, count, not_full_cv, send_waiters, selects;
};
struct nomen_select {
	void *_vt;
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
${linkage}void __nomen_channel_notify(unsigned long long *selects) {
	for (struct nomen_select_link *l = (struct nomen_select_link *)*selects; l; l = l->next) {
		struct nomen_select *s = l->sel;
		pthread_mutex_lock((pthread_mutex_t *)s->mu);
		s->signalled = 1;
		pthread_cond_broadcast((pthread_cond_t *)s->cv);
		__nomen_fiber_waitq_wake((struct nomen_fiber **)&s->waiters);
		pthread_mutex_unlock((pthread_mutex_t *)s->mu);
	}
}
${linkage}void __nomen_select_open(struct nomen_select *s) {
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
${linkage}long long __nomen_select_push(struct nomen_select *s, unsigned long long chan) {
	if (s->len == s->cap) {
		s->cap = s->cap ? s->cap * 2 : 4;
		s->chans = (unsigned long long)realloc((void *)s->chans, s->cap * sizeof(unsigned long long));
	}
	((unsigned long long *)s->chans)[s->len] = chan;
	return (long long)s->len++;
}
${linkage}void __nomen_select_close(struct nomen_select *s) {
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
${linkage}pthread_mutex_t __nomen_timer_mu = PTHREAD_MUTEX_INITIALIZER;
${linkage}pthread_cond_t __nomen_timer_cv = PTHREAD_COND_INITIALIZER;
${linkage}struct nomen_timer **__nomen_timer_heap = NULL;
${linkage}long long __nomen_timer_len = 0;
${linkage}long long __nomen_timer_cap = 0;
${linkage}int __nomen_timer_started = 0;
// Wakes the timer thread and the netpoller have begun and finished. Between the
// two, a wake is no longer pending and its coroutine isn't READY yet, so the
// deadlock detector would see nothing left to run (a loaded machine can keep a
// waker there for longer than the detector waits).
${linkage}long long __nomen_wakes_begun = 0;
${linkage}long long __nomen_wakes_done = 0;
// Heap helpers; all run under __nomen_timer_mu.
${linkage}void __nomen_timer_put(long long i, struct nomen_timer *t) {
	__nomen_timer_heap[i] = t;
	t->idx = i;
}
${linkage}void __nomen_timer_sift_up(long long i) {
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
${linkage}void __nomen_timer_sift_down(long long i) {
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
${linkage}void __nomen_timer_unlink(struct nomen_timer *t) {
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
${linkage}long long __nomen_timer_now_ms(void) {
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}
// An absolute CLOCK_REALTIME time ms from now (pthread_cond_timedwait's clock).
${linkage}void __nomen_timer_abs(struct timespec *ts, long long ms) {
	clock_gettime(CLOCK_REALTIME, ts);
	ts->tv_sec += (time_t)(ms / 1000);
	ts->tv_nsec += (long long)((ms % 1000) * 1000000);
	if (ts->tv_nsec >= 1000000000L) {
		ts->tv_sec += 1;
		ts->tv_nsec -= 1000000000L;
	}
}
${linkage}void *__nomen_timer_thread(void *arg) {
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
${linkage}void __nomen_timer_add(struct nomen_timer *t) {
	pthread_mutex_lock(&__nomen_timer_mu);
	if (!__nomen_timer_started) {
		__nomen_timer_started = 1;
		pthread_t th;
		pthread_create(&th, NULL, __nomen_timer_thread, NULL);
		pthread_detach(th);
	}
	if (__nomen_timer_len == __nomen_timer_cap) {
		long long cap = __nomen_timer_cap ? __nomen_timer_cap * 2 : 64;
		// A process-lifetime table, never freed: \`(realloc)\` keeps the audit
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
${linkage}int __nomen_timers_pending(void) {
	return __atomic_load_n(&__nomen_timer_len, __ATOMIC_ACQUIRE) != 0;
}
// __nomen_fiber_waitq_park with a deadline (monotonic ms). Returns 0 when
// cancelled, 1 when woken, 2 when the deadline passed first.
${linkage}__attribute__((noinline)) int __nomen_fiber_waitq_park_until(struct nomen_fiber **head, void *mu, void *cv, long long deadline) {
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
${linkage}__attribute__((noinline)) void __nomen_sleep_ms(unsigned long long ms) {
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
${linkage}long long __nomen_select_wait_for(struct nomen_select *s, long long ms) {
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
${linkage}unsigned long long __nomen_channel_take_for(struct nomen_channel_hdr *c, long long ms) {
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
${linkage}long long __nomen_select_wait(struct nomen_select *s) {
	return __nomen_select_wait_for(s, -1);
}
`;
}
