// Which records may outlast the declaration they were made for: those a global, a node, a type or a status can
// lead to, going by the types of the fields. The rest go when it is done with (`regions.mjs`).
import { snake } from "./emit.mjs";
import { fields } from "./records.mjs";

/** Records that are there from the start of a stage to its end. */
const HELD = /^(Type|StackValue|\w*Status)$/;

/**
 * Untyped fields of lasting records (and those that hold a function), and the records they are known to hold
 * besides nodes, keys, numbers and strings. One that isn't here may hold any.
 */
const UNTYPED = {
	"Node.decl_key": [],
	"Node.item_key": [],
	"Node.last_use_move_param": ["LastUseParamRecord"],
	"StackValue.const_value": [],
	"StackValue.decl_key": [],
	"Args.trace": [],
	"DerivedBound.holds": [],
	"DerivedBound.message": [],
	"ParsedMem.value": [],
	"BuildOptions.debug": ["DebugLineMap"],
	"Status.access_target": [],
	"Status.ref_string_entries": [],
	"Status.emitted_allocations": [],
	"Status.emitted_library": [],
};

/** The fields of a status that are put back between declarations (`src/build_common/function_fields.ts`). */
export const passing_fields = (emitter) =>
	new Set(fields(emitter, "FunctionFields").map((f) => f.name));

/** The names of the pools whose records nothing lasting can hold. */
export function brief_pools(emitter, records_text) {
	const recs = [...records_text.matchAll(/^pub var Pool<(\w+)> (\w+)_pool = /gm)].map((m) => ({
		rec: m[1],
		name: m[2],
	}));
	const known = new Map(recs.map((r) => [r.rec, r.name]));
	const passing = passing_fields(emitter);
	const lasting = new Set(["node", "held_function"]);
	const seen = new Set();
	const work = [{ k: "node" }];
	const from = new Map(); // (`WHY=<record>` says what leads to it.)
	let at = "a global";
	const visit = (r) => {
		if (!r) return;
		if (!from.has(r)) from.set(r, at);
		work.push(r);
	};
	// An untyped value can be any record that says what it is.
	const mixed = [...records_text.matchAll(/^pub const (REC_\w+) = /gm)].flatMap((m) => {
		const r = recs.find((x) => `REC_${x.name.toUpperCase()}` === m[1]);
		return r ? [r.rec] : [];
	});
	for (const { rep } of emitter.roots) visit(rep);
	for (const { rec } of recs) if (HELD.test(rec)) visit({ k: "obj", rec });
	if (process.env.MIXED)
		for (const root of emitter.roots)
			if (/"k":"(mix|held)"/.test(JSON.stringify(root.rep)))
				console.log(
					"untyped: global",
					root.module ?? "",
					root.name ?? JSON.stringify(root).slice(0, 200),
				);
	if (process.env.MIXED)
		for (const { rec } of recs)
			for (const f of fields(emitter, rec))
				if (/"k":"(mix|held)"/.test(JSON.stringify(f.rep))) console.log("untyped:", rec, f.name);
	const field = (rec, f) => {
		const known = UNTYPED[`${rec}.${f.name}`];
		if (!known) return visit(f.rep);
		visit({ k: "node" });
		for (const r of known) visit({ k: "obj", rec: r });
	};
	const once = (key) => !seen.has(key) && seen.add(key);
	const record = (rec, name = known.get(rec)) => {
		if (name) lasting.add(name);
		return name && once(rec);
	};
	while (work.length) {
		const r = work.pop();
		if (process.env.WHY) at = `${r.k} ${r.rec ?? ""} < ${from.get(r)}`.slice(0, 600);
		if (process.env.WHY?.split(",").includes(r.rec)) console.log(at);
		switch (r.k) {
			case "node":
				if (once("node")) for (const f of fields(emitter, "Node")) field("Node", f);
				break;
			case "obj":
				if (r.rec === "Node") visit({ k: "node" });
				else if (record(r.rec))
					for (const f of fields(emitter, r.rec))
						if (r.rec !== "Status" || !passing.has(f.name)) field(r.rec, f);
				break;
			case "tuple":
				record(emitter.tuple_record(r));
				r.of.forEach(visit);
				break;
			case "arr":
				visit(r.of);
				break;
			case "map":
			case "set":
				// (What an untyped key names is a node, a status or a list.)
				if (r.key?.k !== "mix") visit(r.key);
				visit(r.of);
				break;
			case "held": {
				const signature = emitter.signature(r);
				if (once(`held ${signature.name}`))
					for (const c of signature.cases)
						for (const cap of c.caps) visit(cap.cell ?? cap.holds ?? cap);
				break;
			}
			case "mix":
				if (once("mix")) for (const rec of mixed) visit({ k: "obj", rec });
				break;
		}
	}
	return new Set(recs.map((r) => r.name).filter((n) => !lasting.has(n) && !n.startsWith("node_")));
}
