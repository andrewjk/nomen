import AccessFieldNode from "./AccessFieldNode.ts";
import AccessFunctionCallNode from "./AccessFunctionCallNode.ts";
import AccessNode from "./AccessNode.ts";
import AnonStructNode from "./AnonStructNode.ts";
import ArrayValuesNode from "./ArrayValuesNode.ts";
import AssignmentNode from "./AssignmentNode.ts";
import AsyncBlockNode from "./AsyncBlockNode.ts";
import type BaseNode from "./BaseNode.ts";
import BitsetNode from "./BitsetNode.ts";
import BranchNode from "./BranchNode.ts";
import BreakNode from "./BreakNode.ts";
import CastNode from "./CastNode.ts";
import ContinueNode from "./ContinueNode.ts";
import DeclarationNode from "./DeclarationNode.ts";
import EnumCaseDeclNode from "./EnumCaseDeclNode.ts";
import EnumNode from "./EnumNode.ts";
import ExtendNode from "./ExtendNode.ts";
import ForLoopNode from "./ForLoopNode.ts";
import FunctionCallNode from "./FunctionCallNode.ts";
import FunctionNode from "./FunctionNode.ts";
import GroupedNode from "./GroupedNode.ts";
import IfElseNode from "./IfElseNode.ts";
import ImportNode from "./ImportNode.ts";
import IndexNode from "./IndexNode.ts";
import LetNode from "./LetNode.ts";
import MatchNode from "./MatchNode.ts";
import type { MatchPattern } from "./MatchPattern.ts";
import NestedBlockNode from "./NestedBlockNode.ts";
import NullAccessNode from "./NullAccessNode.ts";
import OperationNode from "./OperationNode.ts";
import PanicNode from "./PanicNode.ts";
import ParameterNode from "./ParameterNode.ts";
import PragmaErrorNode from "./PragmaErrorNode.ts";
import PragmaForNode from "./PragmaForNode.ts";
import PragmaIfNode from "./PragmaIfNode.ts";
import RangeNode from "./RangeNode.ts";
import RawNode from "./RawNode.ts";
import ReturnNode from "./ReturnNode.ts";
import RootNode from "./RootNode.ts";
import { set_resolved_function } from "./set_resolved_function.ts";
import StructNode from "./StructNode.ts";
import SwitchNode from "./SwitchNode.ts";
import TodoNode from "./TodoNode.ts";
import TraitNode from "./TraitNode.ts";
import Type from "./Type.ts";
import UnsafeBlockNode from "./UnsafeBlockNode.ts";
import ValueNode from "./ValueNode.ts";
import WhileLoopNode from "./WhileLoopNode.ts";

export function clone_type(type: Type): Type {
	const t = new Type(
		type.name,
		type.is_static,
		type.is_array,
		type.length ? clone_node(type.length) : undefined,
	);
	// `storage_kind` is the canonical storage discriminant — copy it directly
	// (subsumes the old `t.is_view = type.is_view` and also fixes the latent
	// bug where cloning a heap `Array<T>` dropped `is_array_heap`, producing a
	// `stack_array`).
	t.storage_kind = type.storage_kind;
	t.start = type.start;
	t.is_ref = type.is_ref;
	t.is_const_ref = type.is_const_ref;
	t.is_pointer = type.is_pointer;
	t.is_return_type = type.is_return_type;
	t.is_nullable = type.is_nullable;
	t.type_args = type.type_args?.map(clone_type);
	t.tuple_types = type.tuple_types?.map(clone_type);
	// The nested-array elem chain (`int[][]` → inner heap row level): a clone
	// that dropped it would demote every hoisted/rewritten nested type to a
	// flat heap array — the build would materialize row pointers as scalars.
	t.elem = type.elem ? clone_type(type.elem) : undefined;
	t.enum_cases = type.enum_cases?.map((c) => ({
		name: c.name,
		types: c.types.map(clone_type),
	}));
	t.func_params = type.func_params?.map((p) => clone_node(p) as ParameterNode);
	t.func_return_type = type.func_return_type ? clone_type(type.func_return_type) : undefined;
	t.case_enum = type.case_enum;
	t.named_type = type.named_type;
	return t;
}

