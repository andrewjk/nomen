/// <reference types="node" />
// elf.mts: read an object file for Linux on arm64, for runtime.mts.
import type { Image } from "./runtime.mts";

const [CODE, DATA, ZEROS, BOUND] = [0, 1, 2, 3];
/** What part of an address a place has: as in `settle_runtime` (src/runtime.nm). */
const [CALL, PAGE, LOW, WHOLE, FILLED] = [1, 2, 3, 4, 5];

interface Section {
	kind: number;
	flags: number;
	file: number;
	size: number;
	link: number;
	info: number;
	align: number;
	part?: number;
	place: number;
}

export default function read_elf(o: Buffer): Image {
	const long = (at: number): number => Number(o.readBigUInt64LE(at));
	const sections: Section[] = [];
	const sizes = [0, 0, 0];
	const chunks: Buffer[][] = [[], []];
	const from = long(0x28);
	for (let i = 0; i < o.readUInt16LE(0x3c); i++) {
		const at = from + i * 64;
		sections.push({
			kind: o.readUInt32LE(at + 4),
			flags: long(at + 8),
			file: long(at + 24),
			size: long(at + 32),
			link: o.readUInt32LE(at + 40),
			info: o.readUInt32LE(at + 44),
			align: long(at + 48),
			place: 0,
		});
	}
	for (const s of sections) {
		// (Kept in memory, and not a note or a table for unwinding.)
		if (!(s.flags & 2) || (s.kind !== 1 && s.kind !== 8)) continue;
		const part = s.kind === 8 ? ZEROS : s.flags & 1 ? DATA : CODE;
		const align = Math.max(16, s.align);
		const room = Math.ceil(sizes[part] / align) * align - sizes[part];
		s.part = part;
		s.place = sizes[part] + room;
		sizes[part] = s.place + s.size;
		if (part !== ZEROS) chunks[part].push(Buffer.alloc(room), o.subarray(s.file, s.file + s.size));
	}
	const code = Buffer.concat(chunks[0]);
	const data = Buffer.concat(chunks[1]);
	const imports: string[] = [];
	const exports: [string, number][] = [];
	const places: number[][] = [];
	const table = sections.find((s) => s.kind === 2)!;
	const strings = sections[table.link].file;
	const symbol = (n: number): { name: string; section: number; value: number; info: number } => {
		const at = table.file + n * 24;
		const start = strings + o.readUInt32LE(at);
		return {
			name: o.toString("latin1", start, o.indexOf(0, start)),
			info: o[at + 4],
			section: o.readUInt16LE(at + 6),
			value: long(at + 8),
		};
	};
	const place_of = (n: number): [number, number] => {
		const { name, section, value } = symbol(n);
		if (section) return [sections[section].part!, sections[section].place + value];
		if (!imports.includes(name)) imports.push(name);
		return [BOUND, imports.indexOf(name)];
	};
	for (const r of sections) {
		const s = sections[r.info];
		if (r.kind !== 4 || s.part === undefined) continue;
		for (let at = r.file; at < r.file + r.size; at += 24) {
			const here = s.place + long(at);
			const kind = o.readUInt32LE(at + 8);
			const [part, start] = place_of(o.readUInt32LE(at + 12));
			const place = start + Number(o.readBigInt64LE(at + 16));
			const own = s.part === CODE ? code : data;
			if (kind === 257) {
				if (s.part !== DATA) throw new Error("an address in what can't be written");
				places.push([here, part === BOUND ? FILLED : WHOLE, part, place]);
			} else if (kind === 282 || kind === 283) {
				if (part === BOUND) places.push([here, CALL, part, place]);
				else {
					const word = own.readUInt32LE(here) & 0xfc000000;
					own.writeUInt32LE((word | (((place - here) / 4) & 0x3ffffff)) >>> 0, here);
				}
			} else if (kind === 275) places.push([here, PAGE, part, place]);
			else if ([277, 278, 284, 285, 286, 299].includes(kind)) places.push([here, LOW, part, place]);
			else if (kind === 311) places.push([here, PAGE, part, place]);
			else if (kind === 312) {
				if (part !== BOUND) {
					// (It is ours: its address instead of a load of that.)
					own.writeUInt32LE(((own.readUInt32LE(here) & 0x3ff) | 0x91000000) >>> 0, here);
				}
				places.push([here, LOW, part, place]);
			} else throw new Error(`places of kind ${kind} aren't known`);
		}
	}
	for (let n = 0; n < table.size / 24; n++) {
		const { name, info, section } = symbol(n);
		if (info >> 4 === 1 && section && section < 0xff00) {
			const [part, place] = place_of(n);
			if (part === CODE) exports.push([name, place]);
		}
	}
	return { code, data, zeros: sizes[2], imports, exports, places };
}
