import fs from "node:fs";
import path from "node:path";

/**
 * Package dependencies (docs/CLI.md, "Dependencies"). This module is the
 * compiler-side half: it parses the `dependencies` section of a
 * `package.jsonc`, reads the lock file, and maps each installed dependency's
 * import name to the folder holding its sources. It never touches the network
 * or runs git — fetching lives in the CLI (`cli/src/install.ts`).
 *
 * A dependency is imported by its manifest key: `"Allmark": {...}` makes
 * `import Allmark` pull in the package's top-level `.nm` files (namespace
 * `Allmark`) and `import Allmark::types` its `types/` folder
 * (`Allmark::types`), exactly as a program's own folders work.
 */

export const MANIFEST_FILE = "package.jsonc";
export const LOCK_FILE = "package.lock.jsonc";
/** Project-local cache of dependency checkouts, relative to the project root. */
export const PACKAGES_DIR = path.join(".nomen", "packages");

/** A dependency name doubles as its root namespace, so it must be an identifier. */
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** `owner/repo` shorthand for a GitHub repository. */
const GITHUB_SHORTHAND_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** One declared dependency, normalized from either manifest form. */
export interface DependencySpec {
	/** Import name (the manifest key) — also the package's root namespace. */
	name: string;
	/** Git URL. `owner/repo` shorthand expands to `https://github.com/owner/repo`. */
	url: string;
	/** Folder within the repository holding the package (monorepos). */
	folder?: string;
	/** Branch to track. Unset means `main`, falling back to `master`. */
	branch?: string;
	/** A tag to pin to instead of a branch. */
	tag?: string;
	/** A commit SHA to pin to instead of a branch. */
	commit?: string;
}

/** One resolved dependency, as recorded in the lock file. */
export interface LockEntry {
	url: string;
	folder?: string;
	/** The requested ref (`spec_ref`), so a manifest edit invalidates the entry. */
	ref: string;
	/** The branch actually fetched (after the main → master fallback). */
	branch?: string;
	/** The resolved commit SHA — what makes builds reproducible. */
	commit: string;
}

export interface LockFile {
	version: 1;
	packages: Record<string, LockEntry>;
}

/** An installed dependency, ready for the joiner and the parser. */
export interface InstalledPackage {
	name: string;
	/** Absolute folder holding the package's sources (its module root). */
	root: string;
}

export interface ProjectPackages {
	/** Every dependency name the manifest graph declares (installed or not). */
	declared: Set<string>;
	/** Installed dependencies, by import name. */
	installed: Map<string, InstalledPackage>;
}

/** Strip `//` line and `/* *\/` block comments (outside strings) so JSONC parses as JSON. */
export function strip_jsonc_comments(text: string): string {
	let out = "";
	let i = 0;
	const n = text.length;
	while (i < n) {
		const ch = text[i];
		if (ch === '"') {
			let j = i + 1;
			while (j < n && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
			out += text.slice(i, j + 1);
			i = j + 1;
			continue;
		}
		if (ch === "/" && text[i + 1] === "/") {
			while (i < n && text[i] !== "\n") i++;
			continue;
		}
		if (ch === "/" && text[i + 1] === "*") {
			const end = text.indexOf("*/", i + 2);
			i = end === -1 ? n : end + 2;
			continue;
		}
		out += ch;
		i++;
	}
	// Tolerate trailing commas, which JSONC allows.
	return out.replace(/,(\s*[}\]])/g, "$1");
}

export function parse_jsonc(text: string): any {
	return JSON.parse(strip_jsonc_comments(text));
}

/** Read and parse a `package.jsonc` (undefined when it doesn't exist). */
export function read_manifest(dir: string): any {
	const file = path.join(dir, MANIFEST_FILE);
	if (!fs.existsSync(file)) return undefined;
	try {
		return parse_jsonc(fs.readFileSync(file, "utf8"));
	} catch (err) {
		throw new Error(`${file}: invalid JSONC (${(err as Error).message})`);
	}
}

/** Expand `owner/repo` to a GitHub URL; leave real URLs and paths alone. */
export function expand_url(url: string): string {
	if (GITHUB_SHORTHAND_RE.test(url) && !fs.existsSync(url)) {
		return `https://github.com/${url}`;
	}
	return url;
}

/**
 * A canonical form of a URL for identity comparisons: case-folded host for
 * GitHub, no trailing `.git` or `/`. Two specs naming the same repository
 * with different spellings (`…/allmark` vs `…/allmark.git`) are one package.
 */
