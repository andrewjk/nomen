import type BuildStatus from "../build_c/BuildStatus.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type Type from "../nodes/Type.ts";

/** The declared type of the variable an assignment names, file-scope ones included. */
export default function variable_type(name: string, status: BuildStatus): Type | undefined {
	const known =
		status.scoped_declarations.find((d) => d.name === name)?.type ||
		status.variable_types?.get(name);
	if (known) return known;
	const statements = (status.root as unknown as { statements?: BaseNode[] }).statements ?? [];
	const global = statements.find(
		(s) => s.node_type === "declare" && (s as DeclarationNode).name === name,
	);
	return (global as DeclarationNode | undefined)?.type;
}
