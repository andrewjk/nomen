import { exec } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import util from "node:util";

import build from "../src/build";
import built_in_types from "../src/built_in_types";
import { C_SEMANTICS_FLAGS_STR } from "../src/c_flags";
import { build_library, get_library } from "../src/lib";
import type FunctionNode from "../src/nodes/FunctionNode";
import RootNode from "../src/nodes/RootNode";
import parse from "../src/parse";
import { compiler_source_hash } from "./build_cache";
import { postprocess_macos } from "./postprocess";

const execPromise = util.promisify(exec);

/**
 * The precompiled System translation units, one per backend. Built ONCE (in a
 * vitest globalSetup, before any test) and linked into every non-GUI test, so
 * no test ever recompiles the System library — the per-test recompile of
 * inlined System source was what blew past the 5s timeout whenever a codegen
 * change invalidated the per-test output cache.
 *
 * Rebuilt only when its inputs change: the System library source
 * (`core/System/**`) or the generated system TU (a compiler codegen change
 * that affects System output). Either way it's a single `clang -c`, paid once
 * outside every per-test timeout.
 */
export const SYSTEM_LIB_DIR = path.resolve("test/out/system_lib");

let system_lib_dir = SYSTEM_LIB_DIR;

/** Point this process at another copy of the prebuilt library, for the tests
 *  that damage it. Returns the folder that was in use. */
export function set_system_lib_dir(dir: string): string {
	const previous = system_lib_dir;
	system_lib_dir = dir;
	return previous;
}

/**
 * One system object per AUDIT MODE. A build's two halves must agree: the
 * audit mode decides whether the generated code calls the audit runtime's
 * wrappers or libc's malloc/free directly, and the object is linked into user
 * TUs built either way. Mixing them means the same allocation is allocated by
 * one allocator and freed by the other — the audit counter counts blocks the
 * program never reclaims (and vice versa), so the LEAK number drifts away
 * from the allocator's real state, and the runtime cannot tell a correct free
 * from an invalid one. So `system.o` is the audited variant and
 * `system_plain.o` the plain one; tests pick by their own audit flag.
 */
export function system_paths(arch: "c" | "aarch64", audit: boolean, gui = false) {
	// The GUI variant (see canonical_program) lives in its own directory.
	const dir = path.join(system_lib_dir, `${arch === "c" ? "c" : "aarch64"}${gui ? "_gui" : ""}`);
	const suffix = audit ? "" : "_plain";
	return {
		// Struct names (C) / exported function names (aarch64) of the object
		// (one file per variant directory; both audit modes emit the same).
		names: path.join(dir, "names.json"),
		obj: path.join(dir, `system${suffix}.o`),
		hash: path.join(dir, `.hash${suffix}`),
		// The System library SOURCE hash the object was built from (the
		// freshness gate's marker — see system_lib_fresh).
		libhash: path.join(dir, `.libhash${suffix}`),
		// The OBJECT ARTIFACT's content hash recorded at build time (see
		// object_content_hash). The other markers validate the INPUTS (library
		// source, generated code) — this one validates the object file itself,
		// so an object compiled from different text (a git-restore desync, a
		// failed/abandoned build the markers outlived) is detected instead of
		// blessed.
		objhash: path.join(dir, `.objhash${suffix}`),
		src:
			arch === "c"
				? // In a folder of its own: its `main.h` sits beside it, and the
					// variants build at the same time.
					path.join(
						dir,
						audit ? "src" : "src_plain",
						`system${process.platform === "darwin" ? ".m" : ".c"}`,
					)
				: path.join(dir, `system${suffix}.s`),
		h: path.join(dir, `system${suffix}.h`),
		// aarch64-only (the C system TU has no companion); unused for "c".
		companion: path.join(dir, `system${suffix}_companion.o`),
		companion_src: path.join(dir, `system${suffix}_companion.m`),
	};
}

/**
 * Content hash of the LINKABLE system artifacts for a variant — the object
 * itself plus, for aarch64, its companion object (the pair is linked
 * together and must come from the same build), and for C the staged header
 * (the user TU's struct layouts must match the object's). Returns null when
 * any artifact is missing. Memoized on (mtimeMs, size) of each file: warm
 * runs call this per test (the freshness gate) and re-hashing ~400KB
 * thousands of times would dominate them, while a rebuild swaps the files
 * (new mtimes) and must re-validate.
 */
