import type CompileError from "./CompileError.ts";

export default interface BuildResult {
	headers: string;
	code: string;
	/**
	 * The precompilable System translation unit's code (definitions only).
	 * Present when built via `build_split`; absent for a plain single-TU
	 * `build`. The harness compiles this once (cached by content hash) and
	 * links it with the per-program user TU, so a codegen change that only
	 * affects user emission keeps the system object warm.
	 */
	system_code?: string;
	/**
	 * The system TU's declarations/typedefs. Written to `system.h` so the
	 * user TU (which `#include`s it) can reference System types.
	 */
	system_headers?: string;
	/**
	 * C companion code for companion-C (`#c`) functions. When non-empty, the CLI
	 * writes it to a separate `.m`/`.c` file and compiles + links it alongside
	 * the main assembly output.
	 */
	companion?: string;
	/**
	 * JS backend, debug builds: a source map (v3 JSON) from the emitted
	 * module back to the `.nm` sources (docs/DEBUGGING.md).
	 */
	source_map?: string;
	/**
	 * Build-phase errors (e.g. a function has raw blocks for other arches but
	 * none matching the target architecture).
	 */
	errors?: CompileError[];
	/**
	 * Whether this build's TU emitted the WeakHandle registry definition
	 * (external linkage). `build_split` reads it off the system TU and hands
	 * it to the user TU, whose class destroys must not define the registry a
	 * second time — and, Phase R: the System library may hold no classes at
	 * all, so the user TU cannot assume the system object carries it.
	 */
	weak_runtime_defined?: boolean;
	/** aarch64: the structs this TU emitted. A system TU's list tells the user
	 *  TU which instantiations it must emit itself. */
	emitted_struct_names?: string[];
	/**
	 * The program was checked with dead library bodies skipped
	 * (`skip_dead_library`), and the output still references one of them:
	 * it is incomplete. Compile again without skipping (compile_program.ts).
	 */
	skipped_reached?: boolean;
}
