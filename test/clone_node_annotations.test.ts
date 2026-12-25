import path from "node:path";

import { expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import type AccessFunctionCallNode from "../src/nodes/AccessFunctionCallNode";
import clone_node from "../src/nodes/clone_node";
import type FunctionNode from "../src/nodes/FunctionNode";
import type RootNode from "../src/nodes/RootNode";
import type StructNode from "../src/nodes/StructNode";
import parse from "../src/parse";

const system = get_library(path.resolve(import.meta.dirname, "../core"));

/** Collect every AccessFunctionCallNode found in a statement list. */
function collect_access_func_calls(
	statements: any[],
	out: AccessFunctionCallNode[] = [],
): AccessFunctionCallNode[] {
	for (const stmt of statements ?? []) {
		if (stmt?.node_type === "access" && stmt.access?.node_type === "access_func") {
			out.push(stmt.access as AccessFunctionCallNode);
		}
		if (Array.isArray(stmt?.statements)) collect_access_func_calls(stmt.statements, out);
		if (stmt?.value?.node_type) collect_access_func_calls([stmt.value], out);
		if (stmt?.if_branch?.statements) collect_access_func_calls(stmt.if_branch.statements, out);
		if (stmt?.else_branch?.statements) collect_access_func_calls(stmt.else_branch.statements, out);
		if (stmt?.condition?.node_type) collect_access_func_calls([stmt.condition], out);
	}
	return out;
}

/** Find a mono struct → method → all AccessFunctionCallNodes in its body. */
function find_mono_method_calls(
	root: RootNode,
	mono_name: string,
	method_name: string,
): AccessFunctionCallNode[] {
	const struct = root.statements.find(
		(s) => s.node_type === "struct" && (s as StructNode).name === mono_name,
	) as StructNode | undefined;
	if (!struct) throw new Error(`mono struct ${mono_name} not found`);
	const func = struct.functions.find((f) => f.name === method_name) as FunctionNode | undefined;
	if (!func) throw new Error(`method ${method_name} not found on ${mono_name}`);
	return collect_access_func_calls(func.statements);
}

function parse_with_system(source: string) {
	return parse(
		`
import System
pub func main = () {
${source}
}
`,
		system,
	);
}

/** Deep-collect every AST node in the tree (skipping parent/scope links). */
function collect_nodes(node: unknown, out: any[] = []): any[] {
	if (!node || typeof node !== "object") return out;
	const n = node as Record<string, unknown>;
	if (typeof n.node_type === "string") out.push(n);
	for (const key of Object.keys(n)) {
		if (key === "parent" || key === "scope") continue;
		const v = n[key];
		if (Array.isArray(v)) {
			for (const item of v) collect_nodes(item, out);
		} else if (v && typeof v === "object" && "node_type" in (v as object)) {
			collect_nodes(v, out);
		}
	}
	return out;
}

test("clone_node keeps the checker's transfer and slot stamps", () => {
	// The checker stamps ownership/lowering facts directly on AST nodes: a
	// `mv` argument is a transfer (is_moved), and a ref binding of a
	// container element is rewritten to the slot primitive
	// (is_element_slot_load). A generic body is cloned for every
	// monomorphization — a clone that drops the stamps mis-lowers the body
	// (copy instead of move, owning copy instead of slot alias).
	const parsed = parse(
		`
import System

pub func main = (Init init) {
	var Map<int, Rec> m = Map<int, Rec>()
	var Rec r = Rec()
	r.id = 5
	m.set(1, mv r)
	var string s = "x" + "y"
	var string b = mv s
	ref Rec v = m.get_or_panic(1)
	Console.write("\\{v.id}\\{b.length}")
}

mv struct Rec {
	pub var int id = 0
}
`,
		system,
	);
	expect(parsed.errors).toEqual([]);

	const nodes = collect_nodes(parsed.root);

	// The element-borrow rewrite renamed the call to the slot primitive and
	// stamped it.
	const slot_call = nodes.find((n) => n.node_type === "access_func" && n.is_element_slot_load) as
		| AccessFunctionCallNode
		| undefined;
	expect(slot_call).toBeDefined();
	const cloned_call = clone_node(slot_call!) as AccessFunctionCallNode;
	expect(cloned_call.is_element_slot_load).toBe(true);

	// The mv RHS of the declaration carries the transfer stamp.
	const moved = nodes.find((n) => n.node_type === "value" && n.is_moved);
	expect(moved).toBeDefined();
	const cloned_moved = clone_node(moved);
	expect(cloned_moved.is_moved).toBe(true);
});

test("rederive owned_return on mv-out method call inside mono body", () => {
	// Instantiating List<int> monomorphises the generic. The `pop` method's
	// body calls self.items.move(idx); mv is `mv out T`, so the call
	// must carry owned_return = true on the mono body. Without the
	// re-derivation pass this annotation is absent (the mono body is never
	// re-checked).
	const parsed = parse_with_system(`
var List<int> list = List<int>()
list.push(1)
const int v = list.pop()
`);
	expect(parsed.errors).toEqual([]);

	const calls = find_mono_method_calls(parsed.root as RootNode, "List_int", "pop");
	const move_t_call = calls.find((c) => c.name === "move");
	expect(move_t_call).toBeDefined();
	expect(move_t_call!.owned_return).toBe(true);
});

test("rederive owned_return absent on borrow accessor inside mono body", () => {
	// Instantiating List<int> monomorphises the generic. The `at` method's
	// body calls self.items.load(i); load is NOT mv-out, so owned_return
	// must NOT be set.
	const parsed = parse_with_system(`
var List<int> list = List<int>()
list.push(1)
`);
	expect(parsed.errors).toEqual([]);

	const calls = find_mono_method_calls(parsed.root as RootNode, "List_int", "at");
	const load_t_call = calls.find((c) => c.name === "load");
	expect(load_t_call).toBeDefined();
	expect(load_t_call!.owned_return).toBeUndefined();
});

test("rederive return_bounds from a return-contract call inside mono body", () => {
	// List<T>.reserve's body calls self.items.grow(new_cap); Buffer<T>.grow
	// declares `out int: out >= needed`, so the mono List_int.reserve body's
	// grow call must carry the substituted return-contract bounds. (push
	// delegates its growth to reserve — the reserve/store split.)
	const parsed = parse_with_system(`
var List<int> list = List<int>()
list.push(1)
`);
	expect(parsed.errors).toEqual([]);

	const calls = find_mono_method_calls(parsed.root as RootNode, "List_int", "reserve");
	const grow_call = calls.find((c) => c.name === "grow");
	expect(grow_call).toBeDefined();
	expect(grow_call!.return_bounds).toBeDefined();
	// `out >= needed` with the call arg substituted: needed → new_cap.
	expect(grow_call!.return_bounds!.lower_inclusive).toContain("new_cap");
	expect(grow_call!.return_bounds!.upper).toEqual([]);
});

test("return_bounds with a self-referencing contract inside mono body", () => {
	// Map<K,V>'s set/remove bodies call self.find_slot(key, h, cap) (the
	// lookups inline the probe);
	// find_slot declares `out int: out >= 0 && out < cap` — no self
	// reference, but Tree.left/right do reference self (`out < self.count`).
	// Use Map (substitutes both a param bound and the receiver).
	const parsed = parse_with_system(`
var Map<string, int> m = Map<string, int>()
m.set("a", 1)
m.remove("a")
`);
	expect(parsed.errors).toEqual([]);

	const calls = find_mono_method_calls(parsed.root as RootNode, "Map_string_int", "remove");
	const find_slot_call = calls.find((c) => c.name === "find_slot");
	expect(find_slot_call).toBeDefined();
	expect(find_slot_call!.return_bounds).toBeDefined();
	expect(find_slot_call!.return_bounds!.lower_inclusive).toContain("0");
	// The bound names the capacity the call passes (`cap`, bound from
	// `self.keys.cap`); the clone's check spells it through the field.
	expect(find_slot_call!.return_bounds!.upper.some((u) => u.endsWith("cap"))).toBe(true);
});

test("rederive is_nursery_spawn on a nursery.start(Thread(...)) inside a mono body", () => {
	// A generic method that receives a Nursery and calls pool.start(Thread(work(n))).
	// The struct is declared AFTER main, so its generic body is unchecked at
	// monomorphization time (the clone-before-check ordering) — the spawn
	// annotations must come from the re-derivation pass. Mirrors what
	// check_nursery_spawn sets on a checked body: is_nursery_spawn,
	// owned_return, function_return_type, and Task<T> typing, plus the
	// Task<T> monomorphization so the build can emit the struct body. The
	// Thread(fn(args)) constructor on the clone gets is_thread_ctor and the
	// wrapped return type re-derived the same way.
	const parsed = parse(
		`
import System

func work = (int n, out int) {
	return n * 2
}

pub func main = () {
	async pool {
		var Runner<int> r = Runner<int>(5)
		r.run(21, ref pool)
	}
}

pub struct Runner<T> {
	pub var T value

	pub func run = (ref self, int n, ref Nursery pool) {
		pool.start(Thread(work(n)))
	}
}
`,
		system,
	);
	expect(parsed.errors).toEqual([]);

	const calls = find_mono_method_calls(parsed.root as RootNode, "Runner_int", "run");
	const start_call = calls.find((c) => c.name === "start");
	expect(start_call).toBeDefined();
	expect(start_call!.is_nursery_spawn).toBe(true);
	expect(start_call!.owned_return).toBe(true);
	expect(start_call!.function_return_type?.name).toBe("int");
	expect(start_call!.type?.name).toBe("Task");
	expect(start_call!.type?.type_args?.[0]?.name).toBe("int");
	// The Thread(fn(args)) constructor is re-derived too — it hangs off the
	// start call's params (the helper only collects access calls).
	const thread_ctor = start_call!.params.find(
		(p) => p.node_type === "func_call" && (p as any).is_thread_ctor,
	) as any;
	expect(thread_ctor).toBeDefined();
	expect(thread_ctor.name).toBe("Thread");
	expect(thread_ctor.type?.name).toBe("Thread");
	expect(thread_ctor.function_return_type?.name).toBe("int");
	// Task<int> must be materialized (its struct body is emitted at build).
	const task_int = (parsed.root as RootNode).statements.find(
		(s) => s.node_type === "struct" && (s as StructNode).name === "Task_int",
	);
	expect(task_int).toBeDefined();
});
