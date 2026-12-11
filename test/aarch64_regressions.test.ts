import { expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// Regression tests for aarch64 backend bugs found via the Differator port
// (each ran correctly on C but crashed or corrupted memory on aarch64).

// A struct param that misses the callee-saved register pool (x19..x22) is
// spilled to a local slot holding the POINTER to the caller's struct. Every
// consumer must load the pointer — taking the slot's address is a double
// indirection that forwarded garbage (histogram's 9-param find_anchor chain
// SIGSEGV'd reading a bogus List length).
test("spilled struct param forwarding", async () => {
	const input = `
func len_of = (List<int> xs, out int) {
  return xs.length
}

func spill = (List<int> a, List<int> b, List<int> c, List<int> d, List<int> e, out int) {
  return len_of(a) + len_of(b) + len_of(c) + len_of(d) + len_of(e)
}

var List<int> la = List<int>()
la.push(1)
var List<int> lb = List<int>()
lb.push(1)
lb.push(2)
var List<int> lc = List<int>()
lc.push(1)
lc.push(2)
lc.push(3)
var List<int> ld = List<int>()
ld.push(1)
ld.push(2)
ld.push(3)
ld.push(4)
var List<int> le = List<int>()
le.push(1)
le.push(2)
le.push(3)
le.push(4)
le.push(5)
Console.write("\\{spill(la, lb, lc, ld, le)}")
`;
	await build_and_check_output(input, "spilled_struct_param_forward", "15");
});

// A value-struct declaration initialized from a non-`mv` field access —
// including the checker-hoisted `_param_N` temp for a struct call argument —
// is a shallow borrow whose buffer belongs to the owner. Destroying it at
// scope exit freed the owner's data (render_text's `diff.changes` arg led to
// a double-free abort once the diff list was destroyed).
test("field struct borrow not destroyed", async () => {
	const input = `
pub mv struct Holder {
  mv List<int> items = List<int>()
}

func count = (List<int> xs, out int) {
  return xs.length
}

var Holder h = Holder()
h.items.push(1)
h.items.push(2)
h.items.push(3)
const int n = count(h.items)
h.items.push(4)
Console.write("\\{n} \\{h.items.length}")
`;
	await build_and_check_output(input, "field_struct_borrow_kept", "3 4");
});

// An inlined function body's returns run the heap-slot cleanup, which must
// only free anchors the INLINE BODY created — walking the outer function's
// cleanup stack freed its live class instances (find_anchor's inlined
// abs_int aborted with POINTER_BEING_FREED_WAS_NOT_ALLOCATED).
test("inline body does not free outer anchors", async () => {
	const input = `
pub mv struct Thing {
  var v = 0
}

func sign = (int x, out int) {
  if x < 0 {
    return 0 - x
  }
  return x
}

var Thing a = Thing()
var Thing b = Thing()
const int r = sign(-7)
a.v = r
b.v = r + 1
const int r2 = sign(9)
Console.write("\\{a.v} \\{b.v} \\{r2}")
`;
	await build_and_check_output(input, "inline_outer_anchors_kept", "7 8 9");
});

// A class-typed declaration initialized from a NON-mv method call
// (`diffs.at(i)`) is a borrow — the container owns the element. The scope-exit
// auto-destroy wrongly destroyed (and zeroed) the borrowed instance's fields,
// so a later `.at` on the same element crashed on a nulled buffer.
test("class borrow from at() not destroyed", async () => {
	const input = `
import System

pub mv struct Box {
  mv List<int> items = List<int>()
}

func first_of = (List<int> xs, int i, out int) {
  if i >= 0 && i < xs.length {
    return xs.at(i)
  }
  return 0
}

func box_at = (List<Box> xs, int i, out Box) {
  var int j = i
  if j >= 0 && j < xs.length {
    var Box got = xs.at(j).copy()
    return mv got
  }
  var empty = Box()
  return mv empty
}

pub func main = () {
  var List<Box> boxes = List<Box>()
  var Box first = Box()
  first.items.push(10)
  var Box second = Box()
  second.items.push(20)
  boxes.push(mv first)
  boxes.push(mv second)

  var int total = 0
  const Box taken = box_at(boxes, 1)
  total += first_of(taken.items, 0)
  const Box again = box_at(boxes, 1)
  total += first_of(again.items, 0)
  const Box also_first = box_at(boxes, 0)
  total += first_of(also_first.items, 0)
  Console.write("\\{total}")
  Console.write("\\{boxes.length}")
}
`;
	await build_and_check_output(input, "class_at_borrow_kept", "502", true);
});

// A bool local promoted into a callee-saved register across calls was
// loaded with a full-width `ldr` from its 1-byte `strb` slot — dirty stack
// bytes above the slot made the register cache read `true` regardless of
// the stored value, so `while ... && !done` never executed its body (the
// writeback likewise `str`-ed 8 bytes into the 1-byte slot, corrupting a
// neighbor). The cache load/store must use the slot's width (ldrb/strb).
test("bool promoted across calls reads stored byte", async () => {
	const input = `
func pad = (int a, out int) {
  var x1 = a + 1
  var x2 = a + 2
  var x3 = a + 3
  return x1 + x2 + x3
}

var total = 0
var k = 0
while k < 5 {
  total += pad(k)
  k += 1
}
var Map<string, int> m = Map<string, int>()
m.set("x", 42)
var idx = m.get_or("x", -1)
var done = false
var n = 0
while idx != -1 && !done && !done {
  n += 1
  done = true
}
Console.write("idx=\\{idx} n=\\{n}")
`;
	await build_and_check_output(input, "bool_promoted_byte_load", "idx=42 n=1");
});

// Whole-function register allocation (phase 4): a scalar local read ≥4 times
// across the function is promoted into a callee-saved register at its
// declaration (initialized in the register, no loop load/store brackets) and
// must survive calls (callee-saved), reassignment, and sub-word widths.
test("whole-function promoted int survives calls and reassignment", async () => {
	const input = `
func step = (int v, out int) {
  return v + 1
}

var acc = 0
var guard = 0
while guard < 10 {
  acc = step(acc) + acc
  guard = guard + 1
}
Console.write("acc=\\{acc}")
`;
	// acc doubles + 1 each iteration: 2^10 - 1.
	await build_and_check_output(input, "wholefunc_promoted_int", "acc=1023");
});

// A ref-passed variable must NOT be whole-function promoted (the callee
// writes through &slot; a register copy would go stale), while a hot sibling
// local still promotes.
test("ref-passed local excluded from whole-function promotion", async () => {
	const input = `
func bump = (ref int acc) {
  acc = acc + 1
}

var total = 0
var k = 0
while k < 5 {
  total = total + k
  k = k + 1
}
bump(ref total)
bump(ref total)
bump(ref total)
bump(ref total)
Console.write("total=\\{total}")
`;
	// 0+0+1+2+3+4 = 10, then four bumps → 14.
	await build_and_check_output(input, "wholefunc_ref_excluded", "total=14");
});

// A name shadowed by a second declaration anywhere in the function must not
// be whole-function promoted (the two instances would share one register).
test("shadowed name excluded from whole-function promotion", async () => {
	const input = `
var x = 1
var i = 0
while i < 3 {
  x = x * 2
  i = i + 1
}
var result = 0
if x > 4 {
  var x = 100
  x = x + 1
  result = x
}
Console.write("out=\\{result}")
`;
	await build_and_check_output(input, "wholefunc_shadow_excluded", "out=101");
});

// A variable shadowed inside an if-branch must not corrupt the OUTER variable:
// the branch's declaration gets its own stack slot, and after the branch the
// outer name resolves back to the outer slot. (stack_offsets used to be a flat
// name-keyed map — the inner declaration clobbered the outer entry, so reads
// after the branch saw the inner slot; the C backend always scoped correctly.)
test("shadowed local read after its scope", async () => {
	const input = `
var x = 1
var i = 0
while i < 3 { x = x * 2  i = i + 1 }
if x > 4 {
  var x = 100
  x = x + 1
  Console.write("inner=\\{x}")
}
Console.write("x=\\{x}")
`;
	await build_and_check_output(input, "shadowed_local_read_after_scope", "inner=101x=8");
});

// A whole-function promoted float lives in a callee-saved d-register for the
// entire function; its literal initializer must initialize the register.
test("whole-function promoted float initializes in register", async () => {
	const input = `
var float f = 1.0
var i = 0
while i < 8 {
  f = f * 1.5 + f * 0.5
  i = i + 1
}
Console.write("f=\\{f}")
`;
	// f doubles each iteration: 2^8 = 256.
	await build_and_check_output(input, "wholefunc_promoted_float", "f=256");
});

// Whole-function register allocation (phase 4, params tranche): a hot scalar
// PARAM initializes its callee-saved register in the prologue (mov/fmov from
// the incoming param register instead of a slot spill) and must survive real
// calls (callee-saved) inside loops.
test("whole-function promoted int param survives calls and reassignment", async () => {
	const input = `
func id = (int x, out int) {
  return x
}

func peek = (int v, out int) {
  return id(v) * 2
}

func spin = (int n, out int) {
  var i = 0
  var t = n * 2
  while i < 10 {
    t = peek(t) - t / 2 + t
    i = i + 1
  }
  return t + n + n + n + n
}

Console.write("n=\\{spin(3)}")
`;
	// t' = 3t - floor(t/2) from 6: 15, 38, 95, 238, 595, 1488, 3720, 9300,
	// 23250, 58125. Return 58125 + 12 = 58137. (`peek` contains a call, so it
	// is NOT inlined — n/x23 must survive the real bl each iteration.)
	await build_and_check_output(input, "wholefunc_promoted_int_param", "n=58137");
});

// A hot float param is promoted into a callee-saved d-register; the incoming
// raw bits ride an x param register, so the prologue init is an fmov.
test("whole-function promoted float param initializes via fmov", async () => {
	const input = `
func scale = (float a, float b, out float) {
  var i = 0
  var float acc = 0.0
  while i < 8 {
    acc = acc + a * b - a + a * b - a
    i = i + 1
  }
  return acc + a + b
}

Console.write("r=\\{scale(2.0, 0.5)}")
`;
	// per iter: (a*b - a) * 2 = (1.0 - 2.0) * 2 = -2.0 → acc = -16;
	// -16 + 2.0 + 0.5 = -13.5.
	await build_and_check_output(input, "wholefunc_promoted_float_param", "r=-13.5");
});

// A sub-word (bool) promoted param keeps its spill but adds a width-aware
// load (ldrb), so the register holds exactly the zero-extended byte a slot
// read would produce — full-width compares on the register see clean bits.
test("whole-function promoted bool param reads correct byte", async () => {
	const input = `
func flagtest = (bool flag, out int) {
  var n = 0
  if flag {
    n = n + 2
  } else {
    n = n + 1
  }
  if flag {
    n = n + 2
  } else {
    n = n + 1
  }
  if flag {
    n = n + 2
  } else {
    n = n + 1
  }
  if flag {
    n = n + 2
  } else {
    n = n + 1
  }
  return n
}

Console.write("\\{flagtest(false)} \\{flagtest(true)}")
`;
	// false → +1 each = 4; true → +2 each = 8.
	await build_and_check_output(input, "wholefunc_promoted_bool_param", "4 8");
});

// A hot param promotes while a hot sibling LOCAL that is ref-passed must NOT
// (the callee writes through &slot; a register copy would go stale).
test("ref-passed local excluded beside promoted param", async () => {
	const input = `
func bump = (ref int acc) {
  acc = acc + 1
}

func mix = (int hot, out int) {
  var i = 0
  var t = 0
  var shared = 10
  while i < 5 {
    t = t + hot + hot + hot + hot
    i = i + 1
  }
  bump(ref shared)
  bump(ref shared)
  return t * 100 + shared
}

Console.write("r=\\{mix(3)}")
`;
	// t = 5 * 12 = 60; shared 10 → 12; 60*100 + 12 = 6012.
	await build_and_check_output(input, "wholefunc_param_ref_excluded", "r=6012");
});

// A param whose name is redeclared as a local anywhere in the function must
// not be promoted (the register would be shared by two variables).
test("param shadowed by local excluded from whole-function promotion", async () => {
	const input = `
func shady = (int v, out int) {
  var t = v + v + v + v
  if t > 4 {
    var v = 100
    t = t + v
  }
  return t
}

Console.write("r=\\{shady(2)}")
`;
	// t = 8; 8 > 4 → inner v = 100, t = 108.
	await build_and_check_output(input, "wholefunc_param_shadow_excluded", "r=108");
});

// A promoted param past the 8 register-arg boundary arrives in the caller's
// outgoing stack area; the prologue init must load it straight into the
// promoted register via the overflow placeholder.
test("overflow param promoted into callee-saved register", async () => {
	const input = `
func wide = (int a, int b, int c, int d, int e, int f, int g, int h, int hot, out int) {
  var i = 0
  var t = 0
  while i < 4 {
    t = t + hot + hot + hot + hot
    i = i + 1
  }
  return t + a + b + c + d + e + f + g + h
}

Console.write("r=\\{wide(1, 2, 3, 4, 5, 6, 7, 8, 10)}")
`;
	// t = 4 * 40 = 160; + 36 = 196.
	await build_and_check_output(input, "wholefunc_overflow_param", "r=196");
});

// An inlined method's param sharing a name with the caller's promoted local
// must read ITS OWN value, not the caller's register or slot: the inline
// body previously saw the caller's register_allocations, and the
// float-operand fast path also probed the caller's stack_offsets before the
// inline param's register — so the body's `n` grabbed the caller's copy.
test("inline body param does not alias caller's promoted register", async () => {
	const input = `
struct F {
  inline func twice = (self, float n, out float) {
    return n + n
  }
}

var F f = F()
var float n = 2.0
var float r1 = f.twice(1.5) + n
var float r2 = f.twice(n) * n
var float r3 = f.twice(0.25) + n
var float r4 = f.twice(4.0) * n
Console.write("\\{r1} \\{r2} \\{r3} \\{r4} \\{n}")
`;
	// 3+2=5, 4*2=8, 0.5+2=2.5, 8*2=16, n stays 2 (multi-arg interpolation
	// formats floats with %f).
	await build_and_check_output(input, "inline_param_no_alias_promoted_reg", "5.0 8.0 2.5 16.0 2.0");
});

// An int16/uint16 param spills into a 2-byte slot; the store must be `strh`
// (the old code fell through to a full-width `str`, writing 8 bytes into the
// 2-byte slot). Same for a custom #init's sub-word params (that path used a
// full-width `str` for EVERY sub-word size, including bool).
test("int16 params spill with halfword stores", async () => {
	const input = `
func narrow = (int16 a, int16 b, out int16) {
  return a + b + a + b
}

struct S {
  var uint16 s
  var bool f
  pub func #init = (ref self, uint16 s, bool f) {
    self.s = s
    self.f = f
  }
  pub func parts = (self, out int) {
    if self.f {
      return (self.s as int) + 1
    }
    return self.s as int
  }
}

var int16 one = 1000
var int16 two = 2000
var uint16 big = 50000
var S x = S(one as uint16, true)
var S y = S(big, false)
Console.write("\\{narrow(one, two) as int} \\{x.parts()} \\{y.parts()}")
`;
	// narrow: 2*(1000+2000) = 6000; x: 1000+1 = 1001; y: 50000 stores and
	// reloads through its 2-byte slot intact.
	await build_and_check_output(input, "int16_param_halfword_spill", "6000 1001 50000");
});

// A struct declared INSIDE a function with whole-function promotions: the
// method body must build with the enclosing's promotion maps cleared (a
// same-named method local previously aliased the enclosing's register), and
// the enclosing's claimed-register set must survive the method build (it was
// cleared, dropping the enclosing's prologue saves — clobbering the CALLER's
// promoted register across the bl).
test("nested struct method under enclosing promotions", async () => {
	const input = `
func outer = (int a, out int) {
  struct P {
    var int x
    pub func read = (self, out int) {
      var t = 4
      var i = 0
      while i < 3 {
        t = t + 1
        i = i + 1
      }
      return self.x + t + t
    }
  }
  var P p = P(7)
  var t = a * 2
  var n = 0
  var j = 0
  while j < 4 {
    n = n + p.read() + t + t + t
    j = j + 1
  }
  return t + n
}

var m = 3
var r = outer(m + m + m + m)
Console.write("m=\\{m} r=\\{r}")
`;
	// outer(12): t=24 (promoted in outer); P.read: t=7 (its OWN t, not
	// outer's 24), returns 7+7+7=21; n = 4*(21+72) = 372; return 24+372=396.
	// main's m (5 reads, whole-function promoted) must survive the bl outer.
	await build_and_check_output(input, "nested_struct_under_promotions", "m=3 r=396");
});

// A plain `func` nested inside another function body is an inline candidate
// (the scan used to only visit root statements, so the test harness — which
// wraps everything in main — never inlined user helpers). The checker
// rejects closures, so a nested body is safe to inline anywhere.
test("nested function statement is inlined at call sites", async () => {
	const input = `
func step = (int x, out int) {
  return x + x + 1
}

var t = 0
var i = 0
while i < 5 {
  t = t + step(i)
  i = i + 1
}
Console.write("t=\\{t}")
`;
	// step(i) = 2i+1 summed over 0..4 = 2*10 + 5 = 25.
	await build_and_check_output(input, "nested_func_inlined", "t=25");
});

// Two siblings may each declare a same-named nested func: call resolution is
// parent-scoped during checking, but both backends hoist nested funcs to file
// scope — previously BOTH emitted the flat bare label (duplicate symbol,
// assembler/linker error). Each now emits under `<parent>_<name>`.
test("sibling nested functions share a name without colliding", async () => {
	const input = `
func one = (int x, out int) {
  func helper = (int a, out int) {
    return a * 2
  }
  return helper(x)
}

func two = (int x, out int) {
  func helper = (int a, out int) {
    return a * 3
  }
  return helper(x)
}

Console.write("\\{one(5)} \\{two(5)}")
`;
	// Each parent's helper resolves to its OWN body: 5*2=10, 5*3=15.
	await build_and_check_output(input, "sibling_nested_funcs_unique_labels", "10 15");
});

// Monomorphized clones of a generic parent duplicate the parent's body —
// including its nested funcs. Previously every instantiation emitted the
// same flat `pick:` label (duplicate symbol); each clone now gets its own.
test("generic parent's nested func is uniquified per instantiation", async () => {
	const input = `
mv struct Box<T> {
  var T value
}

func pickin<T> = (Box<T> a, Box<T> b, out int) {
  func pick = (int x, int y, out int) {
    if x != y {
      return x
    }
    return y
  }
  return pick(1, 2) + pick(2, 3)
}

var Box<int> p = Box<int>(3)
var Box<int> q = Box<int>(4)
var Box<string> r = Box<string>("x")
var Box<string> w = Box<string>("y")
Console.write("\\{pickin(p, q)} \\{pickin(r, w)}")
`;
	// pick(1,2)=1, pick(2,3)=2 → 3 per instantiation.
	await build_and_check_output(input, "mono_clone_nested_func_labels", "3 3");
});

// A call whose LAST-built argument auto-derefs a `ref` scalar param, with a
// hoisted class-typed variable as arg 0: the arg-0 materialization used the
// stale AAPCS param register (x0 — the arg-0 target itself), so the `mov`
// degenerated to a no-op and x0 still held the ref deref at the `bl` (the
// list arg arrived as an int → SIGSEGV inside the callee).
test("ref deref as later arg keeps hoisted arg 0", async () => {
	const input = `
import System

pub mv struct Token {
  mv text = ""
  var index = 0
}

pub mv struct Change {
  var a = 0
  var b = 0
}

func token_index = (List<Token> toks, int i, out int) {
  var int j = i
  if j >= 0 && j < toks.length {
    const Token t = toks.at(j)
    return t.index
  }
  return 0
}

func flush_delete = (ref int del_start, ref List<Change> changes, List<Token> ta) {
  if del_start == -1 {
    return
  }
  var c = Change()
  c.a = token_index(ta, del_start)
  changes.push(mv c)
  del_start = -1
}

func make = (string s, int idx, out Token) {
  var t = Token()
  t.text = s.copy()
  t.index = idx
  return t
}

pub func main = (Init init) {
  var List<Token> ta = List<Token>()
  ta.push(mv make("x", 5))
  var List<Change> cs = List<Change>()
  var int d = 0
  flush_delete(ref d, ref cs, ta)
	if cs.length > 0 {
    Console.write_line("a=\\{cs.at(0).a}")
  }
}
`;
	await build_and_check_output(input, "ref_deref_later_arg_keeps_arg0", "a=5", true);
});

// The same shape through a STATIC method call: the arg in slot 0 (x0) is
// built in-loop (class types take the by-pointer branch before the deferral
// check), then the deferred ref-deref leaf parks through x0 and clobbers it.
test("ref deref as later static-call arg keeps x0 arg", async () => {
	const input = `
import System

pub mv struct Token {
  mv text = ""
  var index = 0
}

pub mv struct Tokens {
  func index_of = (List<Token> toks, int i, out int) {
    var int j = i
    if j >= 0 && j < toks.length {
      const Token t = toks.at(j)
      return t.index
    }
    return 0
  }
}

func make = (string s, int idx, out Token) {
  var t = Token()
  t.text = s.copy()
  t.index = idx
  return t
}

func flush = (ref int del_start, List<Token> ta, out int) {
  if del_start == -1 {
    return 0
  }
  var int got = Tokens.index_of(ta, del_start)
  del_start = -1
  return got
}

pub func main = (Init init) {
  var List<Token> ta = List<Token>()
  ta.push(mv make("x", 5))
  var int d = 0
  Console.write_line("a=\\{flush(ref d, ta)}")
}
`;
	await build_and_check_output(input, "ref_deref_static_call_keeps_arg0", "a=5", true);
});

// A lambda argument in a NON-FIRST interpolation slot used to swallow the
// preceding slot's hoisted `_param_N` declaration into its own body: the
// outer statement kept only the reference, so aarch64 emitted
// `adr xN, _param_N` (a data-label load) and clang rejected the assembly.
// The checker now gives each nested function a fresh allocation scope, so an
// enclosing expression's hoisted temporaries stay in the enclosing function.
// Both backsends must compile and run this.
test("lambda argument in a non-first interpolation slot", async () => {
	const input = `import System

func run = (func (out int) f, int x, out int) { return f() + x }

pub func main = (Init init) {
  var int a = 5
  Console.write_line("\\{a} \\{run(() => 9, 0)}")
}
`;
	await build_and_check_output(input, "interp_lambda_second_slot", "5 9\n", true);
});

// An owned-temp receiver of a consuming `mv out string` call
// (`mk(3).to_string()`, the string_to_string path) frees the temp after the
// callee copies it. The free emission hardcoded the audit wrapper
// (`bl _nomen_free_wrap`), so every NON-audit aarch64 link failed with
// "Undefined symbols: _nomen_free_wrap" — the wrapper only exists in
// audit_runtime.c. The emission must go through emit_free (audit-conditional).
test("owned-temp to_string receiver links in non-audit builds", async () => {
	const input = `
import System

func mk = (int n, out string) {
	return n.to_string()
}

pub func main = (Init init) {
	Console.write_line(mk(3).to_string())
	Console.write_line("done")
}
`;
	await build_and_check_output(input, "owned_temp_to_string_free_link", "3\ndone\n", true);
	// The suite links the audit runtime unconditionally, so the broken config
	// (a plain `nomen run`/`nomen build` without --audit) can't be exercised
	// here — assert the emission instead: a non-audit aarch64 build must not
	// reference the audit-only wrapper at all.
	const parsed = parse_raw(input, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", audit: false });
	expect(result.errors ?? []).toEqual([]);
	expect(result.code).not.toContain("_nomen_free_wrap");
});

// A nullable STRUCT local (`var T? p = make()`) whose recorded heap string
// fields are released at scope exit must honor the `_has` flag: the null
// representation leaves the value bytes UNINITIALIZED (a `return null`
// callee writes only the flag word), so an unguarded free reads stale stack
// garbage. In a loop, the previous iteration's freed string pointers stay in
// the slots — the next null iteration freed them AGAIN (allmark's spec
// binaries aborted in parse_link_inline's null path once a successful parse
// had warmed the slots). The aarch64 backend now guards the release on the
// flag, mirroring the C backend's `if (<name>_has)` auto-free guard.
test("nullable struct local frees guarded on _has flag", async () => {
	const input = `
import System

pub mv struct Pair {
	pub mv name = ""
	pub mv title = ""
}

func make = (int n, mv out Pair?) {
	if n == 0 {
		return null
	}
	var p = Pair()
	p.name = "n\\{n}"
	p.title = "t\\{n}"
	return p
}

pub func main = (Init init) {
	for i of 0 .. 6 {
		var Pair? p = make(i % 2)
		if p != null {
			Console.write("\\{p.name};")
		}
	}
	Console.write_line("done")
}
`;
	await build_and_check_output(input, "nullable_struct_flag_guarded_free", "n1;n1;n1;done\n", true);
});

// A nullable struct local REASSIGNED mid-scope (`p = make(2)`, `p = null`)
// must reclaim the old value's recorded heap string fields: the copy
// overwrites the only pointers to them, and the flag-guarded scope-exit
// release (see the test above) intentionally skips null/stale slots. The
// reclaim is guarded on the `_has` flag (a null slot's bytes are garbage),
// skips same-variable aliasing (`p = p`), and retargets the records to the
// new value — only a normalized nullable-returning call re-establishes heap
// ownership (constructors leave rodata borrows; variable copies alias).
// Runs under audit on BOTH backends: any displaced value reports
// `LEAK: N allocation(s)`.
test("nullable struct reassignment reclaims old value", async () => {
	const input = `
import System

pub mv struct Pair {
	pub mv name = ""
	pub mv title = ""
}

func make = (int n, mv out Pair?) {
	if n == 0 {
		return null
	}
	var p = Pair()
	p.name = "n\\{n}"
	p.title = "t\\{n}"
	return p
}

pub func main = (Init init) {
	var Pair? p = make(1)
	p = make(2)
	p = null
	p = make(3)
	if p != null {
		Console.write_line(p.name)
	}
	Console.write_line("done")
}
`;
	await build_and_check_output(input, "nullable_struct_reassign_reclaim", "n3\ndone\n", true);
});

// A method call whose receiver is a FIELD reached through a call result
// (`s.get().children.push(7)`) used to take the field's VALUE for `ref self`
// receivers instead of its address: the mutation landed on a copy (writes
// lost, copy's buffer leaked) and, in the arena-shaped program, corrupted
// the heap so a later Buffer grow aborted in realloc. The receiver path now
// builds the object and adds the field offset for chains that cross a class
// hop or contain a call segment; the field-VALUE read path (`.length` over
// such a chain) takes the embedded struct field's address the same way.
test("mutating a field through a call-chained receiver", async () => {
	const input = `
import System

pub mv struct Box {
	pub mv children = List<int>()
}

pub mv struct Store {
	pub mv box = Box()
}

	pub func main = (Init init) {
	var s = Store()
	s.box.children.push(7)
	s.box.children.push(8)
	Console.write_line("\\{s.box.children.length} \\{s.box.children.at_or_panic(1)}")
}
`;
	await build_and_check_output(input, "chained_field_receiver_mutation", "2 8\n", true);
});

// The replacement value of a `mv ... swap` assignment (`x.f = mv y.f swap
// T(...)`) inside an sret-returning function used to build its struct-returning
// value into the ENCLOSING function's sret buffer instead of a fresh temp —
// `status.struct_return_buffer` is live for a whole `out`-returning body.
// Writing the replacement through the caller's saved sret pointer corrupts the
// caller's frame; shape taken from the allmark markdown parser
// (`result.arena = mv inline_state.arena swap Arena<...>()`). Here the swapped
// value is larger than the small sret local, so the misdirected build
// deterministically overruns it (the allmark shape corrupted the returned
// structure's node arena the same way).
test("swap replacement in an sret function builds into a temp", async () => {
	const input = `
import System

mv struct Big {
	var int a1 = 0
	var int a2 = 0
	var int a3 = 0
	var int a4 = 0
	var int a5 = 0
	var int a6 = 0
	var int a7 = 0
	var int a8 = 0
	var int a9 = 0
	var int a10 = 0
	var int a11 = 0
	var int a12 = 0
	var int a13 = 0
	var int a14 = 0
	var int a15 = 0
	var int a16 = 0
	var int a17 = 0
	var int a18 = 0
	var int a19 = 0
	var int a20 = 0
}

mv struct Holder {
	mv Big big = Big()
}

mv struct Small {
	var int x = 0
}

func build = (out Small) {
	var h = Holder()
	var local = Big()
	local.a1 = 5
	h.big = mv local swap Big()
	var r = Small()
	r.x = 3
	return r
}

func caller = () {
	var s = build()
	Console.write_line("x: \\{s.x}")
}

pub func main = (Init init) {
	caller()
	Console.write_line("done")
}
`;
	await build_and_check_output(input, "swap_replacement_sret_temp", "x: 3\ndone\n", true);
});

// A string local initialized from a heap value (`src.substring(...)`, or any
// owning call) and later reassigned a NON-heap value (a literal) drops its
// heap mark at the reassignment, so when the reassignment is CONDITIONAL the
// scope-exit/return free was lost on every path that skipped it — leaking the
// original heap string (the allmark text rule's `var char = src.substring(...)`
// then `char = "\n"` in the CRLF branch leaked one 2-byte chunk per parse; 3
// per `parse("a b")`). The target now takes an owned copy of the new
// non-heap value so it stays uniformly heap-owned and the scope-exit free is
// valid on every path.
test("conditional literal reassignment of a heap string local", async () => {
	const input = `
import System

func probe = (string src, out bool) {
	var char = src.substring(0, 1)
	if src.length > 100 {
		char = "x"
	}
	if src.length > 0 {
		return true
	}
	Console.write_line(char)
	return false
}

pub func main = (Init init) {
	probe("a")
	probe("b")
	probe("c")
	Console.write_line("done")
}
`;
	await build_and_check_output(input, "heap_string_conditional_reassign", "done\n", true);
});

// A generic-typed local (`Task<string>`) reassigned inside a NESTED scope
// (an `if` in `while`) displaced-destroys the old value through
// emit_destroy_for_decl — but the inner scope's swapped declaration frame
// hides the declaration, and the fallback dropped the type_args: the call
// emitted the bare `Task_destroy`, which nothing defines (link failure).
// The fallback now keeps the full declared Type, so the mangled
// `Task_string_destroy` is emitted.
test("generic-typed reassignment in a nested scope mangles the displaced destroy", async () => {
	const input = `
import System

func work = (out string) {
	return "x"
}

pub func main = (Init init) {
	var Task<string> t = Task<string>()
	var bool go = true
	while go {
		if go {
			t = Coroutine(work()).start()
			go = false
		}
	}
	Console.write_line("done")
}
`;
	await build_and_check_output(input, "generic_displaced_destroy_nested_scope", "done\n", true);
});

// A float value rides x0 as BITS (the convention unary minus and int→float
// materialize with `fmov d0, x0`). The float→int CAST converted the raw d0
// instead — fine when d0 happened to still hold the double, but any call
// between the value's production and the cast (here, the interpolated
// label's own write) left d0 holding something else: a stored 100.0 cast to
// int printed 0. The cast now materializes the bits first.
test("stored float converted to int after an intervening call", async () => {
	const input = `
import System

func pos = (out float) {
	return 100.0
}

pub func main = (Init init) {
	var float p = pos()
	Console.write_line("independent")
	Console.write_line("p=\\{p as int}")
}
`;
	await build_and_check_output(input, "float_stale_d0_cast", "independent\np=100\n", true);
});

// A float field DEFAULT (`var float v = 0.0`) emitted `adr x1, 0.0` — the
// default chain had no float branch, so the assembler saw the literal as an
// operand. Floats ride x registers as BITS on this backend, so the fix pools
// a `.double` entry (via function_data) and loads the bits. The auto ctor
// also never set function_return_label, so pooled literals landed INLINE in
// the instruction stream — ctor function_data now flushes after the ret.
test("float field default materializes through a .double pool entry", async () => {
	const input = `
import System

pub mv struct Hold {
	var float v = 2.5
	pub func get = (self, out float) {
		return self.v
	}
}

pub func main = (Init init) {
	var h = Hold()
	Console.write_line("v=\\{h.get()}")
}
`;
	await build_and_check_output(input, "float_field_default", "v=2.5\n", true);
});

// A float PARAM on an mv-struct method used to look broken — the failures
// were stale binaries: the float-default bug blocked the rebuild, so an old
// binary replayed. With the default bug fixed, a composite method takes a
// float, stores it, and reads it back correctly on both backends.
test("float param round-trips on an mv-struct method", async () => {
	const input = `
import System

pub mv struct Hold {
	var float v = 0.0
	pub func set = (ref self, float x) {
		self.v = x
	}
	pub func get = (self, out float) {
		return self.v
	}
}

pub func main = (Init init) {
	var h = Hold()
	h.set(1.25)
	Console.write_line("got=\\{h.get()}")
}
`;
	await build_and_check_output(input, "float_param_method", "got=1.25\n", true);
});

// A string with 8+ `\{expr}` placeholders mis-lowered on aarch64: the
// helper's fixed 80-byte frame overlapped arg 8's variadic slot with the
// length temp, so the render snprintf read a length as a char* (SIGBUS /
// garbage). Arity <= 7 only worked because their variadic reads sat below
// the temp slots; the frame now grows with the arity and the temporaries
// live above the variadic area.
test("eight interpolations in one string", async () => {
	const input = `
var string s1 = "one"
var string s2 = "two"
var string s3 = "three"
var string s4 = "four"
var string s5 = "five"
var string s6 = "six"
var string s7 = "seven"
var string s8 = "eight"
Console.write_line("\\{s1}\\{s2}\\{s3}\\{s4}\\{s5}\\{s6}\\{s7}")
Console.write_line("\\{s1}\\{s2}\\{s3}\\{s4}\\{s5}\\{s6}\\{s7}\\{s8}")
`;
	await build_and_check_output(
		input,
		"interp_eight_args",
		"onetwothreefourfivesixseven\nonetwothreefourfivesixseveneight\n",
	);
});

// Same bug, further along the arity curve: args 9/10 used to collide with
// the buffer and pattern-ptr temp slots (the render corrupted even before
// the length store). Pins the grow-with-arity frame at N=12.
test("twelve interpolations in one string", async () => {
	const input = `
var string s1 = "a"
var string s2 = "b"
var string s3 = "c"
var string s4 = "d"
var string s5 = "e"
var string s6 = "f"
var string s7 = "g"
var string s8 = "h"
var string s9 = "i"
var string s10 = "j"
var string s11 = "k"
var string s12 = "l"
Console.write_line("\\{s1} \\{s2} \\{s3} \\{s4} \\{s5} \\{s6} \\{s7} \\{s8} \\{s9} \\{s10} \\{s11} \\{s12}")
`;
	await build_and_check_output(input, "interp_twelve_args", "a b c d e f g h i j k l\n");
});

// A `ref` scalar param used as a METHOD receiver (every `\{refparam}` in an
// interpolation lowers to `param.to_string()`) handed the method the caller
// variable's ADDRESS: the receiver prep dereferenced the ref slot once
// (yielding &caller-storage) and the simple-target value load was gated off
// for ref receivers — so int_to_string formatted the address and every
// interpolation of a `ref int` printed a huge garbage number that looked
// like a callee-side stack-arg mis-read (FOLLOWUP.md "aarch64: functions
// with more than 8 parameters read garbage"). The value load now applies to
// non-string ref receivers; struct/trait/class receivers keep passing
// addresses and `ref self` methods keep receiving &storage.
test("ref scalar params read as values through method calls", async () => {
	const input = `
import System

func describe = (ref int a, ref bool flag, ref float ratio, out string) {
  return "a=\\{a} flag=\\{flag} ratio=\\{ratio}"
}

pub func main = () {
  var a = 41
  var flag = true
  var float ratio = 2.5
  Console.write_line(describe(ref a, ref flag, ref ratio))
}
`;
	await build_and_check_output(
		input,
		"ref_scalar_receiver_value",
		"a=41 flag=true ratio=2.5\n",
		true,
	);
});

// A `ref` STRUCT param's methods still receive the instance by address (the
// receiver deref stops at &caller-storage) and mutations through them reach
// the caller's variable — guarding the fix above against over-dereferencing
// non-simple receivers.
test("ref struct param receiver stays by address", async () => {
	const input = `
import System

mv struct Acc {
  var int n = 0
  pub func bump = (ref self) {
    self.n = self.n + 1
  }
  pub func get = (self, out int) {
    return self.n
  }
}

func describe = (ref Acc a, out string) {
  a.bump()
  return "n=\\{a.get()} raw=\\{a.n}"
}

pub func main = () {
  var Acc a = Acc()
  Console.write_line(describe(ref a))
  Console.write_line("\\{a.n}")
}
`;
	await build_and_check_output(input, "ref_struct_receiver_address", "n=1 raw=1\n1\n", true);
});

// A method call returning an ENUM WITH DATA rides sret like a struct, but the
// call site's sret temp was sized with get_struct_size — which answers the
// 8-byte default for an enum name (enums live in status.enums, not structs).
// The callee's tag+payload blob copy then ran past the slot into the frame's
// saved-register area: List<Item>.pop's inline `move` memcpy'd 32 bytes into
// an 8-byte slot, clobbering the saved x19/x29, and the caller crashed on its
// first x29-relative access (SIGSEGV, exit 139) right after the pop returned.
// Any `List<mv-enum>` element pop/shape crashed — `match l.pop() { … }` was
// just the shape that surfaced it (the C backend ran the same program fine).
test("enum-with-data method return sret temp holds the blob", async () => {
	const input = `
import System

mv enum Item {
  case missing
  case small(int id)
  case big(int id, int a, int b)
}

pub func main = (Init init) {
  var List<Item> l = List<Item>()
  l.push(Item.small(1))
  l.push(Item.big(2, 3, 4))
  var int total = 0
  while l.length > 0 {
    match l.pop() {
      case .missing { total += 0 }
      case .small(v) { total += v }
      case .big(id, a, b) { total += id + a + b }
    }
  }
  Console.write("\\{total} \\{l.length}")
}
`;
	await build_and_check_output(input, "enum_sret_call_temp", "10 0", true);
});

// The plain-variable form exercises the same path INSIDE the callee (pop's
// own `return self.items.move(idx)` is a method call returning the enum) —
// the standalone pop corrupted its own frame even when the caller never
// matched on the result.
test("enum-with-data pop into a variable", async () => {
	const input = `
import System

mv enum Item {
  case missing
  case small(int id)
}

pub func main = (Init init) {
  var List<Item> l = List<Item>()
  l.push(Item.small(7))
  while l.length > 0 {
    var it = l.pop()
    match it {
      case .missing { Console.write("missing\\n") }
      case .small(v) { Console.write("\\{v}\\n") }
    }
  }
  Console.write("\\{l.length}")
}
`;
	await build_and_check_output(input, "enum_pop_var", "7\n0", true);
});

// A `+` chain inside a match ARM (`total += a + b`) inside a loop is
// loop-invariant ONLY in its arm-scoped payload terms. The VN hoist never
// saw the bindings (they're scoped by the match build, never written by a
// statement), so it lifted the chain into the loop preheader — where the
// arm's names are out of scope and build_value_node's fallback emitted bare
// global symbols (`adrp x0, a@PAGE`) that failed to link. The hoist now
// treats arm payload bindings as loop-internal names and refuses those
// chains.
test("match arm payload chain not hoisted out of scope", async () => {
	const input = `
import System

mv enum Pair {
  case none
  case two(int a, int b)
}

pub func main = (Init init) {
  var List<Pair> l = List<Pair>()
  l.push(Pair.two(3, 4))
  l.push(Pair.two(5, 6))
  var int total = 0
  var int i = 0
  while i < l.length; i += 1 {
    match l.at_or_panic(i) {
      case .none { total += 0 }
      case .two(a, b) { total += a + b }
    }
  }
  Console.write("\\{total}")
}
`;
	await build_and_check_output(input, "match_arm_chain_scope", "18", true);
});

// The register allocator's backward liveness walk killed a variable at a
// statement that reads AND writes it (`n = n * 16 + digit`), so `n` looked
// dead above it and shared a register with `code` (921 instead of 233).
test("a variable read and written by one statement stays live above it", async () => {
	const input = `
func hex4 = (string raw, int at, out int) {
	var n = 0
	for k of 0 .. 4 {
		const code = raw.at_or(at + k, ' ') as int
		const digit = match code {
			case 48..=57 -> code - 48
			case 65..=70 -> code - 55
			case 97..=102 -> code - 87
			case _ -> 0
		}
		n = n * 16 + digit
	}
	return n
}

Console.write("\\{hex4("00e9", 0)} \\{hex4("x7FFF", 1)}")
`;
	await build_and_check_output(input, "regalloc_read_write_stmt", "233 32767", false, { js: true });
});

// `var s = ""` reassigned later is strdup'd at its declaration (malloc +
// memcpy) — calls the NIR never showed, so `flag` landed in caller-saved x12
// and the strdup clobbered it: the dead branch's store ran (printed 1).
test("a literal string declaration is a call point for liveness", async () => {
	const input = `
func f = (out int) {
	var flag = false
	var s = ""
	if flag {
		s = "z".copy()
	}
	return s.length
}

Console.write("\\{f()}")
`;
	await build_and_check_output(input, "regalloc_strdup_call_point", "0", false, {
		audit: true,
		js: true,
	});
});

// A method's float param read often enough to be planned into a callee-saved
// d register: the entry load was emitted for x registers only, so every
// read of `y` saw whatever d10 held (TerminalView's cursor drew at y = 0).
test("a method's register-planned float param is loaded at entry", async () => {
	const input = `
struct Drawer {
	var pad = 4.0
	var cell = 16.0
	var cur_row = 2
	var shape = 0

	func row = (self, int row) {
		const y = self.pad + row as float * self.cell
		self.show(row, 10 + row, y)
	}

	func put = (self, float x, float y, float w, float h) {
		Console.write_line("\\{x} \\{y} \\{w} \\{h}")
	}

	func show = (self, int row, int line, float y) {
		if self.cur_row != row {
			return
		}
		const cw = self.cell / 2.0
		const ch = self.cell
		const x = self.pad + line as float
		switch {
			case self.shape == 1 {
				self.put(x, y, 2.0, ch)
			}
			case _ {
				self.put(x, y, cw, 1.0)
				self.put(x, y + ch - 1.0, cw, 1.0)
				self.put(x, y, 1.0, ch)
				self.put(x + cw - 1.0, y, 1.0, ch)
			}
		}
	}
}

const d = Drawer()
d.row(0)
d.row(2)
`;
	await build_and_check_output(
		input,
		"method_float_param_entry_load",
		"16.0 36.0 8.0 1.0\n16.0 51.0 8.0 1.0\n16.0 36.0 1.0 16.0\n23.0 36.0 1.0 16.0\n",
		false,
		{ js: true },
	);
});

test("a ref arg inside a loop's if arm reaches the loop variable", async () => {
	// The loop-promotion walk skipped `if`/`switch` arms, so `i` sat in a
	// register while the call wrote its slot (the write was lost). The C
	// side typed `i + 1` as `ref int` and took the address of an rvalue.
	const input = `
mv struct Parser {
	mv params = List<int>()

	func param = (self, int at, out int) {
		return self.params.at_or(at, -1)
	}

	func color = (self, ref int i, out int) {
		const kind = self.param(i + 1)
		if kind == 5 {
			const n = self.param(i + 2)
			i += 2
			return n
		}
		return -1
	}

	func walk = (self, out int) {
		var i = 0
		var n = 0
		while i < self.params.length {
			const p = self.params.at_or(i, 0)
			switch {
				case p == 38 {
					n += self.color(ref i)
				}
				case _ {
					n += 100
				}
			}
			if p == 48 {
				n += self.color(ref i) * 1000
			}
			i += 1
		}
		return n * 10 + i
	}
}

var p = Parser()
for v of [1, 38, 5, 9, 48, 5, 7, 2] {
	p.params.push(v)
}
Console.write_line("\\{p.walk()}")
`;
	await build_and_check_output(input, "ref_arg_in_loop_arm", "73098\n", false, { js: true });
});

test("local const arrays in different functions keep their own data", async () => {
	// A local \`const\` array of literals is static data labelled with its
	// own name, so two functions' \`codes\` (or a function named \`codes\`)
	// failed to assemble: "symbol 'codes' is already defined".
	const input = `
import System

func codes = (out int) {
	return 7
}

func first = (out int) {
	const codes = [15, 17, 18]
	return codes.at_or(1, 0)
}

func second = (out int) {
	const codes = [4, 5]
	return codes.at_or(0, 0)
}

pub func main = () {
	Console.write_line("\\{codes()} \\{first()} \\{second()}")
}
`;
	await build_and_check_output(input, "local_const_array_labels", "7 17 4\n", true, { js: true });
});

// A fixed-length array param is passed as a pointer, but its type name is the
// element's, so a `uint32[4]` (or `uint8`/`int16`/`float32` one) was spilled
// to its slot with the element's width — `str w0` — cutting the address.
test("narrow-element fixed array params keep their address", async () => {
	const input = `
func third = (uint32[4] xs, out uint32) => xs.at(2)
func second = (uint8[4] xs, out uint8) => xs.at(1)
func last = (int16[4] xs, out int16) => xs.at(3)
func high = (float32[2] xs, out float32) => xs.at(1)
func copy_in = (uint32[4] src, ref uint32[4] dst) {
	for i of 0 .. 4 {
		dst.set(i, src.at(i))
	}
}
const uint32[4] words = [5, 6, 7, 8]
const uint8[4] bytes = [1, 2, 3, 4]
const int16[4] halves = [1, 2, 3, -4]
const float32[2] floats = [1.5, 2.5]
var uint32[4] copied = [0, 0, 0, 0]
copy_in(words, ref copied)
Console.write("\\{third(words)} \\{second(bytes)} \\{last(halves)} \\{high(floats)} \\{copied.at(3)}")
`;
	await build_and_check_output(input, "narrow_fixed_array_params", "7 2 -4 2.5 8");
});
