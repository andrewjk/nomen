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
// The index of a watched channel holding a message (scanning from the one
// after the last pick, so no channel starves), -1 when every watched channel
// is closed and drained, or -2 when the waiting task is cancelled.
${linkage}long long __nomen_select_wait(struct nomen_select *s) {
	struct nomen_channel_hdr **chans = (struct nomen_channel_hdr **)s->chans;
	unsigned long long n = s->len;
	long long found = -1;
	while (n) {
		pthread_mutex_lock((pthread_mutex_t *)s->mu);
		s->signalled = 0;
		pthread_mutex_unlock((pthread_mutex_t *)s->mu);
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
		int cancelled = 0;
		pthread_mutex_lock((pthread_mutex_t *)s->mu);
		while (!s->signalled) {
			if (!__nomen_fiber_waitq_park((struct nomen_fiber **)&s->waiters, (void *)s->mu, (void *)s->cv)) {
				cancelled = 1;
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
	for (unsigned long long i = 0; i < n; i++) {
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
`;
}