/** Namespace stamps ride every declaration clone (docs/SCOPING.md). */
function copy_namespace_stamps(
	c: { namespace?: string; file_id?: number },
	n: { namespace?: string; file_id?: number },
): void {
	c.namespace = n.namespace;
	c.file_id = n.file_id;
}

/** A match arm pattern, with its literal/range/case nodes cloned. */
function clone_pattern(p: MatchPattern): MatchPattern {
	switch (p.kind) {
		case "wild":
		case "bind":
			return { ...p };
		case "value":
			return { ...p, node: clone_node(p.node) };
		case "range":
			return { ...p, low: clone_node(p.low), high: clone_node(p.high) };
		case "case":
			return { ...p, case_node: clone_node(p.case_node), args: p.args?.map(clone_pattern) };
		case "struct":
			return {
				...p,
				fields: p.fields.map((f) => ({ name: f.name, pattern: clone_pattern(f.pattern) })),
			};
		case "or":
			return { ...p, alts: p.alts.map(clone_pattern) };
	}
}

export default function clone_node(node: BaseNode): BaseNode {
	switch (node.node_type) {
		case "value": {
			const n = node as ValueNode;
			const c = new ValueNode(n.start, n.value, n.type ? clone_type(n.type) : undefined);
			c.is_enum_shorthand = n.is_enum_shorthand;
			c.const_int = n.const_int;
			// Transfer stamps from the checker: a mono clone that drops them
			// re-classifies the node as an ordinary literal/alias — the
			// literal-element move stops transferring and the synthesized
			// zeroed-slot swap value is misread as an int literal.
			c.literal_last_use_move = n.literal_last_use_move;
			c.early_exit_transfer = n.early_exit_transfer;
			c.takes_temp = n.takes_temp;
			c.early_exit_copy = n.early_exit_copy;
			c.is_struct_zero = n.is_struct_zero;
			c.is_moved = n.is_moved;
			c.is_case_move = n.is_case_move;
			c.moves_payload = n.moves_payload;
			c.allocations = n.allocations?.map(clone_node);
			c.type_args = n.type_args?.map(clone_type);
			return c;
		}
		case "func_call": {
			const n = node as FunctionCallNode;
			const c = new FunctionCallNode(
				n.start,
				n.name,
				n.type ? clone_type(n.type) : undefined,
				n.params.map(clone_node),
				n.is_static,
			);
			c.is_func_param = n.is_func_param;
			c.borrow_return = n.borrow_return;
			c.type_args = n.type_args?.map(clone_type);
			c.param_names = n.param_names?.slice();
			c.written_order = n.written_order?.slice();
			c.ref_param_indices = n.ref_param_indices?.slice();
			c.move_param_indices = n.move_param_indices?.slice();
			c.nullable_param_indices = n.nullable_param_indices?.slice();
			c.view_param_indices = n.view_param_indices?.slice();
			c.swap_params = n.swap_params
				? new Map([...n.swap_params].map(([k, v]) => [k, clone_node(v)]))
				: undefined;
			c.variadic_param_name = n.variadic_param_name;
			c.variadic_param_index = n.variadic_param_index;
			// Format specs are plain data (no child nodes) — share the entries.
			c.format_specs = n.format_specs?.slice();
			c.concat_chain = n.concat_chain;
			c.is_enum_shorthand = n.is_enum_shorthand;
			c.is_thread_ctor = n.is_thread_ctor;
			c.is_fiber_ctor = n.is_fiber_ctor;
			c.is_awaitable_ctor = n.is_awaitable_ctor;
			c.is_func_value_ctor = n.is_func_value_ctor;
			c.function_return_type = n.function_return_type
				? clone_type(n.function_return_type)
				: undefined;
			set_resolved_function(c, n.resolved_function);
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "access": {
			const n = node as AccessNode;
			const c = new AccessNode(n.start, clone_node(n.target), clone_node(n.access) as any);
			c.is_moved = n.is_moved;
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "null_access": {
			// `a?.b`: shared, a trait default's chain would be rewritten for
			// the first conformer (`self.v?.hash()`) and every later clone
			// would read that conformer's field.
			const n = node as NullAccessNode;
			const c = new NullAccessNode(
				n.start,
				clone_node(n.target),
				clone_node(n.access) as AccessFieldNode | AccessFunctionCallNode,
			);
			c.is_inner_hop = n.is_inner_hop;
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "access_field": {
			const n = node as AccessFieldNode;
			const c = new AccessFieldNode(n.start, n.name, n.type ? clone_type(n.type) : undefined);
			// Destructuring markers: a generic method body is cloned per mono
			// AFTER the placeholder fields are stamped by the parser, and the
			// clone is what gets checked — dropping them turned every
			// destructuring binding inside a generic body into a plain field
			// access with the binding's name ("Field not found: k").
			c.is_destructure = n.is_destructure;
			c.destructure_index = n.destructure_index;
			c.is_destructure_rename = n.is_destructure_rename;
			c.destructure_move = n.destructure_move;
			c.swap_follows = n.swap_follows;
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "access_func": {
			const n = node as AccessFunctionCallNode;
			const c = new AccessFunctionCallNode(
				n.start,
				n.name,
				n.type ? clone_type(n.type) : undefined,
				n.params.map(clone_node),
				n.is_static,
			);
			c.param_names = n.param_names?.slice();
			c.written_order = n.written_order?.slice();
			c.ref_param_indices = n.ref_param_indices?.slice();
			c.move_param_indices = n.move_param_indices?.slice();
			c.type_args = n.type_args?.map(clone_type);
			c.is_func_field_call = n.is_func_field_call;
			c.swap_params = n.swap_params
				? new Map([...n.swap_params].map(([k, v]) => [k, clone_node(v)]))
				: undefined;
			c.variadic_param_name = n.variadic_param_name;
			c.variadic_param_index = n.variadic_param_index;
			c.mangled_name = n.mangled_name;
			c.owned_return = n.owned_return;
			c.borrow_return = n.borrow_return;
			c.borrow_to_string = n.borrow_to_string;
			c.nullable_param_indices = n.nullable_param_indices?.slice();
			c.view_param_indices = n.view_param_indices?.slice();
			c.return_bounds = n.return_bounds
				? {
						upper: n.return_bounds.upper.slice(),
						lower: n.return_bounds.lower.slice(),
						upper_inclusive: n.return_bounds.upper_inclusive.slice(),
						lower_inclusive: n.return_bounds.lower_inclusive.slice(),
					}
				: undefined;
			c.inferred_array_length = n.inferred_array_length;
			c.is_nursery_spawn = n.is_nursery_spawn;
			c.is_handler_registration = n.is_handler_registration;
			c.is_handler_enrollment = n.is_handler_enrollment;
			c.is_thread_start = n.is_thread_start;
			c.is_thread_detach = n.is_thread_detach;
			c.is_fiber_start = n.is_fiber_start;
			// Element-borrow/in-place-push stamps from the checker: the mono
			// re-derivation pass re-derives call targets and contracts but
			// NOT these — a clone without them lowers the element borrow as a
			// copy and the `set` value as a by-value argument (use-after-free
			// and double-free shapes).
			c.is_element_slot_load = n.is_element_slot_load;
			c.synthesized_access = n.synthesized_access;
			c.is_slot_walk = n.is_slot_walk;
			c.is_with_slot = n.is_with_slot;
			c.in_place_push_index = n.in_place_push_index;
			c.function_return_type = n.function_return_type
				? clone_type(n.function_return_type)
				: undefined;
			c.is_statement = n.is_statement;
			c.skip_bounds_check = n.skip_bounds_check;
			// Devirtualization stamp (PERF_PLAN item 11): the proof is
			// whole-site (the receiver binding's concrete conformer), so a
			// cloned body keeps the same direct-call lowering.
			c.devirtualized_class = n.devirtualized_class;
			set_resolved_function(c, n.resolved_function);
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "declare": {
			const n = node as DeclarationNode;
			const c = new DeclarationNode(
				n.start,
				n.visibility,
				n.declaration,
				n.name,
				n.type ? clone_type(n.type) : undefined,
				n.value ? clone_node(n.value) : undefined,
			);
			c.name_start = n.name_start;
			c.type_start = n.type_start;
			c.attrs = n.attrs;
			c.swap = n.swap ? clone_node(n.swap) : undefined;
			c.func_params = n.func_params?.map((p) => clone_node(p) as ParameterNode);
			c.func_return_type = n.func_return_type ? clone_type(n.func_return_type) : undefined;
			c.scope = n.scope;
			c.allocations = n.allocations?.map(clone_node);
			c.is_library = n.is_library;
			c.is_readonly = n.is_readonly;
			c.is_view_keyword = n.is_view_keyword;
			c.keyword_start = n.keyword_start;
			c.keyword_text = n.keyword_text;
			// The element/instance ALIAS stamp (parse_declaration: `ref row =
			// rows.at(i)`). The specialization's re-check normalizes the
			// keyword to `var` (check_declaration_node) — the alias semantics
			// ride THIS flag, which both backends' declaration builders read
			// to emit the slot-pointer binding and skip the scope-exit
			// destroy. Dropping it turned every cloned `ref` binding into an
			// owning copy of the aliased slot (a value init from the slot_ptr
			// call on C; a double-free at scope exit on aarch64).
			c.is_ref_binding = n.is_ref_binding;
			c.is_loop_iterator = n.is_loop_iterator;
			c.writable_loop_borrow = n.writable_loop_borrow;
			// A `#`-spliced comptime name/type rides the clone (member/type
			// generation re-resolves it per iteration).
			c.comptime_name = n.comptime_name;
			return c;
		}
		case "assign": {
			const n = node as AssignmentNode;
			const c = new AssignmentNode(
				n.start,
				clone_node(n.left_value),
				clone_node(n.right_value),
				n.operator,
			);
			c.swap = n.swap ? clone_node(n.swap) : undefined;
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "return": {
			const n = node as ReturnNode;
			const c = new ReturnNode(
				n.start,
				n.value ? clone_node(n.value) : null,
				n.type ? clone_type(n.type) : undefined,
			);
			c.from_inline = n.from_inline;
			c.allocations = n.allocations?.map(clone_node);
			c.hands_over_matches = n.hands_over_matches ? [...n.hands_over_matches] : undefined;
			return c;
		}
		case "let": {
			const n = node as LetNode;
			const c = new LetNode(n.start, clone_node(n.value), n.type ? clone_type(n.type) : undefined);
			c.allocations = n.allocations?.map(clone_node);
			c.async_yield = n.async_yield;
			return c;
		}
		case "if": {
			const n = node as IfElseNode;
			const c = new IfElseNode(
				n.start,
				clone_node(n.condition),
				n.if_branch ? (clone_node(n.if_branch) as BranchNode) : undefined,
				n.else_branch ? (clone_node(n.else_branch) as BranchNode) : undefined,
				n.return_type ? clone_type(n.return_type) : undefined,
			);
			c.has_return = n.has_return;
			c.early_exit_binding = n.early_exit_binding;
			c.in_statement_position = n.in_statement_position;
			c.short_circuit = n.short_circuit;
			c.lazy_scope = n.lazy_scope;
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "branch": {
			const n = node as BranchNode;
			const c = new BranchNode(n.start, n.statements.map(clone_node));
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "match": {
			const n = node as MatchNode;
			const cases = n.cases.map((mc) => ({
				match_value: clone_node(mc.match_value),
				branch: clone_node(mc.branch) as BranchNode,
				params: mc.params ? [...mc.params] : undefined,
				lent_params: mc.lent_params ? [...mc.lent_params] : undefined,
				param_starts: mc.param_starts ? [...mc.param_starts] : undefined,
				pattern: mc.pattern ? clone_pattern(mc.pattern) : undefined,
				guard: mc.guard ? clone_node(mc.guard) : undefined,
			}));
			const c = new MatchNode(
				n.start,
				clone_node(n.value),
				cases,
				n.else_branch ? (clone_node(n.else_branch) as BranchNode) : undefined,
				n.return_type ? clone_type(n.return_type) : undefined,
			);
			c.has_return = n.has_return;
			c.from_try = n.from_try;
			c.from_early_exit = n.from_early_exit;
			c.is_statement = n.is_statement;
			c.in_statement_position = n.in_statement_position;
			c.payload_moved_out = n.payload_moved_out ? [...n.payload_moved_out] : undefined;
			c.handover_id = n.handover_id;
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "switch": {
			const n = node as SwitchNode;
			const cases = n.cases.map((sc) => ({
				condition: clone_node(sc.condition),
				branch: clone_node(sc.branch) as BranchNode,
			}));
			const c = new SwitchNode(
				n.start,
				cases,
				n.else_branch ? (clone_node(n.else_branch) as BranchNode) : undefined,
				n.return_type ? clone_type(n.return_type) : undefined,
			);
			c.has_return = n.has_return;
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "for": {
			const n = node as ForLoopNode;
			const c = new ForLoopNode(
				n.start,
				clone_node(n.item) as ValueNode,
				clone_node(n.list),
				n.statements.map(clone_node),
				n.update ? clone_node(n.update) : undefined,
			);
			c.index = n.index ? clone_node(n.index) : undefined;
			c.allocations = n.allocations?.map(clone_node);
			c.item_is_ref = n.item_is_ref;
			c.pattern = n.pattern?.map((name) => clone_node(name) as ValueNode);
			return c;
		}
		case "async_block": {
			// A generic body's `async` block must be cloned like any other
			// block: its specialization substitutes types inside it.
			const n = node as AsyncBlockNode;
			const c = new AsyncBlockNode(
				n.start,
				n.statements.map(clone_node),
				n.timeout ? clone_node(n.timeout) : undefined,
			);
			c.nursery_name = n.nursery_name;
			c.is_expression = n.is_expression;
			return c;
		}
		case "while": {
			const n = node as WhileLoopNode;
			const c = new WhileLoopNode(
				n.start,
				clone_node(n.condition),
				n.statements.map(clone_node),
				n.update ? clone_node(n.update) : undefined,
			);
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "op": {
			const n = node as OperationNode;
			const c = new OperationNode(
				n.start,
				n.op,
				clone_node(n.left_value),
				clone_node(n.right_value),
				n.type ? clone_type(n.type) : undefined,
			);
			c.operator_func = n.operator_func ? { ...n.operator_func } : undefined;
			c.unchecked_ok = n.unchecked_ok;
			c.unchecked_from_call = n.unchecked_from_call;
			c.early_exit_refusal = n.early_exit_refusal;
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "grouped": {
			const n = node as GroupedNode;
			const c = new GroupedNode(n.start, clone_node(n.value));
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "index": {
			const n = node as IndexNode;
			const c = new IndexNode(n.start, clone_node(n.target), clone_node(n.index));
			c.type = n.type ? clone_type(n.type) : undefined;
			c.is_array_target = n.is_array_target;
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "unsafe": {
			const n = node as UnsafeBlockNode;
			const c = new UnsafeBlockNode(n.start, n.statements.map(clone_node));
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "cast": {
			const n = node as CastNode;
			const c = new CastNode(n.start, clone_node(n.value), clone_type(n.target_type));
			c.type = clone_type(n.type);
			c.operator_func = n.operator_func ? { ...n.operator_func } : undefined;
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "range": {
			const n = node as RangeNode;
			const c = new RangeNode(n.start, clone_node(n.left_value), clone_node(n.right_value));
			c.type = clone_type(n.type);
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "anon_struct": {
			const n = node as AnonStructNode;
			const c = new AnonStructNode(
				n.start,
				n.fields.map((f) => ({ name: f.name, value: clone_node(f.value) })),
			);
			c.type = n.type ? clone_type(n.type) : undefined;
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "array": {
			const n = node as ArrayValuesNode;
			const c = new ArrayValuesNode(n.start, n.values.map(clone_node), clone_type(n.type));
			c.borrows_elements = n.borrows_elements;
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "break": {
			const n = node as BreakNode;
			const c = new BreakNode(n.start);
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "continue": {
			const n = node as ContinueNode;
			const c = new ContinueNode(n.start);
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "panic": {
			const n = node as PanicNode;
			const c = new PanicNode(n.start, n.message);
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "todo": {
			const n = node as TodoNode;
			const c = new TodoNode(n.start, n.message);
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "raw": {
			const n = node as RawNode;
			const c = new RawNode(n.start, n.value, n.is_c, n.scope);
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "import": {
			const n = node as ImportNode;
			const c = new ImportNode(n.start, n.name);
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "struct": {
			const n = node as StructNode;
			const c = new StructNode(
				n.start,
				n.visibility,
				n.name,
				n.traits.slice(),
				n.fields.map((f) => clone_node(f) as DeclarationNode),
				n.functions.map((f) => clone_node(f) as FunctionNode),
			);
			c.type_params = n.type_params.slice();
			c.type_param_bounds = n.type_param_bounds.map((bounds) => bounds.slice());
			c.is_generic = n.is_generic;
			// Declared ownership/class stamps ride the clone: a `#for` arm's
			// `mv struct #{field.name}` must stay mv after expansion (its
			// mirrored string field would otherwise be rejected as
			// non-Copyable), and monomorphize calls are unaffected.
			c.is_owning = n.is_owning;
			c.is_class = n.is_class;
			c.is_synthetic = n.is_synthetic;
			c.is_headerless = n.is_headerless;
			c.trait_args = n.trait_args.map((args) => args?.map(clone_type));
			c.is_library = n.is_library;
			c.scope = n.scope;
			c.attrs = n.attrs;
			c.allocations = n.allocations?.map(clone_node);
			// A `$`-spliced comptime name + the body's member pragmas ride
			// the clone (type generation re-resolves per iteration).
			c.comptime_name = n.comptime_name;
			c.member_pragmas = n.member_pragmas?.map(clone_node) as BaseNode[] | undefined;
			copy_namespace_stamps(c, n);
			return c;
		}
		case "func": {
			const n = node as FunctionNode;
			const c = new FunctionNode(
				n.start,
				n.visibility,
				n.name,
				clone_type(n.return_type),
				n.params.map((p) => clone_node(p) as ParameterNode),
				n.statements.map(clone_node),
			);
			c.has_return = n.has_return;
			c.attrs = n.attrs;
			c.is_arrow_body = n.is_arrow_body;
			c.return_type_start = n.return_type_start;
			c.params_end = n.params_end;
			c.out_end = n.out_end;
			c.out_start = n.out_start;
			c.return_slot_start = n.return_slot_start;
			c.out_has_contract = n.out_has_contract;
			c.is_static = n.is_static;
			c.consumes_self = n.consumes_self;
			c.is_final = n.is_final;
			c.scope = n.scope;
			c.allocations = n.allocations?.map(clone_node);
			c.return_constraint = n.return_constraint ? clone_node(n.return_constraint) : undefined;
			c.length_effects = n.length_effects?.map((e) => clone_node(e) as AssignmentNode);
			c.returns_move = n.returns_move;
			c.returns_borrow = n.returns_borrow;
			c.foreign_copies_return = n.foreign_copies_return;
			// The `T ! E` spelling's lifting (bare `return value`, `.case`
			// shorthand into the fail side, unit fall-through) must survive
			// monomorphization, or a specialized body reads like an explicit
			// `out Result<T, E>` and nothing lifts.
			c.returns_result = n.returns_result;
			c.unit_result = n.unit_result;
			c.result_error_types = n.result_error_types?.map(clone_type);
			c.is_library = n.is_library;
			c.is_extension = n.is_extension;
			c.keeps_plain_label = n.keeps_plain_label;
			// `inline` must survive monomorphization: the aarch64 backend
			// skips standalone emission of inline funcs and splices their
			// bodies at call sites, so a mono clone without the flag would
			// silently fall back to a plain call.
			c.is_inline = n.is_inline;
			// A dead library method's instances are dead too (dead_library.ts):
			// unchecked and unbuilt, their labels left for the build's check.
			c.body_skipped = n.body_skipped;
			// Stage-5 coverage stamp: a mono clone of a raw-only body whose
			// arms folded away must re-report the empty-implementation guard.
			c.folded_away_raws = n.folded_away_raws;
			// A `$`-spliced comptime name rides the clone; so does the
			// synthesized-init stamp (mono rebuilds their own inits, but a
			// cloned body must not be mistaken for a user-written one).
			c.comptime_name = n.comptime_name;
			c.is_synthesized_init = n.is_synthesized_init;
			copy_namespace_stamps(c, n);
			return c;
		}
		case "param": {
			const n = node as ParameterNode;
			const c = new ParameterNode(
				n.start,
				n.name,
				n.type ? clone_type(n.type) : new Type(""),
				n.default_value ? clone_node(n.default_value) : undefined,
				n.is_self_param,
				n.is_moved ? "mv" : n.declaration,
			);
			c.type_start = n.type_start;
			c.type_is_inferred = n.type_is_inferred;
			c.name_start = n.name_start;
			c.default_value_start = n.default_value_start;
			c.is_variadic = n.is_variadic;
			c.is_ref = n.is_ref;
			c.is_comptime_type = n.is_comptime_type;
			// Case-payload splices ride the clone (enum-body arms are cloned per
			// generated case, and the expansion resolves the templates after).
			c.comptime_name = n.comptime_name;
			c.comptime_type_template = n.comptime_type_template;
			c.field_set = n.field_set?.slice();
			c.field_set_derived = n.field_set_derived;
			c.field_set_span = n.field_set_span ? { ...n.field_set_span } : undefined;
			c.is_variadic_tuple = n.is_variadic_tuple;
			c.constraint = n.constraint ? clone_node(n.constraint) : undefined;
			c.func_params = n.func_params?.map((p) => clone_node(p) as ParameterNode);
			c.func_return_type = n.func_return_type ? clone_type(n.func_return_type) : undefined;
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "enum": {
			const n = node as EnumNode;
			const cases = n.cases.map((ec) => ({
				...ec,
				params: ec.params.map((p) => clone_node(p) as ParameterNode),
			}));
			const c = new EnumNode(n.start, n.visibility, n.name, cases);
			c.type_params = n.type_params.slice();
			c.is_generic = n.is_generic;
			c.is_library = n.is_library;
			c.is_owning = n.is_owning;
			c.is_error = n.is_error;
			c.checked = n.checked;
			c.functions = n.functions.map((f) => clone_node(f) as FunctionNode);
			c.traits = n.traits.slice();
			// Already-hoisted methods are statements of the block being cloned.
			c.methods_hoisted = n.methods_hoisted;
			c.comptime_name = n.comptime_name;
			c.allocations = n.allocations?.map(clone_node);
			c.member_pragmas = n.member_pragmas?.map(clone_node) as BaseNode[] | undefined;
			copy_namespace_stamps(c, n);
			return c;
		}
		case "enum_case_decl": {
			const n = node as EnumCaseDeclNode;
			const c = new EnumCaseDeclNode(
				n.start,
				n.name,
				n.params.map((p) => clone_node(p) as ParameterNode),
			);
			c.comptime_name = n.comptime_name;
			return c;
		}
		case "bitset": {
			const n = node as BitsetNode;
			const c = new BitsetNode(n.start, n.visibility, n.name, n.cases.slice());
			c.checked = n.checked;
			c.case_info = n.case_info?.map((ci) => ({ ...ci }));
			c.allocations = n.allocations?.map(clone_node);
			copy_namespace_stamps(c, n);
			return c;
		}
		case "root": {
			const n = node as RootNode;
			const c = new RootNode(
				n.imports.map((i) => clone_node(i) as ImportNode),
				n.statements.map(clone_node),
			);
			c.allocations = n.allocations?.map(clone_node);
			// The file table rides a root clone (docs/SCOPING.md).
			c.file_paths = n.file_paths;
			c.file_namespaces = n.file_namespaces;
			return c;
		}
		case "trait": {
			const n = node as TraitNode;
			const c = new TraitNode(
				n.start,
				n.visibility,
				n.name,
				n.fields.map((f) => clone_node(f) as DeclarationNode),
				n.functions.map((f) => clone_node(f) as FunctionNode),
			);
			c.allocations = n.allocations?.map(clone_node);
			c.type_params = n.type_params.slice();
			c.comptime_name = n.comptime_name;
			c.member_pragmas = n.member_pragmas?.map(clone_node) as BaseNode[] | undefined;
			copy_namespace_stamps(c, n);
			return c;
		}
		case "extend": {
			// `extend struct #{t.name} { ... }` inside a file-scope `#for`
			// (member generation on an existing type). The body must be
			// deep-copied per iteration — the default arm returns by
			// reference, coupling every generated extension to one node —
			// and the name splice rides the clone for the expansion to
			// resolve.
			const n = node as ExtendNode;
			const c = new ExtendNode(n.start, n.visibility, n.name, n.is_class);
			c.functions = n.functions.map((f) => clone_node(f) as FunctionNode);
			c.type_params = n.type_params.slice();
			c.traits = n.traits.slice();
			c.trait_args = n.trait_args.map((args) => args?.map(clone_type));
			c.scope = n.scope;
			c.comptime_name = n.comptime_name;
			copy_namespace_stamps(c, n);
			return c;
		}
		case "pragma_if": {
			// Compile-time conditional (stage 1). By the time any clone runs,
			// the checker's fold has already removed every pragma_if from the
			// tree — this arm exists so a node that somehow survives (a new
			// clone site running pre-fold) deep-copies instead of being
			// shared across copies (the default arm returns by reference,
			// which would couple N unrolled iterations to one node).
			const n = node as PragmaIfNode;
			const c = new PragmaIfNode(n.start);
			c.branches = n.branches.map((b) => ({
				condition: b.condition ? clone_node(b.condition) : null,
				block: new NestedBlockNode(b.block.start, (b.block.statements ?? []).map(clone_node)),
			}));
			return c;
		}
		case "block": {
			const n = node as NestedBlockNode;
			const c = new NestedBlockNode(n.start, n.statements.map(clone_node));
			c.allocations = n.allocations?.map(clone_node);
			return c;
		}
		case "pragma_error": {
			// `#error "message"` — the message EXPRESSION (an interpolated
			// comptime string) must deep-copy per `#for` iteration: the
			// rewrite folds each iteration's bindings into it in place, so
			// a shared subtree would pin the first iteration's values.
			const n = node as PragmaErrorNode;
			const c = new PragmaErrorNode(n.start, n.message);
			if (n.message_expr) c.message_expr = clone_node(n.message_expr);
			return c;
		}
		case "pragma_for": {
			// Compile-time field loop (stage 2). Unrolling clones the arm
			// once per field — the default by-reference return would make
			// every iteration share one subtree, so a nested `#for` (or any
			// other arm content) must be deep-copied per iteration.
			const n = node as PragmaForNode;
			const c = new PragmaForNode(
				n.start,
				n.binding,
				clone_node(n.iterable),
				new NestedBlockNode(n.block.start, (n.block.statements ?? []).map(clone_node)),
			);
			// Enclosing bindings stamped by an outer expansion's rewrite ride
			// the clone (a cloned nested loop keeps its composition stack).
			c.outer_bindings = n.outer_bindings;
			return c;
		}
		default: {
			return node;
		}
	}
}