export function normalize_url(url: string): string {
	let u = url
		.trim()
		.replace(/\/+$/, "")
		.replace(/\.git$/, "");
	if (/^https?:\/\/(www\.)?github\.com\//i.test(u)) {
		u = u.replace(/^https?:\/\/(www\.)?github\.com\//i, "https://github.com/").toLowerCase();
	}
	return u;
}

/** The requested ref of a spec, as one comparable string. */
export function spec_ref(spec: DependencySpec): string {
	if (spec.commit) return `commit:${spec.commit}`;
	if (spec.tag) return `tag:${spec.tag}`;
	if (spec.branch) return `branch:${spec.branch}`;
	return "default";
}

/** Identity of a package: its repository plus the folder within it. */
export function package_key(spec: { url: string; folder?: string }): string {
	const folder = normalize_folder(spec.folder);
	return folder ? `${normalize_url(spec.url)}#${folder}` : normalize_url(spec.url);
}

function normalize_folder(folder: string | undefined): string | undefined {
	if (!folder) return undefined;
	const f = folder
		.replace(/\\/g, "/")
		.replace(/^\.\/+/, "")
		.replace(/\/+$/, "");
	return f === "" || f === "." ? undefined : f;
}

/**
 * Parse a manifest's `dependencies` section. Each value is either a URL
 * string (`"Allmark": "https://github.com/andrewjk/allmark"`, or the
 * `"andrewjk/allmark"` shorthand) or an object with `url` (required) and
 * optional `folder`, `branch`, `tag` and `commit`. Throws with a message
 * naming `source` (the manifest path) on any malformed entry.
 */
export function parse_dependencies(manifest: any, source = MANIFEST_FILE): DependencySpec[] {
	const deps = manifest?.dependencies;
	if (deps === undefined) return [];
	if (!deps || typeof deps !== "object" || Array.isArray(deps)) {
		throw new Error(`${source}: "dependencies" must be an object of name → URL or { url, ... }`);
	}
	const specs: DependencySpec[] = [];
	for (const [name, value] of Object.entries(deps)) {
		const where = `${source}: dependency "${name}"`;
		if (!NAME_RE.test(name)) {
			throw new Error(
				`${where}: the name is its import namespace, so it must be an identifier (letters, digits, _)`,
			);
		}
		if (name === "System") {
			throw new Error(`${where}: "System" is reserved for the standard library`);
		}
		let spec: DependencySpec;
		if (typeof value === "string") {
			spec = { name, url: value };
		} else if (value && typeof value === "object" && !Array.isArray(value)) {
			const v = value as Record<string, unknown>;
			for (const key of Object.keys(v)) {
				if (!["url", "folder", "branch", "tag", "commit"].includes(key)) {
					throw new Error(`${where}: unknown field "${key}"`);
				}
			}
			for (const key of ["url", "folder", "branch", "tag", "commit"]) {
				if (v[key] !== undefined && typeof v[key] !== "string") {
					throw new Error(`${where}: "${key}" must be a string`);
				}
			}
			if (typeof v.url !== "string") throw new Error(`${where}: missing "url"`);
			spec = {
				name,
				url: v.url,
				folder: v.folder as string | undefined,
				branch: v.branch as string | undefined,
				tag: v.tag as string | undefined,
				commit: v.commit as string | undefined,
			};
		} else {
			throw new Error(`${where}: expected a URL string or an object with a "url"`);
		}
		if (!spec.url.trim()) throw new Error(`${where}: "url" is empty`);
		spec.url = expand_url(spec.url.trim());
		spec.folder = normalize_folder(spec.folder);
		if (spec.folder && (spec.folder.startsWith("/") || spec.folder.split("/").includes(".."))) {
			throw new Error(`${where}: "folder" must be a relative path inside the repository`);
		}
		const pins = [spec.branch, spec.tag, spec.commit].filter((x) => x !== undefined);
		if (pins.length > 1) {
			throw new Error(`${where}: give at most one of "branch", "tag" or "commit"`);
		}
		if (spec.commit !== undefined && !/^[0-9a-f]{7,40}$/i.test(spec.commit)) {
			throw new Error(`${where}: "commit" must be a hex commit SHA`);
		}
		specs.push(spec);
	}
	return specs;
}

/** The nearest folder at or above `start` holding a `package.jsonc`. */
export function find_project_root(start: string): string | undefined {
	let dir = path.resolve(start);
	try {
		if (!fs.statSync(dir).isDirectory()) dir = path.dirname(dir);
	} catch {
		dir = path.dirname(dir);
	}
	for (let i = 0; i < 32; i++) {
		if (fs.existsSync(path.join(dir, MANIFEST_FILE))) return dir;
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return undefined;
}

export function read_lock(project_root: string): LockFile | undefined {
	const file = path.join(project_root, LOCK_FILE);
	if (!fs.existsSync(file)) return undefined;
	let parsed: any;
	try {
		parsed = parse_jsonc(fs.readFileSync(file, "utf8"));
	} catch (err) {
		throw new Error(`${file}: invalid lock file (${(err as Error).message})`);
	}
	if (!parsed || typeof parsed !== "object" || typeof parsed.packages !== "object") {
		throw new Error(`${file}: invalid lock file (missing "packages")`);
	}
	return { version: 1, packages: parsed.packages ?? {} };
}

export function write_lock(project_root: string, lock: LockFile): void {
	const sorted: Record<string, LockEntry> = {};
	for (const name of Object.keys(lock.packages).sort()) {
		const e = lock.packages[name];
		// Fixed key order keeps lock diffs readable.
		const entry: LockEntry = { url: e.url, ref: e.ref, commit: e.commit };
		if (e.folder) entry.folder = e.folder;
		if (e.branch) entry.branch = e.branch;
		sorted[name] = entry;
	}
	const body = JSON.stringify({ version: 1, packages: sorted }, null, "\t");
	fs.writeFileSync(
		path.join(project_root, LOCK_FILE),
		"// Generated by `nomen install` — records the exact commit of every dependency.\n" +
			"// Commit this file; run `nomen update` to move dependencies forward.\n" +
			body +
			"\n",
	);
}

/** Where a locked dependency's repository is checked out. */
export function checkout_dir(project_root: string, name: string, commit: string): string {
	return path.join(project_root, PACKAGES_DIR, `${name}-${commit.slice(0, 12)}`);
}

/** The package folder inside a checkout (the repo root, or its `folder`). */
export function package_dir(checkout: string, folder?: string): string {
	return folder ? path.join(checkout, folder) : checkout;
}

/**
 * The module root of a package — the folder whose `.nm` files form the
 * package's root namespace. A package laid out like a `nomen init` project
 * (`"entry": "src/main.nm"`) has its sources in the entry's folder; otherwise
 * a `src/` folder if there is one; otherwise the package folder itself.
 */
export function package_source_root(pkg_dir: string): string {
	let manifest: any;
	try {
		manifest = read_manifest(pkg_dir);
	} catch {
		manifest = undefined;
	}
	if (manifest && typeof manifest.entry === "string") {
		return path.resolve(pkg_dir, path.dirname(manifest.entry));
	}
	const src = path.join(pkg_dir, "src");
	if (fs.existsSync(src) && fs.statSync(src).isDirectory()) return src;
	return path.resolve(pkg_dir);
}

const project_cache = new Map<string, { stamp: string; result: ProjectPackages }>();

function file_stamp(file: string): string {
	try {
		const st = fs.statSync(file);
		return `${st.mtimeMs}:${st.size}`;
	} catch {
		return "-";
	}
}

const EMPTY: ProjectPackages = { declared: new Set(), installed: new Map() };

/**
 * The dependencies visible to a compile of `file_path`: those locked for the
 * nearest project above it, whose checkouts exist on disk. Cached per project
 * and invalidated when the manifest or lock file changes, so the joiner and
 * the parser can both call it per compile without re-reading files.
 * Never throws — a malformed manifest or lock simply yields no packages here
 * (the CLI's install step reports those errors).
 */
export function packages_for(file_path: string | undefined): ProjectPackages {
	if (!file_path) return EMPTY;
	const root = find_project_root(file_path);
	if (!root) return EMPTY;
	return project_packages(root);
}

export function project_packages(root: string): ProjectPackages {
	const manifest_file = path.join(root, MANIFEST_FILE);
	const lock_file = path.join(root, LOCK_FILE);
	const stamp = `${file_stamp(manifest_file)}|${file_stamp(lock_file)}`;
	const cached = project_cache.get(root);
	if (cached && cached.stamp === stamp) return cached.result;

	const result: ProjectPackages = { declared: new Set(), installed: new Map() };
	try {
		for (const spec of parse_dependencies(read_manifest(root), manifest_file)) {
			result.declared.add(spec.name);
		}
		const lock = read_lock(root);
		for (const [name, entry] of Object.entries(lock?.packages ?? {})) {
			// Transitive dependencies are imported by their own consumers, so
			// they are "declared" for the compile too.
			result.declared.add(name);
			const dir = package_dir(checkout_dir(root, name, entry.commit), entry.folder);
			if (!fs.existsSync(dir)) continue;
			result.installed.set(name, { name, root: package_source_root(dir) });
		}
	} catch {
		// Reported by the CLI's install step.
	}
	project_cache.set(root, { stamp, result });
	return result;
}

/** The installed package whose module root contains `file`, if any. */
export function package_containing(
	file: string,
	packages: ProjectPackages,
): InstalledPackage | undefined {
	for (const pkg of packages.installed.values()) {
		const rel = path.relative(pkg.root, file);
		if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) return pkg;
	}
	return undefined;
}
