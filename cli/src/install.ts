import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import {
	checkout_dir,
	normalize_url,
	package_dir,
	package_key,
	PACKAGES_DIR,
	parse_dependencies,
	read_lock,
	read_manifest,
	spec_ref,
	write_lock,
	type DependencySpec,
	type LockEntry,
	type LockFile,
} from "../../src/packages.ts";

/**
 * `nomen install` / `nomen update` (docs/CLI.md, "Dependencies"): resolve the
 * project's dependency graph, fetch each package with git into
 * `.nomen/packages/`, and record the resolved commits in
 * `package.lock.jsonc`.
 *
 * - A locked dependency whose manifest entry is unchanged reuses its locked
 *   commit (no network when the checkout is already on disk).
 * - `update` ignores the lock (for every dependency, or the named ones) and
 *   moves branches forward to their current tip.
 * - Dependencies of dependencies are resolved transitively into one flat set
 *   keyed by import name; a cycle, a name bound to two different packages, or
 *   two different refs of one package is an error.
 */

export class DependencyError extends Error {}

export interface InstallOptions {
	/** Re-resolve every dependency (true) or just these names, ignoring the lock. */
	update?: boolean | string[];
	/** Progress output (defaults to console.log). */
	log?: (message: string) => void;
}

export interface InstallResult {
	lock: LockFile;
	/** Names fetched from the network during this run. */
	fetched: string[];
	/** Whether the lock file was (re)written. */
	lock_changed: boolean;
}

interface Resolved {
	spec: DependencySpec;
	key: string;
	entry: LockEntry;
	/** Who asked for it: the project, or the name of the depending package. */
	required_by: string;
}

/** Run git, returning stdout; throws a DependencyError with a readable cause. */
function git(args: string[], url: string, cwd?: string): string {
	const result = spawnSync("git", args, {
		cwd,
		encoding: "utf8",
		// Never block on a credential prompt: a private repo without
		// configured credentials must fail fast with a clear message.
		env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
	});
	if (result.error) {
		const code = (result.error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") {
			throw new DependencyError(
				"git is not installed (or not on PATH); it is needed to fetch dependencies",
			);
		}
		throw new DependencyError(`git ${args[0]} failed: ${result.error.message}`);
	}
	if (result.status !== 0) {
		throw new DependencyError(describe_git_failure(url, result.stderr || result.stdout || ""));
	}
	return result.stdout;
}

/** Map git's stderr to an actionable message. */
export function describe_git_failure(url: string, stderr: string): string {
	const detail = stderr.trim().split("\n").filter(Boolean).at(-1) ?? "";
	if (
		/repository not found|does not appear to be a git repository|could not read username|authentication failed|terminal prompts disabled|permission denied|returned error: 40[134]/i.test(
			stderr,
		)
	) {
		return (
			`cannot access ${url}: the repository does not exist, or it is private. ` +
			`Check the URL; for a private repository, configure git credentials ` +
			`(an SSH key with a git@github.com: URL, or a credential helper) and try again.` +
			(detail ? `\n  git: ${detail}` : "")
		);
	}
	if (
		/could not resolve host|unable to access|failed to connect|timed out|network is unreachable|connection refused/i.test(
			stderr,
		)
	) {
		return `network error fetching ${url} — check your connection and try again.${detail ? `\n  git: ${detail}` : ""}`;
	}
	return `git failed for ${url}${detail ? `: ${detail}` : ""}`;
}

/** The SHAs of the named refs on the remote (one `ls-remote` round trip). */
function ls_remote(url: string, refs: string[]): Map<string, string> {
	const out = git(["ls-remote", url, ...refs], url);
	const found = new Map<string, string>();
	for (const line of out.split("\n")) {
		const [sha, ref] = line.trim().split(/\s+/);
		if (sha && ref) found.set(ref, sha);
	}
	return found;
}

