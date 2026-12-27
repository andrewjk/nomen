import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import build, { default_platform } from "../../src/build.ts";
import { postprocess_macos } from "../../src/build_common/postprocess_macos.ts";
import built_in_types from "../../src/built_in_types.ts";
import { C_SEMANTICS_FLAGS } from "../../src/c_flags.ts";
import { type Library } from "../../src/lib.ts";
import type BaseNode from "../../src/nodes/BaseNode.ts";
import { child_nodes } from "../../src/nodes/child_nodes.ts";
import type ExtendNode from "../../src/nodes/ExtendNode.ts";
import type StructNode from "../../src/nodes/StructNode.ts";
import parse from "../../src/parse.ts";

const execFile_async = promisify(execFile);

/** Bump when the canonical program or the cache layout changes. */
const CACHE_VERSION = "2";

/**
 * What a test compile needs from the precompiled System object (the shared
 * system TU of `nomen test`'s split builds — see test.ts's use of the
 * names). Plain data so it can cross a worker postMessage.
 */
export interface SystemCompile {
	arch: "c" | "aarch64";
	dir: string;
	/** The compiled system object (system.o / system_a64.o). */
	obj: string;
	/** aarch64: the C-bodies companion object, when the system TU emitted one. */
	companion?: string;
	/** C: system.h — the typedefs/prototypes the user TU includes. */
	header?: string;
	/** Structs the system object defines (C: the typedefs in system.h); the
	 *  user TU emits every other one. */
	struct_names?: string[];
	/** aarch64: functions the system object exports (`_name` / `name`). */
	fn_names?: string[];
	weak_runtime_defined: boolean;
}

export type SystemObject = SystemCompile;

interface SystemState {
	struct_names?: string[];
	fn_names?: string[];
	weak_runtime_defined?: boolean;
	companion?: boolean;
}

/**
 * A stable identity for the running compiler: its package version plus, in a
 * source checkout, the content of `src/` (so a compiler edit invalidates the
 * cached System object, as it does the library scan cache). NOMEN_CACHE_SALT
 * forces a fresh generation too (cold-run timing, like test/build_cache.ts).
 */
let compiler_identity_cache: string | null = null;
function compiler_identity(): string {
	if (compiler_identity_cache !== null) return compiler_identity_cache;
	const h = crypto.createHash("sha256");
	try {
		const here = path.dirname(fileURLToPath(import.meta.url));
		const pkg = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8"));
		h.update(String(pkg.version ?? ""));
		const src = path.resolve(here, "..", "..", "src");
		if (fs.existsSync(path.join(src, "check.ts"))) {
			const files: string[] = [];
			const walk = (dir: string): void => {
				for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
					const full = path.join(dir, entry.name);
					if (entry.isDirectory()) walk(full);
					else if (entry.name.endsWith(".ts")) files.push(full);
				}
			};
			walk(src);
			files.sort();
			for (const file of files) {
				h.update(path.relative(src, file));
				h.update(fs.readFileSync(file));
			}
		}
	} catch {
		// A missing package.json/src is not fatal: the key still includes
		// the library hash and the target flags.
	}
	h.update(process.env.NOMEN_CACHE_SALT ?? "");
	compiler_identity_cache = h.digest("hex").slice(0, 16);
	return compiler_identity_cache;
}

function hash_of(...parts: string[]): string {
	return crypto.createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 16);
}

function system_cache_dir(
	library: Library,
	arch: string,
	audit: boolean,
	release: boolean,
	platform: string,
): string {
	const lib_hash = crypto.createHash("sha256").update(library.source).digest("hex").slice(0, 16);
	const key = hash_of(
		CACHE_VERSION,
		lib_hash,
		compiler_identity(),
		platform,
		arch,
		audit ? "audit" : "plain",
		release ? "release" : "debug",
		process.platform,
		process.arch,
	);
	return path.join(os.tmpdir(), "nomen-cache", `syslib-${key}`);
}

/**
 * The canonical program that pulls the ENTIRE non-GUI System library into one
 * system TU (mirrors test/system_lib.ts's canonical_program): names every
 * non-generic System type and instantiates the common System generics, so any
 * test program can link the one precompiled object for its System subset.
 */
