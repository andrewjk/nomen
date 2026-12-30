// Which records may outlast the declaration they were made for: those a global, a node, a type or a status can
// lead to, going by the types of the fields. The rest go when it is done with (`regions.mjs`).
import { snake } from "./emit.mjs";
import { fields } from "./records.mjs";

/** Records that are there from the start of a stage to its end. */
const HELD = /^(Type|StackValue|\w*Status)$/;

/** The names of the pools whose records nothing lasting can hold. */
export function brief_pools(emitter, records_text) {
	const recs = [...records_text.matchAll(/^pub var Pool<(\w+)> (\w+)_pool = /gm)].map((m) => ({
		rec: m[1],
		name: m[2],
	}));
	const known = new Map(recs.map((r) => [r.rec, r.name]));
	const lasting = new Set(["node", "held_function"]);
	const seen = new Set();
	const work = [{ k: "node" }];
	const visit = (r) => r && work.push(r);
	// An untyped value can be any record that says what it is.
	const mixed = [...records_text.matchAll(/^pub const (REC_\w+) = /gm)].flatMap((m) => {
		const r = recs.find((x) => `REC_${x.name.toUpperCase()}` === m[1]);
		return r ? [r.rec] : [];
	});
	for (const { rep } of emitter.roots) visit(rep);
	for (const { rec } of recs) if (HELD.test(rec)) visit({ k: "obj", rec });
	const once = (key) => !seen.has(key) && seen.add(key);
	const record = (rec, name = known.get(rec)) => {
		if (name) lasting.add(name);
		return name && once(rec);
	};
	while (work.length) {
		const r = work.pop();
		switch (r.k) {
			case "node":
				if (once("node")) for (const f of fields(emitter, "Node")) visit(f.rep);
				break;
			case "obj":
				if (r.rec === "Node") visit({ k: "node" });
				else if (record(r.rec)) for (const f of fields(emitter, r.rec)) visit(f.rep);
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
				visit(r.key);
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
