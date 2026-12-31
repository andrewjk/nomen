// Translate the TypeScript compiler to Nomen.
//
//   node compiler/tools/translate/translate.mjs <out dir> [--roots <src files>] [--lines]
//
// `--roots` emits only what those files import; `--lines` lists every spot
// the translator could not handle.
import fs from "node:fs";
import path from "node:path";

import { add_copies } from "./copies.mjs";
import { Emitter, indent } from "./emit.mjs";
import { intern } from "./intern.mjs";
import { brief_pools, passing_fields } from "./kinds.mjs";
import { lend } from "./lend.mjs";
import { list_literals } from "./list_literals.mjs";
import { narrow_ids } from "./narrow.mjs";
import { append_in_place, append_named_in_place, move_output_text } from "./output_text.mjs";
import { own } from "./own.mjs";
import { mixed_fields, records_file } from "./records.mjs";
import { make_brief, regions_file } from "./regions.mjs";
import { load, root, short_name, ts, Types } from "./types.mjs";
import { shorten_walks } from "./walks.mjs";

const [dir, ...rest] = process.argv.slice(2);
const option = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
const types = new Types(
	load([
		"src/build.ts",
		"src/parse.ts",
		"src/compile_program.ts",
		"src/join.ts",
		"src/c_flags.ts",
		"src/format.ts",
		"src/format_ownership.ts",
		"cli/src/args.ts",
		"cli/src/paths.ts",
		"cli/src/link_flags.ts",
		"cli/src/format_errors.ts",
	]),
);
const src = path.join(root, "src");

/** Every module the roots import at run time. */
function closure(roots) {
	const seen = new Set();
	const visit = (file) => {
		if (seen.has(file)) return;
		seen.add(file);
		const s = types.program.getSourceFile(file);
		for (const d of s.statements) {
			if (!(ts.isImportDeclaration(d) || ts.isExportDeclaration(d)) || !d.moduleSpecifier) continue;
			if (d.importClause?.isTypeOnly || d.isTypeOnly || !d.moduleSpecifier.text.startsWith("."))
				continue;
			visit(path.resolve(path.dirname(file), d.moduleSpecifier.text));
		}
	};
	for (const r of roots) visit(path.join(root, r));
	return seen;
}
const wanted = option("--roots")
	? closure(option("--roots").split(","))
	: new Set(types.files.map((s) => s.fileName));
const files = types.files.filter((s) => wanted.has(s.fileName));

const by_hand = path.join(import.meta.dirname, "runtime");
const runtime = new Map(
	fs
		.readdirSync(by_hand)
		.map((f) => [f.replace(".nm", ""), fs.readFileSync(path.join(by_hand, f), "utf8")]),
);
const emitter = new Emitter(
	types,
	new Set(
		[...runtime.values()].flatMap((t) =>
			[...t.matchAll(/^(?:pub )?(?:func|const|var(?: [\w<>]+)?) (\w+) =/gm)].map((m) => m[1]),
		),
	),
);
// Functions written by hand, where a translation would be wrong or slow.
const overrides = new Map();
const overrides_dir = path.join(import.meta.dirname, "overrides");
for (const f of fs.readdirSync(overrides_dir))
	overrides.set(f.replace(".nm", ""), fs.readFileSync(path.join(overrides_dir, f), "utf8"));
