/**
 * Nomen (both native backends) against Blood, Go, Zig and Rust: compile time, run
 * time and peak memory, as Markdown tables on stdout, each cell written as
 * soon as it is measured. See README.md.
 *
 *     bench/benchmark.sh                        # every benchmark
 *     bench/benchmark.sh lru                    # one of them
 *     bench/benchmark.sh json                   # every name containing "json"
 *     bench/benchmark.sh --runs 3 --no-compile  # a quick pass
 *
 * Every program's output is checked before anything is timed. A build
 * failure, a wrong output or a failed run marks its cell FAIL, is reported
 * on stderr after the table, and makes the exit status 1; the other cells
 * still run.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const USAGE = `Usage: bench/benchmark.sh [options] [filter...]

A filter is a benchmark's name, or part of one ("json" is both json rows).

  --runs N       timed runs per program (default 5)
  --warmup N     untimed runs before them (default 2)
  --no-compile   leave out the compile-time table
  --check        build everything and check the outputs, without timing
  --stddev       show each run time as mean ± standard deviation
  --list         print the benchmark names
`;

const ROOT = path.resolve(import.meta.dirname, "..");
const BENCH = path.join(ROOT, "bench");
const RUST = path.join(BENCH, "rust");

// bddicken/languages has no licence file, so its Go, Rust and Zig sources
// are fetched at this commit, not copied in here.
const UPSTREAM_URL = "https://github.com/bddicken/languages.git";
const UPSTREAM_COMMIT = "48fce55eef1aab3d88cbc969ae0824d6fca31fcc";

// Not $TMPDIR: macOS's daily cleanup deletes old files there and leaves the
// folders, which breaks the clone.
const CACHE =
	process.env.BENCH_CACHE ??
	path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"), "nomen_bench");
const UPSTREAM = path.join(CACHE, "languages");

const BLOOD_VERSION = "0.0.27";
const BLOOD = process.env.BLOOD ?? path.join(CACHE, `blood-${BLOOD_VERSION}`, "blood");

const NCPU = os.cpus().length;

type Lang = "nomen" | "nomen_c" | "blood" | "go" | "zig" | "rust";
const LANGS: Lang[] = ["nomen", "nomen_c", "blood", "go", "zig", "rust"];
const LABELS: Record<Lang, string> = {
	nomen: "Nomen/A",
	nomen_c: "Nomen/C",
	blood: "Blood",
	go: "Go",
	zig: "Zig",
	rust: "Rust",
};

interface Bench {
	name: string;
	args: string[];
	/** File under zig/src. */
	zig: string;
	/** Build Zig as ReleaseSafe, which checks array bounds (and overflow). */
	zig_safe?: boolean;
	/** File under rust/; absent for an upstream benchmark. */
	rust?: string;
	/**
	 * Sets of languages whose outputs must agree, where not every language
	 * prints the same thing. An upstream benchmark is checked by upstream's
	 * check.sh instead.
	 */
	groups?: Lang[][];
	/** Rewrites an output before comparing, to drop formatting differences. */
	tidy?: (output: string) => string;
	/** From bddicken/languages: Go and Rust are its programs unchanged, with
	 *  its input.txt as arguments. */
	upstream?: boolean;
}

// serde_json parses two of the sample's numbers to a neighbouring float,
// which prints one digit longer, so Rust's lengths differ.
const JSON_GROUPS: Lang[][] = [["nomen", "nomen_c", "blood", "go", "zig"]];

const here = (file: string): string => path.join(BENCH, file);

