// What the fast compiler's programs for JavaScript are run with: memory, files as C has them, and tasks. `library.sh`
// compiles it to WebAssembly with zig, once. Everything takes and gives 64-bit numbers, as the program does (src/wasm.nm).
// What only JavaScript can do is in runtime_js.mjs.
//
// Tasks take turns: one runs until it has to wait. Waiting suspends it (`park`), which needs JavaScript Promise
// Integration. Each has a stack of its own in memory, for what the program keeps in frames.

typedef unsigned long long u64;
typedef long long i64;
typedef unsigned u32;
typedef unsigned char u8;
typedef struct { u64 a, b; } Two;
typedef Two (*Any)(u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64);
#define NULL ((void *)0)
// What the program calls. (Under another name here, as clang has its own ideas of what `malloc` takes.)
#define C(name) __attribute__((export_name(#name), noinline)) c_##name
#define JS(name) __attribute__((import_module("j"), import_name(#name)))
#define P(x) ((void *)(u32)(x))

JS(write_all) void js_write(int fd, const void *from, int count);
JS(read_some) int js_read(int fd, void *to, int count, double at);
JS(open_file) int js_open(const char *path, int flags, int mode);
JS(close_file) int js_close(int fd);
JS(file_size) double js_size(int fd);
JS(stop) void js_stop(int code);
JS(fail) void js_fail(const char *text, int code);
JS(missing) void js_missing(const char *name);
JS(park) int js_park(void *task, double ms);
JS(wake) void js_wake(void *task);
JS(begin) void js_begin(void *task);
JS(catch_interrupt) void js_catch(void);
JS(take_interrupt) int js_interrupted(void);
JS(now_ms) double js_now(void);

// ---- Memory
//
// A block has its size before it. Sizes go up in steps of an eighth or so, and what is freed is kept for the next of the
// same size.

u64 C(fast_high)(u64 a, u64 b);
static u32 heap_start, heap_at, heap_end;
struct block { u32 step, unused; };
struct spare { struct spare *next; };
static struct spare *spares[256];

static inline u32 step_of(u32 size) {
	if (size <= 128) return (size + 7) >> 3;
	u32 up = 31 - __builtin_clz(size - 1);          // (Of what has 8 to 15 steps.)
	return ((up - 7) << 3) + 16 + (((size - 1) >> (up - 3)) & 7) + 1;
}
static inline u32 size_of(u32 step) {
	if (step <= 16) return step << 3;
	u32 up = (step - 17) >> 3;
	return (9 + ((step - 17) & 7)) << (up + 4);
}
static u32 take_heap(u32 size) {
	u32 at = heap_at;
	if (size > 0xfff00000u - at) js_fail("error: out of memory\n", 1);
	heap_at = at + size;
	if (heap_at > heap_end) {
		u32 want = (heap_at - heap_end + 65535) >> 16, more = heap_end >> 19;
		if (more < want) more = want;
		if (__builtin_wasm_memory_grow(0, more) == (unsigned long)-1) {
			more = want;
			if (__builtin_wasm_memory_grow(0, more) == (unsigned long)-1) js_fail("error: out of memory\n", 1);
		}
		heap_end += more << 16;
	}
	return at;
}
u64 C(malloc)(u64 wanted) {
	if (wanted > 0xf0000000u) return 0;
	u32 step = step_of(wanted ? (u32)wanted : 1);
	struct spare *had = spares[step];
	if (had) {
		spares[step] = had->next;
		return (u32)had;
	}
	struct block *b = P(take_heap(size_of(step) + 8));
	b->step = step;
	return (u32)(b + 1);
}
void C(free)(u64 at) {
	if (!at) return;
	struct spare *s = P(at);
	u32 step = ((struct block *)s - 1)->step;
	s->next = spares[step];
	spares[step] = s;
}
u64 C(malloc_size)(u64 at) { return at ? size_of(((struct block *)P(at) - 1)->step) : 0; }
static void copy(void *to, const void *from, u32 count);
u64 C(calloc)(u64 count, u64 size) {
	u64 at = c_malloc(count * size);
	if (at) __builtin_memset(P(at), 0, (u32)(count * size));
	return at;
}
u64 C(realloc)(u64 at, u64 size) {
	if (!at) return c_malloc(size);
	struct block *b = (struct block *)P(at) - 1;
	u32 had = size_of(b->step), step = step_of(size ? (u32)size : 1);
	if (step == b->step) return at;
	if ((u32)at + had == heap_at && step > b->step && size < 0xf0000000u) {
		// (The last one can just become larger.)
		take_heap(size_of(step) - had);
		b->step = step;
		return at;
	}
	u64 to = c_malloc(size);
	if (!to) return 0;
	copy(P(to), P(at), had < size ? had : (u32)size);
	c_free(at);
	return to;
}

