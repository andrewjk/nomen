import { expect } from "vite-plus/test";

import type CompileError from "../src/types/CompileError.ts";

export default function test_error(
	source: string,
	message: string,
	line: number,
	column: number,
): CompileError {
	let start = 0;
	// The bound on `i` is load-bearing: the original loop condition was
	// `i < source.length, l < line` — the comma operator discards the first
	// operand, so the loop ran on `l < line` alone. A line number beyond the
	// source's line count (a wrong expectation in a test) never satisfied it
	// and spun the vitest worker forever with no output. Guard both.
	for (let i = 0, l = 1; i < source.length && l < line; i++) {
		if (source[i] === "\n") {
			start = i;
			l++;
		}
	}
	start += column;

	return {
		// Every diagnostic carries a stable code (src/error_codes.ts); these
		// assertions are about the message and position, so any code matches.
		code: expect.any(String) as unknown as CompileError["code"],
		// A failed proof goes on to say what is known (src/check/utils/proof_note.ts);
		// test/proof_note.test.ts is about those lines.
		message: /cannot be verified|not satisfied/.test(message)
			? (expect.stringMatching(with_note(message)) as unknown as string)
			: message,
		start,
		line,
		column,
	};
}

const NOTE_LINE =
	"\\n  (?:Not known|Not true|Known|Nothing rules out|The compiler couldn't decide): .*";

/** Matches a message with or without the lines about what is known. */
export function with_note(message: string): RegExp {
	return new RegExp(`^${message.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:${NOTE_LINE})*$`);
}
