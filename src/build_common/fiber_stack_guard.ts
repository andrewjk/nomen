/**
 * Coroutine stack allocation with a guard region, shared by the C (ucontext)
 * and aarch64 fiber runtimes. Each stack is mmap'd with a PROT_NONE region
 * below it, so a coroutine that overflows its fixed stack faults at once
 * instead of silently overwriting whatever the allocator put below it. A
 * SIGSEGV/SIGBUS handler, run on a per-thread alternate signal stack (the
 * faulting stack has no room left), names the overflow; any other fault is
 * handed back to the default action.
 *
 * The guard is 64 KB rather than one page: a frame bigger than a page could
 * otherwise step over a single guard page into mapped memory. It costs
 * address space only.
 *
 * The stack size is `__nomen_fiber_stack_size` (1 MB unless
 * `Coroutine.set_stack_size` changed it before the first coroutine). The
 * mapping commits pages only as they are touched, so the size costs address
 * space, not memory: a coroutine that uses 8 KB holds about one page.
 * `MAP_NORESERVE` keeps the reservation out of Linux's overcommit
 * accounting.
 *
 * Freed stacks go to a small cache (`NOMEN_STACK_CACHE_MAX`) that the next
 * spawn takes from, skipping the mmap/mprotect/munmap syscalls and the TLB
 * shootdown munmap costs every worker. The cache is one mutex-guarded array
 * rather than per-worker lists: a spawn-heavy program usually spawns on one
 * thread and frees on others. A cached stack keeps the pages its last
 * coroutine touched, so before caching, everything below the top
 * `NOMEN_STACK_KEEP` bytes is handed back with madvise — a deep recursion
 * doesn't pin a megabyte per cached stack, and the cache holds at most
 * `NOMEN_STACK_CACHE_MAX * NOMEN_STACK_KEEP` of memory.
 *
 * Each guarded stack is two kernel mappings (the stack and its PROT_NONE
 * guard), and Linux caps a process at `vm.max_map_count` mappings (65530 by
 * default), which used to cap live coroutines near 32k. So guards come from
 * a budget: on Linux, half of what `vm.max_map_count` leaves after a reserve
 * for everything else in the process; elsewhere, unlimited. Past the budget,
 * stacks are carved from unguarded slabs — one mapping holds
 * `NOMEN_SLAB_STACKS` stacks, each with the same 64 KB gap below it, left
 * writable. The lowest word of an unguarded stack holds a canary that the
 * worker checks every time the coroutine switches out: an overflow that
 * reaches the gap is reported then (the gap absorbs it, so the neighbouring
 * stack is intact for anything up to 64 KB past the end). Unguarded stacks
 * go back to a free list, never unmapped; their pages are handed back with
 * madvise. The `NOMEN_GUARDED_STACKS` environment variable overrides the
 * budget (on a machine whose limit was raised or lowered after start-up, or
 * to exercise the slab path off Linux).
 *
 * Needs `struct nomen_fiber` (with `stack`) and
 * `__nomen_current_fiber` declared before it. `linkage` is "static " for
 * the C backend's blob and "" for the aarch64 blob, which exports
 * everything. Every file-scope line is in a shape the runtime split
 * (`src/build_c/runtime_split.ts`) recognizes.
 */