// Sizing rule: a workload should dominate process startup (~2 ms in every
// language here) and land Nomen inside ~20 ms–5 s. The rows with a fixed
// input (knucleotide, regex-redux) are exempt.
//
// Rows without -mt are single-threaded in every language; a -mt row runs the
// same algorithm on every core, split into the same chunks (README.md). The
// trailing NCPU is Nomen's worker-pool size; the others ignore it.
const BENCHES: Bench[] = [
	{ name: "pidigits", args: ["4000"], zig: "pidigits1.zig", rust: "pidigits1.rs" },
	{
		name: "helloworld",
		args: ["0"],
		zig: "helloworld1.zig",
		rust: "helloworld1.rs",
		// Nomen doesn't print the argument.
		tidy: (s) => s.replace(" 0!", "!"),
	},
	{ name: "fannkuch-redux", args: ["11"], zig: "fannkuch-redux1.zig", rust: "fannkuch-redux1.rs" },
	{ name: "binarytrees", args: ["18"], zig: "binarytrees1.zig", rust: "binarytrees5.rs" },
	{
		name: "merkletrees",
		args: ["17"],
		zig: "merkletrees1.zig",
		rust: "merkletrees1.rs",
		tidy: (s) => s.replace(/check: true/g, "check: 1"),
	},
	{ name: "nsieve", args: ["12"], zig: "nsieve1.zig", rust: "nsieve1.rs" },
	{ name: "lru", args: ["1000", "20000000"], zig: "lru1.zig", rust: "lru1.rs" },
	{
		name: "knucleotide",
		args: [here("knucleotide_input.txt")],
		zig: "knucleotide1.zig",
		rust: "knucleotide8.rs",
		// Equal frequencies come in any order.
		tidy: (s) => s.split("\n").sort().join("\n"),
	},
	{
		name: "json-serde",
		args: [here("sample.json"), "25000"],
		zig: "json-serde1.zig",
		rust: "json-serde1.rs",
		groups: JSON_GROUPS,
	},
	{
		name: "json-serde-typed",
		args: [here("sample.json"), "25000"],
		zig: "json-serde-typed1.zig",
		rust: "json-serde-typed1.rs",
		groups: JSON_GROUPS,
	},
	{
		name: "regex-redux",
		args: [here("25000_in")],
		zig: "regex-redux1.zig",
		rust: "regex-redux6.rs",
	},
	{ name: "nbody", args: ["5000000"], zig: "nbody1.zig", rust: "nbody1.rs" },
	{ name: "spectral-norm", args: ["1500"], zig: "spectral-norm1.zig", rust: "spectral-norm1.rs" },
	{
		name: "mandelbrot",
		args: ["2000"],
		zig: "mandelbrot1.zig",
		rust: "mandelbrot8.rs",
	},
	{
		name: "edigits",
		args: ["50000"],
		zig: "edigits1.zig",
		rust: "edigits1.rs",
		// Nomen prints the decimal point.
		tidy: (s) => s.replace("2.7", "27"),
	},
	{ name: "components", args: ["200000", "20"], zig: "components1.zig", rust: "components1.rs" },
	{
		name: "circuit-checked",
		args: ["16", "100000"],
		zig: "circuit-checked1.zig",
		zig_safe: true,
		rust: "circuit-checked1.rs",
	},
	{ name: "particles", args: ["100000", "1000"], zig: "particles1.zig", rust: "particles1.rs" },
	{ name: "wordcount", args: ["200000", "20"], zig: "wordcount1.zig", rust: "wordcount1.rs" },
	{ name: "carts", args: ["1000000"], zig: "carts1.zig", rust: "carts1.rs" },
	{ name: "orders", args: ["100000", "20"], zig: "orders1.zig", rust: "orders1.rs" },
	{ name: "fibonacci", args: [], zig: "fibonacci1.zig", upstream: true },
	{ name: "loops", args: [], zig: "loops1.zig", upstream: true },
	{ name: "levenshtein", args: [], zig: "levenshtein1.zig", upstream: true },
	{
		name: "fannkuch-redux-mt",
		args: ["11", `${NCPU}`],
		zig: "fannkuch-redux-mt.zig",
		rust: "fannkuch-redux-mt.rs",
	},
	{
		name: "binarytrees-mt",
		args: ["19", `${NCPU}`],
		zig: "binarytrees-mt.zig",
		rust: "binarytrees-mt.rs",
	},
	{
		name: "mandelbrot-mt",
		args: ["16000", `${NCPU}`],
		zig: "mandelbrot-mt.zig",
		rust: "mandelbrot-mt.rs",
	},
	{
		name: "spectral-norm-mt",
		args: ["8000", `${NCPU}`],
		zig: "spectral-norm-mt.zig",
		rust: "spectral-norm-mt.rs",
		tidy: (s) => Number(s).toFixed(9),
	},
];

