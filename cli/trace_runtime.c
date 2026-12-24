// The runtime behind `--trace`: which of the program's own functions take the
// time and make the allocations.
//
// A trace build calls nomen_trace_enter/nomen_trace_leave around every
// function the program wrote (src/build_common/trace.ts), and allocates through
// the audit wrappers (src/audit_runtime.c), which report each allocation here.
// NOMEN_TRACE picks what comes out when the program exits:
//
//   (unset), "summary"   the slowest and the most allocating functions
//   "time", "alloc"      one of the two tables
//   <name>.json          a timeline for https://ui.perfetto.dev
//   <name>.folded        call stacks with their time, for a flame graph
//
// Tables go to stderr, so a program's own output stays usable in a pipe.
//
// Each thread, and each coroutine, has a stack of its open calls (a `track`).
// The fiber runtime calls nomen_trace_switch whenever a worker starts or stops
// running a coroutine, so a call that parks carries on where it was, maybe on
// another thread. A coroutine's clock stops while it is parked: a function's
// time is the time it was running (or blocking its thread).

#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

// One per traced function, in the program's own data. The backends emit the
// same two words (src/build_common/trace.ts); `id` is 0 until the first call.
struct nomen_trace_site {
	const char *name;
	long long id;
};

typedef unsigned long long u64;

enum { MODE_TIME = 1, MODE_ALLOC = 2, MODE_JSON = 4, MODE_FOLDED = 8 };

// ---------------------------------------------------------------------------
// Data

// Counters are per thread, in blocks that never move once made: the report
// reads them while other threads may still be running.
#define SITE_BLOCK 256
#define SITE_BLOCKS 256
#define MAX_SITES (SITE_BLOCK * SITE_BLOCKS)

struct site_stats {
	u64 calls;
	u64 self_ns;
	u64 total_ns;
	u64 allocs;
	u64 bytes;
	u64 total_allocs;
	u64 total_bytes;
};

// A node of the call tree (`.folded` only).
struct call_node {
	struct nomen_trace_site *site;
	struct call_node *parent;
	struct call_node *child;
	struct call_node *next;
	u64 self_ns;
};

struct frame {
	struct nomen_trace_site *site;
	struct call_node *node;
	// `start` is on the track's running clock, `wall_start` on the real one.
	u64 start;
	u64 wall_start;
	u64 child_ns;
	u64 allocs_before;
	u64 bytes_before;
};

struct track {
	struct track *next;
	// The coroutine it belongs to, and its chain in `by_fiber`. A finished
	// coroutine's track has none, and waits in `free_tracks` for the next.
	void *fiber;
	struct track *chain;
		long long id;
	struct frame *frames;
	long long depth;
	long long cap;
	// Open calls of each site: only the outermost of a recursion adds to the
	// function's total.
	unsigned int *open;
	long long open_cap;
	u64 parked_ns;
	u64 parked_at;
	u64 allocs;
	u64 bytes;
};

struct thread_state {
	struct thread_state *next;
	struct thread_state *next_free;
	struct site_stats *blocks[SITE_BLOCKS];
	struct track *own;
	struct track *cur;
};

struct event {
	struct nomen_trace_site *site; // NULL: the track was parked
	u64 start;
	u64 dur;
	long long track;
};

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_once_t once = PTHREAD_ONCE_INIT;
static pthread_key_t thread_key;
static __thread struct thread_state *state;
static struct thread_state *all_threads;
static struct thread_state *free_threads;
static struct track *all_tracks;
#define FIBER_BUCKETS 4096
static struct track *by_fiber[FIBER_BUCKETS];
static struct track *free_tracks;
static struct nomen_trace_site *sites[MAX_SITES];
static long long site_count = 1;
static long long thread_count;
static long long coroutine_count;
static struct call_node root;
static int mode;
static int finished;
static const char *out_path;
static u64 started_at;

// The timeline keeps the newest calls: the ring overwrites the oldest.
#define DEFAULT_EVENTS (1ull << 20)
static struct event *events;
static u64 event_cap;
static u64 event_count;