const object_hash_memo = new Map<string, string>();
export function object_content_hash(
	arch: "c" | "aarch64",
	audit: boolean,
	gui = false,
): string | null {
	const paths = system_paths(arch, audit, gui);
	const files = [paths.obj];
	// The companion joins only when present: a variant whose build emitted no
	// use_c bodies has none, and its absence must not read as a missing
	// artifact (when it DOES exist it is part of the pair — stale bytes there
	// change the hash and fail the match).
	if (arch === "aarch64" && fs.existsSync(paths.companion)) files.push(paths.companion);
	if (arch === "c") files.push(paths.h);
	const stats: fs.Stats[] = [];
	for (const file of files) {
		try {
			stats.push(fs.statSync(file));
		} catch {
			return null;
		}
	}
	const key = `${arch}:${audit}:${gui}:${stats.map((s) => `${s.mtimeMs}:${s.size}`).join("|")}`;
	const memoed = object_hash_memo.get(key);
	if (memoed !== undefined) return memoed;
	try {
		const h = crypto.createHash("sha256");
		for (const file of files) h.update(fs.readFileSync(file));
		const digest = h.digest("hex").slice(0, 16);
		object_hash_memo.set(key, digest);
		return digest;
	} catch {
		return null;
	}
}

/** Whether the on-disk artifacts match the object-content hash recorded at
 *  build time. A missing recording (first run after this gate lands, or a
 *  git restore that brought back markers without objects) reads as NOT
 *  matching: the artifact is then rebuilt (or the split falls back to
 *  single-TU) instead of silently linked. */
function object_hash_matches(arch: "c" | "aarch64", audit: boolean, gui = false): boolean {
	const paths = system_paths(arch, audit, gui);
	let recorded: string;
	try {
		recorded = fs.readFileSync(paths.objhash, "utf8");
	} catch {
		return false;
	}
	const actual = object_content_hash(arch, audit, gui);
	return actual !== null && actual === recorded;
}

/** Record the build-time content hash of the linkable artifacts. Called only
 *  after a successful (re)build, so the recording always describes the bytes
 *  just written. Atomic rename: concurrent workers read this for the
 *  freshness gate at any moment. */
function write_objhash(arch: "c" | "aarch64", audit: boolean, gui = false): void {
	const digest = object_content_hash(arch, audit, gui);
	if (digest === null) return;
	const file = system_paths(arch, audit, gui).objhash;
	const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
	fs.writeFileSync(tmp, digest);
	fs.renameSync(tmp, file);
}

// C backend (audited — the default variant)
export const SYSTEM_OBJ = path.join(SYSTEM_LIB_DIR, "c", "system.o");
export const SYSTEM_H = path.join(SYSTEM_LIB_DIR, "c", "system.h");
export const SYSTEM_HASH = path.join(SYSTEM_LIB_DIR, "c", ".hash");
/** Struct names defined in system.o (C). Test builds emit any struct NOT in
 *  this set into the user TU, so a generic/tuple the canonical didn't
 *  instantiate (e.g. `Buffer<float>`, `_Tuple_int_string_bool`) is generated
 *  per-test instead of left undefined. */
export const SYSTEM_NAMES = path.join(SYSTEM_LIB_DIR, "c", "names.json");
// aarch64 backend
export const SYSTEM_OBJ_A64 = path.join(SYSTEM_LIB_DIR, "aarch64", "system.o");
/** The aarch64 system object's companion (C bodies of `aarch64_use_c` library
 *  functions, e.g. Net/Tcp's socket helpers). Linked next to system.o —
 *  the runtime is NOT here, so the user companion stays the single copy. */
export const SYSTEM_COMPANION_A64 = path.join(SYSTEM_LIB_DIR, "aarch64", "system_companion.o");
export const SYSTEM_HASH_A64 = path.join(SYSTEM_LIB_DIR, "aarch64", ".hash");
/** Function names exported by the aarch64 system object. The user TU's
 *  references to these are rewritten to the `_name` alias (Mach-O convention). */
export const SYSTEM_NAMES_A64 = path.join(SYSTEM_LIB_DIR, "aarch64", "names.json");

