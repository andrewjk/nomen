import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("trait_collection_destroy");

// Milestone 1: trait-typed heterogeneous storage works end-to-end. The
// compiler now (a) routes a trait-T element type to HandleBuffer<Trait>
// (parallel to the existing class-T routing in monomorphize), and
// (b) dispatches trait-typed destroy through a per-struct vtable slot so
// the per-element reclaim in HandleBuffer<T>.#destroy reaches the actual
// conforming struct's destroy. Together these unblock the storage /
// destroy half of `Array<Control>`-style heterogeneous trait collections.
// (Elements must be classes — value structs can no longer be implicitly
// boxed into trait-typed slots; declare them as classes instead.)

describe("HandleBuffer<Trait> polymorphic destroy (Milestone 1)", () => {
	test("Buffer<Speaker> field type routes to HandleBuffer_Speaker", async () => {
		const input = `
trait Speaker { func speak = (self, out string) }
mv struct Dog : Speaker { func speak = (self, out string) { return "woof" } }

if true {
	var List<Speaker> list = List<Speaker>()
	Console.write("ok")
}
`;
		// A List<Speaker> field declares `Buffer<Speaker> items`. With the
		// monomorphize fix that recognises trait-T as class-like, the field
		// rewrites to HandleBuffer_Speaker (not Buffer_Speaker).
		for (const arch of ["c", "aarch64"] as const) {
			const parsed = parse_with_imports(input, { arch });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch, audit: false });
			expect(result.code).toContain("HandleBuffer_Speaker");
			expect(result.code).not.toMatch(/\bBuffer_Speaker\b/);
		}
	});

	test("List<Speaker> destroys class elements via vtable dispatch", async () => {
		const input = `
trait Speaker { func speak = (self, out string) }
mv struct Dog : Speaker {
	mv string name
	func speak = (self, out string) { return self.name.copy() }
	func #destroy = (ref self) {
		Console.write("destroying " + self.name)
	}
}

if true {
	var List<Speaker> pets = List<Speaker>()
	pets.push(mv Dog("Rex"))
}
Console.write("\\ndone")
`;
		// When pets goes out of scope, HandleBuffer_Speaker's #destroy loops
		// each slot, calling Speaker_destroy(slot[i]) (substituted from
		// T_destroy). Speaker_destroy dispatches via the destroy slot in the
		// struct's vtable to Dog_destroy, which prints "destroying Rex". Then
		// HandleBuffer frees the slot itself.
		const built = await build_and_check_output(
			input,
			"cb_trait_destroy_class",
			"destroying Rex\ndone",
		);

		// Verify the aarch64 path emits Speaker_destroy as a real symbol.
		expect(built.aarch64.code).toMatch(/Speaker_destroy:/);
	});

	// Dog has no user #destroy, but the class auto-destroy walks its
	// fields (string name) and frees them. With audit on, this would
	// leak without proper destroy dispatch through the vtable.
	batch.test(
		"List<Speaker> without a user #destroy still reclaims class fields",
		`
trait Speaker { func speak = (self, out string) }
mv struct Dog : Speaker {
	mv string name
	func speak = (self, out string) { return self.name.copy() }
}

if true {
	var List<Speaker> pets = List<Speaker>()
	pets.push(mv Dog("Rex"))
}
Console.write("done")
`,
		"cb_trait_auto_destroy",
		"done",
	);

	test("List<Speaker> with multiple conforming classes dispatches each", async () => {
		const input = `
trait Speaker { func speak = (self, out string) }
mv struct Dog : Speaker {
	mv string name
	func speak = (self, out string) { return self.name.copy() }
	func #destroy = (ref self) {
		Console.write("dog " + self.name)
	}
}
mv struct Cat : Speaker {
	mv string name
	func speak = (self, out string) { return self.name.copy() }
	func #destroy = (ref self) {
		Console.write("cat " + self.name)
	}
}

if true {
	var List<Speaker> pets = List<Speaker>()
	pets.push(mv Dog("Rex"))
	pets.push(mv Cat("Tom"))
}
Console.write(" done")
`;
		// Both Dog_destroy and Cat_destroy dispatch through the Speaker vtable
		// destroy slot. Order matches insertion order (the buffer is walked
		// front-to-back on destroy).
		await build_and_check_output(input, "cb_trait_multi", "dog Rexcat Tom done");
	});
});