// ── Command line ────────────────────────────────────────────────────────────

let runs = 5;
let warmup = 2;
let compile_table = true;
let check_only = false;
let show_stddev = false;
const selected = new Set<string>();

function usage_error(message: string): never {
	console.error(`${message}\n\n${USAGE}`);
	process.exit(2);
}

function count_arg(flag: string, value: string | undefined, min: number): number {
	const n = Number(value);
	if (!Number.isInteger(n) || n < min) usage_error(`${flag} needs a whole number, at least ${min}`);
	return n;
}

const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
	const a = argv[i];
	if (a === "--runs") runs = count_arg(a, argv[++i], 2);
	else if (a === "--warmup") warmup = count_arg(a, argv[++i], 0);
	else if (a === "--no-compile") compile_table = false;
	else if (a === "--check") {
		check_only = true;
		compile_table = false;
	} else if (a === "--stddev") show_stddev = true;
	else if (a === "--list") {
		console.log(BENCHES.map((b) => b.name).join("\n"));
		process.exit(0);
	} else if (a === "--help" || a === "-h") {
		console.log(USAGE);
		process.exit(0);
	} else if (a.startsWith("-")) usage_error(`unknown option: ${a}`);
	else {
		// A full name is that benchmark alone (not its -mt row too).
		const exact = BENCHES.filter((b) => b.name === a);
		const matches = exact.length ? exact : BENCHES.filter((b) => b.name.includes(a));
		if (a === "" || matches.length === 0) usage_error(`no benchmark matches: ${a}`);
		for (const b of matches) selected.add(b.name);
	}
}
const benches = selected.size ? BENCHES.filter((b) => selected.has(b.name)) : BENCHES;

// ── Helpers ─────────────────────────────────────────────────────────────────

/** Failures since the last table ended: printed after it, not in its rows. */
let pending: string[] = [];
let failures = 0;

function note(message: string): void {
	console.error(message);
}

function fail(message: string): void {
	failures++;
	pending.push(`FAIL  ${message}`);
}

interface RunOptions {
	cwd?: string;
	env?: Record<string, string>;
}

/** Run a command; `error` is null when it exited 0. */
function run(
	cmd: string,
	args: string[],
	options: RunOptions = {},
): { stdout: Buffer; error: string | null } {
	const r = spawnSync(cmd, args, {
		cwd: options.cwd,
		env: { ...process.env, ...options.env },
		maxBuffer: 1 << 30,
	});
	let error: string | null = null;
	if (r.error) error = r.error.message;
	else if (r.status !== 0) {
		const why = r.signal ? `killed by ${r.signal}` : `exit status ${r.status}`;
		error = `${why}\n${r.stderr.toString().trim().split("\n").slice(0, 10).join("\n")}`;
	}
	return { stdout: r.stdout ?? Buffer.alloc(0), error };
}

function must(cmd: string, args: string[], options: RunOptions = {}): string {
	const r = run(cmd, args, options);
	if (r.error) {
		note(`${cmd} ${args[0] ?? ""} failed: ${r.error}`);
		process.exit(1);
	}
	return r.stdout.toString();
}

/** Thread settings: one core, except in the -mt rows. */
function thread_env(b: Bench): Record<string, string> {
	const n = b.name.endsWith("-mt") ? `${NCPU}` : "1";
	return { BLOOD_THREADS: n, GOMAXPROCS: n, RAYON_NUM_THREADS: n };
}

function args_for(b: Bench): string[] {
	if (!b.upstream) return b.args;
	const input = fs.readFileSync(path.join(UPSTREAM, b.name, "input.txt"), "utf8");
	return input.split(/\s+/).filter((w) => w !== "");
}

/**
 * The slower Nomen backend's figure as a ratio of each competitor's,
 * competitors slowest first: above 1.0 Nomen is behind, below 1.0 ahead.
 * Taking the slower backend keeps the column honest: neither is picked for
 * its good rows.
 */