// ---------------------------------------------------------------------------
// Setup

static u64 now_ns(void) {
#if defined(__APPLE__)
	return clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
#else
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (u64)ts.tv_sec * 1000000000ull + (u64)ts.tv_nsec;
#endif
}

static void *must(void *p) {
	if (!p) {
		fputs("trace: out of memory\n", stderr);
		abort();
	}
	return p;
}

static void report(void);

// A finished thread's state goes to the next new thread, counters and all.
static void thread_done(void *p) {
	struct thread_state *t = p;
	pthread_mutex_lock(&lock);
	t->cur = t->own;
	t->next_free = free_threads;
	free_threads = t;
	pthread_mutex_unlock(&lock);
	state = NULL;
}

static int ends_with(const char *s, const char *end) {
	size_t a = strlen(s), b = strlen(end);
	return a > b && strcmp(s + a - b, end) == 0;
}

static void setup(void) {
	const char *out = getenv("NOMEN_TRACE");
	if (!out || !*out || strcmp(out, "summary") == 0) mode = MODE_TIME | MODE_ALLOC;
	else if (strcmp(out, "time") == 0) mode = MODE_TIME;
	else if (strcmp(out, "alloc") == 0) mode = MODE_ALLOC;
	else if (ends_with(out, ".json")) mode = MODE_JSON;
	else if (ends_with(out, ".folded")) mode = MODE_FOLDED;
	else {
		fprintf(stderr,
				"trace: NOMEN_TRACE is \"%s\"; expected summary, time, alloc, "
				"<name>.json or <name>.folded\n",
				out);
		mode = MODE_TIME | MODE_ALLOC;
	}
	// The program may change its environment before the report.
	if (mode & (MODE_JSON | MODE_FOLDED)) out_path = must(strdup(out));
	if (mode & MODE_JSON) {
		const char *cap = getenv("NOMEN_TRACE_EVENTS");
		event_cap = cap ? strtoull(cap, NULL, 10) : 0;
		if (event_cap == 0) event_cap = DEFAULT_EVENTS;
		events = must(calloc(event_cap, sizeof(struct event)));
	}
	pthread_key_create(&thread_key, thread_done);
	started_at = now_ns();
	atexit(report);
}

static struct track *new_track(long long id) {
	struct track *t = must(calloc(1, sizeof *t));
	t->id = id;
	t->next = all_tracks;
	__atomic_store_n(&all_tracks, t, __ATOMIC_RELEASE);
	return t;
}

static struct thread_state *new_thread(void) {
	pthread_once(&once, setup);
	pthread_mutex_lock(&lock);
	struct thread_state *t = free_threads;
	if (t) {
		free_threads = t->next_free;
	} else {
		t = must(calloc(1, sizeof *t));
		t->next = all_threads;
		all_threads = t;
		t->own = t->cur = new_track(++thread_count);
	}
	pthread_mutex_unlock(&lock);
	pthread_setspecific(thread_key, t);
	state = t;
	return t;
}

// Coroutines move between threads, and a thread-local's address may be kept
// across a call that switches: always look it up in a call of its own.
static __attribute__((noinline)) struct thread_state *this_thread(void) {
	struct thread_state *t = state;
	return t ? t : new_thread();
}

static struct site_stats *stats_of(struct thread_state *t, long long id) {
	struct site_stats **block = &t->blocks[id / SITE_BLOCK];
	if (!*block) {
		__atomic_store_n(block, must(calloc(SITE_BLOCK, sizeof(struct site_stats))),
						 __ATOMIC_RELEASE);
	}
	return &(*block)[id % SITE_BLOCK];
}

static long long register_site(struct nomen_trace_site *site) {
	pthread_mutex_lock(&lock);
	long long id = site->id;
	if (!id) {
		// Site 0 collects whatever is past the limit.
		id = site_count < MAX_SITES ? site_count++ : -1;
		if (id > 0) sites[id] = site;
		__atomic_store_n(&site->id, id, __ATOMIC_RELEASE);
	}
	pthread_mutex_unlock(&lock);
	return id;
}

