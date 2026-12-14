import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import build_and_check_output from "./build_and_check_output.ts";
import check_output from "./check_output.ts";
import { output_batch } from "./output_batch.ts";
import parse_with_imports from "./parse_with_imports.ts";

const batch = output_batch("memory_errors");

function extract_main(asm: string): string {
	const start = asm.indexOf("_main:\n");
	const ret = asm.indexOf("\nret\n", start);
	return start >= 0 && ret >= 0 ? asm.substring(start, ret + 5) : "";
}

describe("memory errors", () => {
	describe("runtime bugs (codegen issues)", () => {
		batch.test(
			"reassigning struct variable frees old Buffer.data",
			`
var List<int> a = List<int>()
a.push(1)
a.push(2)
a = List<int>()
a.push(3)
const int v = a.pop()
Console.write("\\{v}")
`,
			"leak_reassign",
			"3",
		);

		test("early return runs Buffer.destroy and audit_check", async () => {
			const input = `
var List<int> a = List<int>()
a.push(1)
a.push(2)
// A runtime condition: with \`if true\` the code after the if is
// unreachable and the jump threading pass removes it (and the jump).
if a.length > 1 {
	return
}
a.push(3)
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64", audit: true });
			const main_asm = extract_main(result.code);

			const jumpIdx = main_asm.indexOf("b .return_0");
			const auditIdx = main_asm.indexOf("bl _nomen_audit_check");
			expect(jumpIdx).toBeGreaterThan(0);
			expect(auditIdx).toBeGreaterThan(jumpIdx);
			// The early `return` inside the if must run the outer scope's
			// Buffer cleanup BEFORE jumping to the return label (it used to
			// leak — the destroy only existed on the fall-through path), and
			// the fall-through keeps its own destroy after the if.
			const destroyIdx = main_asm.indexOf("bl Buffer_int_destroy");
			const last_destroy_idx = main_asm.lastIndexOf("bl Buffer_int_destroy");
			expect(destroyIdx).toBeGreaterThan(0);
			expect(destroyIdx).toBeLessThan(jumpIdx);
			expect(last_destroy_idx).toBeGreaterThan(jumpIdx);
		});

		batch.test(
			"assigning struct frees old Buffer.data",
			`
var List<int> a = List<int>()
a.push(1)
var List<int> b = List<int>()
b.push(2)
b = mv a
const int v = b.pop()
Console.write("\\{v}")
`,
			"leak_field_assign",
			"1",
		);

		batch.test(
			"returning local struct with owned Buffer from function",
			`
func make_list = (out List<int>) {
	var List<int> list = List<int>()
	list.push(42)
	return list
}
var List<int> a = make_list()
const int v = a.pop()
Console.write("\\{v}")
`,
			"uaf_return_local_struct",
			"42",
		);
	});

	describe("class field ownership (compile errors)", () => {
		test("class aliasing is allowed when spelled with ref", () => {
			const input = `
mv struct Cell {
	var int value
}
mv struct Holder {
	mv Box<Cell> content
}
var Box<Holder> h1 = Box<Holder>(Holder(mv Box<Cell>(Cell(42))))
ref Box<Holder> h2 = h1
Console.write("\\{h1.content.value}")
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
		});

		test("unspelled class aliasing is an error (must say ref/mv/copy)", () => {
			const input = `
mv struct Cell {
	var int value
}
mv struct Holder {
	mv Box<Cell> content
}
var Box<Holder> h1 = Box<Holder>(Holder(mv Box<Cell>(Cell(42))))
var Box<Holder> h2 = h1
Console.write("\\{h1.content.value}")
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors.map((e) => e.message)).toContainEqual(
				expect.stringContaining("'h1' is aliased"),
			);
		});

		test("cannot assign mv field from another owner", () => {
			const input = `
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
var Holder h1 = Holder(mv Box(1))
var Holder h2 = Holder(mv Box(2))
h1.content = h2.content
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors.length).toBeGreaterThan(0);
			expect(parsed.errors.map((e) => e.message)).toContainEqual(expect.stringContaining("cannot"));
		});

		test("cannot mv out of class field", () => {
			const input = `
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
var Holder h1 = Holder(mv Box(42))
var Holder h2 = Holder(mv h1.content)
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors.length).toBeGreaterThan(0);
			expect(parsed.errors.map((e) => e.message)).toContainEqual(expect.stringContaining("cannot"));
		});

		batch.test(
			"reading class field from class is allowed",
			`
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
var Holder h = Holder(mv Box(42))
Console.write("\\{h.content.value}")
`,
			"ok_read_field",
			"42",
		);

		test("cannot copy a struct that owns a mv field by value", () => {
			const input = `
mv struct Cell {
	var int value
}
mv struct Holder {
	mv Box<Cell> content
}
var Box<Holder> h1 = Box<Holder>(Holder(mv Box<Cell>(Cell(1))))
var Box<Holder> h2 = h1
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors.length).toBeGreaterThan(0);
			expect(parsed.errors.map((e) => e.message)).toContainEqual(
				expect.stringContaining("'h1' is aliased"),
			);
		});
	});
});