function compare(cells: Map<Lang, number>): string {
	const nomen = Math.max(cells.get("nomen") ?? 0, cells.get("nomen_c") ?? 0);
	const others = (["blood", "go", "zig", "rust"] as Lang[])
		.map((l) => cells.get(l) ?? 0)
		.filter((v) => v > 0)
		.sort((x, y) => y - x);
	if (nomen <= 0 || others.length === 0) return "-";
	return others.map((v) => (nomen / v).toFixed(1)).join(" ");
}

type Values = Map<string, Map<Lang, number>>;

const NAME_WIDTH = Math.max("Benchmark".length, ...benches.map((b) => b.name.length));
const COMPARE_WIDTH = 19;

/**
 * A Markdown table written cell by cell, so each figure shows as soon as it
 * is known. The columns' widths are therefore fixed up front.
 */
class Table {
	constructor(
		title: string,
		private width: number,
	) {
		const widths = [NAME_WIDTH, ...LANGS.map(() => width), COMPARE_WIDTH];
		const names = ["Benchmark", ...LANGS.map((l) => LABELS[l]), "Compare"];
		const heads = names.map((n, i) => (i === 0 ? n.padEnd(widths[i]) : n.padStart(widths[i])));
		const rule = widths.map((w, i) => (i === 0 ? "-".repeat(w) : `${"-".repeat(w - 1)}:`));
		process.stdout.write(`### ${title}\n\n| ${heads.join(" | ")} |\n| ${rule.join(" | ")} |\n`);
	}

	start_row(bench: string): void {
		process.stdout.write(`| ${bench.padEnd(NAME_WIDTH)} |`);
	}

	/** The row's next cell; undefined is a failed one. */
	cell(text: string | undefined): void {
		process.stdout.write(` ${(text ?? "FAIL").padStart(this.width)} |`);
	}

	end_row(cells: Map<Lang, number> | undefined): void {
		process.stdout.write(` ${compare(cells ?? new Map()).padStart(COMPARE_WIDTH)} |\n`);
	}

	end(): void {
		process.stdout.write("\n");
		for (const message of pending) note(message);
		pending = [];
	}
}

function set(values: Values, bench: string, lang: Lang, value: number): void {
	if (!values.has(bench)) values.set(bench, new Map());
	values.get(bench)!.set(lang, value);
}

// ── Setup ───────────────────────────────────────────────────────────────────

for (const tool of ["go", "zig", "cargo", "clang", "hyperfine"]) {
	const r = spawnSync("sh", ["-c", `command -v ${tool}`]);
	if (r.status !== 0) {
		note(`missing: ${tool}`);
		process.exit(1);
	}
}

if (run(BLOOD, ["--version"]).error) {
	note(`missing: Blood at ${BLOOD}; README.md says how to install it, or set $BLOOD`);
	process.exit(1);
}

fs.mkdirSync(CACHE, { recursive: true });
// Binaries go in a folder of their own per run, so runs from two worktrees
// can't overwrite each other's.
const WORK = fs.mkdtempSync(path.join(CACHE, "run-"));
process.on("exit", () => fs.rmSync(WORK, { recursive: true, force: true }));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(130));

const bin = (b: Bench, lang: Lang): string => path.join(WORK, `${lang}-${b.name}`);

if (benches.some((b) => b.upstream)) {
	const git_dir = ["--git-dir", path.join(UPSTREAM, ".git")];
	if (run("git", [...git_dir, "rev-parse", "-q", "--verify", "HEAD"]).error) {
		note(`Fetching ${UPSTREAM_URL}...`);
		fs.rmSync(UPSTREAM, { recursive: true, force: true });
		must("git", ["clone", "-q", UPSTREAM_URL, UPSTREAM]);
	}
	if (must("git", ["-C", UPSTREAM, "rev-parse", "HEAD"]).trim() !== UPSTREAM_COMMIT) {
		run("git", ["-C", UPSTREAM, "fetch", "-q", "origin", UPSTREAM_COMMIT]);
		must("git", ["-C", UPSTREAM, "checkout", "-q", UPSTREAM_COMMIT]);
	}
}

// ── Build ───────────────────────────────────────────────────────────────────

