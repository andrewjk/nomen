// convert_tests.mjs TO [filter]: writes the Nomen programs in the current compiler's tests (test/**/*.test.ts) as files for
// `nomen test`, a file for each of theirs. dev/record.sh has to have written them in build/recorded. What a program has to
// print, or which error it has to have, is what this compiler makes of it; where that isn't what the test says is listed in
// build/convert_differs.txt. The files that are there are written again, and the others removed (without a filter). A test that can't share a program with the others gets a file of its own. What can't be
// converted is listed in build/convert_left_out.txt.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import util from "node:util";

import { ts } from "../../tools/translate/types.mjs";

const run = util.promisify(execFile);
const here = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const root = path.resolve(here, "../..");
const build = `${here}/build`;
const nomen = `${build}/nomenf`;
const to = path.resolve(process.argv[2]);
const filter = process.argv[3] ?? "";
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
const left_out = [];
const differs = [];
const leave_out = (it, why) => void left_out.push(`${it.name}: ${why}`);

// ---- Finding them

/** The comments before the tests of a file, by title. */
function comments_of(file) {
	const text = read(`${root}/${file}`);
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
	const found = new Map();
	const visit = (node) => {
		if (ts.isCallExpression(node) && /(^|\.)(test|it)(\.\w+)*$/.test(node.expression.getText())) {
			const first = node.arguments[0];
			if (first && ts.isStringLiteralLike(first)) {
				const ranges = ts.getLeadingCommentRanges(text, node.parent.getFullStart()) ?? [];
				found.set(first.text, ranges.map((range) => text.slice(range.pos, range.end)).join("\n"));
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}
/** What is in the `main` of a program that is only that, and its imports. */
function only_main(source) {
	const found = /^((?:\s*import [^\n]*\n)*)\s*(?:pub )?func main = \(\) \{\n([^]*)\n\}\s*$/.exec(
		source,
	);
	if (!found) return undefined;
	let depth = 0;
	for (const c of found[2].replace(/"(?:[^"\\\n]|\\.)*"|\/\/.*/g, "").replace(/[^{}]/g, "")) {
		depth += c === "{" ? 1 : -1;
		if (depth < 0) return undefined;
	}
	return {
		imports: (found[1].match(/import .*/g) ?? []).map((line) => line.trim()),
		body: found[2],
	};
}
/** The programs of each file, as the current compiler's tests have them. */
function recorded() {
	const all = new Map();
	const records = fs
		.readdirSync(`${build}/recorded`)
		.flatMap((name) => read(`${build}/recorded/${name}`).split("\n").filter(Boolean))
		.map((line) => JSON.parse(line));
	for (const one of records) {
		if (!one.file.includes(filter) || /docs_cli/.test(one.file)) continue;
		if (!all.has(one.file)) all.set(one.file, new Map());
		const list = all.get(one.file);
		const key = one.source.trim();
		const had = list.get(key) ?? { source: one.source, options: {}, title: undefined };
		// (A program that is only looked at in one test and run in another is run.)
		if (one.kind === "output") {
			had.expected ??= one.expected;
			had.title = had.runs ? had.title : one.title;
			had.runs = true;
		} else had.errors ??= one.errors;
		had.title ??= one.title;
		had.label ??= one.label;
		Object.assign(had.options, one.options);
		list.set(key, had);
	}
	return new Map(
		[...all].sort().map(([file, list]) => {
			const comments = comments_of(file);
			return [
				file,
				[...list.values()].map((one, n) => {
					const title = one.title
						.split(" > ")
						.pop()
						.replace(/ \((c|aarch64|js)\)$|^(c|aarch64|js): /g, "");
					const main = only_main(one.source);
					return {
						...one,
						name: `${file.replace(/^test\//, "").replace(/\W/g, "_")}_${n}`,
						title: one.label
							? `${title.replace(/ \(one program\)$/, "")} ${one.label.replace(/_/g, " ")}`
							: title,
						comment: one.label ? "" : (comments.get(title) ?? ""),
						whole: !main,
						imports: main ? main.imports : [],
						text: main ? main.body : one.source,
						warns: /\bwarn/.test(title),
					};
				}),
			];
		}),
	);
}

// ---- Writing them

function dedent(text) {
	const lines = text
		.replace(/^\s*\n/, "")
		.trimEnd()
		.split("\n");
	const indents = lines.filter((line) => line.trim()).map((line) => /^[\t ]*/.exec(line)[0]);
	let common = indents[0] ?? "";
	for (const one of indents) while (!one.startsWith(common)) common = common.slice(0, -1);
	return lines.map((line) => line.slice(common.length).trimEnd());
}
const indent = (lines) => lines.map((line) => (line ? `\t${line}` : ""));
const escape = (text) =>
	text
		.replace(/\\/g, "\\\\")
		.replace(/"/g, '\\"')
		// eslint-disable-next-line no-control-regex
		.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, (c) =>
			c === "\r" ? "\\r" : `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`,
		);
/** A literal: on a line for each of its own if it is long. */
function literal(text, always) {
	const lines = text.split("\n");
	if (!always && (lines.length < 3 || (lines.length < 8 && text.length < 60)))
		return `"${lines.map((line) => escape(line).replace(/\t/g, "\\t")).join("\\n")}"`;
	return `"${lines.map((line) => escape(line)).join('\n\t\t"')}"`;
}
function slug(title) {
	let text = title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_|_$/g, "");
	if (text.length > 64) text = text.slice(0, 64).replace(/_[^_]*$/, "");
	return text;
}
function note(it) {
	const lines = it.comment
		.replace(/^\s*(\/\/ ?|\/\*\*?|\*\/| \* ?)/gm, "")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line && !/oxlint|eslint|TODO: enabled/.test(line));
	if (slug(it.title) !== it.slug || it.title.length > 64) lines.unshift(it.title);
	return lines.filter(Boolean).map((line) => `// ${line}`);
}
const IMPORT = /^[\t ]*import\s+\S.*$/gm;
const MAIN = /^([ \t]*)(?:pub\s+)?func main = \((?:Init init)?\)/m;
/** What a task that nobody waits for prints can come in the next test, and two can come in any order. */
const RACY = read(`${here}/dev/racy_tests.txt`).split("\n").filter(Boolean);
/** What differs from what the test says, and is right (see RULE_CHANGES.md): all that isn't listed is left out. */
const AGREED = new Set(
	read(`${here}/dev/agreed_tests.txt`)
		.split("\n")
		.map((line) => line.split(" ")[0]),
);
const INIT = /(?<![#\w])init\b/g;

/** A program as what comes in a test, or with its parts outside of it. */
function written(it, is_alone, is_early) {
	const whole = it.whole;
	const imports = [...it.imports, ...(it.text.match(IMPORT) ?? []).map((line) => line.trim())];
	let body = dedent(it.text.replace(IMPORT, ""));
	const t = /(?<![\w.])t(?!\w)/.test(body.join("\n")) ? "tester" : "t";
	let before = [];
	if (whole && MAIN.test(it.text)) {
		body = body
			.join("\n")
			.replace(MAIN, `$1func ${is_alone ? "program" : "main"} = ()`)
			.split("\n");
		if (is_alone) {
			before = [...body, ""];
			body = ["program()"];
		} else body.push("main()");
	}
	const first = [];
	const last = [];
	if (it.panic !== undefined) first.push(`${t}.expect_panic(${literal(it.panic)})`);
	else if (it.exit || it.exits) first.push(`${t}.expect_exit(${it.exit ?? 0})`);
	(it.exit || it.exits || is_early ? first : last).push(
		`${t}.expect_output(${literal(it.output)})`,
	);
	const lines = [
		...before,
		...note(it),
		`pub func test_${it.slug} = (ref Tester ${t}) {`,
		...indent([...first, ...body, ...last]),
		"}",
	];
	return { imports, lines };
}
function written_error(it) {
	const source = it.text.replace(/^\s*\n/, "");
	const lines = dedent(source).join("\n");
	return {
		imports: [],
		lines: [
			...note(it),
			`pub func test_${it.slug} = (ref Tester t) {`,
			`\tt.${it.code ? (it.warns ? "expect_warning" : "expect_error") : it.warns ? "expect_no_warnings" : "expect_compiles"}(`,
			`\t\t${literal(lines, true)},`,
			...(it.code ? [`\t\t"${it.code}",`] : []),
			...(it.line > 0 ? [`\t\t${it.line},`] : []),
			`\t)`,
			`}`,
		],
	};
}
/** Whether there is a `return` outside of the functions in it. */
function leaves_early(text) {
	const open = [];
	for (const line of text.split("\n")) {
		const is_func = /\bfunc\b|#\w+ = \(/.test(line);
		if (!is_func && !open.includes(true) && /\breturn\b/.test(line)) return true;
		for (const c of line) {
			if (c === "{") open.push(is_func);
			else if (c === "}") open.pop();
		}
	}
	return false;
}
/** A file, and which of its lines are whose. */
function file_of(parts) {
	const imports = [
		...new Set(["import System", "import System::Test", ...parts.flatMap((part) => part.imports)]),
	].sort();
	const lines = [...imports];
	const ranges = [];
	for (const part of parts) {
		lines.push("");
		const from = lines.length + 1;
		for (const line of part.lines) lines.push(...line.split("\n"));
		ranges.push({ it: part.it, from, to: lines.length });
	}
	return { text: `${lines.join("\n")}\n`, ranges };
}

// ---- What each has to do

async function look(it) {
	if (it.options.provideStdin !== undefined || it.options.args?.length)
		return leave_out(it, "needs arguments");
	if (it.options.platform && it.options.platform !== "macos")
		return leave_out(it, "for another platform");
	const folder = `${work}/${it.name}/src`;
	const program = `${folder}/main.nm`;
	fs.mkdirSync(folder, { recursive: true });
	fs.writeFileSync(program, it.source);
	let checked = await run(nomen, ["check", "--in", program]).catch((e) => e);
	// (Statements outside of a function: they go in `main`, with the rest.)
	if (
		/#expected_declaration|#main_missing/.test(`${checked.stdout}${checked.stderr}`) &&
		it.errors?.length === 0 &&
		!/\bfunc main = /.test(it.source.replace(/\nmain\(\)/, ""))
	) {
		const imports = [
			...new Set(["import System", ...(it.source.match(IMPORT) ?? []).map((line) => line.trim())]),
		];
		const body = it.source.replace(IMPORT, "");
		const source = `${imports.join("\n")}\n\npub func main = () {\n${body}\n}\n`;
		fs.writeFileSync(program, source);
		const second = await run(nomen, ["check", "--in", program]).catch((e) => e);
		if (!/^Error: /m.test(`${second.stdout}${second.stderr}`)) {
			checked = second;
			Object.assign(it, { source, imports, text: body, whole: false });
		} else fs.writeFileSync(program, it.source);
	}
	const reports = `${checked.stdout}${checked.stderr}`.split(/^(?=Error: |Warning: )/m);
	const errors = reports.filter((one) => one.startsWith("Error: "));
	const warnings = reports.filter(
		(one) => one.startsWith("Warning: ") && / File: .*main\.nm:/.test(one),
	);
	if (
		it.errors &&
		!it.errors.length &&
		/#(cannot_access_\w+|raw_not_allowed|library_only)\b|internal to its package|Only the library can/.test(
			errors[0] ?? "",
		)
	)
		return leave_out(it, "uses the library's insides");
	const error = errors[0] ?? (it.warns && !it.runs ? warnings[0] : undefined);
	const has_main = /\bfunc main = /.test(it.source);
	if (errors.length && it.errors && !it.errors.length)
		differs.push(`refused ${it.name} (${it.title}): ${errors[0].split("\n")[0]}`);
	if (!errors.length && it.errors?.length)
		differs.push(`accepted ${it.name} (${it.title}): ${it.errors[0].message.split("\n")[0]}`);
	if (!errors.length && it.errors?.length && !AGREED.has(it.name)) return leave_out(it, "accepted");
	// (Code with other imports than the usual one is a file of its own.)
	if (
		(error || !has_main || (it.warns && !it.runs)) &&
		it.imports.join() !== "import System" &&
		!it.whole
	)
		Object.assign(it, { text: it.source, imports: [], whole: true });
	if (error) {
		it.code = /#([a-z_0-9]+)\s*$/m.exec(error)?.[1];
		if (!it.code) return leave_out(it, "no error");
		it.warns = !errors.length;
		const at = / File: .*main\.nm:(\d+):\d+$/m.exec(error);
		// (Lines are counted in what is written: not what is before it.)
		const before = it.source.indexOf(it.text.replace(/^\s*\n/, ""));
		it.line = at ? Number(at[1]) - it.source.slice(0, before).split("\n").length + 1 : 0;
		if (it.line < 0 || it.line > it.text.trim().split("\n").length) it.line = 0;
		it.is_error = true;
		return it;
	}
	// A program that the test doesn't run is checked; if it does something, it is run too.
	if (!has_main || /^\s*import System::Controls/m.test(it.source) || (it.warns && !it.runs)) {
		it.is_error = true;
		return it;
	}
	it.warns = false;
	const out = `${work}/${it.name}.bin`;
	try {
		await run(nomen, ["target", program, "-o", out, "--names"], { cwd: build });
	} catch (e) {
		if (it.runs)
			differs.push(`build ${it.name} (${it.title}): ${`${e.stdout}${e.stderr}`.split("\n")[0]}`);
		return leave_out(it, "doesn't compile");
	}
	const said = await run(out, [], { cwd: work, timeout: 10000 }).catch((e) => e);
	it.output = said.stdout;
	it.exit = said.signal ? 128 + os.constants.signals[said.signal] : (said.code ?? 0);
	if (said.killed) {
		if (it.runs) differs.push(`hangs ${it.name} (${it.title})`);
		return leave_out(it, "doesn't end");
	}
	if (it.runs && !it.output.startsWith(it.expected))
		differs.push(
			`output ${it.name} (${it.title}): ${JSON.stringify(it.output.slice(0, 80))} not ${JSON.stringify(it.expected.slice(0, 80))}`,
		);
	if (it.runs && !it.output.startsWith(it.expected) && !AGREED.has(it.name))
		return leave_out(it, "other output");
	if (it.exit && it.runs)
		differs.push(`exit ${it.name} (${it.title}): ${it.exit} ${said.stderr.slice(0, 100)}`);
	if (!it.runs && !it.output && !it.exit) it.is_error = true;
	if (it.exit && /\n  at /.test(said.stderr))
		it.panic = said.stderr
			.trim()
			.split("\n")[0]
			.replace(/^error: /, "");
	if (/\(Init init\)/.test(it.text) && it.text.match(INIT).length > 1)
		return leave_out(it, "needs arguments");
	return it;
}

/** Run a file of tests: which fail, and why. */
async function attempt(file, text, ranges) {
	fs.writeFileSync(file, text);
	const { stdout } = await run(nomen, ["test-one", "--in", file, "--out", path.dirname(file)], {
		maxBuffer: 1 << 28,
		env: { ...process.env },
	}).catch((e) => e);
	// eslint-disable-next-line no-control-regex
	const said = (stdout ?? "").replace(/\x1b\[\d+m/g, "");
	const bad = new Map();
	for (const [, name, why] of said.matchAll(/^ {3}✗ (test_\w+) > (.*)$/gm)) bad.set(name, why);
	if (said.includes("(failed to build)")) {
		for (const error of said.split(/^(?=Error: )/m).slice(1)) {
			const line = Number(/ File: .*?\.test\.nm:(\d+):/.exec(error)?.[1] ?? 0);
			const whose = ranges.find(({ from, to: end }) => line >= from && line <= end);
			bad.set(whose ? `test_${whose.it.slug}` : "", error.split("\n")[0]);
		}
	} else if (!/\\nomen\|good/.test(said) && !bad.size) {
		const died = /test binary[^\n]*(?:\n[^\n]*)?/.exec(said)?.[0] ?? said.slice(0, 200);
		bad.set("", died);
	}
	return bad;
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), "convert-"));
fs.mkdirSync(to, { recursive: true });
const kept = new Set();
let total = 0;
let alone = 0;
async function convert(file) {
	const base = file
		.replace(/^test\//, "")
		.replace(/\.test\.ts$/, "")
		.replace(/\W+/g, "_");
	const all = [];
	const names = new Set();
	for (const it of programs.get(file)) {
		if (RACY.includes(it.title)) {
			leave_out(it, "racy");
			continue;
		}
		if (!(await look(it))) continue;
		const plain = slug(it.title) || `${base}_${it.name.match(/\d+$/)[0]}`;
		it.slug = plain;
		for (let k = 2; names.has(it.slug); k++) it.slug = `${plain}_${k}`;
		names.add(it.slug);
		all.push(it);
	}
	if (!all.length) return;
	const folder = `${work}/${base}`;
	fs.mkdirSync(folder);
	let shared = all.map((it) => ({
		it,
		...(it.is_error ? written_error(it) : written(it, false, !it.whole && leaves_early(it.text))),
	}));
	// (These say how every coroutine of the program runs, or end it from a task.)
	const sets = (part) =>
		!part.it.is_error &&
		((part.it.exit && !part.it.panic) || /\.set_(cooperative|stack_size)\(/.test(part.it.text));
	const own = shared.filter(sets).map((part) => ({ ...part, why: "sets how coroutines run" }));
	shared = shared.filter((part) => !sets(part));
	for (let turn = 0; turn < 12 && shared.length; turn++) {
		const made = file_of(shared);
		const bad = await attempt(`${folder}/${base}.test.nm`, made.text, made.ranges);
		if (!bad.size) break;
		if (bad.has("") && bad.size === 1 && shared.every((part) => part.it.is_error))
			throw new Error(`${file}: ${bad.get("")}`);
		// (If nobody is to blame: all that aren't errors.)
		const gone = shared.filter((part) =>
			bad.has("") && bad.size === 1 ? !part.it.is_error : bad.has(`test_${part.it.slug}`),
		);
		for (const part of gone)
			own.push({ ...part, why: bad.get(`test_${part.it.slug}`) ?? bad.get("") });
		shared = shared.filter((part) => !gone.includes(part));
	}
	const write = (name, text) => {
		kept.add(`${name}.test.nm`);
		fs.writeFileSync(`${to}/${name}.test.nm`, text);
	};
	if (shared.length) write(base, file_of(shared).text);
	total += shared.length;
	for (const { it, why } of own) {
		if (it.is_error) {
			leave_out(it, why);
			continue;
		}
		if (/Process\.exit\(/.test(it.text)) it.exits = true;
		const part = { it, ...written(it, true, true) };
		const made = file_of([part]);
		const name = `${base}_${it.slug}`.slice(0, 100);
		const bad = await attempt(`${folder}/${name}.test.nm`, made.text, made.ranges);
		if (bad.size) leave_out(it, `${why} / ${[...bad.values()][0]}`);
		else {
			write(name, made.text);
			total++;
			alone++;
			left_out.push(`(alone) ${it.name}: ${why}`);
		}
	}
}
const programs = recorded();
const waiting = [...programs.keys()];
fs.writeFileSync(
	`${build}/convert_sources.json`,
	JSON.stringify(
		Object.fromEntries([...programs.values()].flat().map((one) => [one.name, one.source])),
	),
);
await Promise.all(
	Array.from({ length: 5 }, async () => {
		while (waiting.length) await convert(waiting.shift());
	}),
);
fs.rmSync(work, { recursive: true, force: true });
if (!filter)
	for (const name of fs.readdirSync(to))
		if (name.endsWith(".test.nm") && !kept.has(name)) fs.unlinkSync(`${to}/${name}`);
await run(nomen, ["format", "--in", to], { maxBuffer: 1 << 28 });
fs.writeFileSync(`${build}/convert_left_out.txt`, `${left_out.sort().join("\n")}\n`);
fs.writeFileSync(`${build}/convert_differs.txt`, `${differs.sort().join("\n")}\n`);
console.log(
	`${total} tests, ${alone} of them in a file of their own; ${left_out.length - alone} left out (build/convert_left_out.txt), ${differs.length} that differ (build/convert_differs.txt)`,
);