typedef u64 __attribute__((aligned(1), may_alias)) near64;
typedef u32 __attribute__((aligned(1), may_alias)) near32;
static inline void copy(void *to, const void *from, u32 count) {
	u8 *t = to;
	const u8 *f = from;
	if (count > 32) {
		__builtin_memmove(t, f, count);
	} else if (count >= 16) {
		typedef long long v2 __attribute__((vector_size(16), aligned(1), may_alias));
		v2 a = *(v2 *)f, b = *(v2 *)(f + count - 16);
		*(v2 *)t = a;
		*(v2 *)(t + count - 16) = b;
	} else if (count >= 8) {
		u64 a = *(near64 *)f, b = *(near64 *)(f + count - 8);
		*(near64 *)t = a;
		*(near64 *)(t + count - 8) = b;
	} else if (count >= 4) {
		u32 a = *(near32 *)f, b = *(near32 *)(f + count - 4);
		*(near32 *)t = a;
		*(near32 *)(t + count - 4) = b;
	} else if (count) {
		u8 a = f[0], b = f[count >> 1], c = f[count - 1];
		t[0] = a;
		t[count >> 1] = b;
		t[count - 1] = c;
	}
}
u64 C(memcpy)(u64 to, u64 from, u64 count) { copy(P(to), P(from), count); return to; }
u64 C(memmove)(u64 to, u64 from, u64 count) { copy(P(to), P(from), count); return to; }
u64 C(memset)(u64 to, u64 value, u64 count) { __builtin_memset(P(to), (int)value, (u32)count); return to; }
u64 C(memcmp)(u64 a, u64 b, u64 count) {
	const u8 *x = P(a), *y = P(b);
	u32 n = count;
	while (n >= 8 && *(near64 *)x == *(near64 *)y) { x += 8; y += 8; n -= 8; }
	for (; n; n--, x++, y++) if (*x != *y) return (i64)((int)*x - (int)*y);
	return 0;
}
u64 C(memchr)(u64 from, u64 value, u64 count) {
	const u8 *at = P(from), *end = at + (u32)count;
	u64 all = (u8)value * 0x0101010101010101ull;
	while (end - at >= 8) {
		u64 x = *(near64 *)at ^ all;
		if ((x - 0x0101010101010101ull) & ~x & 0x8080808080808080ull) break;
		at += 8;
	}
	for (; at < end; at++) if (*at == (u8)value) return (u32)at;
	return 0;
}
u64 C(strlen)(u64 at) {
	const char *s = P(at), *e = s;
	while (*e) e++;
	return e - s;
}
u64 C(strdup)(u64 at) {
	u64 n = c_strlen(at) + 1, to = c_malloc(n);
	copy(P(to), P(at), n);
	return to;
}

// (What programs are most likely to ask C for.)
static int lower(int c) { return c >= 'A' && c <= 'Z' ? c + 32 : c; }
static int compare(const u8 *a, const u8 *b, u32 most, int same_case) {
	for (; most; most--, a++, b++) {
		int x = same_case ? *a : lower(*a), y = same_case ? *b : lower(*b);
		if (x != y) return x - y;
		if (!x) return 0;
	}
	return 0;
}
u64 C(strcmp)(u64 a, u64 b) { return (i64)compare(P(a), P(b), -1, 1); }
u64 C(strncmp)(u64 a, u64 b, u64 most) { return (i64)compare(P(a), P(b), most, 1); }
u64 C(strcasecmp)(u64 a, u64 b) { return (i64)compare(P(a), P(b), -1, 0); }
u64 C(strncasecmp)(u64 a, u64 b, u64 most) { return (i64)compare(P(a), P(b), most, 0); }
u64 C(strchr)(u64 in, u64 c) { return c_memchr(in, c, c_strlen(in) + 1); }
u64 C(strrchr)(u64 in, u64 c) {
	for (i64 i = c_strlen(in); i >= 0; i--) if (*(u8 *)P(in + i) == (u8)c) return in + i;
	return 0;
}
u64 C(strstr)(u64 in, u64 what) {
	u64 n = c_strlen(what);
	for (; ; in++) {
		if (!compare(P(in), P(what), n, 1)) return in;
		if (!*(u8 *)P(in)) return 0;
	}
}
u64 C(strcpy)(u64 to, u64 from) { copy(P(to), P(from), c_strlen(from) + 1); return to; }
u64 C(toupper)(u64 c) { return c >= 'a' && c <= 'z' ? c - 32 : c; }
u64 C(tolower)(u64 c) { return lower(c); }
static int digit_of(int c) { return c >= '0' && c <= '9' ? c - '0' : lower(c) >= 'a' && lower(c) <= 'z' ? lower(c) - 'a' + 10 : 99; }
static u64 whole_at(u64 from, u64 end, u64 base, int is_signed) {
	const u8 *at = P(from), *last = at;
	while (*at == ' ' || (*at >= 9 && *at <= 13)) at++;
	int minus = *at == '-', over = 0;
	if (*at == '-' || *at == '+') at++;
	if ((base == 0 || base == 16) && at[0] == '0' && lower(at[1]) == 'x' && digit_of(at[2]) < 16) { at += 2; base = 16; }
	if (base == 0) base = *at == '0' ? 8 : 10;
	u64 value = 0;
	for (int d; (d = digit_of(*at)) < (int)base; last = ++at) {
		if (c_fast_high(value, base) || value * base + d < value * base) over = 1;
		value = value * base + d;
	}
	if (end) *(u64 *)P(end) = (u32)last;
	if (is_signed && (over || value > (~0ull >> 1) + minus)) return (~0ull >> 1) + minus;
	return over ? ~0ull : minus ? -value : value;
}
u64 C(strtol)(u64 from, u64 end, u64 base) { return whole_at(from, end, base, 1); }
u64 C(strtoll)(u64 from, u64 end, u64 base) { return whole_at(from, end, base, 1); }
u64 C(strtoul)(u64 from, u64 end, u64 base) { return whole_at(from, end, base, 0); }
u64 C(strtoull)(u64 from, u64 end, u64 base) { return whole_at(from, end, base, 0); }
u64 C(atoi)(u64 from) { return (i64)(int)whole_at(from, 0, 10, 1); }
u64 C(atol)(u64 from) { return whole_at(from, 0, 10, 1); }
u64 C(atoll)(u64 from) { return whole_at(from, 0, 10, 1); }
u64 C(labs)(u64 a) { return (i64)a < 0 ? -a : a; }
u64 C(llabs)(u64 a) { return (i64)a < 0 ? -a : a; }

// ---- Numbers