// ---------------------------------------------------------------------------
// Recording

static void add_event(struct track *k, struct nomen_trace_site *site, u64 start, u64 dur) {
	u64 i = __atomic_fetch_add(&event_count, 1, __ATOMIC_RELAXED) % event_cap;
	events[i].site = site;
	events[i].start = start;
	events[i].dur = dur;
	// Coroutines count down from -1, threads up from 1.
	events[i].track = k->fiber ? -k->id : k->id;
}

static struct call_node *child_node(struct call_node *parent, struct nomen_trace_site *site) {
	struct call_node *first = __atomic_load_n(&parent->child, __ATOMIC_ACQUIRE);
	for (struct call_node *n = first; n; n = n->next)
		if (n->site == site) return n;
	pthread_mutex_lock(&lock);
	struct call_node *n = parent->child;
	while (n && n->site != site) n = n->next;
	if (!n) {
		n = must(calloc(1, sizeof *n));
		n->site = site;
		n->parent = parent;
		n->next = parent->child;
		__atomic_store_n(&parent->child, n, __ATOMIC_RELEASE);
	}
	pthread_mutex_unlock(&lock);
	return n;
}

void nomen_trace_enter(struct nomen_trace_site *site) {
	if (finished) return;
	struct thread_state *t = this_thread();
	struct track *k = t->cur;
	long long id = __atomic_load_n(&site->id, __ATOMIC_ACQUIRE);
	if (!id) id = register_site(site);
	if (id < 0) return;
	if (k->depth == k->cap) {
		k->cap = k->cap ? k->cap * 2 : 64;
		k->frames = must(realloc(k->frames, (size_t)k->cap * sizeof(struct frame)));
	}
	if (id >= k->open_cap) {
		long long cap = (id / 64 + 1) * 64;
		k->open = must(realloc(k->open, (size_t)cap * sizeof(unsigned int)));
		memset(k->open + k->open_cap, 0, (size_t)(cap - k->open_cap) * sizeof(unsigned int));
		k->open_cap = cap;
	}
	k->open[id]++;
	stats_of(t, id)->calls++;
	struct frame *f = &k->frames[k->depth];
	f->site = site;
	f->node = NULL;
	if (mode & MODE_FOLDED)
		f->node = child_node(k->depth ? k->frames[k->depth - 1].node : &root, site);
	f->child_ns = 0;
	f->allocs_before = k->allocs;
	f->bytes_before = k->bytes;
	k->depth++;
	// Last, so the bookkeeping above counts against the caller.
	f->wall_start = now_ns();
	f->start = f->wall_start - k->parked_ns;
}

static void close_frame(struct thread_state *t, struct track *k, u64 wall) {
	struct frame *f = &k->frames[--k->depth];
	long long id = f->site->id;
	u64 dur = wall - k->parked_ns - f->start;
	u64 self = dur > f->child_ns ? dur - f->child_ns : 0;
	struct site_stats *s = stats_of(t, id);
	s->self_ns += self;
	if (--k->open[id] == 0) {
		s->total_ns += dur;
		s->total_allocs += k->allocs - f->allocs_before;
		s->total_bytes += k->bytes - f->bytes_before;
	}
	if (k->depth) k->frames[k->depth - 1].child_ns += dur;
	if (f->node) __atomic_fetch_add(&f->node->self_ns, self, __ATOMIC_RELAXED);
	if (events) add_event(k, f->site, f->wall_start, wall - f->wall_start);
}

void nomen_trace_leave(struct nomen_trace_site *site) {
	u64 wall = now_ns();
	if (finished) return;
	struct thread_state *t = this_thread();
	struct track *k = t->cur;
	// The call being left is the innermost one, unless something jumped past
	// a leave: then close what it skipped.
	long long at = k->depth;
	while (at > 0 && k->frames[at - 1].site != site) at--;
	if (at == 0) return;
	while (k->depth >= at) close_frame(t, k, wall);
}

