import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import { set_copy_fold_enabled } from "../src/build_aarch64/asm_copy_fold.ts";
import { set_save_free_regs_enabled } from "../src/build_aarch64/asm_save_free_regs.ts";
import { set_slot_scratch_enabled } from "../src/build_aarch64/asm_slot_scratch.ts";
import { set_store_carry_enabled } from "../src/build_aarch64/asm_store_carry.ts";
import { set_auto_method_inline_enabled } from "../src/build_aarch64/utils/scan_inline_candidates.ts";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports.ts";

const batch = output_batch("call_marshal");

/**
 * Call-site operand-home marshalling (ASM_PLAN_2 tranche H — the
 * cross-statement-temporaries slice). The receipt that named it: the
 * BigInt limb loops still marshalled every call through anonymous
 * round-trips — the receiver pushed/popped across argument evaluation
 * (`str x0, [sp, #-16]!` … `ldr x0, [sp], #16`) and every scalar argument
 * built through x0 then shuffled into its register (`mov x0, #0; mov
 * x1, x0`). The tranche gives operands their homes: a callee-saved-holding
 * receiver defers its `mov x0, <reg>` to after argument evaluation, and
 * leaf scalar arguments materialize directly into their slot registers
 * (named leaves gated on call-free siblings — deferral moves their read
 * past the siblings' evaluation).
 */