/** Resolve a spec's ref to a commit on the remote (branches and tags). */
function resolve_remote(spec: DependencySpec): { commit: string; branch?: string } {
	if (spec.tag) {
		const ref = `refs/tags/${spec.tag}`;
		const refs = ls_remote(spec.url, [ref, `${ref}^{}`]);
		// An annotated tag's peeled (`^{}`) entry names the commit.
		const sha = refs.get(`${ref}^{}`) ?? refs.get(ref);
		if (!sha) throw new DependencyError(`tag "${spec.tag}" not found in ${spec.url}`);
		return { commit: sha };
	}
	if (spec.branch) {
		const sha = ls_remote(spec.url, [`refs/heads/${spec.branch}`]).get(`refs/heads/${spec.branch}`);
		if (!sha) throw new DependencyError(`branch "${spec.branch}" not found in ${spec.url}`);
		return { commit: sha, branch: spec.branch };
	}
	// No branch: `main`, falling back to `master`.
	const refs = ls_remote(spec.url, ["refs/heads/main", "refs/heads/master"]);
	const main = refs.get("refs/heads/main");
	if (main) return { commit: main, branch: "main" };
	const master = refs.get("refs/heads/master");
	if (master) return { commit: master, branch: "master" };
	throw new DependencyError(
		`${spec.url} has neither a "main" nor a "master" branch — set "branch" for dependency "${spec.name}"`,
	);
}

/**
 * Fetch `want` (a commit SHA, possibly abbreviated) from `url` and check it
 * out into the project cache. Returns the full commit SHA. A shallow fetch of
 * the exact commit is tried first (GitHub and protocol-v2 servers allow it);
 * if the server refuses, every branch and tag is fetched and the commit is
 * looked up locally.
 */
function fetch_commit(project_root: string, name: string, url: string, want: string): string {
	const cache = path.join(project_root, PACKAGES_DIR);
	fs.mkdirSync(cache, { recursive: true });
	const tmp = fs.mkdtempSync(path.join(cache, `.tmp-${name}-`));
	try {
		git(["init", "-q"], url, tmp);
		let fetched = false;
		if (/^[0-9a-f]{40}$/i.test(want)) {
			const shallow = spawnSync("git", ["fetch", "-q", "--depth", "1", url, want], {
				cwd: tmp,
				encoding: "utf8",
				env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
			});
			fetched = shallow.status === 0;
		}
		if (!fetched) {
			git(
				["fetch", "-q", url, "+refs/heads/*:refs/remotes/src/*", "+refs/tags/*:refs/tags/*"],
				url,
				tmp,
			);
		}
		const verify = spawnSync("git", ["rev-parse", "--verify", "-q", `${want}^{commit}`], {
			cwd: tmp,
			encoding: "utf8",
		});
		const commit = verify.stdout.trim();
		if (verify.status !== 0 || !commit) {
			throw new DependencyError(`commit ${want} not found in ${url}`);
		}
		git(["-c", "advice.detachedHead=false", "checkout", "-q", "--detach", commit], url, tmp);
		// The checkout is a read-only snapshot named by its commit; the git
		// metadata is dead weight (and would read as a nested repo).
		fs.rmSync(path.join(tmp, ".git"), { recursive: true, force: true });
		const dest = checkout_dir(project_root, name, commit);
		if (fs.existsSync(dest)) {
			fs.rmSync(tmp, { recursive: true, force: true });
		} else {
			fs.renameSync(tmp, dest);
		}
		return commit;
	} catch (err) {
		fs.rmSync(tmp, { recursive: true, force: true });
		throw err;
	}
}

function same_source(entry: LockEntry, spec: DependencySpec): boolean {
	return (
		normalize_url(entry.url) === normalize_url(spec.url) &&
		(entry.folder ?? "") === (spec.folder ?? "") &&
		entry.ref === spec_ref(spec)
	);
}

function describe_ref(spec: DependencySpec): string {
	if (spec.commit) return `commit ${spec.commit}`;
	if (spec.tag) return `tag ${spec.tag}`;
	if (spec.branch) return `branch ${spec.branch}`;
	return "the default branch";
}

