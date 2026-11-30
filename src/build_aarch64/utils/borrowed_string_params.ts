import type ParameterNode from "../../nodes/ParameterNode.ts";

/**
 * The names of a function's bare `string` parameters it does not own (no
 * `mv`): `mv name` of one of these into a container must copy, since the
 * caller still frees those bytes.
 */
export default function borrowed_string_params(params: ParameterNode[]): Set<string> {
	const result = new Set<string>();
	for (const p of params) {
		if (p.is_moved || p.is_self_param || !p.type) continue;
		if (p.type.name !== "string" || p.type.is_array || p.type.is_ref) continue;
		result.add(p.name);
	}
	return result;
}
