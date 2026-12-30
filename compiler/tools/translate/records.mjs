// The data side of the output: one struct and pool per record, the functions
// that build and copy them, and reflection for code that walks any AST value.
import { nm_type, none, quote, slot_kind, snake } from "./emit.mjs";
import { field_order } from "./field_order.mjs";
import { ts } from "./types.mjs";

/** Which slot of a field that classes declare differently a value goes in. */
const SLOT_TESTS = {
	text: "mixed.is_text(value)",
	number: "mixed.is_number(value)",
	flag: "mixed.tag(value) == KIND_FLAG",
	tri: "mixed.tag(value) == KIND_FLAG",
	texts: "mixed.tag(value) == KIND_STRS",
	list: "mixed.is_array(value) && mixed.tag(value) != KIND_STRS",
	items: "mixed.is_array(value)",
	dict: "mixed.is_dict(value)",
	ref: "mixed.is_record(value)",
	mixed: "!mixed.is_text(value) && !mixed.is_number(value) && mixed.tag(value) != KIND_FLAG",
};

const is_str = (r) => r.k === "str";
/** Set with `Object.defineProperty`, so nothing that walks or copies sees them. */
const HIDDEN = new Set(["resolved_function", "last_use_move_original", "last_use_move_param"]);

/** What most nodes have, or is read of so many that looking further is slow. */
const COMMON = new Set(
	"node_type start type value name declaration target access decl_key left_value right_value resolved_function".split(
		" ",
	),
);
/** What declarations, calls and parameters have, which is a third of the nodes. */
const SHARED = new Set(
	"type_start name_start visibility params namespace file_id scope is_library statements return_type type_params checked doc has_return is_static condition in_statement_position allocations constraint is_moved length_changes else_branch".split(
		" ",
	),
);
/** The parts any node may have, whatever its class. */
export const SIDES = ["shared", "extra"];
/** The pool of a group of a node's fields. */
export const group_pool = (g) =>
	g === "base" ? "node_pool" : SIDES.includes(g) ? `node_${g}_pool` : `${g}_pool`;

/**
 * Where each field of a record lives. An AST node is a base part with what
 * most have, one part for what only its class has, and two that only exist
 * once there is something in them: `shared` and, for what is rare, `extra`.
 */
export function layout(emitter, rec) {
	emitter.layouts ??= new Map();
	if (emitter.layouts.has(rec)) return emitter.layouts.get(rec);
	const groups = new Map();
	if (rec === "Node") {
		const owners = new Map();
		for (const c of emitter.types.classes.values()) {
			if (c.family !== "node") continue;
			for (const p of c.type.getProperties()) {
				if (!owners.has(p.name)) owners.set(p.name, new Set());
				owners.get(p.name).add(c.name);
			}
		}
		const loose = written_outside(emitter, owners);
		for (const name of emitter.records.get(rec)?.keys() ?? []) {
			const o = owners.get(name);
			groups.set(
				name,
				!o || loose.has(name)
					? "extra"
					: o.size === 1
						? snake([...o][0])
						: COMMON.has(name)
							? "base"
							: SHARED.has(name)
								? "shared"
								: "extra",
			);
		}
	}
	emitter.layouts.set(rec, groups);
	return groups;
}
/** Fields of one class that are also set on nodes not known to be of it. */
function written_outside(emitter, owners) {
	const found = new Set();
	const visit = (n) => {
		const to =
			ts.isBinaryExpression(n) &&
			n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
			n.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
			ts.isPropertyAccessExpression(n.left) &&
			n.left;
		if (to && owners.get(to.name.text)?.size === 1) {
			const r = emitter.types.rep(emitter.checker.getTypeAtLocation(to.expression));
			if (r.k === "node" && !owners.get(to.name.text).has(r.cls)) found.add(to.name.text);
		}
		ts.forEachChild(n, visit);
	};
	for (const s of emitter.types.files) visit(s);
	if (process.env.OUTSIDE) console.log([...found].join(" "));
	return found;
}
export function pool_of(emitter, rec, field) {
	const group = layout(emitter, rec).get(field) ?? (rec === "Node" ? "extra" : "base");
	return rec === "Node" ? group_pool(group) : `${snake(rec)}_pool`;
}