function canonical_program(library: Library): string {
	const primitives = new Set<string>(built_in_types);
	const types = Array.from(library.types.entries())
		.filter(([, entry]) => !String(entry.path).includes("Controls"))
		.map(([name]) => name)
		.filter((name) => !primitives.has(name));
	const decls = types.map((t) => `\tvar int ${t} = 0`);
	const has = (name: string) => library.types.has(name);
	for (const g of ["List", "Array"]) {
		if (!has(g)) continue;
		for (const e of ["int", "string", "char", "uint"]) {
			decls.push(`\tvar ${g}<${e}> _${g}_${e} = ${g}<${e}>()`);
		}
	}
	for (const g of ["Set", "Tree", "LinkedList", "Graph"]) {
		if (!has(g)) continue;
		decls.push(`\tvar ${g}<int> _${g}_int = ${g}<int>()`);
	}
	for (const k of ["int", "string"]) {
		if (!has("Map")) continue;
		for (const v of ["int", "string"]) {
			decls.push(`\tvar Map<${k},${v}> _map_${k}_${v} = Map<${k},${v}>()`);
		}
	}
	if (library.functions?.has("range_array")) decls.push(`\tconst _range_link = 0 .. 1`);

	const namespaces = new Set<string>();
	const system_root = path.resolve(library.dir, "System");
	for (const [, entry] of library.types) {
		if (entry.path.includes("Controls")) continue;
		const rel = path.dirname(path.relative(system_root, entry.path));
		if (rel && rel !== "." && !rel.startsWith("..") && !path.isAbsolute(rel)) {
			namespaces.add(rel.split(path.sep).join("::"));
		}
	}
	const imports = [
		"System",
		...Array.from(namespaces)
			.sort()
			.map((ns) => `System::${ns}`),
	]
		.map((n) => `import ${n}`)
		.join("\n");
	return `${imports}\npub func main = () {\n${decls.join("\n")}\n}\n`;
}

function read_system_object(dir: string, arch: "c" | "aarch64"): SystemObject | undefined {
	try {
		const state = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")) as SystemState;
		const obj = path.join(dir, arch === "c" ? "system.o" : "system_a64.o");
		if (!fs.existsSync(obj)) return undefined;
		const companion = state.companion ? path.join(dir, "system_companion.o") : undefined;
		if (companion && !fs.existsSync(companion)) return undefined;
		const header = arch === "c" ? path.join(dir, "system.h") : undefined;
		if (header && !fs.existsSync(header)) return undefined;
		return {
			arch,
			dir,
			obj,
			companion,
			header,
			struct_names: state.struct_names,
			fn_names: state.fn_names,
			weak_runtime_defined: !!state.weak_runtime_defined,
		};
	} catch {
		return undefined;
	}
}

/** The already-cached System object for this configuration, if any (no build). */
export function cached_system_object(opts: {
	library: Library;
	arch: "c" | "aarch64";
	audit: boolean;
	release: boolean;
	platform?: string;
}): SystemObject | undefined {
	const platform = opts.platform ?? default_platform();
	const dir = system_cache_dir(opts.library, opts.arch, opts.audit, opts.release, platform);
	return read_system_object(dir, opts.arch);
}

/**
 * Build (or reuse the cached) precompiled System object for `nomen test`.
 * Returns undefined when the canonical System build fails — the caller then
 * falls back to compiling each test file as a whole single TU.
 */
