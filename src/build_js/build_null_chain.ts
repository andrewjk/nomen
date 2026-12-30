import flatten_null_chain, { null_chain_base } from "../build_common/null_chain.ts";
import { structs_named } from "../build_common/structs_named.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type Type from "../nodes/Type.ts";
import { expr } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { stamped_type } from "./types.ts";

/**
 * A nullable chain (`a?.b`, `a?.b.c`, `a?.m(args)`, `xs?.length`) as a JS
 * value. Every nullable representation is in-band `null` on this backend,
 * so each nullable hop tests `=== null` and the guarded value path is an
 * ordinary access chain. The checker hoisted any call in the base, so the
 * hops are pure reads once that temporary is bound.
 */
export default function build_null_chain(node: BaseNode, status: BuildStatus): string {
	const flat = flatten_null_chain(node, (t, f) => {
		const st = structs_named(status.structs, t).findLast((s) => !s.is_generic);
		return st?.fields.find((fld) => fld.name === f)?.type;
	});
	if (!flat) return `__skip("expression null_access")`;
	// The base of the chain is tested and then read: a hoisted call there
	// (`_chain_N`, otherwise built wherever it is named) is bound once.
	const base = null_chain_base(flat.hops[0]);
	const bound = base && status.hoisted?.get(base.value);
	if (bound) {
		const argument = expr(base, status);
		status.hoisted!.delete(base.value);
		try {
			return `((${base.value}) => ${guarded_chain(flat, status)})(${argument})`;
		} finally {
			status.hoisted!.set(base.value, bound);
		}
	}
	return guarded_chain(flat, status);
}

function guarded_chain(flat: { hops: BaseNode[]; value: BaseNode }, status: BuildStatus): string {
	const tests: string[] = [];
	for (const hop of flat.hops) {
		const t = stamped_type(hop) ?? (hop as { type?: Type }).type;
		const nullable = t?.is_nullable_array || t?.is_nullable;
		if (!nullable) continue;
		tests.push(`(${expr(hop, status)}) === null`);
	}
	const value = expr(flat.value, status);
	if (!tests.length) return value;
	return `((${tests.join(" || ")}) ? null : (${value}))`;
}