// Compile times measure each benchmark's own code, so everything shared is
// prepared first, untimed: the Nomen compiler is bundled once (go, zig and
// cargo are prebuilt too), Rust's dependencies are compiled, and Go's
// standard library goes into a build cache private to this run.
const COMPILER = path.join(WORK, "compile_nomen.mjs");
must(path.join(ROOT, "node_modules", ".bin", "esbuild"), [
	path.join(BENCH, "compile_nomen.ts"),
	"--bundle",
	"--platform=node",
	"--format=esm",
	`--outfile=${COMPILER}`,
	"--log-level=error",
]);
const GO_ENV = { GOCACHE: path.join(WORK, "go-cache") };

function go_source(b: Bench): string {
	return b.upstream
		? path.join(UPSTREAM, b.name, "go", "code.go")
		: path.join(BENCH, "go", `${b.name}.go`);
}

function rust_manifest(b: Bench): string {
	return path.join(b.upstream ? path.join(UPSTREAM, b.name, "rust") : RUST, "Cargo.toml");
}

function cargo_build(b: Bench): string | null {
	const name = b.upstream ? "code" : b.name;
	return run("cargo", [
		"build",
		"-q",
		"--release",
		"--bin",
		name,
		"--manifest-path",
		rust_manifest(b),
	]).error;
}

function build_nomen(b: Bench, lang: Lang): string | null {
	const arch = lang === "nomen" ? "aarch64" : "c";
	const source = path.join(BENCH, "nomen", `${b.name}.nm`);
	return run(process.execPath, [COMPILER, source, bin(b, lang), path.join(ROOT, "core"), arch])
		.error;
}

function build_blood(b: Bench): string | null {
	const name = b.name.replace(/-/g, "_");
	const dir = path.join(WORK, `blood-src-${b.name}`);
	fs.mkdirSync(dir);
	const source = path.join(BENCH, "blood", b.name);
	fs.copyFileSync(`${source}.blood`, path.join(dir, "main.blood"));
	// A program that uses a package of Blood's has its lock file beside it.
	let deps = "";
	if (fs.existsSync(`${source}.lock`)) {
		fs.copyFileSync(`${source}.lock`, path.join(dir, "package.lock"));
		const names = [...fs.readFileSync(`${source}.lock`, "utf8").matchAll(/name: "(\w+)"/g)];
		deps = names.map((m) => `Dep { name: "${m[1]}", source: .Blood }`).join(", ");
	}
	fs.writeFileSync(
		path.join(dir, "package.blood"),
		`Package {\n    name: "${name}"\n    src: "."\n    entry: "${name}.main"\n    deps: [${deps}]\n}\n`,
	);
	// A new store and no object cache, so Blood doesn't reuse an earlier build.
	const args = ["--db", path.join(dir, "store"), "build", `${name}.main`, "-o", bin(b, "blood")];
	return run(BLOOD, args, { cwd: dir, env: { BLOOD_OBJ_CACHE: "0" } }).error;
}

function build_go(b: Bench): string | null {
	// Go's cache is keyed on content, so a unique comment on a copy makes it
	// compile the benchmark itself rather than reuse the warm-up's result.
	const copy = path.join(WORK, `${b.name}.go`);
	fs.writeFileSync(copy, `${fs.readFileSync(go_source(b), "utf8")}\n// ${WORK}\n`);
	// (Upstream's own build flags for its programs.)
	const flags = b.upstream ? ["-ldflags", "-s -w"] : [];
	return run("go", ["build", ...flags, "-o", bin(b, "go"), copy], { env: GO_ENV }).error;
}

function build_zig(b: Bench): string | null {
	let source = path.join(BENCH, "zig", "src", b.zig);
	const kernel = path.join(UPSTREAM, b.name, "zig", `${b.name}.zig`);
	if (b.upstream && fs.readFileSync(source, "utf8").includes("kernel.zig")) {
		// Our entry point beside upstream's kernel.
		const dir = path.join(WORK, `zig-src-${b.name}`);
		fs.mkdirSync(dir);
		fs.copyFileSync(source, path.join(dir, "main.zig"));
		fs.copyFileSync(kernel, path.join(dir, "kernel.zig"));
		source = path.join(dir, "main.zig");
	}
	// A cache private to this run, so Zig doesn't reuse an earlier build.
	const cache = ["--cache-dir", path.join(WORK, "zig-cache")];
	const out = `-femit-bin=${bin(b, "zig")}`;
	const mode = b.zig_safe ? "ReleaseSafe" : "ReleaseFast";
	return run("zig", ["build-exe", "-O", mode, "-lc", ...cache, out, source]).error;
}