/**
 * Resolve, fetch and lock every dependency of the project at `project_root`.
 * Throws DependencyError (with a message fit for the user) on failure; the
 * lock file is only written when the whole graph resolved.
 */
export function install(project_root: string, options: InstallOptions = {}): InstallResult {
	const log = options.log ?? ((m: string) => console.log(m));
	const manifest_path = path.join(project_root, "package.jsonc");
	let root_specs: DependencySpec[];
	let old_lock: LockFile | undefined;
	try {
		root_specs = parse_dependencies(read_manifest(project_root), manifest_path);
		old_lock = read_lock(project_root);
	} catch (err) {
		throw new DependencyError((err as Error).message);
	}
	const updating = (name: string): boolean =>
		options.update === true || (Array.isArray(options.update) && options.update.includes(name));
	if (Array.isArray(options.update)) {
		const known = new Set([
			...root_specs.map((s) => s.name),
			...Object.keys(old_lock?.packages ?? {}),
		]);
		for (const name of options.update) {
			if (!known.has(name)) throw new DependencyError(`no dependency named "${name}"`);
		}
	}

	const resolved = new Map<string, Resolved>();
	const name_by_key = new Map<string, string>();
	const fetched: string[] = [];

	const visit = (spec: DependencySpec, chain: Resolved[], required_by: string): void => {
		const key = package_key(spec);
		const cycle_at = chain.findIndex((r) => r.key === key);
		if (cycle_at >= 0) {
			const names = [...chain.slice(cycle_at).map((r) => r.spec.name), spec.name];
			throw new DependencyError(`dependency cycle: ${names.join(" -> ")}`);
		}
		// Same package seen before (under any name): the refs must agree.
		const same_pkg = resolved.get(name_by_key.get(key) ?? "");
		if (same_pkg) {
			if (spec_ref(same_pkg.spec) !== spec_ref(spec)) {
				throw new DependencyError(
					`conflicting versions of ${spec.url}${spec.folder ? ` (folder ${spec.folder})` : ""}: ` +
						`${same_pkg.required_by} requires ${describe_ref(same_pkg.spec)}, ` +
						`${required_by} requires ${describe_ref(spec)}`,
				);
			}
			if (same_pkg.spec.name !== spec.name) {
				throw new DependencyError(
					`${key} is required under two names, "${same_pkg.spec.name}" ` +
						`(by ${same_pkg.required_by}) and "${spec.name}" (by ${required_by}) — use one name`,
				);
			}
			return;
		}
		// A name already bound to a different package.
		const existing = resolved.get(spec.name);
		if (existing) {
			throw new DependencyError(
				`dependency name "${spec.name}" refers to two different packages: ` +
					`${existing.key} (required by ${existing.required_by}) and ${key} (required by ${required_by})`,
			);
		}

		// The lock wins while the manifest entry is unchanged; otherwise
		// resolve against the remote.
		const locked = old_lock?.packages[spec.name];
		let entry: LockEntry;
		if (locked && same_source(locked, spec) && !updating(spec.name)) {
			entry = { ...locked, url: spec.url, folder: spec.folder };
		} else if (spec.commit) {
			log(`Fetching ${spec.name} (${spec.url} @ ${spec.commit})`);
			const commit = fetch_commit(project_root, spec.name, spec.url, spec.commit);
			fetched.push(spec.name);
			entry = { url: spec.url, folder: spec.folder, ref: spec_ref(spec), commit };
		} else {
			const remote = resolve_remote(spec);
			entry = {
				url: spec.url,
				folder: spec.folder,
				ref: spec_ref(spec),
				branch: remote.branch,
				commit: remote.commit,
			};
		}
		const checkout = checkout_dir(project_root, spec.name, entry.commit);
		if (!fs.existsSync(checkout)) {
			const at = entry.branch
				? `${entry.branch} @ ${entry.commit.slice(0, 12)}`
				: entry.commit.slice(0, 12);
			log(`Fetching ${spec.name} (${spec.url} ${at})`);
			fetch_commit(project_root, spec.name, spec.url, entry.commit);
			fetched.push(spec.name);
		}
		const pkg = package_dir(checkout, spec.folder);
		if (spec.folder && !(fs.existsSync(pkg) && fs.statSync(pkg).isDirectory())) {
			throw new DependencyError(
				`folder "${spec.folder}" not found in ${spec.url} (at ${entry.branch ?? describe_ref(spec)}, ` +
					`commit ${entry.commit.slice(0, 12)}) for dependency "${spec.name}"`,
			);
		}

		const node: Resolved = { spec, key, entry, required_by };
		resolved.set(spec.name, node);
		name_by_key.set(key, spec.name);

		let child_specs: DependencySpec[];
		try {
			child_specs = parse_dependencies(read_manifest(pkg), `${spec.name}/package.jsonc`);
		} catch (err) {
			throw new DependencyError((err as Error).message);
		}
		for (const child of child_specs) visit(child, [...chain, node], spec.name);
	};

	for (const spec of root_specs) visit(spec, [], "the project");

	const lock: LockFile = { version: 1, packages: {} };
	for (const [name, r] of resolved) lock.packages[name] = r.entry;

	const lock_changed = !locks_equal(old_lock, lock);
	if (lock_changed && (resolved.size > 0 || old_lock)) write_lock(project_root, lock);
	prune_checkouts(project_root, lock);
	return { lock, fetched, lock_changed };
}