/** Every stored field of a record: { name, rep, group, key }. */
export function fields(emitter, rec) {
	const out = [];
	const seen = new Set();
	for (const [key, list] of emitter.records.get(rec) ?? []) {
		for (const r of list) {
			const f = emitter.field(rec, key, r);
			if (seen.has(f.name)) continue;
			seen.add(f.name);
			out.push({
				name: f.name,
				rep: r,
				key,
				group: rec === "Node" ? (layout(emitter, rec).get(key) ?? "extra") : "base",
			});
		}
	}
	return out;
}
/** Fields that hold a value of any type, as `Struct.field`: all 64 bits count (see `narrow.mjs`). */
export function mixed_fields(emitter) {
	const out = new Set();
	for (const rec of new Set([...emitter.records.keys(), "Tuple_sm"]))
		for (const f of fields(emitter, rec)) {
			if (f.rep.k !== "mix") continue;
			const g = f.group;
			const part = SIDES.includes(g) ? `Node${pascal(g)}` : `${pascal(g)}Part`;
			out.add(`${rec !== "Node" ? rec : g === "base" ? "Node" : part}.${f.name}`);
		}
	return out;
}
/** The number of each part a node can have. */
export function part_numbers(emitter) {
	const groups = new Set(["base", ...SIDES, ...fields(emitter, "Node").map((f) => f.group)]);
	return new Map([...groups].slice(1).map((g, i) => [g, i + 1]));
}
const pascal = (s) => s.replace(/(^|_)([a-z])/g, (_, _u, c) => c.toUpperCase());
/** Flags last, where they pack. */
const packed = (list) => [
	...list.filter((f) => f.rep.k !== "bool"),
	...list.filter((f) => f.rep.k === "bool"),
];
const copy = (f, from) => (is_str(f.rep) ? `${from}.copy()` : from);
const declare = (f) =>
	`\tpub ${is_str(f.rep) ? "mv" : "var"} ${f.name} = ${is_str(f.rep) ? '"\\t\\tundefined"' : none(f.rep)}`;

/** The records the modules use, and those their arrays and fields name. */
function used_records(emitter, text) {
	const words = new Set(text.match(/\w+/g));
	const by_name = new Map();
	for (const group of [emitter.made, emitter.with_fields])
		for (const m of group?.values() ?? []) by_name.set(m.name, m.rec);
	const used = new Set(["Node", "Type", "Tuple_sm"]);
	for (const rec of emitter.records.keys()) {
		const s = snake(rec);
		if (
			["_pool", "_entries", "_dict"].some((x) => words.has(s + x)) ||
			["new_", "copy_", "assign_"].some((x) => words.has(x + s)) ||
			words.has(`REC_${s.toUpperCase()}`)
		)
			used.add(rec);
		// Code written by hand can name one that no translated code does.
		if (words.has(`REC_${s.toUpperCase()}`)) emitter.record_id(rec);
	}
	for (const [name, rec] of by_name) if (words.has(name)) used.add(rec);
	return used;
}

