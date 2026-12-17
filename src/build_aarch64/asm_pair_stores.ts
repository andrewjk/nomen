/**
 * Adjacent adjacent word stores → one pair store.
 *
 * Struct initialisers and field-group assignments emit consecutive 64-bit
 * stores to neighboring fields of the same object:
 *
 *     str x0, [x9, #0]          stp x0, x1, [x9]
 *     str x1, [x9, #8]     →
 *
 * The pair is one instruction and one memory access instead of two, and
 * mirrors the paired stores clang and the C backend emit for the same
 * field groups. Only plain `str xN, [xB, #off]` forms to the SAME base
 * register whose offsets differ by exactly 8 are merged; the pair must sit
 * on straight-line code with no instruction, label, directive or branch
 * between them (blank lines and comments may separate them).
 *
 * Soundness: both stores write whole 64-bit registers at consecutive
 * disjoint addresses of the same base; a single `stp` performs exactly
 * those two writes (it reads its registers before writing memory, so a
 * source aliasing the base is unchanged). `stp` encodes a signed 7-bit
 * word-scaled offset, so offsets outside [-512, 504] (and non-multiple-of-8
 * ones) are refused; sp/x29 bases are handled the same as any x register.
 *
 * Kill-switch: `set_pair_stores_enabled(false)` returns the text unchanged.
 */

let pair_stores_on = true;

export function pair_stores_enabled(): boolean {
	return pair_stores_on;
}

export function set_pair_stores_enabled(enabled: boolean): void {
	pair_stores_on = enabled;
}

const STR_RE = /^(\s*)str (x\d+|xzr), \[(x\d+)(?:, #(-?\d+))?\](\s*(?:\/\/.*)?)$/;

/** str over lines: returns `input` itself when nothing changed. */
export function pair_stores_lines(input: string[]): string[] {
	if (!pair_stores_on) return input;
	const lines = input.slice();
	let changed = false;
	for (let i = 0; i < lines.length; i++) {
		const a = STR_RE.exec(lines[i]);
		if (!a) continue;
		const off1 = Number(a[4] ?? 0);
		if (off1 % 8 !== 0 || off1 < -512 || off1 + 8 > 504) continue;
		let j = i + 1;
		while (j < lines.length) {
			const t = lines[j].trim();
			if (t === "" || t.startsWith("//")) {
				j++;
				continue;
			}
			break;
		}
		if (j >= lines.length) continue;
		const b = STR_RE.exec(lines[j]);
		if (!b) continue;
		// Same base and the next consecutive word.
		if (b[3] !== a[3]) continue;
		if (Number(b[4] ?? 0) !== off1 + 8) continue;
		lines[i] = `${a[1]}stp ${a[2]}, ${b[2]}, [${a[3]}${off1 === 0 ? "" : `, #${off1}`}]${a[5]}`;
		lines[j] = "";
		changed = true;
		i = j;
	}
	return changed ? lines : input;
}