// Called by the audit wrappers for every allocation.
void nomen_trace_alloc(size_t size) {
	if (finished) return;
	struct thread_state *t = this_thread();
	struct track *k = t->cur;
	k->allocs++;
	k->bytes += size;
	// Outside any traced function (a global's initializer, the scheduler):
	// site 0.
	struct site_stats *s = stats_of(t, k->depth ? k->frames[k->depth - 1].site->id : 0);
	s->allocs++;
	s->bytes += size;
}

static struct track **bucket_of(void *fiber) {
	return &by_fiber[((uintptr_t)fiber >> 4) * 2654435761u % FIBER_BUCKETS];
}

static struct track *track_of_fiber(void *fiber) {
	pthread_mutex_lock(&lock);
	struct track **bucket = bucket_of(fiber);
	struct track *k = *bucket;
	while (k && k->fiber != fiber) k = k->chain;
	if (!k) {
		k = free_tracks;
		if (k) free_tracks = k->chain;
		else k = new_track(0);
		k->fiber = fiber;
		k->id = ++coroutine_count;
		k->parked_ns = 0;
		k->parked_at = 0;
		k->chain = *bucket;
		*bucket = k;
	}
	pthread_mutex_unlock(&lock);
	return k;
}

static void release_track(struct track *k) {
	pthread_mutex_lock(&lock);
	struct track **p = bucket_of(k->fiber);
	while (*p != k) p = &(*p)->chain;
	*p = k->chain;
	k->fiber = NULL;
	k->chain = free_tracks;
	free_tracks = k;
	pthread_mutex_unlock(&lock);
}

// The calling thread now runs `fiber`, or its own code when NULL.
void nomen_trace_switch(void *fiber) {
	if (finished) return;
	struct thread_state *t = this_thread();
	struct track *k = t->cur;
	if (k->fiber == fiber) return;
	u64 wall = now_ns();
	if (k->fiber) {
		k->parked_at = wall;
		// No open calls: the coroutine is done, and its address may come back
		// as another one's.
		if (k->depth == 0) release_track(k);
	}
	if (!fiber) {
		t->cur = t->own;
		return;
	}
	k = track_of_fiber(fiber);
	if (k->parked_at) {
		k->parked_ns += wall - k->parked_at;
		if (events) add_event(k, NULL, k->parked_at, wall - k->parked_at);
		k->parked_at = 0;
	}
	t->cur = k;
}

// ---------------------------------------------------------------------------
// Reports

struct row {
	const char *name;
	struct site_stats s;
};

static int by_self(const void *a, const void *b) {
	const struct row *x = a, *y = b;
	if (x->s.self_ns != y->s.self_ns) return x->s.self_ns < y->s.self_ns ? 1 : -1;
	return strcmp(x->name, y->name);
}

static int by_bytes(const void *a, const void *b) {
	const struct row *x = a, *y = b;
	if (x->s.bytes != y->s.bytes) return x->s.bytes < y->s.bytes ? 1 : -1;
	if (x->s.allocs != y->s.allocs) return x->s.allocs < y->s.allocs ? 1 : -1;
	return strcmp(x->name, y->name);
}

static const char *time_text(char *buf, size_t n, u64 ns) {
	if (ns < 1000) snprintf(buf, n, "%llu ns", ns);
	else if (ns < 1000000) snprintf(buf, n, "%.1f us", (double)ns / 1e3);
	else if (ns < 1000000000) snprintf(buf, n, "%.1f ms", (double)ns / 1e6);
	else snprintf(buf, n, "%.2f s", (double)ns / 1e9);
	return buf;
}

static const char *bytes_text(char *buf, size_t n, u64 bytes) {
	if (bytes < 10240) snprintf(buf, n, "%llu B", bytes);
	else if (bytes < 10240 * 1024) snprintf(buf, n, "%.1f KB", (double)bytes / 1024);
	else snprintf(buf, n, "%.1f MB", (double)bytes / (1024 * 1024));
	return buf;
}

#define TOP 10

