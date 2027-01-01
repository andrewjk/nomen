/// <reference types="node" />
// runtime.mts: compile the task runtime and library/runtime.c into one file that the fast compiler links programs
// with. Usage: node runtime.mts <to> [--native] [--gui] [--audit] [--c [--x64]] [--linux]. With --native it has the library's functions that are
// written in C too, with --gui the controls, and with --audit it counts what is allocated, for it and for the program (audit.c).
//
// The file: "NRT1", then 32-bit numbers: the sizes of code, data, zeros, imports (count), exports (count),
// places to fill in (count) and names (bytes); then the code, the data, the places (4 numbers each: where it is,
// what kind (5 is an address that the system fills in), what it is of, and which place in that), the exports (name length, place in the code), the imports
// (name length) and all their names.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import read_elf from "./elf.mts";
import controls from "./gui.mjs";
import natives from "./native.mjs";
const to = process.argv[2];
const with_native = process.argv.includes("--native");
const with_gui = process.argv.includes("--gui");
const with_audit = process.argv.includes("--audit");
// For programs made through C (src/cwrite.nm): only an object for them to be linked with.
const for_c = process.argv.includes("--c");
const for_linux = process.argv.includes("--linux");
// (Programs for x64 are always made through C.)
const for_x64 = process.argv.includes("--x64");
// (For Linux it takes something that has that system's headers.)
const [cc, ...cc_flags] = for_linux
	? (
			process.env.NOMEN_CC ??
			`zig cc -target ${for_x64 ? "x86_64" : "aarch64"}-linux-gnu.2.36 -fno-sanitize=all`
		).split(" ")
	: ["clang", "-arch", for_x64 ? "x86_64" : "arm64", "-mmacosx-version-min=13.0"];
const here = path.dirname(new URL(import.meta.url).pathname);
// (The programs here have no literals that are freed: the linker isn't there to say where those are.)
const audit = with_audit
	? `#define FAST_AUDIT 1
#define NOMEN_TRACE_RUNTIME 1
${fs.readFileSync(path.join(here, "trace.c"), "utf8")}
${fs.readFileSync(path.join(here, "audit.c"), "utf8").replaceAll("#define AUDIT_LIT_BOUNDS 1", "")}
#define malloc(size) nomen_malloc_wrap(size)
#define calloc(count, size) nomen_calloc_wrap(count, size)
#define realloc(at, size) nomen_realloc_wrap(at, size)
#define free(at) nomen_free_wrap(at)
#define strdup(text) nomen_strdup_wrap(text)
`
	: "";
const source = `#define _DARWIN_C_SOURCE 1
#define _GNU_SOURCE 1
${for_c ? "#define FAST_C 1" : ""}
#include <errno.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
typedef struct { char *ptr; long long len; } nomen_string;
#if defined(__linux__) && !defined(FAST_C)
// (That one is only in what a linker would add.)
extern int __cxa_atexit(void (*)(void *), void *, void *);
#define atexit(does) __cxa_atexit((void (*)(void *))(does), 0, 0)
#endif
#ifdef __linux__
// (What was printed before is still shown, as on macOS.)
#include <stdio.h>
#define abort() (fflush(0), (abort)())
#endif
${audit}
${fs.readFileSync(path.join(here, "tasks.c"), "utf8")}
${fs.readFileSync(path.join(here, "runtime.c"), "utf8")}
${with_native ? natives(path.join(here, "../../../core"), for_linux ? "linux" : "macos").c : ""}
${with_gui ? controls(path.join(here, "../../../core"), "") : ""}`;
const file = `${to}.${with_gui ? "m" : "c"}`;
fs.writeFileSync(file, source);
if (for_c) {
	execFileSync(cc, [...cc_flags, "-O2", "-g0", "-c", "-w", file, "-o", to], { stdio: "inherit" });
	process.exit(0);
}
execFileSync(
	cc,
	[
		...cc_flags,
		...`-O2 -c -w -femulated-tls -fno-stack-protector -fno-common -fno-unwind-tables -fno-asynchronous-unwind-tables ${
			for_linux
				? "-fPIC -fno-plt -fno-jump-tables -fno-merge-constants -ffixed-x18"
				: "-fno-objc-msgsend-selector-stubs"
		}`.split(" "),
		file,
		"-o",
		`${to}.o`,
	],
	{ stdio: "inherit" },
);

/** An object file as one piece of code and one of data, and what has to be filled in. */
export interface Image {
	code: Buffer;
	data: Buffer;
	zeros: number;
	imports: string[];
	exports: [string, number][];
	places: number[][];
}