/** Load the struct names in the prebuilt C system.o (empty if not built). */
export function load_system_struct_names(gui = false): Set<string> {
	try {
		const file = system_paths("c", true, gui).names;
		return new Set(JSON.parse(fs.readFileSync(file, "utf8")) as string[]);
	} catch {
		return new Set();
	}
}

/** Load the function names exported by the prebuilt aarch64 system.o. */
export function load_system_fn_names(gui = false): string[] {
	try {
		return JSON.parse(
			fs.readFileSync(system_paths("aarch64", true, gui).names, "utf8"),
		) as string[];
	} catch {
		return [];
	}
}

/**
 * The System library SOURCE's hash, computed the same way
 * `ensure_system_lib` records it. Uses `build_library` (a fresh read of every
 * core file) rather than `get_library` — the latter's per-process cache would
 * freeze a snapshot taken before a library edit, defeating the freshness
 * gate. Memoized per process: within one suite run the library state is
 * fixed, and re-reading all of core/ per test would dominate warm runs.
 */
let memoized_lib_source_hash: string | null = null;
export function current_lib_source_hash(): string {
	if (memoized_lib_source_hash === null) {
		const lib = build_library(path.resolve("core"));
		memoized_lib_source_hash = crypto
			.createHash("sha256")
			.update(lib.source)
			.digest("hex")
			.slice(0, 16);
	}
	return memoized_lib_source_hash;
}

/**
 * Whether the prebuilt system object may be LINKED into a fresh user TU:
 * the object exists AND the recorded library-source hash matches the CURRENT
 * System library source AND the object artifacts on disk match the content
 * hash recorded when they were built. The split-build contract is that
 * system.o and the user TU were produced from the same library state —
 * pairing a STALE object (a library edit the prebuild worker never rebuilt:
 * failed worker, watch session) with a fresh user TU is the struct-layout-
 * crash hazard, and the source-side markers alone cannot see an object that
 * was compiled from different text than the markers record (the natural
 * `git checkout core ... test/out` cleanup restores markers but not the
 * untracked objects). A not-fresh object is treated exactly like a missing
 * one: it must not be linked (require_system_lib makes that an error).
 */
export function system_lib_fresh(arch: "c" | "aarch64", audit: boolean, gui = false): boolean {
	const paths = system_paths(arch, audit, gui);
	if (!fs.existsSync(paths.obj)) return false;
	if (!fs.existsSync(paths.hash)) return false;
	if (!fs.existsSync(paths.libhash)) return false;
	if (!object_hash_matches(arch, audit, gui)) return false;
	try {
		return fs.readFileSync(paths.libhash, "utf8") === current_lib_source_hash();
	} catch {
		return false;
	}
}

/**
 * Whether a test links the prebuilt object, which globalSetup has built: an
 * unusable one is an error. Compiling the library into the test instead passes,
 * so a broken prebuild once made every run minutes slower for days unnoticed.
 */
export function require_system_lib(arch: "c" | "aarch64", audit: boolean, gui = false): boolean {
	// The GUI variant needs Apple's frameworks, and only the audited one is
	// built: the few GUI tests without auditing compile the library themselves.
	if (gui && (process.platform !== "darwin" || !audit)) return false;
	if (system_lib_fresh(arch, audit, gui)) return true;
	throw new Error(
		`[system_lib] the prebuilt ${arch}${gui ? " GUI" : ""} library is missing or out of date ` +
			`(${system_paths(arch, audit, gui).obj}). If core/ changed during the run, run it again.`,
	);
}

/**
 * Build the canonical program that pulls the ENTIRE non-GUI System library
 * into one system TU.
 *
 * Two mechanisms (both feed `resolve_linked_types`, which pulls any library
 * type whose name appears as a token, plus its deps):
 *  1. Name every non-GUI System type (`var int <Type> = 0`) — pulls all
 *     non-generic System code (Console, int_to_string, File, …).
 *  2. Instantiate every System generic with the common primitive element
 *     types — pulls those monomorphizations (`List<int>`, `Map<string,int>`,
 *     …) into the system TU so any test using them links the prebuilt object.
 *
 * GUI types (core/System/Controls, ObjC/Cocoa) are excluded unless `gui`:
 * they need the ObjC frameworks, so linking them into every program would
 * pull AppKit into every test. The GUI variant (`gui`) is a superset —
 * everything plus Controls — linked only into GUI programs, with the
 * frameworks; it spares each GUI test the aarch64 optimizer's pass over the
 * whole Controls library (~25 s a test).
 */