static void print_tables(void) {
	struct row *rows = must(calloc((size_t)site_count, sizeof *rows));
	u64 self_sum = 0, bytes_sum = 0, allocs_sum = 0;
	for (long long i = 0; i < site_count; i++) {
		struct row *r = &rows[i];
		r->name = i ? sites[i]->name : "(outside any function)";
		for (struct thread_state *t = all_threads; t; t = t->next) {
			struct site_stats *b = __atomic_load_n(&t->blocks[i / SITE_BLOCK], __ATOMIC_ACQUIRE);
			if (!b) continue;
			struct site_stats *s = &b[i % SITE_BLOCK];
			r->s.calls += s->calls;
			r->s.self_ns += s->self_ns;
			r->s.total_ns += s->total_ns;
			r->s.allocs += s->allocs;
			r->s.bytes += s->bytes;
			r->s.total_allocs += s->total_allocs;
			r->s.total_bytes += s->total_bytes;
		}
		self_sum += r->s.self_ns;
		allocs_sum += r->s.allocs;
		bytes_sum += r->s.bytes;
	}
	char a[32], b[32], c[32];
	if (mode & MODE_TIME) {
		qsort(rows, (size_t)site_count, sizeof *rows, by_self);
		fprintf(stderr, "\nTime by function (%s in all)\n\n", time_text(a, sizeof a, self_sum));
		fprintf(stderr, "%7s %10s %10s %12s %10s  %s\n", "self %", "self", "total", "calls",
				"self/call", "function");
		int shown = 0;
		for (long long i = 0; i < site_count && shown < TOP; i++) {
			struct site_stats *s = &rows[i].s;
			if (!s->calls) continue;
			shown++;
			fprintf(stderr, "%6.1f%% %10s %10s %12llu %10s  %s\n",
					self_sum ? 100.0 * (double)s->self_ns / (double)self_sum : 0.0,
					time_text(a, sizeof a, s->self_ns), time_text(b, sizeof b, s->total_ns),
					s->calls, time_text(c, sizeof c, s->self_ns / s->calls), rows[i].name);
		}
	}
	if (mode & MODE_ALLOC) {
		qsort(rows, (size_t)site_count, sizeof *rows, by_bytes);
		fprintf(stderr, "\nAllocations by function (%s in %llu)\n\n",
				bytes_text(a, sizeof a, bytes_sum), allocs_sum);
		fprintf(stderr, "%10s %10s %12s %12s %10s  %s\n", "bytes", "allocs", "bytes/call",
				"with callees", "calls", "function");
		int shown = 0;
		for (long long i = 0; i < site_count && shown < TOP; i++) {
			struct site_stats *s = &rows[i].s;
			if (!s->allocs) continue;
			shown++;
			// What happens outside every function has no calls to divide by.
			int in_function = s->calls != 0;
			fprintf(stderr, "%10s %10llu %12s %12s %10llu  %s\n",
					bytes_text(a, sizeof a, s->bytes), s->allocs,
					in_function ? bytes_text(b, sizeof b, s->bytes / s->calls) : "-",
					in_function ? bytes_text(c, sizeof c, s->total_bytes) : "-", s->calls,
					rows[i].name);
		}
	}
	fputs("\n", stderr);
	free(rows);
}

static void json_string(FILE *f, const char *s) {
	fputc('"', f);
	for (; *s; s++) {
		if (*s == '"' || *s == '\\') fputc('\\', f);
		if ((unsigned char)*s >= 32) fputc(*s, f);
	}
	fputc('"', f);
}