u64 C(fast_high)(u64 a, u64 b) {
	u64 al = (u32)a, ah = a >> 32, bl = (u32)b, bh = b >> 32;
	u64 ll = al * bl, lh = al * bh, hl = ah * bl;
	__asm__("" : "+r"(lh)); // (Or clang calls a function for 128 bits.)
	u64 middle = (ll >> 32) + (u32)lh + (u32)hl;
	return ah * bh + (lh >> 32) + (hl >> 32) + (middle >> 32);
}
u64 C(fast_signed_high)(u64 a, u64 b) {
	return c_fast_high(a, b) - ((i64)a < 0 ? b : 0) - ((i64)b < 0 ? a : 0);
}
u64 C(__udivti3)(u64 low, u64 high, u64 by, u64 by_high) {
	// (Only asked for what fits.)
	u64 rest = high, to = 0;
	for (int i = 63; i >= 0; i--) {
		u64 over = rest >> 63;
		rest = (rest << 1) | ((low >> i) & 1);
		if (over || rest >= by) { rest -= by; to |= 1ull << i; }
	}
	return to;
}
u64 C(fast_div128)(u64 low, u64 high, u64 by) { return c___udivti3(low, high, by, 0); }
double C(fast_fma)(double a, double b, double c) { return __builtin_fma(a, b, c); }
double C(fma)(double a, double b, double c) { return __builtin_fma(a, b, c); }
float C(fmaf)(float a, float b, float c) { return __builtin_fmaf(a, b, c); }
u64 C(abs)(u64 a) { return (int)a < 0 ? -(int)a : (int)a; }
float C(fast_fmaf)(float a, float b, float c) { return __builtin_fmaf(a, b, c); }

#define NEAR(at) ((near64 *)P(at))
u64 C(kernel_add_n3)(u64 _, u64 to, u64 a, u64 b, u64 n) {
	u64 c = 0;
	for (u64 i = 0; i < n; i++) {
		u64 x = NEAR(a)[i], s = x + NEAR(b)[i], r = s + c;
		c = (s < x) | (r < s);
		NEAR(to)[i] = r;
	}
	return c;
}
u64 C(kernel_sub_n3)(u64 _, u64 to, u64 a, u64 b, u64 n) {
	u64 c = 0;
	for (u64 i = 0; i < n; i++) {
		u64 x = NEAR(a)[i], y = NEAR(b)[i], s = x - y, r = s - c;
		c = (x < y) | (s < c);
		NEAR(to)[i] = r;
	}
	return c;
}
u64 C(kernel_mul_1)(u64 _, u64 to, u64 from, u64 n, u64 m) {
	u64 c = 0;
	for (u64 i = 0; i < n; i++) {
		u64 x = NEAR(from)[i], low = x * m, sum = low + c;
		c = c_fast_high(x, m) + (sum < low);
		NEAR(to)[i] = sum;
	}
	return c;
}
u64 C(kernel_addmul_row)(u64 _, u64 to, u64 from, u64 n, u64 m) {
	u64 c = 0;
	for (u64 i = 0; i < n; i++) {
		u64 x = NEAR(from)[i], low = x * m, sum = low + c, had = NEAR(to)[i], all = sum + had;
		c = c_fast_high(x, m) + (sum < low) + (all < sum);
		NEAR(to)[i] = all;
	}
	return c;
}
u64 C(kernel_submul_row)(u64 _, u64 to, u64 from, u64 n, u64 m) {
	u64 c = 0;
	for (u64 i = 0; i < n; i++) {
		u64 x = NEAR(from)[i], low = x * m, sum = low + c, had = NEAR(to)[i];
		c = c_fast_high(x, m) + (sum < low) + (had < sum);
		NEAR(to)[i] = had - sum;
	}
	return c;
}

// ---- Files, as C has them

u64 C(fflush)(u64 to);
/** (What was printed before is still shown.) */
static void fail(const char *text, int code) {
	c_fflush(0);
	js_fail(text, code);
}

struct file { int fd, mode, count, at, is_over, has_failed; double place; u8 *held; struct file *next; };
#define HELD 65536
enum { READS = 1, WRITES = 2, APPENDS = 4, NOT_HELD = 8 };
static u8 out_held[HELD], err_held[1];
static struct file out_ = {1, WRITES, 0, 0, 0, 0, 0, out_held, 0}, err_ = {2, WRITES | NOT_HELD, 0, 0, 0, 0, 0, err_held, 0};
static struct file in_ = {0, READS};
static struct file *files;
static int error_number;