emitter.overrides = new Set(
	[...overrides].flatMap(([name, t]) =>
		[...t.matchAll(/^(?:pub )?func (\w+) =/gm)].map((m) => `${name}.${m[1]}`),
	),
);
const made = new Map();
const inits = [];
// Twice: the first run meets types that only expressions have, whose fields
// the second one then knows. Again whenever two records turned out to be one.
for (let pass = 1; pass <= 2 || (emitter.changed && pass < 12); pass++) {
	emitter.changed = false;
	types.renew();
	emitter.restart();
	made.clear();
	inits.length = 0;
	types.problems.clear();
	for (const s of files) {
		try {
			const { text, init } = emitter.file(s);
			if (init) inits.push(init);
			const name = emitter.module_name(s);
			made.set(name, indent(text) + (overrides.has(name) ? "\n" + overrides.get(name) : ""));
		} catch (error) {
			types.problem(
				`CRASH ${String(error.stack).split("\n").slice(0, 9).join(" ").replaceAll(root, "")}`,
				s,
			);
			emitter.fn = undefined;
			emitter.stack = [];
		}
	}
}
if (emitter.changed) console.log("records still changing");
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
for (const [name, text] of runtime) made.set(name, text);
made.set("held", emitter.held_functions());
made.set("records", records_file(emitter, [...made.values()].join("\n")));
const brief = brief_pools(emitter, made.get("records"));
made.set("regions", regions_file(made.get("records"), brief));
made.set(
	"startup",
	`import System\n\n/** Set up every table, in the order the modules depend on each other. **/\npub func startup = () {\n${["init_records", "init_names", "init_held", "init_regexes", "init_big", ...inits].map((i) => `\t${i}()`).join("\n")}\n}\n`,
);
// The hooks below look for places in the translated text. Those that `src/` has moved are all told together, and
// `RAW=<folder>` writes the text they look in.
if (process.env.RAW) {
	fs.mkdirSync(process.env.RAW, { recursive: true });
	for (const [name, text] of made) fs.writeFileSync(path.join(process.env.RAW, `${name}.nm`), text);
}
const misplaced = [];
// Where memory is given back that JavaScript's collector would have taken.
const add_to = (module, edits) => {
	let text = made.get(module);
	for (const [after, line, before] of edits) {
		const at = after ?? before;
		if (text.split(at).length !== 2) {
			misplaced.push(`${module}: ${text.split(at).length - 1} places for ${line.trim()} at ${at}`);
			continue;
		}
		text = text.replace(at, () => (after ? after + line : line + before));
	}
	made.set(module, text);
};
// Nothing holds a token once they are parsed, nor those of the scans before.
add_to("parse", [
	[
		undefined,
		"\ttoken_pool.free_after(1)\n\tints.release(tokens)\n",
		"\t// No point type checking if the syntax is busted\n",
	],
]);
add_to("lib", [
	[undefined, "\tconst first_token = token_pool.count()\n", "\tconst tokens = tokenize(source)\n"],
	[
		undefined,
		"\ttoken_pool.free_after(first_token)\n\tints.release(tokens)\n",
		"\treturn make_file_scan(",
	],
]);
// Between the declarations of a program.
const each_statement = (tabs, i, list) =>
	`${tabs}var ${i} = 0\n${tabs}while ${i} < ints.length(${list}); ${i} += 1 {\n`;