function locks_equal(a: LockFile | undefined, b: LockFile): boolean {
	if (!a) return Object.keys(b.packages).length === 0;
	const names = new Set([...Object.keys(a.packages), ...Object.keys(b.packages)]);
	for (const name of names) {
		const x = a.packages[name];
		const y = b.packages[name];
		if (!x || !y) return false;
		if (
			x.url !== y.url ||
			(x.folder ?? "") !== (y.folder ?? "") ||
			x.ref !== y.ref ||
			(x.branch ?? "") !== (y.branch ?? "") ||
			x.commit !== y.commit
		) {
			return false;
		}
	}
	return true;
}

/** Remove cached checkouts no longer referenced by the lock. */
function prune_checkouts(project_root: string, lock: LockFile): void {
	const cache = path.join(project_root, PACKAGES_DIR);
	if (!fs.existsSync(cache)) return;
	const keep = new Set(
		Object.entries(lock.packages).map(([name, e]) =>
			path.basename(checkout_dir(project_root, name, e.commit)),
		),
	);
	for (const entry of fs.readdirSync(cache)) {
		if (keep.has(entry)) continue;
		if (!/^[A-Za-z_][A-Za-z0-9_]*-[0-9a-f]{12}$/.test(entry) && !entry.startsWith(".tmp-"))
			continue;
		fs.rmSync(path.join(cache, entry), { recursive: true, force: true });
	}
}

/**
 * The implicit install step of `run`/`build`/`check`/`test`: make sure every
 * dependency of the project is locked and on disk, fetching only what is
 * missing (locked commits are honoured, nothing moves forward). A project with
 * no dependencies is a no-op. Returns false (after printing the error) when
 * the dependencies could not be installed.
 */
export function ensure_dependencies(project_root: string | undefined): boolean {
	if (!project_root) return true;
	let manifest: any;
	try {
		manifest = read_manifest(project_root);
	} catch {
		return true; // a malformed manifest is reported by the compile itself
	}
	if (!manifest?.dependencies && !fs.existsSync(path.join(project_root, "package.lock.jsonc"))) {
		return true;
	}
	try {
		const result = install(project_root);
		if (result.fetched.length) console.log("");
		return true;
	} catch (err) {
		if (!(err instanceof DependencyError)) throw err;
		console.log(`Dependency error: ${err.message}`);
		return false;
	}
}