export function records_file(emitter, text) {
	const parts = new Map(); // each class of node -> the number of its part
	const used = used_records(emitter, text);
	const words = new Set(text.match(/\w+/g));
	const out = ["import System", ""];
	const starts = [];
	const recs = [...new Set([...emitter.records.keys(), ...used])].filter(
		(r) => used.has(r) && r !== "Tuple_",
	);
	for (const rec of recs) {
		const all = fields(emitter, rec);
		const pool = `${snake(rec)}_pool`;
		if (rec !== "Node") {
			out.push(
				`pub mv struct ${rec} {`,
				...packed(all).map(declare),
				"}",
				"",
				`pub var Pool<${rec}> ${pool} = Pool<${rec}>()`,
				"",
			);
			starts.push(`const zero_${snake(rec)} = ${pool}.add(${rec}())`);
			continue;
		}
		const groups = new Map(["base", ...SIDES].map((g) => [g, []]));
		for (const f of all) {
			if (!groups.has(f.group)) groups.set(f.group, []);
			groups.get(f.group).push(f);
		}
		let part = 0;
		for (const [g, list] of groups) {
			if (g === "base") {
				out.push(
					"pub mv struct Node {",
					"\t/** Which class's part this has, and where; likewise the parts any may have. **/",
					"\tpub var part = 0",
					"\tpub var part_slot = 0",
					...SIDES.map((g) => `\tpub var ${g}_slot = 0`),
					...packed(list).map(declare),
					"}",
					"",
					"pub var Pool<Node> node_pool = Pool<Node>()",
					"",
				);
				starts.push("const zero_node = node_pool.add(Node())");
				continue;
			}
			const side = SIDES.includes(g);
			const name = side ? `Node${pascal(g)}` : `${pascal(g)}Part`;
			const pool_name = group_pool(g);
			part++;
			parts.set(g, part);
			const slot = side
				? `node_pool.at(id).${g}_slot`
				: `if node_pool.at(id).part == ${part} -> node_pool.at(id).part_slot else -> 0`;
			const claim = side
				? `\t\tif node_pool.at(id).${g}_slot == 0 {\n\t\t\tnode_pool.edit(id).${g}_slot = self.take()\n\t\t}`
				: `\t\tif node_pool.at(id).part == 0 {\n\t\t\tnode_pool.edit(id).part = ${part}\n\t\t\tnode_pool.edit(id).part_slot = self.take()\n\t\t}\n\t\tif node_pool.at(id).part != ${part} {\n\t\t\tpanic("${g} field set on another kind of node")\n\t\t}`;
			out.push(
				`pub mv struct ${name} {`,
				...packed(list).map(declare),
				"}",
				"",
				`pub mv struct ${name}Pool {`,
				`\tmv items = List<Box<${name}>>()`,
				"\t/** Slots to use again. **/",
				"\tmv spare = List<int>()",
				"",
				"\tfunc take = (ref self { items, spare }, out int) {",
				"\t\tif self.spare.length > 0 {",
				"\t\t\tconst slot = self.spare.pop()",
				`\t\t\tself.items.set_or_panic(slot, Box<${name}>(${name}()))`,
				"\t\t\treturn slot",
				"\t\t}",
				`\t\tself.items.push(Box<${name}>(${name}()))`,
				"\t\treturn self.items.length - 1",
				"\t}",
				"",
				"\tpub func release = (ref self { spare }, int slot) {",
				"\t\tself.spare.push(slot)",
				"\t}",
				"",
				"\t/** Id 0 of the nodes has no part, so slot 0 here is never written. **/",
				"\tpub func reserve_zero = (ref self { items }) {",
				`\t\tself.items.push(Box<${name}>(${name}()))`,
				"\t}",
				"",
				`\tpub func at = (self, int id, ref out Box<${name}>) {`,
				`\t\tconst slot = ${slot}`,
				"\t\treturn self.items.at_or_panic(slot)",
				"\t}",
				"",
				`\tpub func claim = (ref self { items, spare }, int id) {`,
				claim,
				"\t}",
				"",
				`\tpub func edit = (ref self { items, spare }, int id, ref out Box<${name}>) {`,
				"\t\tself.claim(id)",
				side
					? `\t\treturn self.items.at_or_panic(node_pool.at(id).${g}_slot)`
					: "\t\treturn self.items.at_or_panic(node_pool.at(id).part_slot)",
				"\t}",
				"}",
				"",
				`pub var ${name}Pool ${pool_name} = ${name}Pool()`,
				"",
			);
			starts.push(`${pool_name}.reserve_zero()`);
		}
	}

	/** Whether record `id` has the fields of a group. **/
	const has_group = (rec, group) =>
		rec !== "Node" || group === "base"
			? "id != 0"
			: SIDES.includes(group)
				? `node_pool.at(id).${group}_slot != 0`
				: `node_pool.at(id).part == ${parts.get(group)}`;
	const at = (rec, f) => (rec === "Node" ? group_pool(f.group) : `${snake(rec)}_pool`);
	const set = (rec, f, id, value) => `${at(rec, f)}.edit(${id}).${f.name} = ${value}`;
	const params = (list) =>
		list
			.map((f) => `${nm_type(f.rep)} ${f.name}${f.rep.k === "fn" ? "" : ` = ${none(f.rep)}`}`)
			.join(", ");
	const find = (rec, name) =>
		fields(emitter, rec).find((f) => f.name === name) ?? { name, rep: { k: "num" }, group: "base" };
	// `is_view` and the like are set through Type's setters.
	const found = (rec, name, rep) =>
		emitter.getter(rec, name) ? { name, rep, setter: true } : find(rec, name);
	/** Whether a field of `from` has a value. **/
	const there = (f, from) =>
		is_str(f.rep)
			? `${from} != NO_STR`
			: f.rep.k === "num"
				? `${from} != NO_INT`
				: f.rep.k === "bool"
					? from
					: `${from} != 0`;
	const put = (rec, f, id) =>
		f.setter
			? `${snake(rec)}_set_${f.name}(${id}, ${f.name})`
			: SIDES.includes(f.group) && id === "made" && f.rep.k !== "fn"
				? `if ${there(f, f.name)} {\n\t\t${set(rec, f, id, copy(f, f.name))}\n\t}`
				: set(rec, f, id, copy(f, f.name));
	for (const { rec, fields: names, name } of emitter.made?.values() ?? []) {
		if (!words.has(name)) continue;
		const list = names.map(([n, rep]) => found(rec, n, rep));
		out.push(
			`pub func ${name} = (${[params(list), "out int"].filter(Boolean).join(", ")}) {`,
			`\tconst made = ${snake(rec)}_pool.add(${rec}())`,
			...list.map((f) => "\t" + put(rec, f, "made")),
			"\treturn made",
			"}",
			"",
		);
	}
	for (const { rec, fields: names, name } of emitter.with_fields?.values() ?? []) {
		if (!words.has(name)) continue;
		const list = names.map(([n, rep]) => found(rec, n, rep));
		out.push(
			`pub func ${name} = (int target, ${list.map((f) => `${nm_type(f.rep)} ${f.name}`).join(", ")}, out int) {`,
			...list.map((f) => "\t" + put(rec, f, "target")),
			"\treturn target",
			"}",
			"",
		);
	}
	const assign = new Set([
		...(emitter.copied ?? []),
		...(emitter.assigned_all ?? []),
		"Node",
		"Type",
	]);
	assign.delete("Unknown");
	for (const rec of assign) {
		if (!used.has(rec)) continue;
		const all = fields(emitter, rec);
		if (rec !== "Node") {
			out.push(
				`pub func copy_${snake(rec)} = (int from, out int) {`,
				`\tconst made = ${snake(rec)}_pool.add(${rec}())`,
				...all.map((f) => "\t" + set(rec, f, "made", copy(f, `${at(rec, f)}.at(from).${f.name}`))),
				"\treturn made",
				"}",
				"",
			);
		} else {
			out.push(
				"pub func copy_node = (int from, out int) {",
				"\tconst made = node_pool.add(Node())",
				"\treturn assign_node(made, from)",
				"}",
				"",
			);
			out.push(
				"/** Take every field off a node, to make another kind of it. **/",
				"pub func clear_node = (int target) {",
				"\tnode_pool.edit(target).part = 0",
				...SIDES.map((g) => `\tnode_pool.edit(target).${g}_slot = 0`),
				...all
					.filter((f) => f.group === "base")
					.map(
						(f) =>
							`\tnode_pool.edit(target).${f.name} = ${is_str(f.rep) ? "NO_STR.copy()" : none(f.rep)}`,
					),
				"}",
				"",
			);
		}
		out.push(`pub func assign_${snake(rec)} = (int target, int from, out int) {`);
		const groups = new Map();
		for (const f of all) {
			if (!groups.has(f.group)) groups.set(f.group, []);
			groups.get(f.group).push(f);
		}
		let part = 0;
		const order =
			rec === "Node"
				? [
						"base",
						...SIDES,
						...[...groups.keys()].filter((g) => g !== "base" && !SIDES.includes(g)),
					]
				: [...groups.keys()];
		// Part numbers follow the order the pools were declared in.
		const numbers = new Map();
		if (rec === "Node")
			for (const f of all)
				if (f.group !== "base" && !SIDES.includes(f.group) && !numbers.has(f.group))
					numbers.set(f.group, numbers.size + SIDES.length + 1);
		for (const g of order) {
			const list = (groups.get(g) ?? []).filter((f) => !HIDDEN.has(f.key));
			// `Object.assign` copies what the source has: skip what it lacks.
			const lines = list.map((f) => {
				const from = `${at(rec, f)}.at(from).${f.name}`;
				return f.rep.k === "fn"
					? ""
					: `\tif ${there(f, from)} {\n\t\t${set(rec, f, "target", copy(f, from))}\n\t}`;
			});
			if (g === "base") out.push(...lines);
			else if (SIDES.includes(g))
				out.push(`\tif node_pool.at(from).${g}_slot != 0 {`, ...lines, "\t}");
			else
				out.push(
					`\tif node_pool.at(from).part == ${numbers.get(g)} {`,
					`\t\tif node_pool.at(target).part != ${numbers.get(g)} {`,
					"\t\t\tnode_pool.edit(target).part = 0",
					"\t\t}",
					...lines,
					"\t}",
				);
		}
		out.push("\treturn target", "}", "");
	}
	for (const rec of recs.filter((r) => r.startsWith("Tuple_"))) {
		const all = fields(emitter, rec);
		out.push(
			`pub func new_${snake(rec)} = (${[...all.map((f) => `${nm_type(f.rep)} ${f.name}`), "out int"].join(", ")}) {`,
			`\tconst made = ${snake(rec)}_pool.add(${rec}())`,
			...all.map((f) => "\t" + set(rec, f, "made", copy(f, f.name))),
			"\treturn made",
			"}",
			"",
		);
		const r = emitter.entry_kinds?.get(rec);
		if (!r) continue;
		const id = is_str(r.key) ? "" : "_id";
		const key = is_str(r.key) ? "dicts.key(map, entry)" : "dicts.key_id(map, entry)";
		const value = emitter.dict_value(r, "map, entry");
		out.push(
			`pub func ${snake(rec)}_entries = (int map, out int) {`,
			"\tconst made = ints.new()",
			"\tvar entry = dicts.next(map, -1)",
			"\twhile entry >= 0; entry = dicts.next(map, entry) {",
			`\t\tints.push(made, new_${snake(rec)}(${key}, ${value}))`,
			"\t}",
			"\treturn made",
			"}",
			"",
			`pub func ${snake(rec)}_dict = (int pairs, out int) {`,
			"\tconst made = dicts.new()",
			"\tconst length = ints.length(pairs)",
			"\tfor i of 0..length {",
			"\t\tconst pair = ints.at(pairs, i)",
			`\t\tconst kept = dicts.set${id}${is_str(r.of) ? "_str" : ""}(made, ${snake(rec)}_pool.at(pair).f0, ${emitter.stored({ code: `${snake(rec)}_pool.at(pair).f1` }, r.of)})`,
			"\t}",
			"\treturn made",
			"}",
			"",
		);
	}

	for (const [rec, r] of emitter.listers ?? []) {
		const list = is_str(r.of[0]) ? "strs" : "ints";
		const made = r.of.reduce(
			(code, x, i) =>
				`${list}.with(${code}, ${emitter.stored({ code: `${snake(rec)}_pool.at(id).f${i}` }, x)})`,
			`${list}.new()`,
		);
		out.push(`pub func ${snake(rec)}_as_array = (int id, out int) => ${made}`, "");
	}

	// Reflection.
	const walk = new Set(["Node", "Type", ...(emitter.reflected ?? [])]);
	for (const r of walk) {
		emitter.reflected = new Set();
		if (emitter.records.has(r))
			for (const f of fields(emitter, r)) emitter.to_mixed({ code: "", rep: f.rep });
		for (const more of emitter.reflected) walk.add(more);
	}
	const reflected = [...walk].filter((r) => emitter.records.has(r) && used.has(r));
	reflected.forEach((r, i) => out.push(`pub const REC_${snake(r).toUpperCase()} = ${i}`));
	out.push("");
	// A record nothing else uses stays opaque to code that walks values.
	const known = new Set(reflected.map((r) => `REC_${snake(r).toUpperCase()}`));
	const kind = (rec, f) => {
		const code = kind_code(rec, f);
		return (code.match(/REC_\w+/g) ?? []).every((r) => known.has(r)) ? code : "0";
	};
	const kind_code = (rec, f) =>
		emitter.to_mixed({ code: `${at(rec, f)}.at(id).${f.name}`, rep: f.rep });
	/**
	 * `child_nodes`, reading only the fields that can lead to a node, in the order of `node_keys`.
	 * (Listing the names of all the others, then finding each by name, was a quarter of a check.)
	 */
	const node_children = (all, listed) => {
		const code = ["pub func node_children = (int id, int skip, int out_) {"];
		let open;
		const shut = () => open && code.push("\t}");
		for (const { key, tests, group, of_class } of listed) {
			const list = all.filter((f) => f.key === key);
			if (
				list.every((f) =>
					/^mixed\.(flag|text_at|text|number|tri|big|strs)\(|^0$/.test(kind("Node", f)),
				)
			)
				continue;
			if (list.every((f) => /, KIND_(NUMBER|TEXT|STRS)\)$/.test(kind("Node", f)))) continue;
			const has = list.length === 1 ? has_group("Node", group) : "id != 0";
			if (has !== open) {
				shut();
				open = has;
				code.push(`\tif ${has} {`);
			}
			const back = key === "parent" || key === "scope" ? "skip != 0 && " : "skip == 0 || ";
			const test = tests.map(([of, t]) => t.replace(/^seen\./, `${of}.at(id).`)).join(" || ");
			const value = `${at("Node", list[0])}.at(id).${list[0].name}`;
			const made = list.length === 1 ? kind("Node", list[0]) : "";
			const add = made.startsWith("mixed.node(")
				? `add_child(${value}, out_)`
				: made.endsWith(", KIND_NODE)") && made.startsWith("mixed.ints(")
					? `add_children(${value}, out_)`
					: `add_children_of(${made || `node_get(id, ${quote(key)})`}, out_)`;
			code.push(
				`\t\tif ${of_class}${tests.length > 1 ? `(${test})` : test} {`,
				`\t\t\tif ${back}!strs.includes(skip, ${quote(key)}) {`,
				`\t\t\t\t${add}`,
				"\t\t\t}",
				"\t\t}",
			);
		}
		shut();
		return [...code, "}", ""];
	};
	/** The values of a node's fields that hold arrays or objects, but for `parent` and `scope`: see `walks.mjs`. */
	const node_links = (all, listed) => {
		const code = ["func node_links = (int id, int made) {"];
		let open;
		const shut = () => open && code.push("\t}");
		for (const { key, tests, group, of_class } of listed) {
			if (key === "parent" || key === "scope") continue;
			const list = all.filter((f) => f.key === key);
			if (
				list.every((f) => /^mixed\.(flag|text_at|text|number|tri|big)\(|^0$/.test(kind("Node", f)))
			)
				continue;
			const has = list.length === 1 ? has_group("Node", group) : "id != 0";
			if (has !== open) {
				shut();
				open = has;
				code.push(`\tif ${has} {`);
			}
			const test = tests.map(([of, t]) => t.replace(/^seen\./, `${of}.at(id).`)).join(" || ");
			const value = list.length === 1 ? kind("Node", list[0]) : `node_get(id, ${quote(key)})`;
			code.push(
				`\t\tif ${of_class}${tests.length > 1 && of_class ? `(${test})` : test} {`,
				`\t\t\tints.push(made, ${value})`,
				"\t\t}",
			);
		}
		shut();
		return [...code, "}", ""];
	};
	for (const rec of reflected) {
		const all = fields(emitter, rec).filter((f) => f.rep.k !== "fn");
		out.push(`func ${snake(rec)}_get = (int id, string key, out int) {`, "\tmatch key {");
		const by_key = new Map();
		for (const f of all) by_key.set(f.key, [...(by_key.get(f.key) ?? []), f]);
		for (const [key, list] of by_key) {
			out.push(`\t\tcase ${quote(key)} {`);
			list.forEach((f, i) => {
				if (i === list.length - 1) return out.push(`\t\t\treturn ${kind(rec, f)}`);
				out.push(
					`\t\t\tconst value${i} = ${kind(rec, f)}`,
					`\t\t\tif value${i} != 0 {`,
					`\t\t\t\treturn value${i}`,
					"\t\t\t}",
				);
			});
			out.push("\t\t}");
		}
		const accessors =
			rec === "Type" ? emitter.types.classes.get("Type").decl.members.filter(ts.isAccessor) : [];
		for (const m of accessors)
			if (ts.isGetAccessor(m))
				out.push(
					`\t\tcase ${quote(m.name.text)} {`,
					`\t\t\treturn ${emitter.to_mixed({ code: `type_${m.name.text}(id)`, rep: emitter.return_rep(m) })}`,
					"\t\t}",
				);
		out.push("\t\tcase _ {", "\t\t}", "\t}", "\treturn 0", "}", "");
		out.push(`func ${snake(rec)}_set = (int id, string key, int value) {`, "\tmatch key {");
		for (const [key, list] of by_key) {
			out.push(`\t\tcase ${quote(key)} {`);
			for (const f of list) {
				const v = f.rep.k === "mix" ? "value" : emitter.from_mixed("value", f.rep);
				const store = set(rec, f, "id", copy(f, v));
				if (list.length === 1) out.push("\t\t\t" + store);
				else
					out.push(
						`\t\t\tif ${SLOT_TESTS[slot_kind(f.rep)] ?? "true"} {`,
						"\t\t\t\t" + store,
						"\t\t\t} else {",
						"\t\t\t\t" + set(rec, f, "id", copy(f, none(f.rep))),
						"\t\t\t}",
					);
			}
			out.push("\t\t}");
		}
		for (const m of accessors) {
			if (!ts.isSetAccessor(m)) continue;
			const want = emitter.declared_rep(
				m.parameters[0],
				emitter.checker.getSymbolAtLocation(m.parameters[0].name),
			);
			out.push(
				`\t\tcase ${quote(m.name.text)} {`,
				`\t\t\ttype_set_${m.name.text}(id, ${emitter.from_mixed("value", want)})`,
				"\t\t}",
			);
		}
		out.push("\t\tcase _ {", '\t\t\tpanic("no such field")', "\t\t}", "\t}", "}", "");
		out.push(`func ${snake(rec)}_keys = (int id, out int) {`, "\tconst made = strs.new()");
		// A node only has the fields of its own class, so ask about no others.
		const listed = new Map();
		for (const f of all) {
			if (HIDDEN.has(f.key)) continue;
			const of = listed.get(f.key) ?? { pools: new Set(), tests: [] };
			const v = `seen.${f.name}`;
			of.pools.add(at(rec, f));
			of.group = f.group;
			of.tests.push([
				at(rec, f),
				is_str(f.rep)
					? `${v} != NO_STR`
					: f.rep.k === "num"
						? `${v} != NO_INT`
						: f.rep.k === "bool"
							? v
							: `${v} != 0`,
			]);
			listed.set(f.key, of);
		}
		let open;
		const shut = () => open && out.push("\t}");
		const is_class = (c) => `node_pool.at(id).node_type == ${quote(emitter.node_type(c))}`;
		const in_order =
			rec === "Node"
				? field_order(emitter.types.classes, [...listed.keys()]).map((e) => ({
						...listed.get(e.key),
						key: e.key,
						of_class: e.only
							? `${is_class(e.only)} && `
							: (e.except ?? []).map((c) => `${is_class(c).replace(" == ", " != ")} && `).join(""),
					}))
				: [...listed].map(([key, of]) => ({ ...of, key, of_class: "" }));
		for (const { key, pools, tests, group, of_class } of in_order) {
			const pool = pools.size === 1 ? [...pools][0] : undefined;
			if (!pool || pool !== open) {
				shut();
				open = pool;
				if (pool) out.push(`\tif ${has_group(rec, group)} {`, `\t\tref seen = ${pool}.edit(id)`);
			}
			const test = tests
				.map(([of, t]) => (pool ? t : t.replace(/^seen\./, `${of}.at(id).`)))
				.join(" || ");
			const deep = pool ? "\t\t" : "\t";
			const asked = of_class && tests.length > 1 ? `(${test})` : test;
			out.push(
				`${deep}if ${of_class}${asked} {`,
				`${deep}\tstrs.push(made, ${quote(key)})`,
				`${deep}}`,
			);
		}
		shut();
		out.push("\treturn made", "}", "");
		if (rec === "Node") out.push(...node_children(all, in_order), ...node_links(all, in_order));
	}
	const by_rec = (what, args, other) =>
		reflected
			.map(
				(r, i) =>
					`\t\tcase kind == ${i} {\n\t\t\t${what === "set" ? "" : "return "}${snake(r)}_${what}(${args})\n\t\t}`,
			)
			.join("\n") + `\n\t\tcase _ {\n\t\t\t${other}\n\t\t}`;
	const kind_of =
		"\tconst tag = mixed.tag(value)\n\tconst kind = if tag == KIND_NODE -> 0 else -> tag - KIND_OBJECT\n\tconst id = mixed.as_ref(value)";
	out.push(
		"/** The names of the fields an untyped object has set. **/",
		"pub func object_keys = (int value, out int) {",
		'\tif mixed.is_array(value) {\n\t\tconst made = strs.new()\n\t\tconst length = mixed.length(value)\n\t\tfor i of 0..length {\n\t\t\tstrs.push(made, "\\{i}")\n\t\t}\n\t\treturn made\n\t}',
		"\tif mixed.is_dict(value) {\n\t\treturn if mixed.is_map(value) -> strs.new() else -> dict_keys(mixed.as_ref(value))\n\t}",
		kind_of,
		`\tswitch {\n${by_rec("keys", "id", "return strs.new()")}\n\t}`,
		"}",
		"",
		"/** What an object holds that isn't plain text or a number, but for `parent` and `scope`. **/",
		"pub func object_links = (int value, out int) {",
		"\tconst made = ints.new()",
		"\tif mixed.tag(value) == KIND_NODE {\n\t\tnode_links(mixed.as_ref(value), made)\n\t\treturn made\n\t}",
		"\tconst keys = object_keys(value)",
		"\tconst length = strs.length(keys)",
		"\tfor i of 0..length {",
		"\t\tconst key = strs.at(keys, i).copy()",
		'\t\tif key != "parent" && key != "scope" {',
		"\t\t\tints.push(made, object_get(value, key))",
		"\t\t}",
		"\t}",
		"\tstrs.release(keys)",
		"\treturn made",
		"}",
		"",
		"pub func object_get = (int value, string key, out int) {",
		"\tif mixed.is_array(value) {\n\t\treturn mixed.item(value, text_to_number(key))\n\t}",
		"\tif mixed.is_dict(value) {\n\t\treturn if mixed.is_map(value) -> 0 else -> mixed.entry(value, key)\n\t}",
		kind_of,
		`\tswitch {\n${by_rec("get", "id, key", "return 0")}\n\t}`,
		"}",
		"",
		...[...(emitter.named_reads ?? [])].sort().flatMap((key) => {
			const list = reflected.includes("Node")
				? fields(emitter, "Node").filter((f) => f.rep.k !== "fn" && f.key === key)
				: [];
			return [
				`pub func any_${snake(key)} = (int value, out int) {`,
				...(list.length
					? [
							"\tif mixed.tag(value) == KIND_NODE {",
							"\t\tconst id = mixed.as_ref(value)",
							...list.flatMap((f, i) =>
								i === list.length - 1
									? [`\t\treturn ${kind("Node", f)}`]
									: [
											`\t\tconst value${i} = ${kind("Node", f)}`,
											`\t\tif value${i} != 0 {`,
											`\t\t\treturn value${i}`,
											"\t\t}",
										],
							),
							"\t}",
						]
					: []),
				`\treturn object_get(value, ${quote(key)})`,
				"}",
				"",
			];
		}),
		"pub func has_node_type = (int value, string name, out bool) {",
		"\tif mixed.tag(value) == KIND_NODE {",
		"\t\treturn node_pool.at(mixed.as_ref(value)).node_type == name",
		"\t}",
		'\treturn mixed.says(object_get(value, "node_type"), name)',
		"}",
		"",
		"pub func object_set = (int value, string key, int to) {",
		"\tif mixed.is_array(value) {\n\t\tmixed.set_item(value, text_to_number(key), to)\n\t\treturn\n\t}",
		"\tif mixed.is_dict(value) {\n\t\tmixed.put(value, key, to)\n\t\treturn\n\t}",
		kind_of,
		`\tswitch {\n${by_rec("set", "id, key, to", 'panic("field set on a value that has none")')}\n\t}`,
		"}",
		"",
		"pub func object_values = (int value, out int) {",
		"\tif mixed.is_array(value) {\n\t\treturn mixed.items(value)\n\t}",
		"\tconst keys = object_keys(value)\n\tconst made = ints.new()\n\tconst length = strs.length(keys)\n\tfor i of 0..length {\n\t\tints.push(made, object_get(value, strs.at(keys, i)))\n\t}\n\treturn made",
		"}",
		"",
		...(emitter.records.get("Tuple_sm")?.size
			? [
					"pub func object_entries = (int value, out int) {",
					"\tconst keys = object_keys(value)\n\tconst made = ints.new()\n\tconst length = strs.length(keys)\n\tfor i of 0..length {\n\t\tints.push(made, new_tuple_sm(strs.at(keys, i), object_get(value, strs.at(keys, i))))\n\t}\n\treturn made",
					"}",
					"",
				]
			: []),
		"pub func object_has = (int value, string key, out bool) => object_get(value, key) != 0 && object_get(value, key) != mixed.flag(false)",
		"",
	);
	const pools = [
		...recs.filter((x) => x !== "Node").map((x) => `${snake(x)}_pool`),
		"held_function_pool",
	];
	out.push(
		"/** How many records each pool has, for `free_records` to go back to. **/",
		"pub func note_records = (ref List<int> counts) {",
		...pools.map((x) => `\tcounts.push(${x}.count())`),
		"}",
		"",
		"pub func free_records = (List<int> counts) {",
		...pools.map((x, i) => `\t${x}.free_after(counts.at_or(${i}, 0))`),
		"}",
		"",
	);
	out.push(
		"pub func init_records = () {",
		"\tints.reserve_zero()",
		"\tstrs.reserve_zero()",
		"\tdicts.reserve_zero()",
		...starts.map((s) => "\t" + s),
		"}",
		"",
	);
	// Kinds only a cast names: nothing is ever stored as one.
	const named = new Set([...out.join("\n").matchAll(/\bREC_\w+/g)].map((m) => m[0]));
	for (const r of [...(emitter.reflected ?? []), ...walk])
		named.add(`REC_${snake(r).toUpperCase()}`);
	[...named]
		.filter((r) => !known.has(r))
		.forEach((r, i) => out.push(`pub const ${r} = ${reflected.length + i}`));
	return out.join("\n");
}