u64 C(__stdoutp)(void) { return (u32)&out_; }
u64 C(__stderrp)(void) { return (u32)&err_; }
u64 C(__error)(void) { return (u32)&error_number; }
static int noted(int n) {
	if (n >= 0) return n;
	error_number = -n;
	return -1;
}
static void flush_one(struct file *f) {
	if (f->mode & READS) return;
	if (f->count) js_write(f->fd, f->held, f->count);
	f->count = 0;
}
u64 C(fflush)(u64 to) {
	if (to) { flush_one(P(to)); return 0; }
	flush_one(&out_);
	for (struct file *f = files; f; f = f->next) flush_one(f);
	return 0;
}
u64 C(fwrite)(u64 from, u64 size, u64 count, u64 to) {
	struct file *f = P(to);
	u32 left = size * count;
	const u8 *at = P(from);
	if (!(f->mode & WRITES)) { f->has_failed = 1; return 0; }
	if (left > HELD - f->count || (f->mode & NOT_HELD)) flush_one(f);
	if (left > HELD || (f->mode & NOT_HELD)) js_write(f->fd, at, left);
	else {
		copy(f->held + f->count, at, left);
		f->count += left;
	}
	f->place += left;
	return count;
}
u64 C(puts)(u64 text) {
	c_fwrite(text, 1, c_strlen(text), (u32)&out_);
	return c_fwrite((u32) "\n", 1, 1, (u32)&out_);
}
u64 C(setvbuf)(u64 to, u64 held, u64 kind, u64 size) {
	struct file *f = P(to);
	if (kind != 0) f->mode |= NOT_HELD; // (By line, or not at all: as it comes.)
	return 0;
}
u64 C(fopen)(u64 path, u64 how) {
	const char *m = P(how);
	int more = m[1] == '+' || (m[1] && m[2] == '+');
	int fd = noted(js_open(P(path), m[0] == 'r' ? (more ? 2 : 0) : m[0] == 'w' ? 0x601 : 0x209, 438));
	if (fd < 0) return 0;
	struct file *f = P(c_calloc(1, sizeof *f));
	f->fd = fd;
	f->mode = m[0] == 'r' ? READS : m[0] == 'w' ? WRITES : WRITES | APPENDS;
	f->held = P(c_malloc(HELD));
	if (m[0] == 'a') f->place = js_size(fd);
	f->next = files;
	files = f;
	return (u32)f;
}
u64 C(fclose)(u64 of) {
	struct file *f = P(of), **at = &files;
	flush_one(f);
	while (*at && *at != f) at = &(*at)->next;
	if (!*at) return 0;
	*at = f->next;
	int code = js_close(f->fd);
	c_free((u32)f->held);
	c_free((u32)f);
	return (i64)noted(code);
}
static int fill(struct file *f) {
	if (!f->held) f->held = P(c_malloc(HELD));
	if (f->fd == 0) flush_one(&out_);
	int n = js_read(f->fd, f->held, HELD, f->fd == 0 ? -1 : f->place);
	f->at = 0;
	f->count = n > 0 ? n : 0;
	if (n > 0) f->place += n;
	if (n == 0) f->is_over = 1;
	if (n < 0) { f->has_failed = 1; noted(n); }
	return n > 0;
}
u64 C(fread)(u64 to, u64 size, u64 count, u64 from) {
	struct file *f = P(from);
	if (!(f->mode & READS)) { f->has_failed = 1; return 0; }
	u32 want = size * count, had = 0;
	while (had < want) {
		if (f->at == f->count && !fill(f)) break;
		u32 n = f->count - f->at;
		if (n > want - had) n = want - had;
		copy((u8 *)P(to) + had, f->held + f->at, n);
		f->at += n;
		had += n;
	}
	return size ? had / size : 0;
}
u64 C(fgetc)(u64 from) {
	struct file *f = P(from);
	if (f->at == f->count && !fill(f)) return -1;
	return f->held[f->at++];
}
u64 C(getchar)(void) { return c_fgetc((u32)&in_); }
u64 C(ferror)(u64 of) { return ((struct file *)P(of))->has_failed; }
u64 C(ftell)(u64 of) {
	struct file *f = P(of);
	return (u64)(f->mode & READS ? f->place - (f->count - f->at) : f->place);
}
u64 C(fseek)(u64 of, u64 offset, u64 from) {
	struct file *f = P(of);
	flush_one(f);
	double at = (double)(i64)offset + (from == 0 ? 0 : from == 1 ? (double)c_ftell(of) : js_size(f->fd));
	f->place = at;
	f->count = f->at = f->is_over = 0;
	return 0;
}

// ---- Tasks

#define cell_flag(c) ((c)[0])
struct task;
struct waiter { struct waiter *next; struct task *task; };
struct future {
	int done, refs;
	u64 *cell;
	void *slot;
	struct fast_call *call;
	struct waiter *waiters;
	u64 slot_free;
	int watch_fail;
	struct race_link *listeners;
	struct future **inputs;
	int input_cap, input_count, is_won, is_any, finished;
	u32 size;
};
struct race_link { struct future *race; struct race_link *next; };
// (The compiler writes this: see runtime.c.)
struct fast_call { u64 code; i64 count, result; u64 slot, cell, future; i64 drops; u64 env; u64 words[8]; };
struct task { struct task *next, **at; u64 *cell; u8 *stack; u32 size; int is_parked, is_daemon; struct future *future; };
static struct task main_task, *me = &main_task, *tasks;
static u8 *spare_stacks[2];
static int spins, daemons;

static inline void *get_stack(void) { void *at; __asm__ volatile("global.get __stack_pointer\n\tlocal.set %0" : "=r"(at)); return at; }
static inline void set_stack(void *at) { __asm__ volatile("local.get %0\n\tglobal.set __stack_pointer" : : "r"(at)); }

static __attribute__((noinline)) int park(double ms) {
	struct task *t = me;
	void *stack = get_stack();
	t->is_parked = 1;
	int how = js_park(t, ms);
	set_stack(stack);
	t->is_parked = 0;
	me = t;
	return how;
}
static void wake(struct task *t) {
	if (!t->is_parked) return;
	t->is_parked = 0;
	js_wake(t);
}
// Let others run for a while: what this task waits for may be up to them.
static void spin(int often) {
	if ((tasks || me != &main_task) && ++spins >= often) {
		spins = 0;
		park(0);
	}
}

