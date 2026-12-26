import fs from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import { build_needs_objc, default_platform } from "../../src/build";
import { build_program, parse_program } from "../../src/compile_program";
import { get_library } from "../../src/lib";
import type ParseResult from "../../src/types/ParseResult";
import check_output from "../check_output";
import { load_system_fn_names, load_system_struct_names, require_system_lib } from "../system_lib";
const lib = get_library(path.resolve(import.meta.dirname, "../../core"));

export function read_bench(name: string): string {
	return fs.readFileSync(
		path.resolve(import.meta.dirname, `../../bench/nomen/${name}.nm`),
		"utf-8",
	);
}

/**
 * Benchmarks link the precompiled system object on both backends (C + aarch64).
 */
async function bench_options(source: string, parsed: ParseResult, arch: "aarch64" | "c") {
	const options = { arch, audit: true };
	// Not FRESH (stale object from a library edit the prebuild worker never
	// rebuilt) is treated like MISSING: single TU — pairing a stale system.o
	// with a fresh user TU is the struct-layout-crash hazard.
	const split =
		!build_needs_objc(parsed.root, default_platform()) && require_system_lib(arch, true);
	const { result } = build_program(
		parsed,
		source,
		lib,
		undefined,
		{ arch },
		split
			? { ...options, emit_mode: "user", system_struct_names: load_system_struct_names() }
			: options,
	);
	if (!result) throw new Error("the benchmark does not compile with the whole library checked");
	return {
		result,
		check_opts: { ...options, system_lib: split, system_fn_names: load_system_fn_names() },
	};
}

export async function build_and_check_bench(name: string, expected: string) {
	const source = read_bench(name);
	for (const arch of ["aarch64", "c"] as const) {
		// Per-target parse: the `#if META.arch` fold selects raw arms at
		// check time (stage 5), so each backend's build needs its own tree.
		const parsed = parse_program(source, lib, undefined, { arch });
		expect(parsed.errors).toEqual([]);
		const { result, check_opts } = await bench_options(source, parsed, arch);
		await check_output(`${name}_${arch}`, result, expected, check_opts);
	}
}

// Like build_and_check_bench, but runs the program with command-line
// arguments (e.g. a benchmark size argument). `args` is part of the output
// cache key via check_output.
export async function build_and_check_bench_args(name: string, expected: string, args: string[]) {
	const source = read_bench(name);
	for (const arch of ["aarch64", "c"] as const) {
		// Per-target parse (stage 5: raw arms fold at check time).
		const parsed = parse_program(source, lib, undefined, { arch });
		expect(parsed.errors).toEqual([]);
		const { result, check_opts } = await bench_options(source, parsed, arch);
		await check_output(`${name}_${args.join("_")}_${arch}`, result, expected, {
			...check_opts,
			args,
		});
	}
}

// Like build_and_check_bench, but stages one or more input files into the
// executable's working directory first. `files` maps a project-relative source
// path to the relative path the binary expects (relative to its CWD).
// `variant` gives the output folder a distinct suffix when the same benchmark
// is checked with different staged inputs (check_output caches stdout per
// folder, keyed by the generated code alone).
export async function build_and_check_bench_with_files(
	name: string,
	expected: string,
	files: Record<string, string>,
	variant?: string,
) {
	const source = read_bench(name);
	const check_name = `${name}${variant ? `_${variant}` : ""}`;
	for (const arch of ["aarch64", "c"] as const) {
		// Per-target parse (stage 5: raw arms fold at check time).
		const parsed = parse_program(source, lib, undefined, { arch });
		expect(parsed.errors).toEqual([]);
		const folder = path.resolve(".", "test", "out", arch, `${check_name}_${arch}`);
		for (const [src, target] of Object.entries(files)) {
			const dest = path.join(folder, target);
			fs.mkdirSync(path.dirname(dest), { recursive: true });
			fs.copyFileSync(path.resolve(import.meta.dirname, `../../bench/${src}`), dest);
		}
		const { result, check_opts } = await bench_options(source, parsed, arch);
		await check_output(`${check_name}_${arch}`, result, expected, check_opts);
	}
}