static int write_json(FILE *f) {
	u64 count = event_count, first = count > event_cap ? count - event_cap : 0;
	// Perfetto draws a track per (pid, tid). Threads come first, then the
	// coroutines, so a coroutine's id starts past the last thread's.
	fputs("{\"displayTimeUnit\":\"ns\",\"traceEvents\":[\n", f);
	fputs("{\"ph\":\"M\",\"pid\":1,\"tid\":1,\"name\":\"process_name\",\"args\":{\"name\":\"nomen\"}}", f);
	for (long long i = 1; i <= thread_count; i++) {
		fprintf(f, ",\n{\"ph\":\"M\",\"pid\":1,\"tid\":%lld,\"name\":\"thread_name\",\"args\":{\"name\":\"", i);
		if (i == 1) fputs("main", f);
		else fprintf(f, "thread %lld", i);
		fputs("\"}}", f);
	}
	for (long long i = 1; i <= coroutine_count; i++)
		fprintf(f,
				",\n{\"ph\":\"M\",\"pid\":1,\"tid\":%lld,\"name\":\"thread_name\",\"args\":{\"name\":\"coroutine %lld\"}}",
				thread_count + i, i);
	for (u64 i = first; i < count; i++) {
		struct event *e = &events[i % event_cap];
		if (!e->track) continue;
		fputs(",\n{\"ph\":\"X\",\"pid\":1,\"tid\":", f);
		fprintf(f, "%lld,\"ts\":%.3f,\"dur\":%.3f,\"name\":",
				e->track > 0 ? e->track : thread_count - e->track,
				(double)(e->start - started_at) / 1e3, (double)e->dur / 1e3);
		json_string(f, e->site ? e->site->name : "(parked)");
		fputs(e->site ? "}" : ",\"cat\":\"parked\"}", f);
	}
	fputs("\n]}\n", f);
	if (first)
		fprintf(stderr,
				"trace: kept the last %llu of %llu calls (NOMEN_TRACE_EVENTS=<n> keeps more)\n",
				event_cap, count);
	return !ferror(f);
}

static void write_path(FILE *f, struct call_node *n) {
	// Iterative: a recursive program's tree is as deep as its recursion.
	size_t depth = 0;
	for (struct call_node *p = n; p != &root; p = p->parent) depth++;
	struct call_node **path = must(malloc(depth * sizeof *path));
	size_t i = depth;
	for (struct call_node *p = n; p != &root; p = p->parent) path[--i] = p;
	for (i = 0; i < depth; i++) fprintf(f, "%s%s", i ? ";" : "", path[i]->site->name);
	free(path);
}

static int write_folded(FILE *f) {
	struct call_node *n = root.child;
	while (n) {
		if (n->self_ns) {
			write_path(f, n);
			fprintf(f, " %llu\n", n->self_ns);
		}
		if (n->child) {
			n = n->child;
			continue;
		}
		while (n != &root && !n->next) n = n->parent;
		n = n == &root ? NULL : n->next;
	}
	return !ferror(f);
}

static void report(void) {
	// The calls still open: main's, when the program ends inside one, and
	// those of coroutines and threads that never finished. A track another
	// thread is running right now is left alone.
	struct thread_state *t = this_thread();
	u64 wall = now_ns();
	pthread_mutex_lock(&lock);
	__atomic_store_n(&finished, 1, __ATOMIC_SEQ_CST);
	for (struct track *k = all_tracks; k; k = k->next) {
		if (k != t->cur && k != t->own && !k->parked_at) continue;
		u64 end = k->parked_at ? k->parked_at : wall;
		while (k->depth > 0) close_frame(t, k, end);
	}
	if (mode & (MODE_TIME | MODE_ALLOC)) print_tables();
	if (out_path) {
		FILE *f = fopen(out_path, "w");
		int ok = f && (mode & MODE_JSON ? write_json(f) : write_folded(f));
		if (f && fclose(f) != 0) ok = 0;
		if (!ok) fprintf(stderr, "trace: could not write %s\n", out_path);
		else if (mode & MODE_JSON)
			fprintf(stderr, "trace: wrote %s (open it at https://ui.perfetto.dev)\n", out_path);
		else fprintf(stderr, "trace: wrote %s (stacks with nanoseconds, for a flame graph)\n", out_path);
	}
	pthread_mutex_unlock(&lock);
}

// ---------------------------------------------------------------------------
// The AArch64 backend's hooks
//
// Its code calls these with the site in x0 and every other register live
// (arguments going in, results coming out, and the values its calling
// convention lets a caller keep in caller-saved registers), so they save them
// all. The call site saves x0 and x30.