static u64 *cell_new(void) {
	u64 *c = P(c_malloc(32)), *up = me->cell;
	c[0] = c[3] = 0;
	c[1] = (u32)up;
	c[2] = 1;
	if (up) up[2]++;
	return c;
}
static void cell_drop(u64 *c) {
	while (c && --c[2] == 0) {
		u64 *up = P(c[1]);
		c_free((u32)c);
		c = up;
	}
}
static int cell_set(u64 *c) {
	for (; c; c = P(c[1])) {
		if (c[0]) return 1;
		if (c[3] && js_now() >= (double)c[3]) return 1;
	}
	return 0;
}
static int cancelled(void) { return me->cell && cell_set(me->cell); }
static double cell_deadline(u64 *c) {
	double first = 0;
	for (; c; c = P(c[1])) if (c[3] && (!first || (double)c[3] < first)) first = (double)c[3];
	return first;
}
// Wait in a list, until something wakes it or the time comes. 0: cancelled, 1: woken, 2: it is time.
static int wait_in(struct waiter **list, double until, int joins) {
	if (!joins && cancelled()) return 0;
	struct waiter w = {*list, me};
	*list = &w;
	double at = until;
	if (!joins) {
		double end = cell_deadline(me->cell);
		if (end && (!at || end < at)) at = end;
	}
	double ms = -1;
	if (at) {
		ms = at - js_now();
		if (ms < 0) ms = 0;
	}
	park(ms);
	for (struct waiter **p = list; *p; p = &(*p)->next) if (*p == &w) { *p = w.next; break; }
	if (!joins && cancelled()) return 0;
	return until && js_now() >= until ? 2 : 1;
}
static void wake_all(struct waiter **list) {
	struct waiter *w = *list;
	*list = NULL;
	while (w) {
		struct waiter *next = w->next;
		wake(w->task);
		w = next;
	}
}

static void call_any(u64 code, u64 a) { ((Any)P(code))(a, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0); }
static void future_done(struct future *f);
static void future_cancel(struct future *f);
static void drop_call(struct fast_call *c) {
	u64 *pairs = c->words + (c->count > 8 ? c->count : 8);
	for (i64 i = 0; i < c->drops; i++) call_any(pairs[i * 2], (u32)c + pairs[i * 2 + 1]);
	c_free((u32)c);
}
static void future_drop(struct future *f) {
	if (--f->refs) return;
	if (f->watch_fail == 1 && f->slot && !cell_set(f->cell) && *(int *)f->slot == 1)
		fail("error: a task failed and its error was never read - call .result() on its Task and handle the error, or .discard() it (var _ = ...) to ignore it\n", 134);
	cell_drop(f->cell);
	if (f->slot_free && f->slot) call_any(f->slot_free, (u32)f->slot);
	c_free((u32)f->slot);
	if (f->call) drop_call(f->call);
	if (f->inputs) {
		for (int i = 0; i < f->input_count; i++) future_drop(f->inputs[i]);
		c_free((u32)f->inputs);
	}
	c_free((u32)f);
}
static void future_wait(struct future *f, int joins) {
	while (!f->done && (joins || !cancelled())) wait_in(&f->waiters, 0, joins);
}
static void race_note(struct future *r, struct future *in) {
	r->finished++;
	int failed = r->is_any && in->slot && *(int *)in->slot == 1;
	int first = !r->is_won && (!failed || r->finished >= r->input_cap);
	if (first) {
		r->is_won = 1;
		if (in->slot && r->slot && r->size) {
			copy(r->slot, in->slot, r->size);
			__builtin_memset(in->slot, 0, r->size);
		}
		for (int i = 0; i < r->input_count; i++) if (r->inputs[i] != in) future_cancel(r->inputs[i]);
		future_done(r);
	}
	future_drop(r);
}
static void future_done(struct future *f) {
	f->done = 1;
	wake_all(&f->waiters);
	struct race_link *l = f->listeners;
	f->listeners = NULL;
	while (l) {
		struct race_link *next = l->next;
		race_note(l->race, f);
		c_free((u32)l);
		l = next;
	}
}
static void future_cancel(struct future *f) {
	if (f->cell) {
		f->cell[0] = 1;
		for (struct task *t = tasks; t; t = t->next) {
			u64 *c = t->cell;
			while (c && c != f->cell) c = P(c[1]);
			if (c) wake(t);
		}
		u64 *c = main_task.cell;
		while (c && c != f->cell) c = P(c[1]);
		if (c) wake(&main_task);
	}
	for (int i = 0; i < f->input_count; i++) future_cancel(f->inputs[i]);
}

static __attribute__((noinline)) void run_task(struct task *t) {
	struct future *f = t->future;
	struct fast_call *c = f->call;
	u64 *w = c->words;
	u64 value = ((Any)P(c->code))(w[0], w[1], w[2], w[3], w[4], w[5], w[6], w[7], (u32)f->slot, (u32)(w + 8), c->env).a;
	switch (c->result) {
	case 1: *(u8 *)f->slot = value; break;
	case 2: *(unsigned short *)f->slot = value; break;
	case 4: *(u32 *)f->slot = value; break;
	case 8: *(u64 *)f->slot = value; break;
	}
	me = t;
	t->cell = NULL;
	future_done(f);
	future_drop(f);
	if (t->is_daemon) daemons--;
	if (*(near64 *)t->stack != 0x6e6f6d656e737461ull) fail("error: stack overflow in a task\n", 134);
	*t->at = t->next;
	if (t->next) t->next->at = t->at;
	int is_large = t->size > 65536;
	*(u8 **)t->stack = spare_stacks[is_large];
	spare_stacks[is_large] = t->stack;
	c_free((u32)t);
}
// (Called by JavaScript, for a task that starts. Until the stack is set, nothing may use one.)
__attribute__((export_name("run_task"), noinline)) void begin_task(struct task *t) {
	void *had = get_stack();
	struct task *was = me;
	set_stack(t->stack + t->size);
	me = t;
	run_task(t);
	me = was;
	set_stack(had);
}
static void start(struct future *f, int is_light, int is_daemon) {
	struct task *t = P(c_calloc(1, sizeof *t));
	t->size = is_light ? 65536 : 524288;
	u8 **spare = (u8 **)&spare_stacks[!is_light];
	if (*spare) {
		t->stack = *spare;
		*spare = *(u8 **)t->stack;
	} else t->stack = P((c_malloc(t->size + 16) + 15) & ~15ull);
	*(near64 *)t->stack = 0x6e6f6d656e737461ull;
	t->future = f;
	t->cell = is_daemon ? NULL : f->cell;
	t->is_daemon = is_daemon;
	t->next = tasks;
	t->at = &tasks;
	if (tasks) tasks->at = &t->next;
	tasks = t;
	js_begin(t);
}

