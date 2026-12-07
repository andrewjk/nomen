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
${linkage}void *__nomen_stack_alloc(void) {
	__nomen_stack_guard_install();
	__atomic_store_n(&__nomen_fiber_stack_size_fixed, 1, __ATOMIC_RELEASE);
	size_t total = NOMEN_FIBER_GUARD_SIZE + __nomen_fiber_stack_size;
	char *base = (char *)mmap(NULL, total, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON | MAP_NORESERVE, -1, 0);
	if (base == (char *)MAP_FAILED) {
		fprintf(stderr, "error: out of memory allocating a coroutine stack\\n");
		abort();
	}
	mprotect(base, NOMEN_FIBER_GUARD_SIZE, PROT_NONE);
	return base + NOMEN_FIBER_GUARD_SIZE;
}
${linkage}void __nomen_stack_free(void *stack) {
	munmap((char *)stack - NOMEN_FIBER_GUARD_SIZE, NOMEN_FIBER_GUARD_SIZE + __nomen_fiber_stack_size);
}
`;
}