// Nomen has two kinds of `#destroy`, and only one makes a struct uncopyable:
//
//   - Owning (resource-releasing): the #destroy calls into a raw asm/C block to
//     release a heap allocation or system handle (Buffer frees its `data`, File
//     calls fclose, HandleBuffer frees each element). A byte-copy would duplicate
//     that ownership, so both copies release the same resource on cleanup -- a
//     double-free. These structs may not be copied from a variable.
//
//   - Copyable (benign): the #destroy only resets Nomen fields (e.g. Token sets
//     `self.id = 0`). The struct is a plain value type with a cleanup hook; each
//     independent copy runs the harmless hook at its own scope exit. These copy
//     freely.
//
// The detector (`is_owning_struct_type` in src/check/utils/ownership.ts) tells
// them apart by whether the #destroy contains a `raw` node: every real resource
// release in Nomen is emitted through a raw block (free/fclose/release are C/asm
// primitives), whereas a benign hook is pure Nomen field assignment. Ownership is
// also transitive -- a struct with a mv field (e.g. List owns a Buffer) is
// itself mv even without its own #destroy.
describe("mv vs copyable #destroy", () => {
	test("a struct whose #destroy frees via a raw block is mv (copy rejected)", () => {
		// Buffer.#destroy calls `free(self->data)` from a raw block.
		const input = `
var Buffer<int> a = Buffer<int>()
var Buffer<int> b = a
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors.map((e) => e.message)).toContainEqual(
			expect.stringContaining("cannot copy 'Buffer'"),
		);
	});

	test("ownership is transitive through a struct field (List owns a Buffer)", () => {
		// List has no #destroy of its own, but its Buffer field is mv, so a
		// List is mv too -- copying would share the Buffer's backing data.
		const input = `
var List<int> a = List<int>()
var List<int> b = a
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors.map((e) => e.message)).toContainEqual(
			expect.stringContaining("cannot copy 'List'"),
		);
	});

	test("a Copyable struct declaring #destroy is rejected (named fix)", () => {
		// Token's #destroy just sets self.id = 0 -- no resource release -- but
		// a destructor cannot be copyable: copies would run it once per copy.
		// The declaration is the ownership contract, so the struct must be
		// declared `mv struct` (mirrors the mv-field verifier).
		const input = `
struct Token {
	var int id

	func #destroy = (ref self) {
		self.id = 0
	}
}
var Token a = Token(1)
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors.map((e) => e.message)).toContainEqual(
			expect.stringContaining("cannot be copyable — it declares #destroy"),
		);
	});

	test("a #destroy that frees inside a switch case is still mv (copy rejected)", () => {
		// The raw free sits under a switch case — the ownership detector's AST
		// walk must see through the case list to find it, or a byte-copy of
		// Filey would double-free.
		const input = `
mv struct Filey {
	var int handle

	func #destroy = (ref self) {
		switch {
			case self.handle != 0 {
				#if META.arch == "c" {
					#raw {
						free((void*)self.handle);
					}
				}
			}
		}
	}
}
var Filey a = Filey(1)
var Filey b = a
`;
		// On the C target the release is live in the tree — the ownership
		// detector's AST walk must see through the case list to find it, or a
		// byte-copy of Filey would double-free.
		const parsed = parse_with_imports(input, { allow_user_raw: true, arch: "c" });
		expect(parsed.errors.map((e) => e.message)).toContainEqual(
			expect.stringContaining("cannot copy 'Filey'"),
		);
		// On aarch64 the C arm folded away (no free exists in this tree — the
		// copy would leak, not double-free), but the struct is just as owning:
		// the folded-raw count converges the policy across targets, so the
		// copy is rejected here too.
		const aarch64 = parse_with_imports(input, { allow_user_raw: true, arch: "aarch64" });
		expect(aarch64.errors.map((e) => e.message)).toContainEqual(
			expect.stringContaining("cannot copy 'Filey'"),
		);
	});

	test("a reset-only #destroy runs once on the moved owner", async () => {
		// A destructor requires the single-owner form: `mv b = a` transfers
		// the value, the donor is invalid, and the scope-exit destroy runs
		// exactly once (audit clean).
		const input = `