export function fiber_stack_guard(linkage: string): string {
	return `#include <signal.h>
#include <sys/mman.h>
#include <unistd.h>
#define NOMEN_FIBER_GUARD_SIZE (64 * 1024)
#define NOMEN_STACK_CACHE_MAX 64
#define NOMEN_STACK_KEEP (64 * 1024)
#define NOMEN_SLAB_STACKS 64
#define NOMEN_STACK_CANARY 0x6e6f6d656e5ff1beULL
#include <fcntl.h>
#include <limits.h>
#ifndef MAP_NORESERVE
#define MAP_NORESERVE 0
#endif
${linkage}int __nomen_stack_guard_installed = 0;
${linkage}size_t __nomen_fiber_stack_size = 1024 * 1024;
// Set once the first stack is mapped: every stack is freed with the size it
// was mapped with, so the size is fixed from then on.
${linkage}int __nomen_fiber_stack_size_fixed = 0;
// Coroutine.set_stack_size: kb rounded up to whole 16 KB pages, at least
// 16 KB. Returns 1 when set, 0 once a coroutine has started (too late) or
// for a size outside 1 KB..1 GB.
${linkage}int __nomen_fiber_set_stack_kb(long long kb) {
	if (kb < 1 || kb > 1024 * 1024) return 0;
	if (__atomic_load_n(&__nomen_fiber_stack_size_fixed, __ATOMIC_ACQUIRE)) return 0;
	size_t bytes = ((size_t)kb * 1024 + 16383) & ~(size_t)16383;
	__nomen_fiber_stack_size = bytes;
	return 1;
}
${linkage}__thread int __nomen_altstack_ready = 0;
// Not ours (or not in a coroutine): restore the default action and return,
// so the faulting instruction runs again and the process dies as before.
${linkage}void __nomen_stack_fault(int sig, siginfo_t *info, void *uctx) {
	(void)uctx;
	struct nomen_fiber *f = __nomen_current_fiber;
	uintptr_t addr = (uintptr_t)info->si_addr;
	if (f && f->stack) {
		uintptr_t hi = (uintptr_t)f->stack;
		if (addr < hi && addr >= hi - NOMEN_FIBER_GUARD_SIZE) {
			static const char msg[] = "error: coroutine stack overflow - raise Coroutine.set_stack_size (1 MB by default), or move deep recursion or large locals to a Thread\\n";
			ssize_t w = write(2, msg, sizeof(msg) - 1);
			(void)w;
			_exit(134);
		}
	}
	signal(sig, SIG_DFL);
}
// Process-wide handler, installed with the first coroutine stack. Called
// under no lock: a racing double install sets the same handler twice.
${linkage}void __nomen_stack_guard_install(void) {
	if (__nomen_stack_guard_installed) return;
	__nomen_stack_guard_installed = 1;
	struct sigaction sa;
	sa.sa_sigaction = __nomen_stack_fault;
	sigemptyset(&sa.sa_mask);
	sa.sa_flags = SA_SIGINFO | SA_ONSTACK;
	sigaction(SIGSEGV, &sa, NULL);
	sigaction(SIGBUS, &sa, NULL);
}
// Give the calling thread an alternate signal stack, once, before it first
// runs a coroutine. It lives as long as the thread (never freed: worker
// threads are pooled, and the main thread outlives every coroutine), so it
// is mmap'd rather than malloc'd — the audit allocator would report it.
${linkage}void __nomen_altstack_ensure(void) {
	if (__nomen_altstack_ready) return;
	__nomen_altstack_ready = 1;
	stack_t ss;
	ss.ss_size = 64 * 1024;
	ss.ss_sp = mmap(NULL, ss.ss_size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
	ss.ss_flags = 0;
	if (ss.ss_sp != MAP_FAILED) sigaltstack(&ss, NULL);
}
${linkage}pthread_mutex_t __nomen_stack_cache_mu = PTHREAD_MUTEX_INITIALIZER;
${linkage}void *__nomen_stack_cache[NOMEN_STACK_CACHE_MAX];
${linkage}int __nomen_stack_cache_count = 0;
// How many guarded stacks may be mapped at once (cached ones included); -1
// until first computed.
${linkage}int __nomen_stack_guard_budget = -1;
${linkage}int __nomen_stack_guarded_live = 0;
// Free unguarded stacks, linked through the word above each one's canary.
${linkage}void *__nomen_stack_slab_free = NULL;
${linkage}int __nomen_stack_guard_budget_init(void) {
	// NOMEN_GUARDED_STACKS overrides the computed budget (0: no guards).
	const char *forced = getenv("NOMEN_GUARDED_STACKS");
	if (forced && *forced) {
		long long n = strtol(forced, NULL, 10);
		return n < 0 ? 0 : n > INT_MAX ? INT_MAX : (int)n;
	}
	int budget = INT_MAX;
#ifdef __linux__
	int fd = open("/proc/sys/vm/max_map_count", O_RDONLY);
	if (fd >= 0) {
		char buf[32];
		ssize_t n = read(fd, buf, sizeof(buf) - 1);
		close(fd);
		if (n > 0) {
			buf[n] = 0;
			long long max = strtol(buf, NULL, 10);
			// Keep an eighth (at least 4096) for the heap, libraries, thread
			// stacks and slabs; two mappings per guarded stack.
			long long reserve = max / 8 > 4096 ? max / 8 : 4096;
			budget = max > reserve ? (int)((max - reserve) / 2) : 0;
		}
	}
#endif
	return budget;
}
// Take an unguarded stack from the free list, carving a new slab when it is
// empty. Caller holds __nomen_stack_cache_mu.
${linkage}void *__nomen_stack_slab_take_locked(void) {
	if (!__nomen_stack_slab_free) {
		size_t span = NOMEN_FIBER_GUARD_SIZE + __nomen_fiber_stack_size;
		char *slab = (char *)mmap(NULL, span * NOMEN_SLAB_STACKS, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON | MAP_NORESERVE, -1, 0);
		if (slab == (char *)MAP_FAILED) {
			fprintf(stderr, "error: out of memory allocating a coroutine stack\\n");
			abort();
		}
		for (int i = NOMEN_SLAB_STACKS - 1; i >= 0; i--) {
			void **stack = (void **)(slab + span * i + NOMEN_FIBER_GUARD_SIZE);
			stack[1] = __nomen_stack_slab_free;
			__nomen_stack_slab_free = stack;
		}
	}
	void **stack = (void **)__nomen_stack_slab_free;
	__nomen_stack_slab_free = stack[1];
	return stack;
}
// (Re)write an unguarded stack's canary. The C backend calls it again after
// makecontext, which on macOS zeroes the region it is given — all of a
// 16 KB stack.
${linkage}void __nomen_stack_stamp(void *stack, int unguarded) {
	if (unguarded) *(unsigned long long *)stack = NOMEN_STACK_CANARY;
}
// Whether an unguarded stack's canary is intact (always true for a guarded
// one, whose guard faults instead).
${linkage}int __nomen_stack_intact(void *stack, int unguarded) {
	return !unguarded || *(unsigned long long *)stack == NOMEN_STACK_CANARY;
}
// Called by the worker each time a coroutine switches out: an overflow on an
// unguarded stack is reported here, as the guard's fault would report it.
${linkage}void __nomen_stack_check(void *stack, int unguarded) {
	if (__nomen_stack_intact(stack, unguarded)) return;
	static const char msg[] = "error: coroutine stack overflow (on a stack without a guard page) - raise Coroutine.set_stack_size (1 MB by default), or move deep recursion or large locals to a Thread\\n";
	ssize_t w = write(2, msg, sizeof(msg) - 1);
	(void)w;
	_exit(134);
}
// A stack for a new coroutine. Sets *unguarded when it came from a slab
// (pass it back to __nomen_stack_free and __nomen_stack_check).
${linkage}void *__nomen_stack_alloc(int *unguarded) {
	*unguarded = 0;
	if (__atomic_load_n(&__nomen_stack_cache_count, __ATOMIC_RELAXED) > 0) {
		void *cached = NULL;
		pthread_mutex_lock(&__nomen_stack_cache_mu);
		int n = __nomen_stack_cache_count;
		if (n > 0) {
			cached = __nomen_stack_cache[n - 1];
			__atomic_store_n(&__nomen_stack_cache_count, n - 1, __ATOMIC_RELAXED);
		}
		pthread_mutex_unlock(&__nomen_stack_cache_mu);
		if (cached) return cached;
	}
	__nomen_stack_guard_install();
	__atomic_store_n(&__nomen_fiber_stack_size_fixed, 1, __ATOMIC_RELEASE);
	pthread_mutex_lock(&__nomen_stack_cache_mu);
	if (__nomen_stack_guard_budget < 0) __nomen_stack_guard_budget = __nomen_stack_guard_budget_init();
	if (__nomen_stack_guarded_live >= __nomen_stack_guard_budget) {
		void *stack = __nomen_stack_slab_take_locked();
		pthread_mutex_unlock(&__nomen_stack_cache_mu);
		*unguarded = 1;
		__nomen_stack_stamp(stack, 1);
		return stack;
	}
	__nomen_stack_guarded_live++;
	pthread_mutex_unlock(&__nomen_stack_cache_mu);
	size_t total = NOMEN_FIBER_GUARD_SIZE + __nomen_fiber_stack_size;
	char *base = (char *)mmap(NULL, total, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON | MAP_NORESERVE, -1, 0);
	if (base == (char *)MAP_FAILED) {
		fprintf(stderr, "error: out of memory allocating a coroutine stack\\n");
		abort();
	}
	mprotect(base, NOMEN_FIBER_GUARD_SIZE, PROT_NONE);
	return base + NOMEN_FIBER_GUARD_SIZE;
}
${linkage}void __nomen_stack_free(void *stack, int unguarded) {
	if (unguarded) {
		// Hand back everything but the first page (the canary and the free-list
		// link), gap included; the address space stays with the slab.
		madvise((char *)stack - NOMEN_FIBER_GUARD_SIZE, NOMEN_FIBER_GUARD_SIZE, MADV_DONTNEED);
		if (__nomen_fiber_stack_size > 16384) {
#ifdef MADV_FREE
			madvise((char *)stack + 16384, __nomen_fiber_stack_size - 16384, MADV_FREE);
#else
			madvise((char *)stack + 16384, __nomen_fiber_stack_size - 16384, MADV_DONTNEED);
#endif
		}
		pthread_mutex_lock(&__nomen_stack_cache_mu);
		((void **)stack)[1] = __nomen_stack_slab_free;
		__nomen_stack_slab_free = stack;
		pthread_mutex_unlock(&__nomen_stack_cache_mu);
		return;
	}
	if (__atomic_load_n(&__nomen_stack_cache_count, __ATOMIC_RELAXED) < NOMEN_STACK_CACHE_MAX) {
		if (__nomen_fiber_stack_size > NOMEN_STACK_KEEP) {
#ifdef MADV_FREE
			madvise(stack, __nomen_fiber_stack_size - NOMEN_STACK_KEEP, MADV_FREE);
#else
			madvise(stack, __nomen_fiber_stack_size - NOMEN_STACK_KEEP, MADV_DONTNEED);
#endif
		}
		int cached = 0;
		pthread_mutex_lock(&__nomen_stack_cache_mu);
		int n = __nomen_stack_cache_count;
		if (n < NOMEN_STACK_CACHE_MAX) {
			__nomen_stack_cache[n] = stack;
			__atomic_store_n(&__nomen_stack_cache_count, n + 1, __ATOMIC_RELAXED);
			cached = 1;
		}
		pthread_mutex_unlock(&__nomen_stack_cache_mu);
		if (cached) return;
	}
	munmap((char *)stack - NOMEN_FIBER_GUARD_SIZE, NOMEN_FIBER_GUARD_SIZE + __nomen_fiber_stack_size);
	pthread_mutex_lock(&__nomen_stack_cache_mu);
	__nomen_stack_guarded_live--;
	pthread_mutex_unlock(&__nomen_stack_cache_mu);
}
`;
}
