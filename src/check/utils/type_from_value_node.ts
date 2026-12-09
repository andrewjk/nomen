import { has_null_chain } from "../../build_common/null_chain.ts";
import AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import ArrayValuesNode from "../../nodes/ArrayValuesNode.ts";
import BaseNode from "../../nodes/BaseNode.ts";
import CastNode from "../../nodes/CastNode.ts";
import { clone_type } from "../../nodes/clone_node.ts";
import FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import FunctionNode from "../../nodes/FunctionNode.ts";
import GroupedNode from "../../nodes/GroupedNode.ts";
import IfElseNode from "../../nodes/IfElseNode.ts";
import MatchNode from "../../nodes/MatchNode.ts";
import OperationNode from "../../nodes/OperationNode.ts";
import RangeNode from "../../nodes/RangeNode.ts";
import SpawnNode from "../../nodes/SpawnNode.ts";
import SwitchNode from "../../nodes/SwitchNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type_from_value from "./type_from_value.ts";

export default function type_from_value_node(node: BaseNode, status: CheckStatus): Type {
	switch (node.node_type) {
		case "value": {
			const vn = node as ValueNode;
			// The checker-synthesized zeroed-struct swap value carries the
			// struct type itself — the "0" payload is not an int literal.
			if (vn.is_struct_zero && vn.type?.name) {
				return vn.type;
			}
			if (vn.value === "null") {
				const t = new Type("null", true);
				t.is_nullable = true;
				return t;
			}
			const t = type_from_value(vn.value, status, vn.qualifier, vn.start);
			if (t.name) return t;
			// The checker may have stamped this node itself — a hoisted
			// compiler temp (`_recv_N` receiver hoist, `_param_N` arg hoist)
			// re-visited by a re-dispatched check (the Box transparent-access
			// rewrite re-walks the already-checked target chain). Its
			// declaration is attached to the statement for the build pass and
			// never enters status.values, so the live lookup misses; a user
			// identifier is never pre-stamped with a type.
			return vn.type?.name ? vn.type : t;
		}
		case "access": {
			const access = node as AccessNode;
			const t = type_from_value_node(access.access, status);
			// A read after a `?.` hop (`a?.b.c`) is null whenever the chain is,
			// so its VALUE is the member's type made nullable. The member node
			// keeps its declared type: the chain lowering reads a nullable
			// final member as one more `_has` test. Array members keep their
			// own nullable-array handling.
			if (
				t?.name &&
				!t.is_nullable &&
				!t.is_array &&
				!t.is_view &&
				access.access.node_type === "access_field" &&
				has_null_chain(access.target)
			) {
				const lifted = clone_type(t);
				lifted.is_nullable = true;
				return lifted;
			}
			return t;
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
		case "if": {
			return (node as IfElseNode).return_type;
		}
		case "null_access": {
			return (node as import("../../nodes/NullAccessNode.ts").default).type;
		}
		case "cast": {
			return (node as CastNode).target_type;
		}
		case "match": {
			return (node as MatchNode).return_type;
		}
		case "switch": {
			return (node as SwitchNode).return_type;
		}
		case "grouped": {
			return type_from_value_node((node as GroupedNode).value, status);
		}
		case "op": {
			return (node as OperationNode).type;
		}
		case "range": {
			return (node as RangeNode).type;
		}
		case "anon_struct": {
			return (node as import("../../nodes/AnonStructNode.ts").default).type || new Type("");
		}
		case "func": {
			return (node as FunctionNode).return_type;
		}
		case "spawn": {
			// spawn yields a Task handle (see check_spawn_node).
			return (node as SpawnNode).call.type;
		}
		case "index": {
			// `p[i]` — the checker stamps the element type at the index node.
			return (node as import("../../nodes/IndexNode.ts").default).type ?? new Type("");
		}
	}
	return new Type("");
}