mv struct Token {
	var int id

	func #destroy = (ref self) {
		self.id = 0
	}
}
var Token a = Token(7)
var Token b = mv a
Console.write("\\{b.id}")
`;
		await build_and_check_output(input, "copyable_destroy_runs", "7");
	});
});

// A mv struct may not be byte-copied from a variable (the source and the
// copy would both free the same backing data). The escape hatch is the `mv`
// keyword, which transfers ownership instead of copying: the bytes still mv
// into the destination, but the source is marked moved and skipped at cleanup,
// so only one owner frees. `mv` works in both copy sites:
//
//   - declaration:   `var List<int> b = mv a`
//   - assignment:    `b = mv a`
//
// Requiring `mv` on both keeps the two sites consistent (previously an
// assignment silently moved while a declaration was rejected). A struct
// declaring `#destroy` must be `mv struct`: the declaration is the ownership
// contract, and a Copyable destructor is rejected.
describe("mv-struct moves (mv keyword)", () => {
	test("declaration `var X b = mv a` transfers ownership (no double-free)", async () => {
		// b takes the list; a is moved (not freed). Only b is destroyed, so the
		// backing Buffer is freed exactly once (audit clean).
		const input = `
var List<int> a = List<int>()
a.push(1)
a.push(2)
var List<int> b = mv a
const int v = b.pop()
Console.write("\\{v}")
`;
		await build_and_check_output(input, "owning_decl_mov", "2");
	});

	test("assignment of a mv struct requires mv", () => {
		// Plain `b = a` is rejected for mv structs -- use `b = mv a` (or
		// `.copy()` for an independent copy). Mirrors the declaration-side rule.
		const input = `
var List<int> a = List<int>()
var List<int> b = List<int>()
b = a
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors.map((e) => e.message)).toContainEqual(
			expect.stringContaining("cannot copy 'List'"),
		);
	});
});

describe("memory_safety_caught", () => {
	// These tests verify that the compiler catches common memory safety violations
	// at compile time. They define the current safety boundary: what IS prevented.

	describe("compiler-caught memory safety", () => {
		test("class-type fields must use mv", () => {
			const input = `
mv struct Inner { var int x }
mv struct Outer { mv Inner child }
var Inner i = Inner(5)
var Outer o = Outer(i)
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.length).toBeGreaterThan(0);
			expect(parsed.errors[0].message).toContain("mv");
		});

		test("returning a mv-struct param through a ref borrow is rejected", () => {
			const input = `
mv struct Box { var int v }
func borrow = (ref Box b, out Box) {
	return b
}
`;
			const parsed = parse_with_imports(input);
			// B3: a bare mv-struct param is a by-VALUE copy (returning it is
			// sound), but a `ref` borrow must not escape implicitly — the return
			// names the transfer spelling.
			expect(parsed.errors.length).toBeGreaterThan(0);
			expect(parsed.errors[0].message).toContain("mv");
		});

		test("using variable after mv is rejected", () => {
			const input = `
mv struct Box { var int v }
mv struct Holder { mv Box held }
var Box b = Box(42)
var Holder h = Holder(mv b)
Console.write("\\{b.v}\\n")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.length).toBeGreaterThan(0);
			expect(parsed.errors[0].message).toContain("used after mv");
		});
	});
});

describe("memory_unsafe_interp", () => {
	// Historical regression coverage: a type-mismatch bug in string interpolation
	// on the C backend (the `_string_interpolate_N` argument ABI). The bug is
	// FIXED; these tests pin the correct per-argument conversion.
	//
	// `src/build_c/build_root_node.ts` emits `_string_interpolate_N` with every
	// argument typed `char *argN` and a `%s` format. But Nomen lets you
	// interpolate non-string values (e.g. an `int` field/method result) directly
	// into a string literal — `"...\{some_int}..."`. The compiler is supposed to
	// convert that int to its string form first. When it doesn't, the C helper
	// receives a 4-byte `int` where it expects an 8-byte `char *`, reads past the
	// actual argument (and treats the int bits as a pointer), and crashes
	// (SIGABRT / segfault) at the `snprintf`. This is an unsafe read driven by a
	// bad cast/ABI mismatch in the generated code.
	//
	// (The aarch64 backend builds the interpolated string via _snprintf with
	// correct per-argument handling, so this is C-backend specific.)

	const C = { arch: "c" as const, platform: "macos" as const, audit: true };

	describe("unsafe: string interpolation of a non-string value (C backend)", () => {
		test("interpolating an int-valued expression renders its value", async () => {
			const input = `
const string other = "after"
Console.write_line("\\{other.length} \\{other}")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, C);
			await check_output("unsafe_interp_int_field", result, "5 after\n", C);
		});

		test("interpolating an int variable renders its value", async () => {
			const input = `
const int n = 42
const string other = "x"
Console.write_line("\\{n} \\{other}")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, C);
			await check_output("unsafe_interp_int_var", result, "42 x\n", C);
		});
	});
});

describe("memory_var_class_param", () => {
	describe("memory ref class param", () => {
		test("passing a boxed child to a ref param does not double-free", async () => {
			const input = `
import System
mv struct Node {
	var int value = 0
	mv Box<Node>? child = null
}

func set_value = (ref Box<Node> n) {
	if n.child != null {
		set_value(ref n.child)
	}
	n.value = 42
}

pub func main = () {
	var Box<Node> root = Box<Node>(Node())
	root.child = Box<Node>(Node())
	set_value(ref root)
	Console.write("\\{root.value}")
	Console.write("\\{root.child.value}")
}
`;
			await build_and_check_output(input, "var_class_param_borrowed_field", "4242", true);
		});

		test("recursive ref param over a boxed tree does not corrupt it", async () => {
			const input = `
import System
mv struct TreeNode {
	var int data = 0
	mv Box<TreeNode>? left = null
	mv Box<TreeNode>? right = null
}

func fill = (ref Box<TreeNode> node) {
	if node.left != null {
		fill(ref node.left)
	}
	if node.right != null {
		fill(ref node.right)
	}
	node.data = node.data + 1
}

pub func main = () {
	var Box<TreeNode> a = Box<TreeNode>(TreeNode())
	a.left = Box<TreeNode>(TreeNode())
	a.right = Box<TreeNode>(TreeNode())
	fill(ref a)
	Console.write("\\{a.data}")
	Console.write("\\{a.left.data}")
	Console.write("\\{a.right.data}")
}
`;
			await build_and_check_output(input, "var_class_param_recursive_tree", "111", true);
		});
	});
});

describe("memory_use_after_free", () => {
	describe("memory UAF", () => {
		batch.test(
			"struct with destroy: inner scope assigned to outer var",
			`
mv struct Counter {
  var int count

  func #destroy = (ref self) {
    self.count = 0
  }
}

var Counter c = Counter(0)
if 1 == 1 {
  var Counter inner = Counter(5)
  c = mv inner
}
Console.write("\\{c.count}")
`,
			"uaf_struct_scope",
			"5",
		);

		batch.test(
			"struct with destroy transfers fields on an mv move",
			`
mv struct Token {
  var int id

  func #destroy = (ref self) {
    self.id = 0
  }
}

var Token a = Token(1)
var Token b = mv a
Console.write("\\{b.id}")
Console.write("\\{b.id}")
`,
			"uaf_struct_alias",
			"11",
		);

		batch.test(
			"boxed alias with destroy reads through both names",
			`
mv struct Token {
  var int id

  func #destroy = (ref self) {
    self.id = 0
  }
}

var Box<Token> a = Box<Token>(Token(1))
ref Box<Token> b = a
Console.write("\\{a.id}")
Console.write("\\{b.id}")
`,
			"uaf_class_alias",
			"11",
		);
	});
});
