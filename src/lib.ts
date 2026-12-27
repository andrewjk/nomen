import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { strip_jsonc_comments } from "./packages.ts";
import { embed_root_for } from "./parse.ts";
import { escape_embedded_bytes } from "./parse/utils/parse_embed_file.ts";
import tokenize from "./tokenize.ts";

export interface LibraryConfig {
	name: string;
	exports: Record<string, string>;
}

export interface Library {
	name: string;
	source: string;
	types: Map<string, LibraryType>;
	/**
	 * Top-level `pub func` declarations, indexed by function name. The entry
	 * points at the declaring file (sharing the type entry's source) so a
	 * user program that merely CALLS a free library function pulls in that
	 * file — free functions are otherwise invisible to the token scan in
	 * `resolve_linked_types`, which only matches type names (a call like
	 * `parse_int("41")` from a parameterless `main` used to fail with
	 * "Function not found" unless something else referenced `Init`).
	 */
	functions: Map<string, LibraryType>;
	/**
	 * Top-level functions with no visibility marker (namespace-private),
	 * mapped to their declaring file. Never callable from a program; indexed
	 * so a sibling library file's call to one is a dependency, and so a
	 * program calling one from an imported namespace links the file and gets
	 * the checker's "Can't access private function" rather than "Function
	 * not found".
	 */
	private_functions: Map<string, LibraryType>;
	namespaces: Map<string, Set<string>>;
	/**
	 * Every trait the library declares, sorted by name, whether or not a
	 * given program links its file. Trait vtable slots are numbered from
	 * this list (build_common/trait_slots.ts), so separately compiled
	 * objects against the same library agree on each library trait's slot.
	 */
	trait_names?: string[];
	// Absolute path of the directory passed to `build_library` (the package
	// root that owns `source`). Used to tell whether a given file is itself
	// part of this library, so library files can resolve sibling declarations
	// without an explicit `import System`.
	dir: string;
}

export interface LibraryType {
	name: string;
	source: string;
	path: string;
	deps: string[];
	namespace?: string;
	/** The declaration spells `mv struct`/`mv enum` (see build_library). */
	is_owning?: boolean;
	/** The declaration is a `trait`. */
	is_trait?: boolean;
}

export function read_library_config(lib_dir: string): LibraryConfig {
	const config_path = path.join(lib_dir, "package.jsonc");
	const raw = fs.readFileSync(config_path, "utf8");
	const json = strip_jsonc_comments(raw);
	return JSON.parse(json) as LibraryConfig;
}

