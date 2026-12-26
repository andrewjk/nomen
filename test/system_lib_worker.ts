import { ensure_system_lib } from "./system_lib";

/**
 * Standalone worker (run via `npx tsx test/system_lib_worker.ts`) that builds
 * the precompiled system objects. The globalSetup spawns this as a child
 * process because a pre-existing aarch64 codegen divergence (emit_mode
 * "system" can drop heap-local `.space 8` definitions) is triggered by module
 * state that accumulates in the vitest main process — a fresh process builds
 * the system TU correctly.
 *
 * Each run builds one object: `c` or `aarch64`, then `plain` for the variant
 * without auditing (a build's two halves must agree on whether the generated
 * code goes through the audit runtime's wrappers, see `system_paths`) or `gui`
 * for the one with the controls.
 */
async function main(): Promise<void> {
	const [arch, variant] = process.argv.slice(2);
	if (arch !== "c" && arch !== "aarch64") throw new Error(`unknown backend '${arch}'`);
	await ensure_system_lib(variant !== "plain", variant === "gui", arch);
}

main().catch((e) => {
	console.error(`[system_lib] worker failed: ${(e as Error).message}`);
	process.exit(1);
});
