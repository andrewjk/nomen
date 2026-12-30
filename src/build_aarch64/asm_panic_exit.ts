/**
 * End a panic through libc's `exit`, not the bare exit syscall, so output
 * still buffered in stdout is written first, as the C backend's `exit` does.
 *
 * The message is written with a syscall too, which has another number and
 * register on Linux: libc's `write` is the same everywhere.
 *
 * The passes know the syscall form (what it reads, that nothing follows it),
 * so this runs after all of them.
 */
export function panic_exit_lines(lines: string[], is_elf: boolean): string[] {
	const out: string[] = [];
	for (const line of lines) {
		if (/^\s*svc #0x80\b/.test(line) && /^\s*mov x16, #1$/.test(out.at(-1)?.trimEnd() ?? "")) {
			out[out.length - 1] = line.replace(/svc #0x80/, "bl _exit");
			continue;
		}
		if (
			is_elf &&
			/^\s*svc #0x80\b/.test(line) &&
			/^\s*mov x16, #4$/.test(out.at(-1)?.trimEnd() ?? "")
		) {
			out[out.length - 1] = line.replace(/svc #0x80/, "bl _write");
			continue;
		}
		out.push(line);
	}
	return out;
}