export function canonical_program(gui = false): string {
	const lib = get_library(path.resolve("core"));

	// Primitive type names can't be declared as identifiers (they'd collide
	// with the type keyword); they're pulled in via parse.ts BASE_TYPES.
	const primitives = new Set<string>(built_in_types);
	const types = (Array.from(lib.types.entries()) as [string, { path?: string }][])
		// GUI types (Controls, ObjC/Cocoa) are excluded: they need the ObjC
		// frameworks, which cannot live in the precompiled aarch64 system
		// object. They compile in the user TU instead. Net/Tcp's
		// `aarch64_use_c` bodies ride in the system companion object (linked
		// next to system.o by check_output), so Tcp IS canonical.
		.filter(([, entry]) => gui || !String(entry.path).includes("Controls"))
		.map(([name]) => name)
		.filter((name) => !primitives.has(name));
	const decls = types.map((t) => `\tvar int ${t} = 0`);

	// List/Array handle string elements; the index-buffered containers
	// (Set/Tree/LinkedList/Graph) are instantiated with int only — their
	// Buffer accessors are codegen-named `_int`, so a string element type
	// would mismatch. (Any combo not here is emitted in the user TU.)
	for (const g of ["List", "Array"]) {
		for (const e of ["int", "string", "char", "uint"])
			decls.push(`\tvar ${g}<${e}> _${g}_${e} = ${g}<${e}>()`);
	}
	for (const g of ["Set", "Tree", "LinkedList", "Graph"]) {
		decls.push(`\tvar ${g}<int> _${g}_int = ${g}<int>()`);
	}
	for (const k of ["int", "string"]) {
		for (const v of ["int", "string"])
			decls.push(`\tvar Map<${k},${v}> _map_${k}_${v} = Map<${k},${v}>()`);
	}

	// A range token links Range.nm (`range_array`, which runtime-bound
	// ranges lower to at check time — see parse.ts's link scan).
	decls.push(`\tconst _range_link = 0 .. 1`);

	// The program names types from every non-GUI namespace, so it must import
	// each of them (docs/SCOPING.md): `import System` alone grants only the
	// System root's own names — IO/Text types need their namespace
	// imports, exactly like any other consumer.
	const namespaces = new Set<string>();
	const system_root = path.resolve(lib.dir, "System");
	for (const [, entry] of lib.types) {
		if (!gui && entry.path.includes("Controls")) continue;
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

	const source = `${imports}\npub func main = () {\n${decls.join("\n")}\n}\n`;
	return source;
}

function hash_of(...parts: string[]): string {
	const h = crypto.createHash("sha256");
	for (const p of parts) h.update(p);
	return h.digest("hex").slice(0, 16);
}

/**
 * Content hash of the harness files that shape the prebuilt system TU (the
 * canonical program builder, the postprocessor, and this module's build
 * logic). Compiler sources are hashed separately; the library is hashed by
 * `current_lib_source_hash`. Together these are the build's INPUTS — a
 * matching hash means the recorded objects are current and the canonical
 * program does not need to be built at all.
 */
let prebuild_harness_hash_cache: string | null = null;
function prebuild_harness_hash(): string {
	if (prebuild_harness_hash_cache !== null) return prebuild_harness_hash_cache;
	const here = import.meta.dirname;
	const files = ["system_lib.ts", "system_lib_worker.ts", "postprocess.ts"].map((f) =>
		path.join(here, f),
	);
	const h = crypto.createHash("sha256");
	for (const f of files) {
		h.update(path.basename(f));
		try {
			h.update(fs.readFileSync(f));
		} catch {
			h.update("<missing>");
		}
	}
	prebuild_harness_hash_cache = h.digest("hex").slice(0, 16);
	return prebuild_harness_hash_cache;
}

interface PrebuildState {
	input_hash: string;
	/** The aarch64 build produced a companion object that must be linked. */
	companion?: boolean;
}

function state_path(paths: ReturnType<typeof system_paths>): string {
	return `${paths.hash}.state`;
}

function read_state(paths: ReturnType<typeof system_paths>): PrebuildState | undefined {
	try {
		return JSON.parse(fs.readFileSync(state_path(paths), "utf8")) as PrebuildState;
	} catch {
		return undefined;
	}
}

function write_state(paths: ReturnType<typeof system_paths>, state: PrebuildState): void {
	const target = state_path(paths);
	const tmp = `${target}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
	fs.writeFileSync(tmp, JSON.stringify(state));
	fs.renameSync(tmp, target);
}

/**
 * Parse + check the canonical program on a fresh AST. Cheap defensive
 * isolation: `build()` no longer mutates the AST it's given (allocations are
 * deduped via `status.emitted_allocations` instead of cleared, and the
 * aarch64 label counters are reset per build), so reusing one AST across
 * backends would also be sound — but a fresh parse per backend keeps each
 * build independent regardless of future codegen changes.
 */
function parse_canonical(source: string, arch: string): RootNode {
	const lib = get_library(path.resolve("core"));
	// The check folds `#if META.arch` pragmas — which, since stage 5, carry
	// every raw block's target selection — so the parse MUST check with the
	// same target its build will use (the stage-1 contract; the tag era
	// selected raws at build time and never needed this).
	const parsed = parse(source, lib, undefined, { arch });
	if (parsed.errors.length) {
		throw new Error(
			`canonical System program failed to parse/check:\n${parsed.errors.map((e) => e.message).join("\n")}`,
		);
	}
	// Every body must have been checked: only generic instances' methods that
	// nothing calls may be skipped.
	const unchecked = (parsed.root.statements as { functions?: FunctionNode[] }[])
		.flatMap((s) => s.functions ?? [])
		.filter((f) => f.body_skipped && !f.checked_on_demand);
	if (unchecked.length) {
		throw new Error(
			`canonical System program left bodies unchecked: ${unchecked.map((f) => f.name).join(", ")}`,
		);
	}
	return parsed.root;
}

/**
 * Build system.o for both backends if stale (or missing). Returns true if
 * anything (re)built. Idempotent and parallel-safe (atomic temp-then-rename).
 */
export async function ensure_system_lib(
	audit = true,
	gui = false,
	only?: "c" | "aarch64",
): Promise<boolean> {
	const lib_source_hash = current_lib_source_hash();
	const c_paths = system_paths("c", audit, gui);
	const a64_paths = system_paths("aarch64", audit, gui);

	// FAST PATH: the build's inputs are unchanged and both objects (plus the
	// derived name indexes) are current — skip parsing/checking/codegen of the
	// canonical program entirely. That build used to run on every suite
	// invocation just to recompute the output hash (~7s per backend/variant).
	const input_hash = hash_of(
		lib_source_hash,
		compiler_source_hash(),
		prebuild_harness_hash(),
		process.platform,
		String(audit),
		gui ? "gui" : "",
	);
	// Write the object's library-source marker (atomic temp-then-rename — a
	// test worker may read it for the freshness gate at any moment).
	const write_libhash = (paths: ReturnType<typeof system_paths>): void => {
		const tmp = `${paths.libhash}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
		fs.writeFileSync(tmp, lib_source_hash);
		fs.renameSync(tmp, paths.libhash);
	};
	// A WARM object was proven current by its recorded input hash, so blessing
	// its marker is safe; on a cold build the marker is written only after the
	// object lands. A failed build leaves the previous marker — stale on a
	// library edit, so the freshness gate (system_lib_fresh) stops pairing the
	// old object with fresh user TUs.
	const ensure_libhash = (paths: ReturnType<typeof system_paths>): void => {
		const present = fs.existsSync(paths.libhash) ? fs.readFileSync(paths.libhash, "utf8") : "";
		if (present !== lib_source_hash) write_libhash(paths);
	};

	const c_state = read_state(c_paths);
	const a64_state = read_state(a64_paths);
	const c_current =
		c_state?.input_hash === input_hash &&
		fs.existsSync(c_paths.obj) &&
		fs.existsSync(c_paths.h) &&
		fs.existsSync(c_paths.names) &&
		object_hash_matches("c", audit, gui);
	const a64_current =
		a64_state?.input_hash === input_hash &&
		fs.existsSync(a64_paths.obj) &&
		// A build that produced a companion must still have it (the user link
		// silently skips a missing companion).
		(!a64_state.companion || fs.existsSync(a64_paths.companion!)) &&
		fs.existsSync(a64_paths.names) &&
		object_hash_matches("aarch64", audit, gui);
	if (c_current) ensure_libhash(c_paths);
	if (a64_current) ensure_libhash(a64_paths);
	const build_c = only !== "aarch64" && !c_current;
	const build_a64 = only !== "c" && !a64_current;
	if (!build_c && !build_a64) return false;

	const source = canonical_program(gui);
	let rebuilt = false;
	const failures: string[] = [];
	const clang_failure = (arch: string, e: unknown): string => {
		const text = (e as { stderr?: string }).stderr || (e as Error).message;
		const lines = text.split("\n").filter((line) => /error/i.test(line));
		const shown = (lines.length > 0 ? lines : text.split("\n")).slice(0, 5).join("\n");
		return `the ${arch}${gui ? " GUI" : ""} library doesn't compile:\n${shown}`;
	};

	// Atomic rename: test workers read this file concurrently (it decides
	// what a user TU emits itself vs references from system.o), so a partial
	// write must never be observable.
	const write_names = (file: string, data: string): void => {
		const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
		fs.writeFileSync(tmp, data);
		fs.renameSync(tmp, file);
	};

	if (build_c) {
		// ---------- C backend ----------
		const built_c = build(parse_canonical(source, "c"), { arch: "c", audit, emit_mode: "system" });
		const c_struct_names = new Set<string>(
			(
				Array.from(
					(built_c.headers ?? "").matchAll(/^typedef struct (\w+)/gm),
				) as RegExpMatchArray[]
			)
				.map((m) => m[1])
				.concat(
					(Array.from(built_c.code.matchAll(/^typedef struct (\w+)/gm)) as RegExpMatchArray[]).map(
						(m) => m[1],
					),
				),
		);
		// Simple/primitive types (int, string, …) have no typedef but their methods
		// ARE in system.o — include them so the user TU doesn't re-emit e.g.
		// int_to_string and clash.
		for (const t of built_in_types) c_struct_names.add(t);
		fs.mkdirSync(path.dirname(c_paths.obj), { recursive: true });
		write_names(c_paths.names, JSON.stringify([...c_struct_names], null, "\t") + "\n");

		// The compile flags shape the object as much as the source does (a
		// pre-`-fwrapv` object must not be reused as warm), so they key the hash.
		const c_hash = hash_of(
			lib_source_hash,
			built_c.code,
			built_c.headers ?? "",
			"c",
			C_SEMANTICS_FLAGS_STR,
		);
		const c_warm =
			c_hash === (fs.existsSync(c_paths.hash) ? fs.readFileSync(c_paths.hash, "utf8") : "") &&
			fs.existsSync(c_paths.obj) &&
			fs.existsSync(c_paths.h) &&
			// The markers validate the build INPUTS; the object artifacts must also
			// match what was recorded when they were actually compiled (an
			// abandoned experiment or a `git checkout test/out` can leave
			// marker/object pairs that disagree — the untracked objects are never
			// restored alongside the tracked markers).
			object_hash_matches("c", audit, gui);
		if (c_warm) {
			// Record the input hash so the next invocation can take the fast path
			// without building the canonical program at all.
			write_state(c_paths, { input_hash });
			ensure_libhash(c_paths);
		} else {
			// The system TU's code does `#include "main.h"`, so stage its headers there.
			fs.mkdirSync(path.dirname(c_paths.src), { recursive: true });
			fs.writeFileSync(path.join(path.dirname(c_paths.src), "main.h"), built_c.headers ?? "");
			fs.writeFileSync(c_paths.src, built_c.code);
			fs.writeFileSync(c_paths.h, built_c.headers ?? "");
			const tmp = `${c_paths.obj}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
			try {
				await execPromise(`clang${C_SEMANTICS_FLAGS_STR} -c ${c_paths.src} -o ${tmp}`, {
					maxBuffer: 10 * 1024 * 1024,
				});
				fs.renameSync(tmp, c_paths.obj);
				fs.writeFileSync(c_paths.hash, c_hash);
				write_state(c_paths, { input_hash });
				write_objhash("c", audit, gui);
				ensure_libhash(c_paths);
				rebuilt = true;
			} catch (e) {
				// The PREVIOUS library's object must not stay in place: it would be
				// linked into fresh user TUs. The aarch64 arm still runs, so one run
				// reports what is wrong with both.
				failures.push(clang_failure("c", e));
				try {
					fs.rmSync(tmp, { force: true });
					fs.rmSync(c_paths.obj, { force: true });
					// Nothing may bless a removed object: drop the recording with it
					// (a later rebuild writes a fresh one).
					fs.rmSync(c_paths.objhash, { force: true });
				} catch {}
			}
		}
	}

	if (build_a64) {
		// ---------- aarch64 backend ----------
		// Fresh AST — see parse_canonical (defensive isolation per backend).
		const built_a64 = build(parse_canonical(source, "aarch64"), {
			arch: "aarch64",
			audit,
			emit_mode: "system",
		});
		// Function names exported by the system object: build_function_node,
		// build_struct_node's method export, and the tail interpolate helpers all
		// emit `.globl _name`. Extract from the RAW asm (before postprocess).
		const a64_fn_names = Array.from(built_a64.code.matchAll(/^\.globl _([A-Za-z_]\w*)$/gm)).map(
			(m) => m[1],
		);
		const a64_asm = postprocess_macos(built_a64.code, audit, "aarch64");
		fs.mkdirSync(path.dirname(a64_paths.obj), { recursive: true });
		write_names(a64_paths.names, JSON.stringify(a64_fn_names, null, "\t") + "\n");

		const a64_companion = built_a64.companion ?? "";
		const a64_hash = hash_of(
			lib_source_hash,
			a64_asm,
			a64_companion,
			"aarch64",
			C_SEMANTICS_FLAGS_STR,
		);
		const a64_warm =
			a64_hash === (fs.existsSync(a64_paths.hash) ? fs.readFileSync(a64_paths.hash, "utf8") : "") &&
			fs.existsSync(a64_paths.obj) &&
			// The companion is linked next to the object; a build that emits one
			// must not be called warm while its companion is missing (the user
			// link would silently skip it and miss the library use_c bodies).
			(a64_companion.trim().length === 0 || fs.existsSync(a64_paths.companion)) &&
			// Same artifact-content gate as the C arm: the markers validate the
			// build inputs, not the compiled bytes on disk.
			object_hash_matches("aarch64", audit, gui);
		if (a64_warm) {
			write_state(a64_paths, {
				input_hash,
				companion: fs.existsSync(a64_paths.companion),
			});
			ensure_libhash(a64_paths);
		} else {
			fs.writeFileSync(a64_paths.src, a64_asm);
			const tmp = `${a64_paths.obj}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
			try {
				await execPromise(`clang -c -x assembler ${a64_paths.src} -o ${tmp}`, {
					maxBuffer: 10 * 1024 * 1024,
				});
				if (a64_companion.trim().length > 0) {
					const comp_src = a64_paths.companion_src;
					const comp_tmp = `${a64_paths.companion}.tmp.${process.pid}`;
					fs.writeFileSync(comp_src, a64_companion);
					await execPromise(`clang${C_SEMANTICS_FLAGS_STR} -c ${comp_src} -o ${comp_tmp}`, {
						maxBuffer: 10 * 1024 * 1024,
					});
					fs.renameSync(comp_tmp, a64_paths.companion!);
				}
				fs.renameSync(tmp, a64_paths.obj);
				fs.writeFileSync(a64_paths.hash, a64_hash);
				write_state(a64_paths, {
					input_hash,
					companion: a64_companion.trim().length > 0,
				});
				write_objhash("aarch64", audit, gui);
				ensure_libhash(a64_paths);
				rebuilt = true;
			} catch (e) {
				failures.push(clang_failure("aarch64", e));
				try {
					fs.rmSync(tmp, { force: true });
					fs.rmSync(a64_paths.obj, { force: true });
					// Nothing may bless a removed object: drop the recording with it
					// (a later rebuild writes a fresh one).
					fs.rmSync(a64_paths.objhash, { force: true });
				} catch {}
			}
		}
	}

	if (failures.length > 0) throw new Error(failures.join("\n"));
	return rebuilt;
}