struct fast_nursery { u64 futures; int count, unused; int cap, unused2; i64 deadline; };
struct fast_thread { u64 task, slot, cell, future; u8 started; u64 futures, count, cap; };
struct fast_task { u64 slot, cell, future; };

u64 C(fast_call_new)(u64 size) { return c_calloc(1, size); }
void C(fast_thread_new)(u64 to_, u64 c_, u64 size, u64 drop, u64 name, u64 n_) {
	struct fast_thread *to = P(to_);
	struct fast_call *c = P(c_);
	struct fast_nursery *n = P(n_);
	struct future *f = P(c_calloc(1, sizeof *f));
	f->slot = P(c_calloc(1, size < 16 ? 16 : size));
	f->cell = cell_new();
	f->slot_free = drop;
	f->refs = 1;
	f->call = c;
	__builtin_memset(to, 0, sizeof *to);
	to->task = c_;
	to->slot = (u32)f->slot;
	to->cell = (u32)f->cell;
	to->future = (u32)f;
	if (n) {
		to->futures = (u32)&n->futures;
		to->count = (u32)&n->count;
		to->cap = (u32)&n->cap;
	}
}
static void started_twice(void) { fail("error: a Thread(fn(args)) / Coroutine(fn(args)) value was started more than once - .start()/.detach() launch exactly one task per construction\n", 134); }
void C(fast_start)(u64 in_, u64 is_light) {
	struct fast_thread *in = P(in_);
	if (in->started) started_twice();
	struct future *f = P(in->future);
	f->refs = in->futures ? 3 : 2;
	if (in->futures) {
		int *count = P(in->count), *cap = P(in->cap);
		u64 *futures = P(in->futures);
		if (*count >= *cap) {
			*cap = *cap ? *cap * 2 : 16;
			*futures = c_realloc(*futures, *cap * 4);
		}
		((struct future **)P(*futures))[(*count)++] = f;
	}
	start(f, is_light, 0);
}
void C(fast_detach)(u64 in_) {
	struct fast_thread *in = P(in_);
	if (in->started) started_twice();
	daemons++;
	start(P(in->future), 0, 1);
}
void C(fast_adopt)(u64 in_, u64 n_) {
	struct fast_thread *in = P(in_);
	u64 *n = P(n_);
	in->futures = n[0];
	in->count = n[1];
	in->cap = n[2];
}
void C(fast_async_open)(u64 n_, u64 limit) {
	struct fast_nursery *n = P(n_);
	__builtin_memset(n, 0, sizeof *n);
	n->deadline = -1;
	if ((i64)limit >= 0) {
		n->deadline = (i64)js_now() + (i64)limit;
		u64 *c = cell_new();
		c[3] = n->deadline;
		me->cell = c;
	}
}
void C(fast_async_close)(u64 n_, u64 is_early) {
	struct fast_nursery *n = P(n_);
	for (int i = 0; i < n->count; i++) {
		struct future *f = ((struct future **)P(n->futures))[i];
		if (is_early) future_cancel(f);
		else if (n->deadline >= 0) {
			while (!f->done && js_now() < (double)n->deadline && !cancelled()) wait_in(&f->waiters, (double)n->deadline, 0);
			if (!f->done) future_cancel(f);
		}
		future_wait(f, 1);
		future_drop(f);
	}
	c_free(n->futures);
	n->futures = 0;
	n->count = n->cap = 0;
	if (n->deadline >= 0) {
		u64 *c = me->cell;
		me->cell = P(c[1]);
		cell_drop(c);
	}
}
u64 C(fast_result_slot)(u64 f) { return (u32)((struct future *)P(f))->slot; }
void C(fast_set_refs)(u64 f, u64 refs) { ((struct future *)P(f))->refs = refs; }
u64 C(fast_is_cancelled)(void) { spin(16); return cancelled(); }
u64 C(__nomen_task_cancelled)(void) { return cancelled(); }
u64 C(fast_set_pool_size)(u64 n) { return (i64)n > 0 && !tasks; }
void C(fast_task_cancel)(u64 f, u64 cell) {
	if (f) future_cancel(P(f));
	else if (cell) *(u64 *)P(cell) = 1;
}
void C(fast_race_start)(u64 t_, u64 count, u64 size, u64 is_any) {
	struct fast_task *t = P(t_);
	struct future *r = P(c_calloc(1, sizeof *r));
	r->cell = cell_new();
	r->slot = P(c_calloc(1, size < 16 ? 16 : size));
	r->refs = 1;
	r->inputs = P(c_calloc(count ? count : 1, 4));
	r->input_cap = count;
	r->size = size;
	r->is_any = is_any;
	if ((i64)count <= 0) future_done(r);
	t->slot = (u32)r->slot;
	t->cell = (u32)r->cell;
	t->future = (u32)r;
}
void C(fast_race_add)(u64 t_, u64 other_) {
	struct fast_task *other = P(other_);
	struct future *r = P(((struct fast_task *)P(t_))->future), *in = P(other->future);
	__builtin_memset(other, 0, sizeof *other);
	if (!r || !in) return;
	int won = r->is_won;
	if (r->input_count < r->input_cap) r->inputs[r->input_count++] = in;
	if (!r->slot_free) r->slot_free = in->slot_free;
	r->refs++;
	if (in->done) { race_note(r, in); return; }
	struct race_link *l = P(c_malloc(sizeof *l));
	l->race = r;
	l->next = in->listeners;
	in->listeners = l;
	if (won) future_cancel(in);
}
void C(fast_thread_free)(u64 t) {
	if (((struct fast_thread *)P(t))->future)
		fail("error: a Thread(fn(args)) / Coroutine(fn(args)) value was never started - append .start() (or .detach()) or pass it to a nursery's .start()\n", 134);
}
void C(fast_join_task)(u64 f) { future_wait(P(f), 1); }
void C(fast_task_free)(u64 f_, u64 can_fail) {
	struct future *f = P(f_);
	if (!f) return;
	if (can_fail && !f->watch_fail) f->watch_fail = 1;
	future_drop(f);
}
void C(fast_main_done)(void) {
	if (daemons) { c_fflush(0); js_stop(0); }
}
void C(__nomen_future_wait)(u64 f) { future_wait(P(f), 0); }
u64 C(__nomen_future_is_done)(u64 f) {
	if (!f) return 0;
	if (!((struct future *)P(f))->done) spin(1);
	return ((struct future *)P(f))->done;
}
void C(__nomen_future_release)(u64 f) { future_drop(P(f)); }
void C(__nomen_future_ignore_fail)(u64 f) { if (f) ((struct future *)P(f))->watch_fail = -1; }
u64 C(__nomen_fiber_is_active)(void) { return me != &main_task && me->size == 65536; }
void C(__nomen_fiber_set_cooperative)(u64 on) {}
u64 C(__nomen_fiber_set_stack_kb)(u64 kb) { return 1; }
void C(__nomen_fiber_yield)(void) { if (me != &main_task) park(0); }
void C(__nomen_pool_shutdown)(void) {}

