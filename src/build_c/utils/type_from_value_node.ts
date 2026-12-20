import AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import AnonStructNode from "../../nodes/AnonStructNode.ts";
import ArrayValuesNode from "../../nodes/ArrayValuesNode.ts";
import BaseNode from "../../nodes/BaseNode.ts";
import CastNode from "../../nodes/CastNode.ts";
import FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import GroupedNode from "../../nodes/GroupedNode.ts";
import type IfElseNode from "../../nodes/IfElseNode.ts";
import OperationNode from "../../nodes/OperationNode.ts";
import RangeNode from "../../nodes/RangeNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";

export default function type_from_value_node(node: BaseNode): Type {
	switch (node.node_type) {
		case "access": {
			return type_from_value_node((node as AccessNode).access);
		}
		case "value": {
			return (node as ValueNode).type;
		}
		case "array": {
			return (node as ArrayValuesNode).type;
		}
		case "func_call": {
			return (node as FunctionCallNode).type;
		}
		case "access_field": {
			return (node as AccessFieldNode).type;
		}
		case "access_func": {
			return (node as AccessFunctionCallNode).type;
		}
		case "grouped": {
			return type_from_value_node((node as GroupedNode).value);
		}
		case "op": {
			return (node as OperationNode).type;
		}
		case "if":
		case "match":
		case "switch": {
			return (node as IfElseNode).return_type;
		}
		case "cast": {
			return (node as CastNode).target_type;
		}
		case "range": {
			return (node as RangeNode).type;
		}
		case "anon_struct": {
			return (node as AnonStructNode).type || new Type("");
		}
		case "index": {
			// `p[i]` (unsafe element read) — the checker/mono pipeline stamps
			// the element type on the index node.
			return (node as import("../../nodes/IndexNode.ts").default).type ?? new Type("");
		}
	}
	return new Type("");
}
