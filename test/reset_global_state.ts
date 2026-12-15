import fs from "node:fs";
import path from "node:path";

/**
 * Vitest setup file: puts the compiler's global state back to its defaults
 * before each test file is collected.
 *
 * The suite runs without per-file isolation (vitest.config.ts): a worker
 * keeps the compiler's modules loaded across test files, so the compiler is
 * imported, JIT-compiled and its System library built once per worker
 * instead of once per file. The price is that module state outlives a file,
 * so whatever a file changed is undone here:
 *
 * - every `set_*_enabled` kill switch in src/ goes back to the value its
 *   module declares (found by scanning src/, so a new switch is covered
 *   without listing it here);
 * - the library scan cache goes back to off;
 * - process.env goes back to the worker's starting environment.
 */

type Switch = [file: string, setter: string, initial: boolean];

const state = globalThis as {
	__nomen_env?: Record<string, string | undefined>;
	__nomen_switches?: Switch[];
};

const SETTER = /export function (set_[a-z0-9_]+_enabled)\(\w+[^)]*\)[^{]*\{([^}]*)\}/g;

/** Every kill switch in src/ with its declared initial value. */
function scan_switches(): Switch[] {
	const found: Switch[] = [];
	const walk = (dir: string): void => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(full);
				continue;
			}
			if (!entry.name.endsWith(".ts")) continue;
			const source = fs.readFileSync(full, "utf8");
			if (!source.includes("_enabled(")) continue;
			for (const m of source.matchAll(SETTER)) {
				const assigned = m[2].match(/(\w+)\s*=\s*\w+\s*;/)?.[1];
				if (!assigned) throw new Error(`reset_global_state: can't read ${m[1]} in ${full}`);
				const init = source.match(
					new RegExp(`let\\s+${assigned}(?:\\s*:\\s*boolean)?\\s*=\\s*([^;\\n]+);`),
				)?.[1];
				// `true`/`false`, or an env opt-out (`process.env.X !== "0"`).
				const env = init?.match(/^process\.env\.(\w+) !== "0"$/);
				if (init === "true" || init === "false") found.push([full, m[1], init === "true"]);
				else if (env) found.push([full, m[1], state.__nomen_env![env[1]] !== "0"]);
				else throw new Error(`reset_global_state: can't read the default of ${m[1]} in ${full}`);
			}
		}
	};
	walk(path.resolve(import.meta.dirname, "../src"));
	return found;
}

if (!state.__nomen_env) {
	state.__nomen_env = { ...process.env };
} else {
	for (const key of Object.keys(process.env)) {
		if (!(key in state.__nomen_env)) delete process.env[key];
	}
	Object.assign(process.env, state.__nomen_env);
}

state.__nomen_switches ??= scan_switches();
for (const [file, setter, initial] of state.__nomen_switches) {
	(await import(file))[setter](initial);
}
(await import("../src/lib.ts")).enable_library_scan_cache(undefined);