// Locks: nobody else runs until this task waits.
struct lock { int is_held; struct waiter *waiters; };
u64 C(__nomen_mutex_create)(void) { return c_calloc(1, sizeof(struct lock)); }
void C(__nomen_mutex_dispose)(u64 m) { c_free(m); }
void C(__nomen_mutex_lock)(u64 m_) {
	struct lock *m = P(m_);
	while (m->is_held) wait_in(&m->waiters, 0, 1);
	m->is_held = 1;
}
void C(__nomen_mutex_unlock_wake)(u64 m_) {
	struct lock *m = P(m_);
	m->is_held = 0;
	wake_all(&m->waiters);
}

// ---- Channels: see runtime.c

struct channel { u64 mu, not_empty, head, tail, waiters, closed, capacity, count, not_full, send_waiters, selects, spare; };
struct select { u64 mu, cv, waiters, signalled, chans, len, cap, start; };
struct select_link { struct select_link *next; struct select *sel; };
#define LIST(at) ((struct waiter **)&(at)) // (The low half: pointers have 32 bits.)

static void tell_selects(struct channel *c) {
	for (struct select_link *l = P(c->selects); l; l = l->next) {
		l->sel->signalled = 1;
		wake_all(LIST(l->sel->waiters));
	}
}
void C(fast_channel_open)(u64 c) { __builtin_memset(P(c), 0, sizeof(struct channel)); }
u64 C(fast_channel_node)(u64 c_, u64 size) {
	struct channel *c = P(c_);
	u64 n = c->spare;
	c->spare = 0;
	return n ? n : c_malloc(8 + (size < 16 ? 16 : size));
}
void C(fast_channel_spare)(u64 c_, u64 n) {
	struct channel *c = P(c_);
	c_free(c->spare);
	c->spare = n;
}
void C(fast_channel_push)(u64 c_, u64 n) {
	struct channel *c = P(c_);
	*(u64 *)P(n) = 0;
	for (;;) {
		if (c->closed) fail("error: send on a closed Channel - close() is for the sending side, once it is done sending\n", 134);
		if (!c->capacity || c->count < c->capacity) break;
		if (!wait_in(LIST(c->send_waiters), 0, 0)) break;
	}
	if (c->tail) *(u64 *)P(c->tail) = n;
	else c->head = n;
	c->tail = n;
	c->count++;
	tell_selects(c);
	wake_all(LIST(c->waiters));
}
static u64 take(struct channel *c) {
	u64 n = c->head;
	c->head = *(u64 *)P(n);
	if (!c->head) c->tail = 0;
	c->count--;
	if (c->capacity) wake_all(LIST(c->send_waiters));
	return n;
}
u64 C(fast_channel_take)(u64 c_) {
	struct channel *c = P(c_);
	while (!c->head) {
		if (c->closed) return 0;
		if (!wait_in(LIST(c->waiters), 0, 0)) return 1;
	}
	return take(c);
}
u64 C(fast_channel_take_for)(u64 c_, u64 ms) {
	struct channel *c = P(c_);
	double until = js_now() + ((i64)ms > 0 ? (double)(i64)ms : 0);
	while (!c->head) {
		if (c->closed) return 0;
		int r = wait_in(LIST(c->waiters), until, 0);
		if (!r) return 1;
		if (r == 2 && !c->head) return c->closed ? 0 : 2;
	}
	return take(c);
}
void C(fast_channel_close)(u64 c_) {
	struct channel *c = P(c_);
	c->closed = 1;
	wake_all(LIST(c->waiters));
	wake_all(LIST(c->send_waiters));
	tell_selects(c);
}
void C(fast_channel_free)(u64 c_) {
	struct channel *c = P(c_);
	c_free(c->spare);
	__builtin_memset(c, 0, sizeof *c);
}
void C(fast_select_open)(u64 s) { __builtin_memset(P(s), 0, sizeof(struct select)); }
u64 C(fast_select_push)(u64 s_, u64 c) {
	struct select *s = P(s_);
	if (s->len == s->cap) {
		s->cap = s->cap ? s->cap * 2 : 4;
		s->chans = c_realloc(s->chans, s->cap * 8);
	}
	((u64 *)P(s->chans))[s->len] = c;
	return s->len++;
}
void C(fast_select_close)(u64 s_) {
	struct select *s = P(s_);
	c_free(s->chans);
	s->chans = s->len = s->cap = 0;
}
u64 C(fast_select_wait_for)(u64 s_, u64 ms) {
	struct select *s = P(s_);
	u64 *chans = P(s->chans), n = s->len;
	i64 found = -1;
	double until = (i64)ms >= 0 ? js_now() + (double)(i64)ms : 0;
	int is_late = 0, linked = 0;
	while (n) {
		s->signalled = 0;
		u64 open = 0;
		for (u64 k = 0; k < n; k++) {
			u64 i = (s->start + k) % n;
			struct channel *c = P(chans[i]);
			if (c->head) { found = i; break; }
			if (c->closed) continue;
			open++;
			linked = 1;
			struct select_link *l = P(c->selects);
			while (l && l->sel != s) l = l->next;
			if (!l) {
				l = P(c_malloc(sizeof *l));
				l->sel = s;
				l->next = P(c->selects);
				c->selects = (u32)l;
			}
		}
		if (found >= 0 || !open) break;
		if (is_late) { found = -3; break; }
		int r = 1;
		while (!s->signalled && r == 1) r = wait_in(LIST(s->waiters), until, 0);
		if (r == 0) { found = -2; break; }
		if (r == 2) is_late = 1;
	}
	for (u64 i = 0; linked && i < n; i++) {
		struct channel *c = P(chans[i]);
		struct select_link **p = (struct select_link **)&c->selects;
		for (; *p; p = &(*p)->next) if ((*p)->sel == s) {
			struct select_link *gone = *p;
			*p = gone->next;
			c_free((u32)gone);
			break;
		}
	}
	if (found >= 0) s->start = found + 1;
	return found;
}
u64 C(fast_select_wait)(u64 s) { return c_fast_select_wait_for(s, -1); }