for (const [module, tabs, i, list] of [
	["check_block_node", "\t\t", "i5", "node_shared_pool.at(node).statements"],
	["build_c_build_block_node", "\t\t", "i7", "list7"],
	["build_c_build_block_node", "\t\t", "i9", "list9"],
	["build_aarch64_build_block_node", "\t", "i4", "list4"],
	["build_aarch64_build_block_node", "\t", "i5", "list5"],
]) {
	const at_root = (inner, call) =>
		`${inner}if node_pool.at(node).node_type == "root" {\n${inner}\t${call}\n${inner}}\n`;
	const loop = each_statement(tabs, i, list);
	const text = made.get(module);
	const end = text.indexOf(`\n${tabs}}\n`, text.indexOf(loop) + loop.length) + tabs.length + 3;
	made.set(module, `${text.slice(0, end)}${at_root(tabs, "end_region()")}${text.slice(end)}`);
	add_to(module, [
		[undefined, at_root(tabs, "begin_region()"), loop],
		[loop, at_root(tabs + "\t", "free_region()")],
	]);
}
// Between the methods made for generic types, which are checked after the rest.
add_to("check", [
	[undefined, "\tbegin_region()\n", "\twhile true {\n\t\tvar first = -1\n"],
	[undefined, "\t\tfree_region()\n", "\t\tvar first = -1\n"],
	[undefined, "\tend_region()\n", "\tconst left = check_pending_mono_methods__filter(pending)\n"],
]);
// A pass over the whole program that only leaves marks on its nodes.
add_to("build", [
	[undefined, "\tbegin_region()\n", "\tconst unused = stamp_last_use_moves(root)\n"],
	["\tconst unused = stamp_last_use_moves(root)\n", "\tend_region()\n"],
]);
// Where the memory goes (`NOMEN_POOLS=1`).
add_to("build", [
	[undefined, '\t\treport_memory("generated")\n', "\t\tcall_held__v(untype_buffer_accesses)\n"],
]);
add_to("check", [
	[
		undefined,
		'\treport_memory("before checking")\n',
		"\tconst unused8 = check_node(root, status)\n",
	],
	["\tconst unused8 = check_node(root, status)\n", '\treport_memory("checked")\n'],
	[
		undefined,
		'\t\treport_memory("before warnings")\n\t\tbegin_region()\n',
		"\t\temit_warnings(root, status)\n",
	],
	["\t\temit_warnings(root, status)\n", "\t\tend_region()\n"],
]);
// Each function starts from a map of every global's flag, which nothing else holds.
const free_flags = "dicts.release(status_pool.at(status).c_mv_owns_flags)\n";
add_to("build_c_build_function_node", [
	[
		undefined,
		`\t${free_flags}`,
		"\tstatus_pool.edit(status).c_mv_owns_flags = old_mv_owns_flags\n",
	],
]);
add_to("build_c_build_struct_node", [
	[
		undefined,
		`\t\t${free_flags}`,
		"\t\tstatus_pool.edit(status).c_mv_owns_flags = old_mv_owns_flags\n",
	],
	[undefined, `\t${free_flags}`, "\tconst from = saved\n"],
]);
// A part of the program is checked with its own copy of the status and of every value in scope. All that
// lasts is what the enclosing status takes from it, so it goes when the function that checks the part is done.
{
	const edit = (module, from, to, times = 1) => {
		const parts = made.get(module).split(from);
		if (parts.length !== times + 1) {
			misplaced.push(`${module}: ${parts.length - 1} places for ${from}`);
			return;
		}
		made.set(module, parts.join(to));
	};
	for (const [module, times] of [
		["check_if_else_node", 2],
		["check_match_node", 2],
		["check_switch_node", 2],
		["check_for_loop_node", 1],
		["check_while_loop_node", 1],
		["check_async_block_node", 1],
		["check_function_node", 1],
		["constrained_function", 1],
		["assigned_constraint", 1],
	]) {
		const text = made.get(module);
		const count = text.split("= clone_status(").length - 1;
		if (count !== times) misplaced.push(`${module}: ${count} clones, not ${times}`);
		const starts = new Set(
			[...text.matchAll(/= clone_status\(/g)].map(
				(m) => text.indexOf("{\n", text.lastIndexOf("\npub func ", m.index)) + 2,
			),
		);
		if (starts.size !== 1) {
			misplaced.push(`${module}: clones in ${starts.size} functions`);
			continue;
		}
		const [at] = starts;
		made.set(
			module,
			`${text.slice(0, at)}\tconst clones_here = Clones(from = clones_made())\n${text.slice(at)}`,
		);
	}
	edit(
		"clone_status",
		"\treturn with_status(copy_status(copy_stale_views(status)), ",
		"\treturn note_clone(with_status(copy_stale_views(status), ",
	);
	{
		const text = made.get("clone_status");
		const at = text.indexOf("\treturn note_clone(");
		const end = text.indexOf("\n", at);
		made.set("clone_status", `${text.slice(0, end)}, CLONED_STATUS)${text.slice(end)}`);
	}
	edit(
		"loop_induction",
		"\treturn snapshot_facts__map(status_pool.at(status).values)",
		"\treturn own_values(snapshot_facts__map(status_pool.at(status).values))",
	);
	for (const [module, name] of [
		["loop_induction", "copy_"],
		["check_for_loop_node", "for_status"],
		["check_while_loop_node", "while_status"],
	])
		edit(
			module,
			`status_pool.edit(${name}).loop_continues = ints.new()`,
			`status_pool.edit(${name}).loop_continues = own_continues(ints.new())`,
		);
	edit(
		"loop_induction",
		"status_pool.edit(status).loop_breaks = ints.new()",
		"status_pool.edit(status).loop_breaks = own_continues(ints.new())",
	);
	edit("borrow_edges", "-> borrow_state(status) else", "-> own_state(borrow_state(status)) else");
	edit(
		"borrow_edges",
		"with_status_values(copy_status(copy_stale_views(status)), ",
		"with_status_values(copy_stale_views(status), ",
	);
	edit(
		"borrow_edges",
		"\tconst states = merge_borrows__map(paths_, status)\n",
		"\tconst clones_here = Clones(from = clones_made())\n\tconst states = merge_borrows__map(paths_, status)\n",
	);
	edit(
		"loop_borrows",
		"\treturn frame\n}\n",
		"\treturn own_frame(frame, ints.length(status_pool.at(body).loop_borrows) == 1)\n}\n",
	);
	{
		const line = /^\tconst facts = (make_stack_value_\d+\(.*\))$/m.exec(made.get("value_facts"));
		if (line) edit("value_facts", line[0], `\tconst facts = brief_value(${line[1]})`);
		else misplaced.push("value_facts: no value");
	}
	// What was known before is known again: only the copy's own record is left.
	edit(
		"flow_bounds",
		"\t\tstack_value_pool.edit(v).path_bounds = stack_value_pool.at(s).path_bounds\n\t}\n",
		"\t\tstack_value_pool.edit(v).path_bounds = stack_value_pool.at(s).path_bounds\n\t\trelease_stack_value(s)\n\t}\n",
	);
	for (const list of ["uppers", "lowers"]) {
		const line = new RegExp(`^\t\tconst ${list} = merge_scalar_bounds__literals\\(.*\n`, "m");
		const found = line.exec(made.get("flow_bounds"));
		if (!found) misplaced.push(`flow_bounds: no ${list}`);
		else
			edit("flow_bounds", found[0], `${found[0]}\t\tconst lent_${list} = LentStrs(id = ${list})\n`);
	}
	edit(
		"check_break_or_continue_node",
		"clone_status(status))",
		"leave_to_loop(clone_status(status)))",
		2,
	);
	edit(
		"check_function_node",
		"\tconst function_status = clone_status(with_status_values(copy_status(status), visible_globals(func_, status)))\n",
		`\tconst visible = visible_globals(func_, status)
	const whole_status = with_status_values(copy_status(status), visible)
	const function_status = clone_status(whole_status)
	release_status(whole_status)
	if visible != status_pool.at(status).values {
		ints.release(visible)
	}
`,
	);
}
if (misplaced.length) {
	console.log(misplaced.join("\n"));
	process.exit(1);
}
// Text set aside while a part is built on its own is moved, not copied: it may be the whole program's.
for (const [name, text] of made)
	if (name.startsWith("build_"))
		made.set(
			name,
			text
				.replace(/(\bend_code_scratch\(\w+, )(\w+\))/g, "$1mv $2")
				.replace(
					/^(\t+)const (\w+) = status_pool\.at\(status\)\.code\.copy\(\)\n\1status_pool\.edit\(status\)\.code = ""$([^]*?)^\1status_pool\.edit\(status\)\.code = \2\.copy\(\)$/gm,
					(_, tabs, saved, between) =>
						`${tabs}const ${saved} = begin_code_scratch(status)${between}${tabs}status_pool.edit(status).code = mv ${saved}`,
				),
		);
const still_copied = [];
for (const [name, text] of made)
	if (name.startsWith("build")) made.set(name, move_output_text(text, still_copied));
// The output can be over 100 MB: search it where it is, and hand it over rather than copy it.
{
	let text = made.get("build");
	const swap = (from, to) => {
		if (text.split(from).length !== 2) throw new Error(`build: no one place for ${from}`);
		text = text.replace(from, () => to);
	};
	const of = (field) => `status_pool.at(status).${field}`;
	const search = /first_skipped_reference\((.*?), strs\.with\(strs\.with\(.*, companion\)\)/.exec(
		text,
	);
	if (!search) throw new Error(`build: ${/.*first_skipped_reference\(.*/.exec(text)?.[0]}`);
	swap(
		search[0],
		`first_skipped_reference(${search[1]}, ${of("code")}, ${of("headers")}, companion)`,
	);
	const result =
		/\treturn (make_build_result_\d+\()headers = (\S+), code = (\S+), (companion = companion, .*)/.exec(
			text,
		);
	swap(
		result[0],
		[
			`\tconst result = ${result[1]}${result[4]}`,
			...["headers", "code"].flatMap((f) => [
				`\tconst made_${f} = mv status_pool.edit(status).${f} swap ""`,
				`\tbuild_result_pool.edit(result).${f} = mv made_${f}`,
			]),
			"\treturn result",
		].join("\n"),
	);
	made.set("build", text);
}
for (const [name, text] of made) made.set(name, append_in_place(text));
if (process.env.COPIES) console.log(still_copied.join("\n"));
// Editing a pool may move it, so an id read from the same one is read first.
let ids = 0;
for (const [name, text] of made)
	made.set(
		name,
		text.replace(
			/^(\t+)(node_\w+_pool)\.edit\((\2\.at\(\w+\)\.\w+)\)\./gm,
			(_, tabs, pool, id) =>
				`${tabs}const edited${++ids} = ${id}\n${tabs}${pool}.edit(edited${ids}).`,
		),
	);
if (process.env.STAGE)
	for (const [name, text] of made)
		fs.writeFileSync(path.join(process.env.STAGE, `${name}.nm`), text);
let walks = 0;
for (const [name, text] of made) {
	const { text: short, count } = shorten_walks(text);
	made.set(name, short);
	walks += count;
}
const { groups, owned } = own(made);
const texts = own(made, "strs");
const maps = own(made, "dicts");
const { count: lent } = rest.includes("--keep") ? { count: 0 } : lend(made);
const interned = intern(made);
const copies = add_copies(made);
for (const [name, text] of made) made.set(name, append_named_in_place(text));
// A node only gets a part that any may have for something worth keeping there.
const setters = new Map();
const record_text = made.get("records");
for (const [name, text] of made)
	made.set(
		name,
		text.replace(
			/^(\t+)node_(shared|extra)_pool\.edit\((\w+)\)\.(\w+) = (.*[^{(,])$/gm,
			(line, tabs, side, id, field, value) => {
				const start = record_text.indexOf(
					`pub mv struct Node${side === "extra" ? "Extra" : "Shared"} {`,
				);
				const none = new RegExp(`\\tpub var ${field} = (0|false|NO_INT)\\n`).exec(
					record_text.slice(start, record_text.indexOf("\n}", start) + 1),
				)?.[1];
				if (!none) return line;
				setters.set(
					field,
					`pub func put_node_${field} = (int id, ${none === "false" ? "bool" : "int"} to) {\n\tif ${none === "false" ? "to" : `to != ${none}`} || node_pool.at(id).${side}_slot != 0 {\n\t\tnode_${side}_pool.edit(id).${field} = to\n\t}\n}\n`,
				);
				return `${tabs}put_node_${field}(${id}, ${value})`;
			},
		),
	);
made.set("records", [made.get("records"), ...setters.values()].join("\n"));
const narrowed = narrow_ids(made, mixed_fields(emitter));
if (process.env.NARROW) console.log(narrowed.others.join("\n"));
const briefs = make_brief(made, brief, passing_fields(emitter));
if (process.env.BRIEF) console.log(briefs.problems.join("\n"));
let literals = 0;
for (const [name, text] of made) {
	const { text: short, count } = list_literals(text);
	made.set(name, short);
	literals += count;
}
for (const [name, text] of made) fs.writeFileSync(path.join(dir, `${name}.nm`), text);
// Where each came from, for folders.mjs.
fs.writeFileSync(
	path.join(dir, "places.json"),
	JSON.stringify(
		Object.fromEntries(
			files.map((s) => [emitter.module_name(s), short_name(s).replace(/\.ts$/, "")]),
		),
	),
);
const lines = [...made.values()].reduce((n, t) => n + t.split("\n").length, 0);
console.log(
	`${files.length} modules, ${lines} lines, ${emitter.regexes.length} regexes, ${emitter.records.size} records, ${copies} strings copied for a call, ${owned.length + texts.owned.length} of ${groups.length + texts.groups.length} lists and ${maps.owned.length} of ${maps.groups.length} maps owned, ${literals} array literals, ${walks} walks shortened, ${lent} arrays freed, ${briefs.count} and ${brief.size} kinds of record with their declaration, ${interned.names} names, ${interned.params} parameters and ${interned.locals} locals as places, ${narrowed.fields} fields of 32 bits (${narrowed.casts} casts, ${narrowed.others.length} left)`,
);
const problems = [...types.problems].sort((a, b) => b[1].length - a[1].length);
console.log(
	`${problems.reduce((n, p) => n + p[1].length, 0)} problems of ${problems.length} kinds`,
);
if (rest.includes("--lines")) {
	for (const [kind, at] of problems) {
		for (const where of new Set(at)) {
			const [file, line] = where.split(":");
			const text = line
				? fs
						.readFileSync(path.join(src, file.replace(/^cli\//, "../cli/src/")), "utf8")
						.split("\n")
						[line - 1].trim()
				: "";
			console.log(`${kind}\t${where}\t${text}`);
		}
	}
} else
	for (const [kind, at] of problems.slice(0, 60))
		console.log(`${at.length}\t${kind}\t${at.slice(0, 3).join(" ")}`);