function build_rust(b: Bench): string | null {
	const dir = path.dirname(rust_manifest(b));
	const source = b.upstream
		? path.join(dir, "src", `${b.name}.rs`)
		: path.join(RUST, b.rust ?? `${b.name}.rs`);
	// Newer than the last build, so cargo compiles it again.
	const now = new Date();
	fs.utimesSync(source, now, now);
	const error = cargo_build(b);
	if (error) return error;
	const name = b.upstream ? "code" : b.name;
	fs.copyFileSync(path.join(dir, "target", "release", name), bin(b, "rust"));
	return null;
}

const BUILDERS: Record<Lang, (b: Bench) => string | null> = {
	nomen: (b) => build_nomen(b, "nomen"),
	nomen_c: (b) => build_nomen(b, "nomen_c"),
	blood: build_blood,
	go: build_go,
	zig: build_zig,
	rust: build_rust,
};

/** Programs that built and print the right thing: the ones worth timing. */
const good = new Set<string>();

const compile_ms: Values = new Map();

function build(b: Bench, lang: Lang): void {
	const start = process.hrtime.bigint();
	const error = BUILDERS[lang](b);
	const ms = Number(process.hrtime.bigint() - start) / 1e6;
	if (error) return fail(`${b.name} / ${LABELS[lang]}: build failed: ${error}`);
	good.add(bin(b, lang));
	set(compile_ms, b.name, lang, ms);
}

// Without this table, each benchmark is built as its run-time row starts.
if (compile_table) {
	const table = new Table("Compile times (ms)", 7);
	for (const b of benches) {
		table.start_row(b.name);
		run("go", ["build", "-o", "/dev/null", go_source(b)], { env: GO_ENV });
		cargo_build(b);
		for (const lang of LANGS) {
			build(b, lang);
			table.cell(compile_ms.get(b.name)?.get(lang)?.toFixed(0));
		}
		table.end_row(compile_ms.get(b.name));
	}
	table.end();
}

// ── Check outputs ───────────────────────────────────────────────────────────

/** An output with its runs of spaces made single and its ends trimmed. */
function squeeze(out: Buffer): string {
	return out
		.toString("latin1")
		.replace(/\r/g, "")
		.replace(/[ \t]+/g, " ")
		.replace(/^ | $/gm, "")
		.trim();
}

function check_outputs(b: Bench): void {
	const wrong = (lang: Lang, why: string): void => {
		fail(`${b.name} / ${LABELS[lang]}: ${why}`);
		good.delete(bin(b, lang));
	};
	const outputs = new Map<Lang, string>();
	for (const lang of LANGS) {
		const exe = bin(b, lang);
		if (!good.has(exe)) continue;
		const r = run(exe, args_for(b), { env: thread_env(b) });
		const out = squeeze(r.stdout);
		if (r.error) wrong(lang, r.error);
		else if (out === "") wrong(lang, "printed nothing");
		else outputs.set(lang, b.tidy ? b.tidy(out) : out);
	}
	if (b.upstream) {
		const cwd = path.join(UPSTREAM, b.name);
		for (const [lang, out] of outputs) {
			if (run("bash", ["check.sh", out], { cwd }).error)
				wrong(lang, `wrong output: ${out.slice(0, 200)}`);
		}
		return;
	}
	for (const group of b.groups ?? [LANGS]) {
		const votes = new Map<string, Lang[]>();
		for (const lang of group) {
			const out = outputs.get(lang);
			if (out !== undefined) votes.set(out, [...(votes.get(out) ?? []), lang]);
		}
		if (votes.size <= 1) continue;
		// The most common output wins; on a tie nobody is right.
		const ranked = [...votes.values()].sort((x, y) => y.length - x.length);
		const agreed = ranked[0].length > ranked[1].length ? ranked[0] : [];
		const expected = agreed.map((l) => LABELS[l]).join(", ") || "the others";
		for (const langs of ranked) {
			if (langs === agreed) continue;
			for (const lang of langs) wrong(lang, `output differs from ${expected}`);
		}
	}
}