// ---- Small things

u64 C(fast_atomic_load)(u64 at) { spin(256); return *(u64 *)P(at); }
void C(fast_atomic_store)(u64 at, u64 v) { *(u64 *)P(at) = v; }
u64 C(fast_atomic_add)(u64 at, u64 v) { u64 had = *(u64 *)P(at); *(u64 *)P(at) = had + v; return had; }
u64 C(fast_atomic_swap)(u64 at, u64 v) { u64 had = *(u64 *)P(at); *(u64 *)P(at) = v; return had; }
u64 C(fast_io_wait)(u64 fd, u64 want_write) { return !cancelled(); }
u64 C(__nomen_io_wait_until)(u64 fd, u64 want_write, u64 until) { return cancelled() ? -2 : 1; }
u64 C(__nomen_io_now_ms)(void) { return (u64)js_now(); }
void C(fast_sleep)(u64 ms) {
	double until = js_now() + (double)(i64)ms;
	struct waiter *none = NULL;
	if ((i64)ms <= 0) { spin(1); return; }
	while (js_now() < until && wait_in(&none, until, 0) == 1) {}
}
u64 C(usleep)(u64 us) { park((double)(i64)us / 1000); return 0; }
u64 C(fast_winsize)(u64 fd) { return -1; }
void C(fast_set_winsize)(u64 fd, u64 cols, u64 rows) {}
void C(fast_catch_interrupt)(void) { js_catch(); }
u64 C(fast_take_interrupt)(void) { return js_interrupted(); }
/** Whether text is the program's own, which nobody frees. */
u64 C(nomen_is_static_lit)(u64 at) { return at < heap_start; }
u64 C(nomen_audit_count)(void) { return 0; }
void C(exit)(u64 code) { c_fflush(0); js_stop((int)code); }
void C(fast_missing)(u64 name) { c_fflush(0); js_missing(P(name)); }

// Handles to objects that may be gone: see runtime.c.
struct weak { u64 object, gen; u32 next; };
static struct weak *weaks;
static u32 *weak_heads, weak_count = 1, weak_cap, weak_free, weak_live;
static u32 *weak_head(u64 object) { return &weak_heads[((object >> 3) * 0x9E3779B97F4A7C15ull >> 32) & (weak_cap - 1)]; }
void C(fast_weak_note)(u64 handle_, u64 object) {
	u64 *handle = P(handle_);
	u32 at = weak_cap ? *weak_head(object) : 0;
	while (at && weaks[at].object != object) at = weaks[at].next;
	if (!at) {
		if (!weak_free && weak_count >= weak_cap) {
			weak_cap = weak_cap ? weak_cap * 2 : 64;
			weaks = P(c_realloc((u32)weaks, weak_cap * sizeof *weaks));
			c_free((u32)weak_heads);
			weak_heads = P(c_calloc(weak_cap, 4));
			for (u32 i = 1; i < weak_count; i++) {
				u32 *head = weak_head(weaks[i].object);
				weaks[i].next = *head;
				*head = i;
			}
		}
		at = weak_free;
		if (at) weak_free = weaks[at].next;
		else {
			at = weak_count++;
			weaks[at].gen = 1;
		}
		u32 *head = weak_head(object);
		weaks[at].object = object;
		weaks[at].next = *head;
		*head = at;
		weak_live++;
	}
	handle[0] = at;
	handle[1] = weaks[at].gen;
	handle[2] = object;
}
void C(fast_weak_end)(u64 object) {
	if (!weak_live) return;
	u32 *from = weak_head(object);
	while (*from && weaks[*from].object != object) from = &weaks[*from].next;
	u32 at = *from;
	if (!at) return;
	*from = weaks[at].next;
	weaks[at].object = 0;
	weaks[at].gen++;
	weaks[at].next = weak_free;
	weak_free = at;
	weak_live--;
}
u64 C(fast_weak_is_live)(u64 at, u64 gen) { return at && at < weak_count && weaks[at].gen == gen; }

// The first thing that is called: where the program's memory ends, and how much there is.
__attribute__((export_name("begin_at"))) void begin_at(u32 from, u32 to) {
	heap_start = from;
	heap_at = from;
	heap_end = to;
}
