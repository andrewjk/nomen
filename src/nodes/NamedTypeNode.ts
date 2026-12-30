import BaseNode from "./BaseNode.ts";
import type Type from "./Type.ts";

/**
 * `type Month = uint8: self >= 1 && self <= 12`: a name for a base type plus a
 * constraint, in which `self` is the value. The checker replaces each use of the
 * name with the base type and the constraint before it checks anything else
 * (check/utils/named_types.ts), so nothing after that knows about named types.
 */
export default class NamedTypeNode extends BaseNode {
	visibility: "pub" | "private" | "internal";
	name: string;
	name_start: number;
	base_type: Type;
	constraint?: BaseNode;
	/** True when declared in the appended System library source. */
	is_library?: boolean;

	constructor(
		start: number,
		visibility: "pub" | "private" | "internal",
		name: string,
		name_start: number,
		base_type: Type,
		constraint?: BaseNode,
	) {
		super("named_type", start);
		this.visibility = visibility;
		this.name = name;
		this.name_start = name_start;
		this.base_type = base_type;
		this.constraint = constraint;
	}
}