function read_mach(o: Buffer): Image {
	const word = (at: number): number => o.readUInt32LE(at);
	const long = (at: number): number => Number(o.readBigUInt64LE(at));
	const text_at = (at: number, most: number): string => {
		let end = at;
		while (end < at + most && o[end]) end++;
		return o.toString("latin1", at, end);
	};
	const Part = { code: 0, data: 1, zeros: 2, bound: 3 };
	interface Section {
		name: string;
		from: number;
		size: number;
		file: number;
		relocs: number;
		count: number;
		part?: number;
		place: number;
	}
	const sections: Section[] = [];
	let symbols = 0;
	let strings = 0;
	let at = 32;
	const sizes = [0, 0, 0];
	const chunks: Buffer[][] = [[], []];
	for (let i = 0; i < word(16); i++) {
		if (word(at) === 0x19) {
			for (let k = 0; k < word(at + 64); k++) {
				const s = at + 72 + k * 80;
				const kind = word(s + 64) & 255;
				const [name, segment] = [text_at(s, 16), text_at(s + 16, 16)];
				const section: Section = {
					name,
					from: long(s + 32),
					size: long(s + 40),
					file: word(s + 48),
					relocs: word(s + 56),
					count: word(s + 60),
					place: 0,
				};
				sections.push(section);
				if (segment === "__LD" || name === "__eh_frame") continue;
				const part = kind === 1 ? Part.zeros : segment === "__TEXT" ? Part.code : Part.data;
				const align = Math.max(16, 1 << word(s + 52));
				const room = Math.ceil(sizes[part] / align) * align - sizes[part];
				section.part = part;
				section.place = sizes[part] + room;
				sizes[part] = section.place + section.size;
				if (part !== Part.zeros) {
					chunks[part].push(
						Buffer.alloc(room),
						o.subarray(section.file, section.file + section.size),
					);
				}
			}
		}
		if (word(at) === 2) {
			symbols = word(at + 8);
			strings = word(at + 16);
		}
		at += word(at + 4);
	}
	const code = Buffer.concat(chunks[0]);
	const data = Buffer.concat(chunks[1]);
	const imports: string[] = [];
	const exports: [string, number][] = [];
	const places: number[][] = [];
	const name_of = (n: number): string => {
		const from = strings + word(symbols + n * 16);
		return text_at(from, 400);
	};
	/** Which part something is in, and where: by its address in the object. */
	const place_of = (address: number): [Part, number] => {
		const s = sections.find(
			(it) =>
				it.part !== undefined && address >= it.from && address <= it.from + it.size && it.size,
		);
		if (!s) throw new Error(`nothing is at ${address}`);
		return [s.part!, s.place + address - s.from];
	};
	const symbol = (n: number): [Part, number] => {
		const kind = o[symbols + n * 16 + 4];
		const section = o[symbols + n * 16 + 5];
		if ((kind & 14) === 14) {
			const s = sections[section - 1];
			return [s.part!, s.place + long(symbols + n * 16 + 8) - s.from];
		}
		const name = name_of(n).slice(1);
		// (As the linker has it: where a section starts or ends.)
		const edge = /^ection\$(start|end)\$\w+\$(\w+)$/.exec(name);
		if (edge) {
			const s = sections.find((it) => it.name === edge[2])!;
			return [s.part!, s.place + (edge[1] === "end" ? s.size : 0)];
		}
		if (!imports.includes(name)) imports.push(name);
		return [Part.bound, imports.indexOf(name)];
	};
	for (const s of sections) {
		if (s.part === undefined) continue;
		let more = 0;
		for (let i = 0; i < s.count; i++) {
			const r = s.relocs + i * 8;
			const info = word(r + 4);
			const [value, kind] = [info & 0xffffff, info >>> 28];
			const here_ = s.place + word(r);
			if (kind === 10) {
				more = (value << 8) >> 8;
				continue;
			}
			if (!((info >>> 27) & 1) && kind !== 0) throw new Error("a place without a symbol");
			let [part, place] =
				(info >>> 27) & 1 ? symbol(value) : place_of(Number(data.readBigInt64LE(here_)));
			place += more;
			more = 0;
			if (kind === 0) {
				if ((info >>> 27) & 1) place += Number(data.readBigInt64LE(here_));
				places.push([here_, part === Part.bound ? 5 : 4, part, place]);
			} else if (kind === 2) {
				if (part === Part.code) {
					code.writeUInt32LE(
						((code.readUInt32LE(here_) & 0xfc000000) | (((place - here_) / 4) & 0x3ffffff)) >>> 0,
						here_,
					);
				} else places.push([here_, 1, part, place]);
			} else if (kind === 3) places.push([here_, 2, part, place]);
			else if (kind === 4) places.push([here_, 3, part, place]);
			else if (kind === 5 || kind === 6) {
				if (part !== Part.bound) throw new Error("a table entry for something of ours");
				places.push([here_, kind - 3, part, place]);
			} else throw new Error(`places of kind ${kind} aren't known`);
		}
	}
	for (let n = 0; n < (strings - symbols) / 16; n++) {
		const kind = o[symbols + n * 16 + 4];
		if ((kind & 0xe0) === 0 && kind & 1 && (kind & 14) === 14) {
			const [part, place] = symbol(n);
			if (part === Part.code) exports.push([name_of(n).slice(1), place]);
		}
	}
	return { code, data, zeros: sizes[2], imports, exports, places };
}

const object = fs.readFileSync(`${to}.o`);
const { code, data, zeros, imports, exports, places } = for_linux
	? read_elf(object)
	: read_mach(object);
const names = exports.map(([name]) => name).join("") + imports.join("");
const words = (list: number[]): Buffer => {
	const out = Buffer.alloc(list.length * 4);
	list.forEach((n, i) => out.writeInt32LE(n | 0, i * 4));
	return out;
};
const pad = (b: Buffer): Buffer => Buffer.concat([b, Buffer.alloc((16 - (b.length % 16)) % 16)]);
const [c, d] = [pad(code), pad(data)];
fs.writeFileSync(
	to,
	Buffer.concat([
		Buffer.from("NRT1"),
		words([c.length, d.length, zeros, imports.length, exports.length, places.length, names.length]),
		c,
		d,
		words(places.flat()),
		words(exports.flatMap(([name, place]) => [name.length, place])),
		words(imports.map((name) => name.length)),
		Buffer.from(names),
	]),
);
console.log(
	`runtime: ${c.length} code, ${d.length} data, ${zeros} zeros, ${imports.length} imports, ${exports.length} exports, ${places.length} places`,
);
