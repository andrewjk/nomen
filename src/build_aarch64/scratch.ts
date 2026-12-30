import type { ColdPanics } from "./asm_cold_panics.ts";

/**
 * What an assembly pass allocates is garbage once it returns, all but the
 * lines it made. JavaScript's collector finds that out for itself, so here
 * these do nothing. The Nomen compiler keeps arrays and records in pools:
 * it notes how full they are at `start_scratch`, and `free_scratch` empties
 * them back to there, keeping `lines` and the panics that wait to be put back.
 */
export function start_scratch(_panics: ColdPanics): void {}

/** Between two passes: free what they left behind, when there is a lot. */
export function free_scratch(lines: string[]): string[] {
	return lines;
}

/** After the last pass. */
export function end_scratch(lines: string[]): string[] {
	return lines;
}
