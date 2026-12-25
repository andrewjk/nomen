import add_error from "../add_error.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type RootNode from "../nodes/RootNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type CheckStatus from "./CheckStatus.ts";

const TEST_NAME = /^(test|bench)_/;

/**
 * Report functions in the entry `*.test.nm` file that look like tests but
 * that `nomen test` can't run (cli/src/discover_tests.ts), so a test with the
 * wrong signature isn't silently skipped. `entry_end` is where the entry
 * file's text stops when what follows it carries no file marker (the editor's
 * joined source).
 */
export default function check_test_functions(
	root: RootNode,
	status: CheckStatus,
	entry_end?: number,
): void {
	const entry_path = root.file_paths?.[0];
	if (!entry_path?.endsWith(".test.nm")) return;
	// Joined source opens the entry with a marker of its own. Take the first:
	// `nomen test` opens another for the harness it generates.
	const marked = root.file_paths!.indexOf(entry_path, 1);
	const entry_id = marked < 0 ? 0 : marked;
	const in_entry = (func: FunctionNode): boolean =>
		func.file_id === entry_id &&
		!func.is_specialization &&
		(entry_end === undefined || func.start < entry_end);

	for (const node of root.statements as BaseNode[]) {
		if (node.node_type === "func") {
			const func = node as FunctionNode;
			if (in_entry(func)) check_test_function(func, status);
		} else if (node.node_type === "struct") {
			const struct = node as StructNode;
			for (const method of struct.functions) {
				if (in_entry(method)) check_test_method(struct, method, status);
			}
		}
	}
}

function check_test_function(func: FunctionNode, status: CheckStatus): void {
	const named = TEST_NAME.test(func.name);
	const is_pub = func.visibility === "pub";
	const only_tester = func.params.length === 1 && takes_tester(func);
	if (!named && !(is_pub && only_tester)) return;

	const problem = signature_problem(func);
	// Without `pub`, only a function that is otherwise a test counts: anything
	// else is a helper.
	if (is_pub ? !problem : problem) return;
	const fix = is_pub ? "if it's a helper, remove 'pub'" : "if it's a helper, rename it";
	add_error(
		status,
		"test_function_signature",
		`'${func.name}' won't run as a test because ${problem ?? "it isn't 'pub'"} --> a test is 'pub func ${func.name} = (ref Tester t)'; ${fix}`,
		func.start,
	);
}

function check_test_method(struct: StructNode, func: FunctionNode, status: CheckStatus): void {
	if (func.visibility !== "pub" || !TEST_NAME.test(func.name) || !takes_tester(func)) return;
	add_error(
		status,
		"test_function_signature",
		`'${struct.name}.${func.name}' won't run as a test because it's a method --> declare it at file scope; if it's a helper, rename it`,
		func.start,
	);
}

function takes_tester(func: FunctionNode): boolean {
	return func.params.some((p) => p.type.name === "Tester");
}

/** Why the test runner can't call `func`, or undefined when it can. */
function signature_problem(func: FunctionNode): string | undefined {
	const tester = func.params.find((p) => p.type.name === "Tester");
	if (!tester) return "it doesn't take a Tester";
	if (func.params.length > 1) return "it takes other parameters";
	if (!tester.type.is_ref) return "its Tester isn't a 'ref'";
	if (tester.type.is_nullable || tester.type.is_array || tester.constraint) {
		return "its parameter isn't a plain 'ref Tester'";
	}
	if (func.type_params.length) return "it's generic";
	if (func.return_type_start !== undefined) return "it returns a value";
	if (func.spawn_of !== undefined) return "a '#for' generates it, which the test runner can't see";
	return undefined;
}