export function resolve_export_files(lib_dir: string, pattern: string): string[] {
	const base = pattern.replace(/\/?\*$/, "").replace(/^\.\//, "");
	const src_dir = path.resolve(lib_dir, base);
	if (!fs.existsSync(src_dir)) return [];
	const files = fs
		.readdirSync(src_dir)
		.filter((f) => f.endsWith(".nm"))
		.sort()
		.map((f) => path.join(src_dir, f));
	return files;
}

const FILE_ORDER = [
	"Disposable",
	"Stringable",
	"Equatable",
	"Hashable",
	"Sendable",
	"Task",
	"Mutex",
	"Channel",
	"int",
	"uint",
	"int8",
	"uint8",
	"int16",
	"uint16",
	"int32",
	"int64",
	"uint64",
	"float",
	"char",
	"String",
	"Array",
	"Console",
	"Math",
	"bool",
];

function get_file_priority(file_path: string): number {
	const name = path.basename(file_path, ".nm");
	const idx = FILE_ORDER.indexOf(name);
	if (idx >= 0) return idx;
	return FILE_ORDER.length;
}

function extract_deps(source: string): string[] {
	const deps: string[] = [];
	for (const line of source.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.startsWith("import ")) {
			deps.push(trimmed.slice(7).trim());
		} else if (
			trimmed.startsWith("pub struct ") ||
			trimmed.startsWith("internal struct ") ||
			trimmed.startsWith("struct ")
		) {
			const colon_idx = trimmed.indexOf(":");
			if (colon_idx >= 0) {
				const after_colon = trimmed.slice(colon_idx + 1).trim();
				const trait_name = after_colon.split(/\s|<|{/)[0];
				if (trait_name) deps.push(trait_name);
			}
			break;
		} else if (
			trimmed.startsWith("pub class ") ||
			trimmed.startsWith("internal class ") ||
			trimmed.startsWith("class ")
		) {
			const colon_idx = trimmed.indexOf(":");
			if (colon_idx >= 0) {
				const after_colon = trimmed.slice(colon_idx + 1).trim();
				const trait_name = after_colon.split(/\s|<|{/)[0];
				if (trait_name) deps.push(trait_name);
			}
			break;
		} else if (
			trimmed.startsWith("pub trait ") ||
			trimmed.startsWith("internal trait ") ||
			trimmed.startsWith("trait ")
		) {
			break;
		} else if (trimmed.length > 0 && !is_comment_line(trimmed)) {
			break;
		}
	}
	return deps;
}

// A line that extract_deps should skip over while looking for the first
// declaration: line comments, block/doc-comment opens, and the ` * ` body of a
// doc comment (including its `**/` close).
function is_comment_line(trimmed: string): boolean {
	return trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*");
}

// A single .nm file may declare several top-level types (e.g. a geometry
// module that groups Size/Frame/Insets/BoxConstraints/…). Register every
// `pub` type so the dependency resolver can pull the file in when any one of
// them is referenced — otherwise only the first type in the file is exposed
// and the rest become "unknown type" at the use site.
function extract_type_names(source: string): string[] {
	const names: string[] = [];
	for (let line of source.split("\n")) {
		const trimmed = line.trim();
		const m = trimmed.match(
			/^(?:pub|internal) (?:checked )?(?:mv )?(?:struct|class|trait|enum|bitset|error) (\w+)/,
		);
		const named = m ?? trimmed.match(/^(?:pub|internal) type (\w+) =/);
		if (named) names.push(named[1]);
	}
	return names;
}

// Top-level `pub func` declarations (no leading whitespace, so methods inside
// a struct body are excluded). Used to map free function names to a type in
// the same file, so the dependency resolver can pull in the file when another
// file calls the function without an explicit `import`.
function extract_free_func_names(source: string): string[] {
	const names: string[] = [];
	for (let line of source.split("\n")) {
		// `foreign func` declarations are indexed too: a body token naming the
		// wrapped symbol (e.g. `memcpy`) must pull the declaring file in.
		const m = line.match(/^(?:(?:pub|internal)\s+|foreign\s+|pub\s+foreign\s+)func\s+(\w+)/);
		if (m) names.push(m[1]);
	}
	return names;
}

// Top-level `func` declarations with no visibility marker: namespace-private
// helpers that sibling library files call without an `import`.
function extract_private_func_names(source: string): string[] {
	const names: string[] = [];
	for (const line of source.split("\n")) {
		const m = line.match(/^func\s+(\w+)/);
		if (m) names.push(m[1]);
	}
	return names;
}

function build_type_map(
	files: string[],
	lib_dir: string,
	file_texts?: Map<string, string>,
): {
	types: Map<string, LibraryType>;
	functions: Map<string, LibraryType>;
	private_functions: Map<string, LibraryType>;
} {
	// First pass: collect every declared type name. A library is concatenated
	// into a single compilation unit at build time, so each file can reference
	// any other library type — and any top-level free function in a sibling
	// file — without an explicit `import`. We body-scan to record those
	// implicit dependencies.
	const all_type_names = new Set<string>();
	const file_sources = new Map<string, string>();
	// Per-file extraction cache: pass 2 needs the same type names and free
	// functions pass 1 just computed (they used to be recomputed, doubling
	// the full-line regex scans over every library file).
	const file_type_names = new Map<string, string[]>();
	const file_free_funcs = new Map<string, string[]>();
	const file_private_funcs = new Map<string, string[]>();
	// Map each top-level `pub func` name to a type declared in the same file,
	// so body-scanning a file that *calls* the function pulls in the file that
	// *declares* it (free functions aren't tracked by name in the type map).
	const func_to_type = new Map<string, string>();
	const scans = new Map<string, FileScan>();
	const cache = open_scan_cache(lib_dir);
	for (const f of files) {
		// The recorded per-file source must be the INLINED text (embeds
		// resolved against the library's own package root) — resolve_linked_
		// types appends these per-type sources, and an un-inlined
		// `#embed_file` here would resolve against the caller's CWD.
		const source = file_texts?.get(f) ?? fs.readFileSync(f, "utf8");
		file_sources.set(f, source);
		const scan = cache ? cache.get(source) : scan_file(source);
		scans.set(f, scan);
		const type_names = scan.type_names;
		file_type_names.set(f, type_names);
		for (const name of type_names) all_type_names.add(name);
		const first_type = type_names[0];
		const free_funcs = scan.free_funcs;
		file_free_funcs.set(f, free_funcs);
		file_private_funcs.set(f, scan.private_funcs);
		if (first_type) {
			for (const fname of free_funcs) {
				if (!func_to_type.has(fname)) func_to_type.set(fname, first_type);
			}
		}
	}
	// Private helpers after every public name, so a public function keeps its
	// file when a private one elsewhere shares the name. A file with no types
	// resolves through its own private_functions entry (keyed by the name).
	for (const f of files) {
		const first_type = file_type_names.get(f)![0];
		for (const fname of file_private_funcs.get(f)!) {
			if (!func_to_type.has(fname)) func_to_type.set(fname, first_type ?? fname);
		}
	}

	const types = new Map<string, LibraryType>();
	const functions = new Map<string, LibraryType>();
	const private_functions = new Map<string, LibraryType>();
	for (const f of files) {
		const source = file_sources.get(f)!;
		const scan = scans.get(f)!;
		const deps = scan.explicit_deps.slice();
		// Membership set mirroring `deps` (O(1) `includes` over a list that
		// grows to dozens of entries across thousands of scanned tokens).
		const dep_set = new Set(deps);
		const type_names = file_type_names.get(f)!;
		const free_funcs = file_free_funcs.get(f)!;
		for (const value of scan.tokens) {
			// A `T ! E` / `out ! E` result form (see scan_file).
			if (value === RESULT_MARK || value === UNIT_RESULT_MARK) {
				const result = value === UNIT_RESULT_MARK ? "UnitResult" : "Result";
				if (!dep_set.has(result) && all_type_names.has(result)) {
					deps.push(result);
					dep_set.add(result);
				}
				continue;
			}
			if (dep_set.has(value)) continue;
			if (all_type_names.has(value)) {
				deps.push(value);
				dep_set.add(value);
				continue;
			}
			// A reference to a free function declared in another file: pull in
			// a type from that file so its source (including the function) is
			// inlined.
			const dep_type = func_to_type.get(value);
			if (dep_type && !dep_set.has(dep_type)) {
				deps.push(dep_type);
				dep_set.add(dep_type);
			}
		}
		const rel = path.relative(path.resolve(lib_dir, "System"), f);
		const parts = rel.split(path.sep);
		const namespace = parts.length > 1 ? parts[0] : undefined;
		const owning = new Set(scan.owning);
		const traits = new Set(scan.traits);
		for (const name of type_names) {
			types.set(name, {
				name,
				source,
				path: f,
				deps,
				namespace,
				// The declared-ownership bit: whether this type's declaration
				// spells `mv struct`/`mv enum`. The generated-slot spelling
				// rule reads it when a generic instantiation has not been
				// monomorphized yet (declares_mv_shallow), so an
				// unregistered `List<string>` element still classifies as
				// owning from the template's declaration.
				is_trait: traits.has(name),
				is_owning: owning.has(name),
			});
		}
		// Index the file's free `pub func`s so user programs can pull the
		// file in by calling them (see Library.functions). A file with no
		// types gets a synthetic entry per function; otherwise the entry
		// shares the first type's (so the file source pushes once).
		if (type_names.length > 0) {
			const shared = types.get(type_names[0])!;
			for (const fname of free_funcs) {
				if (!functions.has(fname)) functions.set(fname, shared);
			}
		} else {
			for (const fname of free_funcs) {
				if (!functions.has(fname)) {
					functions.set(fname, {
						name: fname,
						source,
						path: f,
						deps,
						namespace,
					});
				}
			}
		}
		for (const fname of file_private_funcs.get(f)!) {
			if (private_functions.has(fname)) continue;
			private_functions.set(
				fname,
				type_names.length > 0
					? types.get(type_names[0])!
					: { name: fname, source, path: f, deps, namespace },
			);
		}
	}

	// The monomorphizer rewrites Buffer<T> fields to HandleBuffer<T> when T is
	// a class or trait (see check_function_call_node.ts). That pairing isn't
	// visible in source text, so ensure HandleBuffer is resolved whenever
	// Buffer is (and vice versa).
	for (const [, entry] of types) {
		if (entry.deps.includes("Buffer") && !entry.deps.includes("HandleBuffer")) {
			entry.deps.push("HandleBuffer");
		}
		if (entry.deps.includes("HandleBuffer") && !entry.deps.includes("Buffer")) {
			entry.deps.push("Buffer");
		}
	}

	cache?.save();
	return { types, functions, private_functions };
}

/**
 * What build_type_map reads from one library file's text: its declared
 * names and the token values its dependency scan walks. A pure function of
 * the text, so it can be cached across compiles (open_scan_cache).
 */
interface FileScan {
	type_names: string[];
	free_funcs: string[];
	private_funcs: string[];
	/** The type names declared `mv struct` / `mv enum` / `mv error`. */
	owning: string[];
	/** The type names declared `pub trait` / `internal trait`. */
	traits: string[];
	/** extract_deps(source). */
	explicit_deps: string[];
	/** The token values, each once, in first-seen order; a `T ! E` /
	 *  `out ! E` result form is RESULT_MARK / UNIT_RESULT_MARK at its
	 *  place. Walking these in order adds the same deps, in the same order,
	 *  as walking every token (a repeat never adds anything). */
	tokens: string[];
}

const RESULT_MARK = "\u0000Result";
const UNIT_RESULT_MARK = "\u0000UnitResult";

function scan_file(source: string): FileScan {
	const tokens = tokenize(source);
	const seen = new Set<string>();
	const values: string[] = [];
	const add = (v: string): void => {
		if (seen.has(v)) return;
		seen.add(v);
		values.push(v);
	};
	for (let i = 0; i < tokens.length; i++) {
		const value = tokens[i].value;
		// A namespace path isn't a type: `import System::Text` doesn't need the
		// `Text` control (and with it AppKit).
		if (value === "import") {
			while (tokens[i + 2]?.value === "::") i += 2;
			i += 1;
			continue;
		}
		// The `T ! E` / `out ! E` result forms desugar to `Result` /
		// `UnitResult` at parse time, so the source never names them —
		// the same rule parse.ts applies to user programs.
		if (
			value === "!" &&
			i > 0 &&
			i < tokens.length - 1 &&
			(/^\w+$/.test(tokens[i - 1].value) || tokens[i - 1].value === "]") &&
			(/^\w+$/.test(tokens[i + 1].value) || tokens[i + 1].value === "[")
		) {
			add(tokens[i - 1].value === "out" ? UNIT_RESULT_MARK : RESULT_MARK);
			continue;
		}
		add(value);
	}
	return {
		type_names: extract_type_names(source),
		free_funcs: extract_free_func_names(source),
		private_funcs: extract_private_func_names(source),
		owning: [...owning_type_names(source)],
		traits: [...trait_names(source)],
		explicit_deps: extract_deps(source),
		tokens: values,
	};
}

/** The identity of the running compiler for the on-disk scan cache, or
 *  undefined when the cache is off (the default). */
let scan_cache_identity: string | undefined;

/**
 * Keep library file scans on disk between compiles (in the OS temp dir).
 * A compile that loads the library once (the CLI, the bench runner) spends
 * most of its library load tokenizing ~170 files whose scan is the same
 * every time. `identity` must change whenever the compiler does (the CLI
 * passes its own file's size and mtime): a scan is reused only when both
 * the identity and the file's text hash match. Off unless enabled, so
 * tests and long-running hosts (the LSP keeps the library in memory) never
 * read a scan an older compiler wrote. `undefined` turns it off again.
 */
export function enable_library_scan_cache(identity: string | undefined): void {
	scan_cache_identity = identity;
}

/**
 * enable_library_scan_cache for a compiler running from the bundle at
 * `module_url` (its `import.meta.url`): the bundle's path, size and mtime
 * are the identity, so a rebuilt or reinstalled compiler starts afresh.
 * Running from source (`tsx src/index.ts`) leaves the cache off: a source
 * file's mtime doesn't change when the tokenizer it imports does.
 */
export function enable_library_scan_cache_for(module_url: string): void {
	try {
		const file = fileURLToPath(module_url);
		if (!file.endsWith(".mjs") && !file.endsWith(".js") && !file.endsWith(".cjs")) return;
		const st = fs.statSync(file);
		enable_library_scan_cache(`${file}:${st.size}:${st.mtimeMs}`);
	} catch {
		// Not a file URL: leave the cache off.
	}
}

const SCAN_CACHE_VERSION = 2;

interface ScanCache {
	/** The scan of `source`, from the cache or fresh. */
	get(source: string): FileScan;
	/** Write the cache back if any scan was fresh. */
	save(): void;
}

function open_scan_cache(lib_dir: string): ScanCache | undefined {
	const identity = scan_cache_identity;
	if (identity === undefined) return undefined;
	const sha1 = (text: string): string => createHash("sha1").update(text).digest("hex");
	const file = path.join(os.tmpdir(), "nomen-cache", `lib-${sha1(path.resolve(lib_dir))}.json`);
	let stored: Record<string, FileScan> = {};
	try {
		const data = JSON.parse(fs.readFileSync(file, "utf8")) as {
			version?: number;
			identity?: string;
			scans?: Record<string, FileScan>;
		};
		if (data.version === SCAN_CACHE_VERSION && data.identity === identity && data.scans) {
			stored = data.scans;
		}
	} catch {
		// No cache yet, or unreadable: scan everything.
	}
	// Only this load's files are written back, so the file never grows.
	const used: Record<string, FileScan> = {};
	let fresh = false;
	return {
		get(source: string): FileScan {
			const key = sha1(source);
			let scan = stored[key];
			if (!scan) {
				scan = scan_file(source);
				fresh = true;
			}
			used[key] = scan;
			return scan;
		},
		save(): void {
			if (!fresh && Object.keys(used).length === Object.keys(stored).length) return;
			try {
				fs.mkdirSync(path.dirname(file), { recursive: true });
				// Write then rename: a concurrent compile reads the old file
				// or the new one, never half of one.
				const tmp = `${file}.${process.pid}.tmp`;
				fs.writeFileSync(
					tmp,
					JSON.stringify({ version: SCAN_CACHE_VERSION, identity, scans: used }),
				);
				fs.renameSync(tmp, file);
			} catch {
				// A read-only temp dir only costs the next compile its scan.
			}
		},
	};
}

/** The names a file declares as `mv struct` / `mv enum` / `mv error`
 *  (optionally `pub`, at the start of a line), in one scan: a regex per
 *  type over its whole file was most of the library load's own time. */
function owning_type_names(source: string): Set<string> {
	const out = new Set<string>();
	for (const m of source.matchAll(
		/(?:^|\n)\s*(?:pub\s+)?mv\s+(?:struct|enum|error)\s+(\w+)(?=[\s<{])/g,
	)) {
		out.add(m[1]);
	}
	return out;
}

/** The names a file declares as `pub trait` / `internal trait` at the start
 *  of a line, in one scan (as owning_type_names). */
function trait_names(source: string): Set<string> {
	const out = new Set<string>();
	for (const m of source.matchAll(/(?:^|\n)(?:pub|internal) trait (\w+)(?=[\s<{])/g)) out.add(m[1]);
	return out;
}

export function resolve_types(needed: Set<string>, types: Map<string, LibraryType>): string {
	const resolved = new Set<string>();
	const pushed = new Set<string>();
	const result: string[] = [];

	function resolve(name: string) {
		if (resolved.has(name)) return;
		const entry = types.get(name);
		if (!entry) return;
		for (const dep of entry.deps) {
			resolve(dep);
		}
		resolved.add(name);
		if (!pushed.has(entry.source)) {
			pushed.add(entry.source);
			// Precede each appended file with a `// file://` marker so the
			// parser attributes its declarations to the file — and namespace
			// — they came from (docs/SCOPING.md).
			result.push(`// file://${entry.path}\n${entry.source}`);
		}
	}

	const ordered = [...needed].sort((a, b) => {
		const ai = FILE_ORDER.indexOf(a);
		const bi = FILE_ORDER.indexOf(b);
		return (ai >= 0 ? ai : FILE_ORDER.length) - (bi >= 0 ? bi : FILE_ORDER.length);
	});

	for (const name of ordered) {
		resolve(name);
	}

	return result.join("\n");
}

export function build_library(lib_dir: string): Library {
	const config = read_library_config(lib_dir);

	let all_files: string[] = [];
	for (const pattern of Object.values(config.exports)) {
		all_files = all_files.concat(resolve_export_files(lib_dir, pattern));
	}

	all_files.sort((a, b) => get_file_priority(a) - get_file_priority(b));

	// Inline `#embed_file` directives per file (resolved against the
	// library's own package root) BEFORE anything records file text: both
	// the concatenated source and the per-type `entry.source` copies that
	// resolve_linked_types appends must carry the inlined bytes.
	const file_texts = new Map<string, string>(
		all_files.map((f) => [f, inline_library_embeds(f, fs.readFileSync(f, "utf8"))]),
	);
	// Each file is preceded by a `// file://` marker (matching the joiner's
	// user-source markers) so the parser can attribute declarations to the
	// file — and namespace — they came from (docs/SCOPING.md).
	const source = all_files.map((f) => `// file://${f}\n${file_texts.get(f)}`).join("\n");
	const { types, functions, private_functions } = build_type_map(all_files, lib_dir, file_texts);

	const namespaces = new Map<string, Set<string>>();
	for (const [name, type] of types) {
		if (type.namespace) {
			let ns = namespaces.get(type.namespace);
			if (!ns) {
				ns = new Set();
				namespaces.set(type.namespace, ns);
			}
			ns.add(name);
		}
	}

	const trait_names = [...types.values()]
		.filter((t) => t.is_trait)
		.map((t) => t.name)
		.sort();

	return {
		name: config.name,
		source,
		types,
		functions,
		private_functions,
		namespaces,
		trait_names,
		dir: path.resolve(lib_dir),
	};
}

const library_cache = new Map<string, Library>();

/**
 * `#embed_file` inside LIBRARY sources resolves against the library's own
 * package root, but the concatenated library source is parsed without a
 * file path — the caller's CWD/package root would win, and the directive
 * would fail (or read the wrong file) for every program built outside the
 * repo. Inline the directive textually at concat time: the file's bytes
 * become an escape-encoded string literal exactly like parse_embed_file
 * produces, so downstream sees a plain literal. Library sources are
 * trusted repo files, so a plain directive match is fine.
 */
function inline_library_embeds(file: string, text: string): string {
	if (!text.includes("#embed_file")) return text;
	const base = embed_root_for(file) ?? path.dirname(file);
	const out = text.replace(/#embed_file\("([^"]+)"\)/g, (_match, rel_path: string) => {
		const full = path.isAbsolute(rel_path) ? rel_path : path.join(base, rel_path);
		const bytes = fs.readFileSync(full);
		return `"${escape_embedded_bytes(bytes)}"`;
	});
	return out;
}

export function get_library(lib_dir: string): Library {
	const cached = library_cache.get(lib_dir);
	if (cached) return cached;
	const lib = build_library(lib_dir);
	library_cache.set(lib_dir, lib);
	return lib;
}

/**
 * Every valid namespace-path prefix implied by the library's file layout
 * (`Controls`, `Controls/Geometry`, `IO/File`, ... and their
 * `System/`-rooted forms). A type's path (`core/System/Controls/Geometry.nm`)
 * contributes the chain of directories leading to it plus the module file's
 * own base name, so both `Controls::Button` (namespace) and
 * `Controls::Geometry::Size` (module) validate.
 */
export function library_path_prefixes(library: Library): Set<string> {
	const prefixes = new Set<string>();
	const system_root = path.resolve(library.dir, "System");
	for (const entry of library.types.values()) {
		const rel = path.relative(system_root, entry.path);
		if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
		const parts = rel.replace(/\.nm$/, "").split(path.sep);
		for (let i = 1; i <= parts.length; i++) {
			const joined = parts.slice(0, i).join("/");
			prefixes.add(joined);
			prefixes.add(`System/${joined}`);
		}
	}
	return prefixes;
}

/**
 * Directory-only prefixes of the library layout (`Controls`,
 * `Controls/Geometry`, ... and their `System/`-rooted forms) — the
 * *namespaces* that exist, as opposed to module-file names. A qualified
 * reference (`Controls::Geometry::Size`) collapses to the longest directory
 * prefix (`Controls`) because a namespace's visibility boundary is its
 * directory (docs/SCOPING.md).
 */
export function library_dir_prefixes(library: Library): Set<string> {
	const prefixes = new Set<string>();
	const system_root = path.resolve(library.dir, "System");
	for (const entry of library.types.values()) {
		const rel = path.dirname(path.relative(system_root, entry.path));
		if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
		if (rel === "" || rel === ".") {
			prefixes.add("");
			continue;
		}
		const parts = rel.split(path.sep);
		for (let i = 1; i <= parts.length; i++) {
			const joined = parts.slice(0, i).join("/");
			prefixes.add(joined);
			prefixes.add(`System/${joined}`);
		}
	}
	return prefixes;
}