#if defined(__aarch64__)
#if defined(__APPLE__)
#define SYM(name) "_" name
#else
#define SYM(name) name
#endif
#define TRACE_STUB(stub, target)                                                      \
	__asm__(".text\n.p2align 2\n.globl " SYM(stub) "\n" SYM(stub) ":\n"               \
			"stp x29, x30, [sp, #-160]!\n"                                            \
			"mov x29, sp\n"                                                           \
			"stp x1, x2, [sp, #16]\n"                                                 \
			"stp x3, x4, [sp, #32]\n"                                                 \
			"stp x5, x6, [sp, #48]\n"                                                 \
			"stp x7, x8, [sp, #64]\n"                                                 \
			"stp x9, x10, [sp, #80]\n"                                                \
			"stp x11, x12, [sp, #96]\n"                                               \
			"stp x13, x14, [sp, #112]\n"                                              \
			"stp x15, x16, [sp, #128]\n"                                              \
			"str x17, [sp, #144]\n"                                                   \
			"stp q0, q1, [sp, #-512]!\n"                                              \
			"stp q2, q3, [sp, #32]\n"                                                 \
			"stp q4, q5, [sp, #64]\n"                                                 \
			"stp q6, q7, [sp, #96]\n"                                                 \
			"stp q8, q9, [sp, #128]\n"                                                \
			"stp q10, q11, [sp, #160]\n"                                              \
			"stp q12, q13, [sp, #192]\n"                                              \
			"stp q14, q15, [sp, #224]\n"                                              \
			"stp q16, q17, [sp, #256]\n"                                              \
			"stp q18, q19, [sp, #288]\n"                                              \
			"stp q20, q21, [sp, #320]\n"                                              \
			"stp q22, q23, [sp, #352]\n"                                              \
			"stp q24, q25, [sp, #384]\n"                                              \
			"stp q26, q27, [sp, #416]\n"                                              \
			"stp q28, q29, [sp, #448]\n"                                              \
			"stp q30, q31, [sp, #480]\n"                                              \
			"bl " SYM(target) "\n"                                                    \
			"ldp q2, q3, [sp, #32]\n"                                                 \
			"ldp q4, q5, [sp, #64]\n"                                                 \
			"ldp q6, q7, [sp, #96]\n"                                                 \
			"ldp q8, q9, [sp, #128]\n"                                                \
			"ldp q10, q11, [sp, #160]\n"                                              \
			"ldp q12, q13, [sp, #192]\n"                                              \
			"ldp q14, q15, [sp, #224]\n"                                              \
			"ldp q16, q17, [sp, #256]\n"                                              \
			"ldp q18, q19, [sp, #288]\n"                                              \
			"ldp q20, q21, [sp, #320]\n"                                              \
			"ldp q22, q23, [sp, #352]\n"                                              \
			"ldp q24, q25, [sp, #384]\n"                                              \
			"ldp q26, q27, [sp, #416]\n"                                              \
			"ldp q28, q29, [sp, #448]\n"                                              \
			"ldp q30, q31, [sp, #480]\n"                                              \
			"ldp q0, q1, [sp], #512\n"                                                \
			"ldr x17, [sp, #144]\n"                                                   \
			"ldp x15, x16, [sp, #128]\n"                                              \
			"ldp x13, x14, [sp, #112]\n"                                              \
			"ldp x11, x12, [sp, #96]\n"                                               \
			"ldp x9, x10, [sp, #80]\n"                                                \
			"ldp x7, x8, [sp, #64]\n"                                                 \
			"ldp x5, x6, [sp, #48]\n"                                                 \
			"ldp x3, x4, [sp, #32]\n"                                                 \
			"ldp x1, x2, [sp, #16]\n"                                                 \
			"ldp x29, x30, [sp], #160\n"                                              \
			"ret\n")
TRACE_STUB("nomen_trace_enter_a64", "nomen_trace_enter");
TRACE_STUB("nomen_trace_leave_a64", "nomen_trace_leave");
#endif