// ── Time ────────────────────────────────────────────────────────────────────

function quote(word: string): string {
	return `'${word.replace(/'/g, `'\\''`)}'`;
}

/** Peak resident memory of one run, for a hyperfine that doesn't report it. */
function peak_bytes(exe: string, args: string[], env: Record<string, string>): number | undefined {
	const report = path.join(WORK, "memory.txt");
	const flag = process.platform === "darwin" ? "-l" : "-v";
	if (run("/usr/bin/time", [flag, "-o", report, exe, ...args], { env }).error) return undefined;
	const text = fs.readFileSync(report, "utf8");
	const bsd = /(\d+)\s+maximum resident set size/.exec(text);
	if (bsd) return Number(bsd[1]);
	const gnu = /Maximum resident set size \(kbytes\): (\d+)/.exec(text);
	return gnu ? Number(gnu[1]) * 1024 : undefined;
}

const run_ms: Values = new Map();
const memory_mb: Values = new Map();

/** Time one program: its mean (± stddev with --stddev), or undefined if it failed. */
function time(b: Bench, lang: Lang): string | undefined {
	const exe = bin(b, lang);
	if (!good.has(exe)) return undefined;
	const args = args_for(b);
	const env = thread_env(b);
	const json = path.join(WORK, "hyperfine.json");
	const command = [exe, ...args].map(quote).join(" ");
	const counts = ["--runs", `${runs}`, "--warmup", `${warmup}`];
	const r = run(
		"hyperfine",
		["-N", "--style", "none", "--output=pipe", ...counts, "--export-json", json, command],
		{ env },
	);
	if (r.error) {
		fail(`${b.name} / ${LABELS[lang]}: ${r.error}`);
		return undefined;
	}
	// hyperfine 1.x puts mean and stddev on the result; 2.x nests them
	// under summary.time_wall_clock and adds peak memory.
	const result = JSON.parse(fs.readFileSync(json, "utf8")).results[0];
	const clock = result.summary?.time_wall_clock ?? result;
	set(run_ms, b.name, lang, clock.mean * 1000);
	const bytes = result.summary?.memory_peak_resident?.mean ?? peak_bytes(exe, args, env);
	if (bytes) set(memory_mb, b.name, lang, bytes / 1048576);
	const mean = (clock.mean * 1000).toFixed(1);
	return show_stddev ? `${mean} ± ${(clock.stddev * 1000).toFixed(1)}` : mean;
}

if (check_only) {
	for (const b of benches) {
		for (const lang of LANGS) build(b, lang);
		check_outputs(b);
		const passed = LANGS.filter((lang) => good.has(bin(b, lang)));
		console.log(`${b.name}: ${passed.map((lang) => LABELS[lang]).join(", ")} ok`);
		for (const message of pending) note(message);
		pending = [];
	}
	if (failures > 0) note(`${failures} failure(s)`);
	process.exit(failures > 0 ? 1 : 0);
}

const run_table = show_stddev
	? new Table("Run times (ms, mean ± stddev)", 14)
	: new Table("Run times (ms)", 7);
for (const b of benches) {
	run_table.start_row(b.name);
	if (!compile_table) for (const lang of LANGS) build(b, lang);
	check_outputs(b);
	for (const lang of LANGS) run_table.cell(time(b, lang));
	run_table.end_row(run_ms.get(b.name));
}
run_table.end();

const memory_table = new Table("Peak memory (MB)", 7);
for (const b of benches) {
	memory_table.start_row(b.name);
	for (const lang of LANGS) memory_table.cell(memory_mb.get(b.name)?.get(lang)?.toFixed(1));
	memory_table.end_row(memory_mb.get(b.name));
}
memory_table.end();

if (failures > 0) {
	note(`${failures} failure(s), listed above`);
	process.exit(1);
}
