import type BuildStatus from "../build_c/BuildStatus.ts";

/**
 * `--trace` builds: calls into src/trace_runtime.c around every function the
 * program wrote. Library functions aren't traced. Most are a few instructions
 * long, so timing each would cost more than it does, and their time and
 * allocations read better against the program's own caller.
 *
 * Each traced function has a site, `{ const char *name; long long id; }`,
 * which the runtime takes by address.
 */

/** Record that the function emitted as `label` is traced, under `name`. */
export function trace_function(
	status: BuildStatus,
	label: string,
	name: string,
	is_library: boolean | undefined,
): boolean {
	if (!status.trace || is_library) return false;
	(status.trace_functions ??= new Map()).set(label, name);
	return true;
}

/**
 * The first lines of a traced C function's body. The site pointer's cleanup
 * runs on every way out, after the returned value has been worked out.
 */
export function emit_c_trace(
	status: BuildStatus,
	label: string,
	name: string,
	is_library: boolean | undefined,
): void {
	if (!trace_function(status, label, name, is_library)) return;
	status.code +=
		`static struct nomen_trace_site _nomen_site = { ${JSON.stringify(name)}, 0 };\n` +
		`__attribute__((cleanup(nomen_trace_done))) struct nomen_trace_site *_nomen_traced = &_nomen_site;\n` +
		`nomen_trace_enter(_nomen_traced);\n`;
}

/** Declarations the traced C code needs. */
export const C_TRACE_DECLARATIONS = `struct nomen_trace_site { const char *name; long long id; };
void nomen_trace_enter(struct nomen_trace_site *);
void nomen_trace_leave(struct nomen_trace_site *);
void nomen_trace_switch(void *);
static inline __attribute__((unused)) void nomen_trace_done(struct nomen_trace_site **site) { nomen_trace_leave(*site); }
`;

/**
 * Tell the trace runtime which coroutine a worker is running, wherever the
 * fiber runtime (either backend's build_spawn_node.ts) records it.
 */
export function trace_fiber_switches(c_code: string): string {
	return c_code.replace(
		/^(\s*)__nomen_current_fiber = ([^;=]+);$/gm,
		"$&\n$1nomen_trace_switch($2);",
	);
}