export async function ensure_system_object(opts: {
	library: Library;
	arch: "c" | "aarch64";
	audit: boolean;
	release: boolean;
	platform?: string;
}): Promise<SystemObject | undefined> {
	const platform = opts.platform ?? default_platform();
	const dir = system_cache_dir(opts.library, opts.arch, opts.audit, opts.release, platform);
	const cached = read_system_object(dir, opts.arch);
	if (cached) return cached;
	const tmp = `${dir}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
	try {
		fs.mkdirSync(tmp, { recursive: true });
		const source = canonical_program(opts.library);
		const parsed = parse(source, opts.library, undefined, { arch: opts.arch, platform });
		if (parsed.errors.length) return undefined;
		const built = build(parsed.root, {
			arch: opts.arch,
			platform,
			audit: opts.audit,
			optimize: opts.release,
			emit_mode: "system",
		});
		if (built.errors && built.errors.length) return undefined;
		const state: SystemState = { weak_runtime_defined: !!built.weak_runtime_defined };
		const opt_flags = opts.release ? ["-O3"] : [];
		if (opts.arch === "c") {
			const structs = new Set<string>();
			for (const m of (built.headers ?? "").matchAll(/^typedef struct (\w+)/gm)) structs.add(m[1]);
			for (const m of built.code.matchAll(/^typedef struct (\w+)/gm)) structs.add(m[1]);
			for (const t of built_in_types) structs.add(t);
			state.struct_names = [...structs];
			fs.writeFileSync(path.join(tmp, "system.h"), built.headers ?? "");
			// The generated C TU includes "main.h" for its own declarations.
			fs.writeFileSync(path.join(tmp, "main.h"), built.headers ?? "");
			const src = path.join(tmp, process.platform === "darwin" ? "system.m" : "system.c");
			fs.writeFileSync(src, built.code);
			await execFile_async(
				"clang",
				[...C_SEMANTICS_FLAGS, ...opt_flags, "-c", src, "-o", path.join(tmp, "system.o")],
				{ maxBuffer: 32 * 1024 * 1024 },
			);
		} else {
			state.fn_names = Array.from(built.code.matchAll(/^\.globl _([A-Za-z_]\w*)$/gm)).map(
				(m) => m[1],
			);
			state.struct_names = built.emitted_struct_names;
			const asm = postprocess_macos(built.code, opts.audit, "aarch64");
			const asm_path = path.join(tmp, "system.s");
			fs.writeFileSync(asm_path, asm);
			await execFile_async(
				"clang",
				["-c", "-x", "assembler", asm_path, "-o", path.join(tmp, "system_a64.o")],
				{ maxBuffer: 32 * 1024 * 1024 },
			);
			if (built.companion && built.companion.trim().length > 0) {
				const comp = path.join(
					tmp,
					process.platform === "darwin" ? "system_companion.m" : "system_companion.c",
				);
				fs.writeFileSync(comp, built.companion);
				await execFile_async(
					"clang",
					[
						...C_SEMANTICS_FLAGS,
						...opt_flags,
						"-c",
						comp,
						"-o",
						path.join(tmp, "system_companion.o"),
					],
					{ maxBuffer: 32 * 1024 * 1024 },
				);
				state.companion = true;
			}
		}
		fs.writeFileSync(path.join(tmp, "state.json"), JSON.stringify(state));
		fs.mkdirSync(path.dirname(dir), { recursive: true });
		try {
			fs.renameSync(tmp, dir);
		} catch {
			// Another process won the race, or a stale dir blocked the rename.
			const existing = read_system_object(dir, opts.arch);
			if (existing) {
				fs.rmSync(tmp, { recursive: true, force: true });
				return existing;
			}
			fs.rmSync(dir, { recursive: true, force: true });
			try {
				fs.renameSync(tmp, dir);
			} catch {
				fs.rmSync(tmp, { recursive: true, force: true });
				return read_system_object(dir, opts.arch);
			}
		}
		return read_system_object(dir, opts.arch);
	} catch {
		fs.rmSync(tmp, { recursive: true, force: true });
		return undefined;
	}
}

/**
 * Whether the program declares a type whose name is also a System library
 * type (`struct File`, a local `struct List`, …). The precompiled System
 * object already defines those, so such programs must build as a single TU
 * (both objects would define the same symbols). Mirrors
 * test/build_and_check_output.ts's shadows_system, against the CLI's library.
 */
export function shadows_system(root: BaseNode, library: Library | undefined): boolean {
	if (!library) return false;
	const visit = (node: BaseNode | undefined | null): boolean => {
		if (!node || typeof node !== "object") return false;
		const nt = node.node_type;
		if (
			(nt === "struct" || nt === "trait" || nt === "enum" || nt === "bitset") &&
			!(node as { is_library?: boolean }).is_library &&
			library.types.has((node as unknown as { name: string }).name)
		) {
			return true;
		}
		// A trait an `extend` adds to a library type belongs in its trait table.
		const extend = node as unknown as ExtendNode;
		if (
			node.node_type === "extend" &&
			extend.traits.length &&
			(extend.scope as StructNode | undefined)?.is_library
		) {
			return true;
		}
		for (const child of child_nodes(node)) if (visit(child)) return true;
		return false;
	};
	for (const stmt of (root as unknown as { statements?: BaseNode[] }).statements ?? []) {
		if (visit(stmt)) return true;
	}
	return false;
}
