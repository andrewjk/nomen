/**
 * End a panic through libc's `exit`, not the bare exit syscall, so output
 * still buffered in stdout is written first, as the C backend's `exit` does.
 *
 * The passes know the syscall form (what it reads, that nothing follows it),
 * so this runs after all of them.
 */
export function panic_exit_lines(lines: string[]): string[] {
	const out: string[] = [];
	for (const line of lines) {
		if (/^\s*svc #0x80\b/.test(line) && /^\s*mov x16, #1$/.test(out.at(-1)?.trimEnd() ?? "")) {
			out[out.length - 1] = line.replace(/svc #0x80/, "bl _exit");
			continue;
		}
		out.push(line);
	}
	return out;
}
