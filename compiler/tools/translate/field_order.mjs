// The order in which a walk meets a node's fields.
//
// JavaScript lists an object's fields in the order its class declares them, and a good deal depends on it: which of
// two errors comes first, whether a use is before a move. All node classes share one table here, so its fields get
// one order that suits as many classes as possible. Where a class disagrees (a declaration has its `type` before its
// `value`, a `return` the other way round), the field is listed again at that class's place for it.
import { ts } from "./types.mjs";

/** Arms are plain objects, listed as they are written. */
const RECORDS = [
	["condition", "branch"],
	["match_value", "branch", "guard"],
];

function declared(cls) {
	const own = cls.decl.members
		.filter((m) => ts.isPropertyDeclaration(m) && !/^(declare|static) /.test(m.getText()))
		.map((m) => m.name.text);
	return [...new Set([...(cls.base ? declared(cls.base) : []), ...own])];
}

/** `[{ key, only?, except? }]`: `only` and `except` are classes. */
export function field_order(classes, keys) {
	const orders = [...classes.values()]
		.filter((c) => c.family === "node" && c.name !== "BaseNode")
		.map((c) => ({ cls: c, order: declared(c).filter((k) => keys.includes(k)) }));
	const after = new Map(keys.map((k) => [k, new Set()]));
	const leads_to = (from, to, seen = new Set()) => {
		if (from === to) return true;
		if (seen.has(from)) return false;
		seen.add(from);
		return [...after.get(from)].some((k) => leads_to(k, to, seen));
	};
	// A pair of neighbours goes in unless one before it says otherwise; the commonest come first.
	const pairs = new Map();
	for (const order of [...RECORDS, ...orders.map((o) => o.order)])
		for (let i = 0; i < order.length; i++)
			for (let j = i + 1; j < order.length; j++) {
				const id = `${order[i]} ${order[j]}`;
				pairs.set(id, (pairs.get(id) ?? 0) + (RECORDS.includes(order) ? 100 : 1));
			}
	for (const [id] of [...pairs].sort((a, b) => b[1] - a[1])) {
		const [a, b] = id.split(" ");
		if (after.has(a) && after.has(b) && !leads_to(b, a)) after.get(a).add(b);
	}
	const main = [];
	const left = new Set(keys);
	while (left.size) {
		const next = [...left].find((k) => ![...left].some((other) => after.get(other).has(k)));
		left.delete(next);
		main.push(next);
	}
	const entries = main.map((key) => ({ key }));
	for (const { cls, order } of orders) {
		const stay = longest(order, (k) => main.indexOf(k));
		let place = 0;
		for (const key of order) {
			const at = entries.findIndex((e) => e.key === key && !e.only);
			if (stay.has(key)) {
				place = at + 1;
				continue;
			}
			(entries[at].except ??= []).push(cls);
			entries.splice(place, 0, { key, only: cls });
			place++;
		}
	}
	for (const { cls, order } of orders) {
		const met = entries
			.filter((e) => (e.only ? e.only === cls : order.includes(e.key) && !e.except?.includes(cls)))
			.map((e) => e.key);
		if (met.join() !== order.join()) throw new Error(`fields of ${cls.name} out of order: ${met}`);
	}
	return entries;
}

/** The most fields of `order` that already come one after the other. */
function longest(order, at) {
	const best = [];
	order.forEach((key, i) => {
		let from = [];
		for (let j = 0; j < i; j++)
			if (at(order[j]) < at(key) && best[j].length > from.length) from = best[j];
		best.push([...from, key]);
	});
	return new Set(best.reduce((a, b) => (b.length > a.length ? b : a), []));
}
