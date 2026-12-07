import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { parse_raw } from "./parse_with_imports";

// A fully-unrolled loop releases each copy's pinned element registers so
// the next copy reuses them — but the function still writes them, so its
// prologue must save every callee-saved register it touches (nbody's
// `advance` wrote x25/x26 unsaved).

const SOURCE = `
import System

struct Body {
	var x = 0.0
	var y = 0.0
	var z = 0.0
	var vx = 0.0
	var vy = 0.0
	var vz = 0.0
	var mass = 0.0
}
func advance = (ref Body[5] bodies, float dt) {
	var i = 0
	while i < 5; i += 1 {
		const float bi_x = bodies.at(i).x
		const float bi_y = bodies.at(i).y
		const float bi_z = bodies.at(i).z
		var float vx = bodies.at(i).vx
		var float vy = bodies.at(i).vy
		var float vz = bodies.at(i).vz
		const float mass_i = bodies.at(i).mass

		var int j = i + 1
		while j < 5; j += 1 {
			const float dx = bi_x - bodies.at(j).x
			const float dy = bi_y - bodies.at(j).y
			const float dz = bi_z - bodies.at(j).z

			const float bj_mass = bodies.at(j).mass
			const float d_sq = dx * dx + dy * dy + dz * dz
			const float dist = Math.sqrt(d_sq)
			const float mag = dt / (d_sq * dist)

			const bj_mass_mag = bj_mass * mag
			vx = vx - dx * bj_mass_mag
			vy = vy - dy * bj_mass_mag
			vz = vz - dz * bj_mass_mag

			const bi_mass_mag = mass_i * mag
			bodies.at(j).vx = bodies.at(j).vx + dx * bi_mass_mag
			bodies.at(j).vy = bodies.at(j).vy + dy * bi_mass_mag
			bodies.at(j).vz = bodies.at(j).vz + dz * bi_mass_mag
		}

		bodies.at(i).vx = vx
		bodies.at(i).vy = vy
		bodies.at(i).vz = vz

		bodies.at(i).x = bi_x + dt * vx
		bodies.at(i).y = bi_y + dt * vy
		bodies.at(i).z = bi_z + dt * vz
	}
}


pub func main = (Init init) {
	var Body[5] bodies = [Body(), Body(), Body(), Body(), Body()]
	var i = 0
	while i < 5; i += 1 {
		bodies.at(i).x = (i as float) * 1.5
		bodies.at(i).mass = 1.0 + (i as float)
	}
	var n = 0
	while n < 10; n += 1 {
		advance(ref bodies, 0.01)
	}
	Console.write("\\{bodies.at(0).vx}\\n")
}
`;

function saved_and_written(
	asm: string,
	name: string,
): { saved: Set<string>; written: Set<string> } {
	const start = asm.indexOf(`\n${name}:\n`);
	expect(start).toBeGreaterThanOrEqual(0);
	const body = asm.slice(start, asm.indexOf(".p2align", start + 1)).split("\n");
	const saved = new Set<string>();
	const written = new Set<string>();
	for (const raw of body) {
		const t = raw.trim();
		const push = /^(?:str (x\d+)|stp (x\d+), (x\d+)), \[sp, #-\d+\]!$/.exec(t);
		if (push) {
			for (const r of [push[1], push[2], push[3]]) if (r) saved.add(r);
			continue;
		}
		const def = /^(?!str|stp|ldp x29|cmp|tst|cb|b)[a-z.0-9]+ (x(?:19|2[0-8]))\b/.exec(t);
		if (def && !/\[sp\], #\d+$/.test(t)) written.add(def[1]);
	}
	return { saved, written };
}

test("an unrolled loop's pinned registers are saved by the prologue", () => {
	const parsed = parse_raw(SOURCE, { arch: "aarch64" });
	const result = build(parsed.root, { arch: "aarch64" });
	expect(result.errors ?? []).toEqual([]);
	const { saved, written } = saved_and_written(result.code ?? "", "advance");
	for (const r of written) expect(saved, r).toContain(r);
});
