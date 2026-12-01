import { run_cached } from "./compile_cached";

/** One snippet in a consolidated case table. */
export interface SnippetCase {
	/** Label printed before the case's output (also its old output folder). */
	name: string;
	/** Statements for `main` (no top-level declarations, no `return`). */
	source: string;
	/** The case's complete stdout. */
	expected: string;
}

/**
 * Compile a table of small snippets as ONE program and check its stdout.
 *
 * Every snippet that links a large library (Regex, GUI Controls, ...) pays
 * the full parse+check+codegen+link cost again, so a cold run spends most of
 * its time recompiling the same library. Here the snippets become one
 * program: each runs in its own function (so cases can reuse a local name
 * with a different type), prefixed by `[name] ` and followed by a newline, so
 * the whole table costs one build and a failure diff names the case.
 *
 * `expected` must be the snippet's full output (not a prefix), since the
 * cases are concatenated.
 */
export async function run_snippet_cases(
	name: string,
	cases: SnippetCase[],
	opts: Parameters<typeof run_cached>[3],
): Promise<void> {
	await run_cached(name, snippet_program(cases), snippet_expected(cases), opts);
}

/** The combined program for a case table (statements for `main`). */
export function snippet_program(cases: SnippetCase[]): string {
	const funcs = cases.map((c, i) => `func case_${i} = () {\n${c.source.trim()}\n}`);
	const calls = cases.map(
		(c, i) => `Console.write("[${c.name}] ")\ncase_${i}()\nConsole.write("\\n")`,
	);
	return `${funcs.join("\n\n")}\n\n${calls.join("\n")}\n`;
}

/** The combined stdout for a case table. */
export function snippet_expected(cases: SnippetCase[]): string {
	return cases.map((c) => `[${c.name}] ${c.expected}\n`).join("");
}
