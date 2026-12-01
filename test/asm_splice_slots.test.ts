import { expect, test } from "vite-plus/test";

import { rehome_splice_slots } from "../src/build_aarch64/asm_splice_slots";

function func(body: string): string {
	return `f:
stp x29, x30, [sp, #-16]!
sub sp, sp, #32
mov x29, sp
${body}
add sp, sp, #32
ldp x29, x30, [sp], #16
ret
`;
}

test("a call-free splice's frame-homed slots move into spare registers", () => {
	const out = rehome_splice_slots(
		func(`// splice_slots .inline_fn_ret_1 0 8 16
str x0, [x29, #0]
str x1, [x29, #8]
str x2, [x29, #16]
.L1:
ldp x0, x1, [x29, #0]
ldr x9, [x29, #16]
ldrb w0, [x0, x1]
cbnz w0, .L1
.inline_fn_ret_1:`),
	);
	expect(out).not.toContain("splice_slots");
	expect(out).not.toMatch(/\[x29, #(0|8|16)\]/);
	expect(out).toContain("mov x15, x0");
	expect(out).toContain("mov x0, x15\nmov x1, x14");
	expect(out).toContain("mov x9, x13");
});

test("a store scheduled before the marker is found", () => {
	const out = rehome_splice_slots(
		func(`str x2, [x29, #16]
// splice_slots .inline_fn_ret_1 16
ldr x9, [x29, #16]
.inline_fn_ret_1:`),
	);
	expect(out).toContain("mov x15, x2");
	expect(out).toContain("mov x9, x15");
});

test("a call in the region keeps the frame homes (marker still stripped)", () => {
	const out = rehome_splice_slots(
		func(`// splice_slots .inline_fn_ret_1 16
str x2, [x29, #16]
bl g
ldr x9, [x29, #16]
.inline_fn_ret_1:`),
	);
	expect(out).not.toContain("splice_slots");
	expect(out).toContain("str x2, [x29, #16]");
	expect(out).toContain("ldr x9, [x29, #16]");
});

test("a rewritten or address-taken slot keeps its frame home", () => {
	const out = rehome_splice_slots(
		func(`// splice_slots .inline_fn_ret_1 0 16
str x0, [x29, #0]
str x2, [x29, #16]
add x3, x29, #0
str x4, [x29, #16]
ldr x9, [x29, #16]
.inline_fn_ret_1:`),
	);
	expect(out).toContain("str x0, [x29, #0]");
	expect(out).toContain("str x2, [x29, #16]");
	expect(out).toContain("ldr x9, [x29, #16]");
});