function compile(source: string): string {
	const parsed = parse_raw(source, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64" });
	expect(result.errors ?? []).toEqual([]);
	return result.code;
}

const METHOD_SHAPE = `
import System

struct Box {
  var int v
  pub func scaled = (self, int k, out int) {
    return self.v * k
  }
  pub func twice_scaled = (self, out int) {
    return self.scaled(5) * 2
  }
  pub func #init = (ref self, int v) {
    self.v = v
  }
}

pub func main = () {
  var Box b = Box(3)
  Console.write("\\{b.twice_scaled()}")
}
`;

test("method call marshals a literal arg directly into its register", () => {
	const code = compile(METHOD_SHAPE);
	const body = code.slice(
		code.indexOf("Box_twice_scaled:"),
		code.indexOf(".return_Box_twice_scaled:"),
	);
	// The `mov x0, #5; mov x1, x0` shuffle is gone: the literal lands in the
	// register that reads it.
	expect(body).toMatch(/mov x\d+, #5\n/);
	expect(body).not.toMatch(/mov x0, #5\nmov x1, x0/);
});

test("receiver in a callee-saved register defers its self load past the args", () => {
	// A real call: auto-inlining would splice `scaled`, whose param then
	// moves to a spare register and leaves no self marshal to look at. And
	// `self` stays in x19: nothing reads it after the call, so it would move
	// to a register that needs no save. Nor is the copy into x19 folded away.
	set_copy_fold_enabled(false);
	set_auto_method_inline_enabled(false);
	set_save_free_regs_enabled(false);
	let code: string;
	try {
		code = compile(METHOD_SHAPE);
	} finally {
		set_copy_fold_enabled(true);
		set_auto_method_inline_enabled(true);
		set_save_free_regs_enabled(true);
	}
	const body = code.slice(
		code.indexOf("Box_twice_scaled:"),
		code.indexOf(".return_Box_twice_scaled:"),
	);
	// `self` is a param in a callee-saved register: no push/pop around the
	// argument evaluation, and `mov x0, x19` comes AFTER the arg materializes.
	expect(body).not.toMatch(/str x0, \[sp, #-16\]!\nmov x1, #5/);
	const arg_at = body.indexOf("mov x1, #5");
	const self_at = body.slice(arg_at).search(/mov x0, x19\n/);
	expect(self_at).toBeGreaterThan(-1);
});

// The deferred materialization parks registers in descending slot order:
// the func ref's `adr x0, <label>` fallback runs BEFORE `mov x0, #4`.
batch.test(
	"a func-typed leaf arg does not clobber already-parked registers",
	`
func multiply = (int a, out int) => a * 5
func apply = (int num, func (int, out int) f, out int) => f(num)
Console.write("\\{apply(4, multiply)}")
`,
	"call_marshal_func_arg",
	"20",
);

test("slot var args read their slot directly (no x0 round-trip)", () => {
	// These would move k into a register: this pins the slot read.
	set_slot_scratch_enabled(false);
	set_store_carry_enabled(false);
	let code: string;
	try {
		code = compile(`
import System

pub func main = () {
	var int k = 41
	Console.write("\\{k + 1}")
}
`);
	} finally {
		set_slot_scratch_enabled(true);
		set_store_carry_enabled(true);
	}
	const main = code.slice(code.indexOf("_main:"), code.indexOf("_string_interpolate"));
	// k loads straight into the operand register.
	expect(main).toMatch(/ldr x[0-9]+, \[x29, #[0-9]+\]\n/);
	expect(main).not.toMatch(/ldr x0, \[x29, #[0-9]+\]\nmov x1, x0/);
});

// The checker extracts call arguments into `const _param_N` temps before
// emission, so `t.bump(cell)` RUNS first (cell: 1 → 2, returns 2) and
// sub's leaf arg then reads the post-call value — identically with and
// without deferred leaf materialization. This pins that contract:
// sub(2, 2) = 22 on both backends.
//
// (The emitter's call-free sibling gate stays as defense-in-depth for
// any future shape the checker does not hoist. Heap-backed Buffer cells
// stand in for a ref local — the C backend's hoisted `ref`-arg temp has
// a separate pre-existing gap, recorded in FOLLOWUP.md.)
batch.test(
	"call siblings hoisted by the checker keep exact semantics",
	`
struct Calc {
  pub func sub = (self, int a, int b, out int) {
    return a * 10 + b
  }
  pub func #init = (ref self) {}
}

struct Taker {
  pub func bump = (self, ref Buffer<int> cell, out int) {
    if cell.cap > 0 {
      cell.store_int(0, cell.load_int(0) + 1)
      return cell.load_int(0)
    }
    return 0
  }
  pub func #init = (ref self) {}
}

var Calc c = Calc()
var Taker t = Taker()
var Buffer<int> cell = Buffer<int>()
cell.alloc_int(1)
cell.store_int(0, 1)
Console.write("\\{c.sub(t.bump(ref cell), cell.load_int(0))}")
`,
	"call_marshal_hoisted_sibling_order",
	"22",
);

// The slot fast path must never fire for a promoted variable: its home
// is the d-register; the sync slot holds the stale pre-loop value.
batch.test(
	"promoted d-register floats still read their register as operands",
	`
var float acc = 0.5
var int i = 0
while i < 3; i += 1 {
	acc = acc + acc
}
Console.write("\\{acc}")
`,
	"call_marshal_promoted_float_operand",
	"4.0",
);

describe("companion_stack_args", () => {
	// A companion-C function (a `#raw("c")` body, compiled as C on aarch64) whose
	// string arguments run past x7. The Nomen call ABI splits a string that
	// starts in x7 — ptr in x7, len on the stack — where AAPCS64 would put the
	// whole string on the stack; the companion declares that string as its two
	// halves so the C body reads what the caller passed.
	describe("companion-C stack arguments", () => {
		batch.test(
			"a string straddling x7 and the stack, then a stack scalar",
			`
import System

struct Probe {
	func describe = (int op, string a, string b, string c, string d, int tail, mv out string) {
		#if META.arch != "js" {
			#raw("c") {
				long n = a.len + b.len + c.len + d.len;
				char *buf = malloc((size_t)n + 32);
				int k = snprintf(buf, 32, "%ld:", op);
				memcpy(buf + k, a.ptr, (size_t)a.len);
				memcpy(buf + k + a.len, b.ptr, (size_t)b.len);
				memcpy(buf + k + a.len + b.len, c.ptr, (size_t)c.len);
				memcpy(buf + k + a.len + b.len + c.len, d.ptr, (size_t)d.len);
				long m = k + n;
				m += snprintf(buf + m, 32, ":%ld", tail);
				return (nomen_string){ buf, m };
			}
		}
	}

	func five = (string a, string b, string c, string d, string e, out int) {
		#if META.arch != "js" {
			#raw("c") {
				return a.len + b.len * 10 + c.len * 100 + d.len * 1000 + e.len * 10000;
			}
		}
	}
}

pub func main = () {
	Console.write_line(Probe.describe(7, "a", "bb", "ccc", "dddd", 42))
	Console.write_line("\\{Probe.five("a", "bb", "ccc", "dddd", "eeeee")}")
}
`,
			"companion_stack_args",
			"7:abbcccdddd:42\n54321\n",
			{ raw: true },
		);

		// Floats ride x registers in the Nomen ABI and d registers in C, so the
		// shim shifts the integer params after a float down a register. It moved
		// them last-first, overwriting an earlier param's register before reading
		// it (`f` landed in `s.ptr`), and moved only the first half of a string.
		batch.test(
			"floats before a string and the ints after it",
			`
import System

struct Probe {
	func mix = (uint64 h, float x, view string s, uint64 f, float y, int n, mv out string) {
		#if META.arch != "js" {
			#raw("c") {
				char *buf = malloc(128);
				long m = snprintf(buf, 128, "%llu %.1f %.*s %llu %.1f %ld", (unsigned long long)h, x,
					(int)s.len, s.ptr, (unsigned long long)f, y, n);
				return (nomen_string){ buf, m };
			}
		}
	}
}

pub func main = () {
	Console.write_line(Probe.mix(11, 2.5, "text", 33, 4.5, 66))
}
`,
			"companion_float_string_args",
			"11 2.5 text 33 4.5 66\n",
			{ raw: true },
		);
	});
});
