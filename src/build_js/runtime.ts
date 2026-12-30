/**
 * The JavaScript runtime prelude the JS backend prepends to every program.
 *
 * Nomen values map to JS as: every int family → `bigint` (exact 64-bit
 * arithmetic), every float family → `number`, strings and chars → `string`
 * (a char is a one-character string), bool → `boolean`, arrays → JS arrays,
 * structs → plain objects, `null` → `null`. Ownership (`mv`, auto-free) and
 * the audit runtime are compile-time / native-memory concerns with no JS
 * analogue — the GC owns everything here.
 *
 * Only the System-library surface the JS subset supports is provided
 * (`Console`, the `Format` helpers interpolation lowers to, and the string /
 * array methods the backend dispatches). Unsupported library calls surface as
 * a clear runtime error rather than silently wrong output.
 */
export type JsTarget = "node" | "browser";

export default function runtime(target: JsTarget = "node"): string {
	// The prelude differs only in how the program reaches the outside world.
	// `node` writes to the process streams; `browser` hands output to a host
	// hook (`globalThis.__nomen_write`) so a REPL can capture it, and turns
	// `exit` into a throw the host can catch.
	const header =
		target === "browser"
			? `const __out = (s) => {
	const write = globalThis.__nomen_write;
	if (write) write(String(s));
	else console.log(String(s));
};
const __stderr = (s) => {
	const write = globalThis.__nomen_write;
	if (write) write(String(s));
	else console.error(String(s));
};
const __read_stdin = () => "";
const __exit = (code) => {
	throw new Error("__nomen_exit:" + code);
};
// No processes in a browser: System.Process reports ProcessError.unsupported.
const __node = null;
const __crypto = null;`
			: `import { spawnSync } from "node:child_process";
import { accessSync, constants as fs_constants, readFileSync, statSync } from "node:fs";
import { constants as os_constants } from "node:os";
import { createPrivateKey, createPublicKey, sign as crypto_sign, verify as crypto_verify } from "node:crypto";

const __out = (s) => process.stdout.write(String(s));
const __stderr = (s) => process.stderr.write(String(s));
const __read_stdin = () => {
	try {
		return readFileSync(0, "utf8");
	} catch (e) {
		return "";
	}
};
const __exit = (code) => process.exit(code);
// What System.Process needs from Node (null on the browser target).
const __node = { spawnSync, accessSync, statSync, fs_constants, os_constants, env: process.env };
// What System::Crypto needs from Node (null on the browser target).
const __crypto = { createPrivateKey, createPublicKey, sign: crypto_sign, verify: crypto_verify };`;

	return `${header}

// float.to_string: the shortest text that reads back as the same value, in
// the native backends' layout (core/System/StringBuilder.nm append_digits):
// fixed with at least one decimal for exponents -4..15, else d.ddde±XX.
// toExponential() with no argument gives the shortest digits that read back
// as x (the closest such, even on a tie) — what float.nm's Schubfach port
// computes, so both agree digit for digit.
function __fmt_f(x) {
	if (Number.isNaN(x)) return "nan";
	if (x === Infinity) return "inf";
	if (x === -Infinity) return "-inf";
	let sci = x.toExponential();
	let neg = sci.startsWith("-") || Object.is(x, -0);
	if (sci.startsWith("-")) sci = sci.slice(1);
	const at = sci.indexOf("e");
	let digits = sci.slice(0, at).replace(".", "");
	const exp = Number(sci.slice(at + 1));
	while (digits.length > 1 && digits.endsWith("0")) digits = digits.slice(0, -1);
	let text;
	if (exp >= 16 || exp < -4) {
		const mag = String(Math.abs(exp)).padStart(2, "0");
		text = digits[0] + (digits.length > 1 ? "." + digits.slice(1) : "") + (exp < 0 ? "e-" : "e+") + mag;
	} else if (exp >= 0) {
		const whole = exp + 1;
		text =
			digits.length > whole
				? digits.slice(0, whole) + "." + digits.slice(whole)
				: digits + "0".repeat(whole - digits.length) + ".0";
	} else {
		text = "0." + "0".repeat(-exp - 1) + digits;
	}
	return (neg ? "-" : "") + text;
}

function __to_string(v) {
	if (typeof v === "string") return v;
	if (typeof v === "bigint") return v.toString();
	if (typeof v === "number") return __fmt_f(v);
	if (typeof v === "boolean") return v ? "true" : "false";
	if (v === null || v === undefined) return "null";
	// An enum renders as its tag (the native backends delegate enum
	// to_string to the int tag; a bitset is already a bigint).
	if (typeof v === "object" && typeof v.$tag === "number") return String(v.$tag);
	return String(v);
}

function __render(kind, v) {
	if (kind === "i" || kind === "u") return BigInt(v).toString();
	if (kind === "f") return __fmt_f(Number(v));
	return __to_string(v);
}

// The compiler's interpolation helper: the pattern carries one "%s" per
// argument (literal "%" bytes are copied verbatim — no printf directives).
function __interp(pattern, kinds, ...args) {
	const parts = pattern.split("%s");
	let out = parts[0];
	for (let i = 0; i < args.length; i++) {
		out += __render(kinds[i] || "s", args[i]) + (parts[i + 1] || "");
	}
	return out;
}

// \`substring\` clamps its bounds (String.nm); \`slice\` is bounds-checked.
function __substring(text, start, end) {
	let a = Number(start);
	let b = Number(end);
	if (a < 0) a = 0;
	if (a > text.length) a = text.length;
	if (b > text.length) b = text.length;
	if (b < a) b = a;
	return text.slice(a, b);
}

// An empty needle matches nothing, and the replacement is literal text
// (no \`$&\` patterns).
function __replace_first(text, needle, replacement) {
	return needle === "" ? text : text.replace(needle, () => replacement);
}

function __replace_all(text, needle, replacement) {
	return needle === "" ? text : text.replaceAll(needle, () => replacement);
}

function __string_at(text, i, place) {
	const index = Number(i);
	if (index < 0 || index >= text.length) __panic("index out of range", place);
	return text.at(index);
}

function __string_at_or(text, i, fallback) {
	const index = Number(i);
	if (index < 0 || index >= text.length) return fallback;
	return text.at(index);
}

// float.to_bits / from_bits (and float32's): the IEEE 754 bit pattern.
const __bits_view = new DataView(new ArrayBuffer(8));

function __float_to_bits(x) {
	__bits_view.setFloat64(0, x);
	return __bits_view.getBigUint64(0);
}

function __float_from_bits(bits) {
	__bits_view.setBigUint64(0, BigInt.asUintN(64, bits));
	return __bits_view.getFloat64(0);
}

function __float32_to_bits(x) {
	__bits_view.setFloat32(0, x);
	return BigInt(__bits_view.getUint32(0));
}

function __float32_from_bits(bits) {
	__bits_view.setUint32(0, Number(BigInt.asUintN(32, bits)));
	return __bits_view.getFloat32(0);
}

function __char_code_at_or(text, i, fallback) {
	const index = Number(i);
	if (index < 0 || index >= text.length) return fallback;
	return BigInt(text.charCodeAt(index));
}

function __char_code_at_or_panic(text, i, place) {
	const index = Number(i);
	if (index < 0 || index >= text.length) __panic("index out of range", place);
	return BigInt(text.charCodeAt(index));
}

function __math_power(base, exp) {
	let result = 1n;
	let n = exp;
	while (n > 0n) {
		result = result * base;
		n = n - 1n;
	}
	return result;
}

function __math_abs(x) {
	if (typeof x === "bigint") return BigInt.asIntN(64, x < 0n ? -x : x);
	return Math.abs(x);
}

function __math_sign(x) {
	return x < 0 ? -1n : x > 0 ? 1n : 0n;
}

// C's fmin and fmax: a NaN loses to the other argument.
function __math_min(a, b) {
	if (typeof a === "bigint") return b < a ? b : a;
	return Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.min(a, b);
}

function __math_max(a, b) {
	if (typeof a === "bigint") return b > a ? b : a;
	return Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.max(a, b);
}

function __math_clamp(x, lo, hi) {
	return x < lo ? lo : x > hi ? hi : x;
}

// C's round: a half goes away from zero (JS's goes up).
function __math_round(x) {
	const t = Math.trunc(x);
	return Math.abs(x - t) >= 0.5 ? t + Math.sign(x) : t;
}

// C's pow gives 1 for these, JS's NaN.
function __math_pow(x, y) {
	if (x === 1 || (x === -1 && Math.abs(y) === Infinity)) return 1;
	return Math.pow(x, y);
}

// The deadlines of the \`async(timeout = N)\` blocks running now, innermost
// last. Everything runs inline, so the code inside a block (its tasks
// included) is cancelled once any of them has passed, as on the native
// backends; a sleep stops at the deadline.
const __deadlines = [];

function __async_enter(timeout) {
	__deadlines.push(Date.now() + Number(timeout));
}

function __async_leave() {
	__deadlines.pop();
}

function __cancelled() {
	const now = Date.now();
	return __deadlines.some((d) => now >= d);
}

function __check_cancelled() {
	return __cancelled() ? { $tag: 1, err: { $tag: 0 } } : { $tag: 0 };
}

function __sleep_ms(ms) {
	let wait = Number(ms);
	if (__deadlines.length > 0) wait = Math.min(wait, Math.min(...__deadlines) - Date.now());
	if (wait > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
}

// Task.sleep: a Duration, rounded up to whole milliseconds as natively.
function __task_sleep(length) {
	return __task_sleep_ms((length.ns + 999999n) / 1000000n);
}

// System::TimeOs, under Instant and DateTime.
function __time_monotonic_ns() {
	return BigInt(Math.round(performance.now() * 1e6));
}

function __time_local_offset(unix) {
	const minutes = new Date(Number(unix) * 1000).getTimezoneOffset();
	return Number.isNaN(minutes) ? 0n : BigInt(Math.round(-minutes * 60));
}

function __task_sleep_ms(ms) {
	__sleep_ms(ms);
	return __check_cancelled();
}

// string.hash (core/System/String.nm): one char here is one byte there.
function __string_hash(text) {
	const mix = 18397679294719823053n;
	const n = text.length;
	const word = (at, size) => {
		let w = 0n;
		for (let k = size - 1; k >= 0; k--) w = (w << 8n) | BigInt(text.charCodeAt(at + k) & 0xff);
		return w;
	};
	const times_mix = (h) => BigInt.asUintN(64, h * mix);
	let h = times_mix(BigInt(n));
	if (n >= 8) {
		for (let i = 0; i < n - 8; i += 8) {
			h = times_mix(h ^ word(i, 8));
			h ^= h >> 32n;
		}
		h ^= word(n - 8, 8);
	} else if (n >= 4) {
		h ^= word(0, 4) | (word(n - 4, 4) << 32n);
	} else if (n > 0) {
		h ^= word(0, 1) | (word(n - 1, 1) << 8n) | (word(n >> 1, 1) << 16n);
	}
	h = times_mix(h);
	return h ^ (h >> 32n);
}

function __float_to_int(value, min, max) {
	if (Number.isNaN(value)) return 0n;
	if (value >= Number(max)) return max;
	if (value <= Number(min)) return min;
	return BigInt(Math.trunc(value));
}

function __char_from_code(code) {
	return String.fromCharCode(Number(code) & 0xff);
}

function __utf8_decode(text, index) {
	const i = Number(index);
	if (i < 0 || i >= text.length) __panic("byte index out of range");
	const cp = text.codePointAt(i);
	const width = cp > 0xffff ? 2 : 1;
	return { code_point: BigInt(cp), byte_length: BigInt(width) };
}

function __utf8_encode(code_point) {
	let cp = Number(code_point);
	if (cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) cp = 0xfffd;
	return String.fromCodePoint(cp);
}

// int.parse, like C's atoll: leading whitespace and a sign allowed, parsing
// stops at the first non-digit, and no digits gives 0. A number out of the
// type's range gives the nearest one in it.
function __parse_int(text, bits, signed) {
	const m = /^[ \\t\\n\\v\\f\\r]*([+-]?[0-9]+)/.exec(text);
	if (!m) return 0n;
	const n = BigInt(m[1].replace("+", ""));
	const [least, most] = __int_range(bits, signed);
	return n < least ? least : n > most ? most : n;
}

function __int_range(bits, signed) {
	const size = 1n << BigInt(signed ? bits - 1 : bits);
	return [signed ? -size : 0n, size - 1n];
}

// float.parse, like C's strtod: the longest decimal prefix (after leading
// whitespace), inf/infinity/nan in any case, 0 when there is none.
function __parse_float(text) {
	const m = /^\\s*([+-]?)(inf(inity)?|nan)/i.exec(text);
	if (m) return m[2].toLowerCase() === "nan" ? NaN : m[1] === "-" ? -Infinity : Infinity;
	const v = parseFloat(text);
	return Number.isNaN(v) ? 0 : v;
}

// int.parse_or_null and float.parse_or_null: the whole text is the number.
function __parse_int_or_null(text, bits, signed) {
	if (!/^[+-]?[0-9]+$/.test(text)) return null;
	const n = BigInt(text.replace(/^[+]/, ""));
	const [least, most] = __int_range(bits, signed);
	return n < least || n > most ? null : n;
}

function __parse_float_or_null(text) {
	if (text === "nan") return NaN;
	if (text === "inf") return Infinity;
	if (text === "-inf") return -Infinity;
	if (!/^[+-]?([0-9]+[.]?[0-9]*|[.][0-9]+)([eE][+-]?[0-9]+)?$/.test(text)) return null;
	const v = Number(text);
	return Number.isFinite(v) ? v : null;
}

function __parse_float32(text) {
	return Math.fround(__parse_float(text));
}

function __parse_float32_or_null(text) {
	const v = __parse_float_or_null(text);
	if (v === null) return null;
	const narrow = Math.fround(v);
	return Number.isFinite(v) && !Number.isFinite(narrow) ? null : narrow;
}

// A list or a map with a trait an \`extend\` gives it (library_traits.ts).
function __with_type(value, table) {
	if (value && typeof value === "object" && !value.$type) {
		Object.defineProperty(value, "$type", { value: table });
	}
	return value;
}

function __dispatch(self, name, ...args) {
	const table = self && self.$type;
	const fn = table && table[name];
	if (!fn) __unsupported("trait method " + name);
	return fn(self, ...args);
}

function __set_get(set, value) {
	if (!set.has(value)) __panic("set value not found");
	return set.get(value);
}

// An array built from a range (var a = 0 .. 3): the half-open run of
// integers from start up to (not including) end.
function __range(start, end) {
	const out = [];
	for (let i = start; i < end; i++) out.push(i);
	return out;
}

function __array_with(value, count) {
	const n = Number(count);
	const out = [];
	for (let i = 0; i < n; i++) out.push(value);
	return out;
}

// --- Buffer (a JS array stands in for the native slab) --------------------

// A Nomen BigInt (sign, limb count, 64-bit limbs) as a JS bigint, and back.
function __big(n) {
	let v = 0n;
	for (let i = Number(n.len) - 1; i >= 0; i--) v = (v << 64n) | BigInt.asUintN(64, n.digits[i]);
	return n.sign < 0n ? -v : v;
}

function __big_set(n, v) {
	n.sign = v < 0n ? -1n : v > 0n ? 1n : 0n;
	let rest = v < 0n ? -v : v;
	let len = 0;
	do {
		n.digits[len++] = BigInt.asUintN(64, rest);
		rest >>= 64n;
	} while (rest);
	n.len = BigInt(len);
}

function __big_div(n, a, b, remainder) {
	const x = __big(a);
	const y = __big(b);
	__big_set(n, x / y);
	__big_set(remainder, x % y);
}

function __big_cmp(a, b) {
	const x = __big(a);
	const y = __big(b);
	return x < y ? -1n : x > y ? 1n : 0n;
}

// 128/64 unsigned division (BigInt.div128): the native form saturates when
// the high word is at least the divisor.
function __div128(hi, lo, d) {
	const h = BigInt.asUintN(64, BigInt(hi));
	const l = BigInt.asUintN(64, BigInt(lo));
	const divisor = BigInt.asUintN(64, BigInt(d));
	if (h >= divisor) return 18446744073709551615n;
	return ((h << 64n) | l) / divisor;
}

function __buffer_alloc(buf, size, zero) {
	const n = Number(size);
	buf.length = 0;
	if (n > 0) buf.length = n;
	buf.fill(zero);
	return BigInt(n);
}

function __buffer_grow(buf, needed, zero) {
	const n = Number(needed);
	if (buf.length >= n) return BigInt(buf.length);
	const old = buf.length;
	buf.length = n;
	for (let i = old; i < n; i++) buf[i] = zero;
	return BigInt(n);
}

// The value in a slot a container's \`slot_ptr\` (or \`get_ptr\`, …) found.
function __slot_value(slot) {
	return slot.slots[slot.i];
}

function __buffer_move(buf, i) {
	const index = Number(i);
	const value = buf[index];
	buf[index] = undefined;
	return value;
}

function __buffer_shift(buf, dst, src) {
	const d = Number(dst);
	const s = Number(src);
	if (d === s) return;
	buf[d] = buf[s];
	buf[s] = undefined;
}

function __buffer_move_range(buf, dst, src, count) {
	const d = Number(dst);
	const s = Number(src);
	const n = Number(count);
	if (n <= 0) return;
	for (let i = 0; i < n; i++) buf[d + i] = buf[s + i];
	// Zero the source slots the destination does not cover.
	for (let i = d + n; i < s + n; i++) buf[i] = undefined;
}

function __buffer_modify(buf, i, f) {
	const index = Number(i);
	const value = f(buf[index]);
	buf[index] = value;
	return value;
}

function __buffer_zero(buf, len, zero) {
	const n = Number(len);
	for (let i = 0; i < n && i < buf.length; i++) buf[i] = zero;
}

// --- Concurrency, run synchronously --------------------------------------
// There is no scheduler here: a started task runs its thunk to completion
// before start() returns, and the returned Task already holds the result.

// Trait dispatch reads the concrete value's $type table, so the synthesized
// values carry the methods their traits declare.
const __spawn_methods = {
	start: (self) => __spawn_start(self),
	detach: (self) => __spawn_detach(self),
};

const __task_methods = {
	wait: () => {},
	result: (self) => __task_result(self),
	result_uint64: (self) => __task_result_uint64(self),
	is_done: () => true,
	cancel: () => {},
	current_cancelled: () => __cancelled(),
	check_cancelled: () => __check_cancelled(),
};

function __spawn_start(thread) {
	if (!thread.started) {
		thread.started = true;
		if (typeof thread.__task === "function") thread.__result = thread.__task();
		thread.__done = true;
	}
	return {
		__result: thread.__result,
		__zero: thread.__zero,
		__done: true,
		__consumed: false,
		$type: __task_methods,
	};
}

function __spawn_detach(thread) {
	__spawn_start(thread);
}

function __nursery_start(nursery, thread) {
	return __spawn_start(thread);
}

function __task_wait(task) {}

function __task_result(task) {
	if (task.__consumed) return task.__zero;
	task.__consumed = true;
	return task.__result === undefined ? task.__zero : task.__result;
}

// \`Task.all\`: the inputs have all finished, so it holds the tuple of
// their results (each one consumed, as \`take\` does on the native backends).
function __task_all(make, tasks) {
	return {
		__result: make(...tasks.map((t) => __task_result(t))),
		__done: true,
		__consumed: false,
		$type: __task_methods,
	};
}

function __task_result_uint64(task) {
	const value = __task_result(task);
	return value === undefined ? 0n : BigInt(value);
}

// A \`return\` inside a value branch (compiled to an IIFE) returns from the
// enclosing function: it throws this, and that function catches it.
class __NomenReturn {
	constructor(value) {
		this.value = value;
	}
}

// A \`break\` / \`continue\` inside a value branch (an IIFE) can't jump out of
// it: it throws one of these, and the enclosing loop body catches it.
const __NOMEN_BREAK = { nomen_loop_exit: "break" };
const __NOMEN_CONTINUE = { nomen_loop_exit: "continue" };

function __channel_send(channel, value) {
	if (channel.closed) {
		throw new Error("send on a closed Channel - close() is for the sending side, once it is done sending");
	}
	channel.values.push(value);
}

// A \`T ! ChannelError\` Result. Every task has already run to completion
// (the backend has no scheduler), so an empty queue can never fill again:
// it reads as closed.
function __channel_receive(channel) {
	if (channel.values.length) return { $tag: 0, value: channel.values.shift() };
	return { $tag: 1, err: { $tag: 0 } };
}

// receive_for: with nothing to wait for, an empty open channel times out at
// once (ChannelTimeoutError: timeout 0, closed 1).
function __channel_receive_for(channel) {
	if (channel.values.length) return { $tag: 0, value: channel.values.shift() };
	return { $tag: 1, err: { $tag: channel.closed ? 1 : 0 } };
}

function __select_add(select, channel) {
	select.chans.push(channel);
	return BigInt(select.chans.length - 1);
}

// Every task has already run (no scheduler): a watched channel holding a
// message is picked, taking turns from the one after the last pick; none
// left means every producer is done, so it reads as closed.
function __select_wait(select) {
	const n = select.chans.length;
	for (let k = 0; k < n; k++) {
		const i = (select.start + k) % n;
		if (select.chans[i].values.length) {
			select.start = i + 1;
			return { $tag: 0, value: BigInt(i) };
		}
	}
	return { $tag: 1, err: { $tag: 0 } };
}

// wait_for: as wait, but with nothing to wait for, an open channel with no
// message times out at once (ChannelTimeoutError: timeout 0, closed 1).
function __select_wait_for(select) {
	const picked = __select_wait(select);
	if (picked.$tag === 0) return picked;
	const all_closed = select.chans.every((c) => c.closed);
	return { $tag: 1, err: { $tag: all_closed ? 1 : 0 } };
}

function __atomic_fetch_add(atomic, value) {
	const previous = atomic.word;
	atomic.word = BigInt.asUintN(64, BigInt(previous) + BigInt(value));
	return previous;
}

function __atomic_swap(atomic, value) {
	const previous = atomic.word;
	atomic.word = value;
	return previous;
}

function __list_at(list, i) {
	const index = Number(i);
	if (index < 0 || index >= list.length) __panic("index out of range");
	return list[index];
}

function __list_at_or(list, i, fallback) {
	const index = Number(i);
	if (index < 0 || index >= list.length) return fallback;
	return list[index];
}

function __list_set(list, i, value) {
	const index = Number(i);
	if (index < 0 || index >= list.length) __panic("index out of range");
	list[index] = value;
}

function __list_remove(list, i) {
	const index = Number(i);
	if (index < 0 || index >= list.length) __panic("index out of range");
	return list.splice(index, 1)[0];
}

function __list_insert(list, i, value) {
	const index = Number(i);
	if (index < 0 || index > list.length) __panic("index out of range");
	list.splice(index, 0, value);
}

// JS's sort is stable, as List.sort is.
function __list_sort_by(list, before) {
	list.sort((a, b) => (before(a, b) ? -1 : before(b, a) ? 1 : 0));
}

// The step of a loop over a Map or Set, whose "slots" are positions in a
// snapshot taken as the loop starts (its body can't change the container).
function __next_slot(table, slot) {
	if (slot < 0n) table.$walk = [...table];
	return slot + 1n;
}

// Nullable checked access — the JS side of the at_or_null escape hatch
// family (Array/String/List/StableList/LinkedList at_or_null(i)): the
// element, or null when the index is out of range.
function __at_or_null(list, i) {
	const index = Number(i);
	if (index < 0 || index >= list.length) return null;
	return list[index];
}

// Array.at_or / at_or_panic: the element, or the fallback / a panic when
// the index is out of range.
function __array_at_or(list, i, fallback) {
	const index = Number(i);
	if (index < 0 || index >= list.length) return fallback;
	return list[index];
}

function __array_at_or_panic(list, i, place) {
	const index = Number(i);
	if (index < 0 || index >= list.length) __panic("index out of range", place);
	return list[index];
}

// Map.get and Set.get: a zero value when the key is absent.
function __get_or_zero(table, key, zero) {
	return table.has(key) ? table.get(key) : zero();
}

function __map_get(map, key) {
	if (!map.has(key)) __panic("map key not found");
	return map.get(key);
}

// Map.add: add to the stored number, or store \`amount\` when the key is absent.
function __map_add(map, key, amount) {
	map.set(key, map.has(key) ? map.get(key) + amount : amount);
}

function __map_get_or_insert(map, key, make) {
	if (!map.has(key)) map.set(key, make());
	return map.get(key);
}

function __sb_take_since(sb, mark) {
	const at = Number(mark);
	const taken = sb.s.slice(at);
	sb.s = sb.s.slice(0, at);
	return taken;
}

// Nomen value structs are copied on binding, assignment, return, container
// store, and closure capture. JS objects are by reference, so the builders
// wrap those transfers in this deep clone.
function __copy(value) {
	const out = __copy_value(value);
	return value && value.$type ? __with_type(out, value.$type) : out;
}
function __copy_value(value) {
	if (Array.isArray(value)) return value.map(__copy);
	if (value instanceof __VMap) return new __VMap([...value].map(([k, v]) => [__copy(k), __copy(v)]));
	if (value instanceof __VSet) return new __VSet([...value].map(__copy));
	if (value instanceof Map) return new Map([...value].map(([k, v]) => [__copy(k), __copy(v)]));
	if (value instanceof Set) return new Set([...value].map(__copy));
	if (value && typeof value === "object") {
		const out = {};
		for (const key of Object.keys(value)) out[key] = __copy(value[key]);
		return out;
	}
	return value;
}

function __enum_to_case(value, tag, place) {
	if (!value || value.$tag !== tag) {
		__panic("base to case conversion: the value carries a different variant", place);
	}
	return value;
}

// Nomen \`Set<T>\` / \`Map<K, V>\` compare keys by VALUE (the key type's
// \`hash\` + \`eq\`); a JS Set/Map compares objects by identity. Scalar and
// string keys keep the native path; a struct or enum key is bucketed by its
// hash and matched with its eq, and the native container holds the stored
// key (so iteration order and \`size\` stay native).
function __key_hash(v) {
	if (v && typeof v === "object") return v.$type && v.$type.hash ? "h" + v.$type.hash(v) : "o";
	return undefined;
}
function __key_eq(a, b) {
	if (a === b) return true;
	if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
	if (a.$type && a.$type.eq) return a.$type.eq(a, b);
	return __enum_eq(a, b);
}
function __key_find(buckets, v) {
	const h = __key_hash(v);
	if (h === undefined) return v;
	const bucket = buckets.get(h);
	if (bucket) {
		for (const stored of bucket) if (__key_eq(stored, v)) return stored;
	}
	return undefined;
}
function __key_add(buckets, v) {
	const h = __key_hash(v);
	if (h === undefined) return;
	const bucket = buckets.get(h);
	if (bucket) bucket.push(v);
	else buckets.set(h, [v]);
}
function __key_drop(buckets, stored) {
	const h = __key_hash(stored);
	if (h === undefined) return;
	const bucket = buckets.get(h);
	if (!bucket) return;
	const i = bucket.indexOf(stored);
	if (i >= 0) bucket.splice(i, 1);
	if (!bucket.length) buckets.delete(h);
}
class __VSet extends Set {
	constructor(values) {
		super();
		this.$buckets = new Map();
		if (values) for (const v of values) this.add(v);
	}
	add(v) {
		const stored = __key_find(this.$buckets, v);
		if (stored !== undefined && super.has(stored)) return this;
		__key_add(this.$buckets, v);
		return super.add(v);
	}
	has(v) {
		const stored = __key_find(this.$buckets, v);
		return stored !== undefined && super.has(stored);
	}
	get(v) {
		const stored = __key_find(this.$buckets, v);
		return stored !== undefined && super.has(stored) ? stored : undefined;
	}
	delete(v) {
		const stored = __key_find(this.$buckets, v);
		if (stored === undefined || !super.has(stored)) return false;
		__key_drop(this.$buckets, stored);
		return super.delete(stored);
	}
	clear() {
		this.$buckets.clear();
		super.clear();
	}
}
class __VMap extends Map {
	constructor(entries) {
		super();
		this.$buckets = new Map();
		if (entries) for (const [k, v] of entries) this.set(k, v);
	}
	set(k, v) {
		const stored = __key_find(this.$buckets, k);
		if (stored !== undefined && super.has(stored)) return super.set(stored, v);
		__key_add(this.$buckets, k);
		return super.set(k, v);
	}
	has(k) {
		const stored = __key_find(this.$buckets, k);
		return stored !== undefined && super.has(stored);
	}
	get(k) {
		const stored = __key_find(this.$buckets, k);
		return stored !== undefined ? super.get(stored) : undefined;
	}
	delete(k) {
		const stored = __key_find(this.$buckets, k);
		if (stored === undefined || !super.has(stored)) return false;
		__key_drop(this.$buckets, stored);
		return super.delete(stored);
	}
	clear() {
		this.$buckets.clear();
		super.clear();
	}
}

function __enum_eq(a, b) {
	if (a === b) return true;
	if (!a || !b) return false;
	if (a.$tag !== b.$tag) return false;
	const ka = Object.keys(a).filter((k) => k !== "$tag");
	const kb = Object.keys(b).filter((k) => k !== "$tag");
	if (ka.length !== kb.length) return false;
	for (const k of ka) {
		if (a[k] !== b[k]) return false;
	}
	return true;
}

// Where the call being made is, in a debug build (library_call).
let __call_place;
function __begin_call(place) {
	const outer = __call_place;
	__call_place = place;
	return outer;
}
function __end_call(outer, value) {
	__call_place = outer;
	return value;
}

function __panic(message, place = __call_place) {
	__stderr("panic: " + __to_string(message) + (place ? "\\n  at " + place : "") + "\\n");
	__exit(2);
}

function __unsupported(what) {
	throw new Error("js backend: unsupported feature: " + what);
}

// A library feature the JS backend cannot express (raw memory, GUI, threads).
// Cross-compiled programs keep running without it: warn once per feature and
// let the caller see the statement's zero value.
const __skipped = new Set();
function __skip(what) {
	if (!__skipped.has(what)) {
		__skipped.add(what);
		__stderr("js backend: skipping unavailable feature: " + what + "\\n");
	}
	return undefined;
}

// --- Crypto (System.CryptoOs primitives) -----------------------------------
// p256(op, key, message, signature): op 0 signs (DER signature), 1
// verifies ("1" if valid), 2 asks whether crypto is available ("1"). The
// key is the public point (65 bytes), then for signing the 32-byte scalar.
// Strings are byte strings, one char per byte.
function __crypto_p256(op, key, message, signature) {
	if (!__crypto) return "";
	const kind = Number(op);
	if (kind === 2) return "1";
	if (key.length < 65) return "";
	const point = key.slice(0, 65);
	const scalar = key.slice(65);
	const b64url = (s) => Buffer.from(s, "latin1").toString("base64url");
	const jwk = { kty: "EC", crv: "P-256", x: b64url(point.slice(1, 33)), y: b64url(point.slice(33)) };
	try {
		const data = Buffer.from(message, "latin1");
		if (kind === 0) {
			const key = __crypto.createPrivateKey({ key: { ...jwk, d: b64url(scalar) }, format: "jwk" });
			return __crypto.sign("sha256", data, key).toString("latin1");
		}
		const key = __crypto.createPublicKey({ key: jwk, format: "jwk" });
		return __crypto.verify("sha256", data, key, Buffer.from(signature, "latin1")) ? "1" : "";
	} catch (e) {
		return "";
	}
}

// random(n): n bytes from crypto.getRandomValues (Node and browsers), or
// "" without it.
function __crypto_random(n) {
	const source = globalThis.crypto;
	if (!source || !source.getRandomValues) return "";
	const bytes = new Uint8Array(Number(n));
	// getRandomValues fills at most 65536 bytes per call.
	for (let i = 0; i < bytes.length; i += 65536) {
		source.getRandomValues(bytes.subarray(i, Math.min(i + 65536, bytes.length)));
	}
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return s;
}

// --- Process (System.ProcessOs primitives) ---------------------------------
// The native backends talk to real pipes; here a child runs through
// spawnSync the first time its output or exit status is needed, with
// everything written to its stdin so far as the input. Reads then serve the
// captured output. So write-then-read works, but a conversation (read a
// reply, then write more) does not: the child has already finished.
// Fake descriptors map back to the child: 1000 + 3 * id + stream.
const __proc_children = new Map();
const __proc_fds = new Map();
let __proc_next_id = 1;

function __proc_unsupported_code() {
	return -1n;
}

function __proc_bad_cwd_code() {
	return -2n;
}

function __proc_cancelled_code() {
	return -3n;
}

function __proc_getpid() {
	return BigInt(process.pid);
}

function __proc_getppid() {
	return BigInt(process.ppid);
}

function __proc_setenv(name, value, overwrite) {
	if (!__node) return -1n;
	if (overwrite !== 0n || __node.env[name] === undefined) __node.env[name] = value;
	return 0n;
}

function __proc_unsetenv(name) {
	if (!__node) return -1n;
	delete __node.env[name];
	return 0n;
}

function __proc_entries(packed, count) {
	return packed.split("\\0").slice(0, Number(count));
}

// 0 when \`program\` resolves to an executable file (on PATH unless it has a
// '/'), else the errno the native spawn would report.
function __proc_resolve(program, env, cwd) {
	const candidates = program.includes("/")
		? [program.startsWith("/") || !cwd ? program : cwd + "/" + program]
		: (env.PATH ?? "").split(":").filter((d) => d).map((d) => d + "/" + program);
	let denied = false;
	for (const file of candidates) {
		try {
			if (!__node.statSync(file).isFile()) continue;
		} catch (e) {
			continue;
		}
		try {
			__node.accessSync(file, __node.fs_constants.X_OK);
			return 0n;
		} catch (e) {
			denied = true;
		}
	}
	return denied ? 13n : 2n;
}

/** The \`Init\` value \`main\` takes: the arguments, starting with the script. */
function __init() {
	const node = typeof process !== "undefined" && Array.isArray(process.argv);
	const argv = node ? process.argv.slice(1) : [];
	const args = Array.from({ length: 16 }, (_, i) => argv[i] ?? "");
	return { argc: BigInt(argv.length), args, argv, is_tty: node && process.stdout?.isTTY === true };
}
function __proc_spawn(argv, argc, envp, envc, cwd, in_mode, out_mode, err_mode, pid, in_fd, out_fd, err_fd) {
	pid.v = -1n;
	in_fd.v = -1n;
	out_fd.v = -1n;
	err_fd.v = -1n;
	if (!__node) return -1n;
	const args = __proc_entries(argv, argc);
	let env = __node.env;
	if (envc >= 0n) {
		env = {};
		for (const entry of __proc_entries(envp, envc)) {
			const eq = entry.indexOf("=");
			if (eq > 0) env[entry.slice(0, eq)] = entry.slice(eq + 1);
		}
	}
	if (cwd !== "") {
		try {
			if (!__node.statSync(cwd).isDirectory()) return -2n;
		} catch (e) {
			return -2n;
		}
	}
	const found = __proc_resolve(args[0], env, cwd);
	if (found !== 0n) return found;
	const id = __proc_next_id++;
	const child = {
		args,
		env,
		cwd: cwd === "" ? undefined : cwd,
		modes: [in_mode, out_mode, err_mode],
		input: [],
		ran: false,
		code: 0,
		output: ["", "", ""],
		offsets: [0, 0, 0],
	};
	__proc_children.set(id, child);
	const fds = [in_fd, out_fd, err_fd];
	for (let stream = 0; stream < 3; stream++) {
		if (child.modes[stream] !== 1n) continue;
		const fd = 1000 + 3 * id + stream;
		__proc_fds.set(fd, { child, stream });
		fds[stream].v = BigInt(fd);
	}
	pid.v = BigInt(id);
	// Nothing can be written to it: run it now, in order with our own output.
	if (in_mode !== 1n) __proc_run(child);
	return 0n;
}

function __proc_run(child) {
	if (child.ran) return;
	child.ran = true;
	const stdio = child.modes.map((m) => (m === 1n ? "pipe" : m === 2n ? "ignore" : "inherit"));
	const r = __node.spawnSync(child.args[0], child.args.slice(1), {
		cwd: child.cwd,
		env: child.env,
		input: child.modes[0] === 1n ? child.input.join("") : undefined,
		stdio,
		encoding: "utf8",
		maxBuffer: Infinity,
	});
	child.output[1] = r.stdout ?? "";
	child.output[2] = r.stderr ?? "";
	if (r.status !== null && r.status !== undefined) child.code = r.status;
	else if (r.signal) child.code = 128 + (__node.os_constants.signals[r.signal] ?? 0);
	else child.code = 127;
}

function __proc_write_all(fd, data) {
	const entry = __proc_fds.get(Number(fd));
	if (!entry || entry.stream !== 0) return 9n;
	if (entry.child.ran) return 32n;
	entry.child.input.push(data);
	return 0n;
}

function __proc_read_some(fd, max, err) {
	err.v = 0n;
	const entry = __proc_fds.get(Number(fd));
	if (!entry || entry.stream === 0) {
		err.v = 9n;
		return "";
	}
	const { child, stream } = entry;
	__proc_run(child);
	const start = child.offsets[stream];
	const chunk = child.output[stream].slice(start, start + Number(max));
	child.offsets[stream] = start + chunk.length;
	return chunk;
}

function __proc_close_fd(fd) {
	__proc_fds.delete(Number(fd));
}

function __proc_wait_readable(a, b) {
	let mask = 0n;
	for (const [fd, bit] of [[a, 1n], [b, 2n]]) {
		const entry = __proc_fds.get(Number(fd));
		if (!entry) continue;
		__proc_run(entry.child);
		mask |= bit;
	}
	return mask;
}

function __proc_wait_pid(pid, block, exit_code) {
	const child = __proc_children.get(Number(pid));
	if (!child) return -10n;
	if (!block && !child.ran) return 1n;
	__proc_run(child);
	exit_code.v = BigInt(child.code);
	return 0n;
}

function __proc_send_signal(pid, sig) {
	const child = __proc_children.get(Number(pid));
	if (!child) return 3n;
	if (!child.ran) {
		// Killed before it ever ran: it never runs.
		child.ran = true;
		child.code = 128 + Number(sig);
	}
	return 0n;
}

function __proc_env_entries() {
	if (!__node) return [];
	return Object.entries(__node.env).map(([k, v]) => k + "=" + v);
}

function __proc_env_count() {
	return BigInt(__proc_env_entries().length);
}

function __proc_env_at(i) {
	return __proc_env_entries()[Number(i)] ?? "";
}

// Pseudo-terminals need a native addon under Node, so a pty spawn reports
// unsupported and the terminal-state primitives say "not a terminal".
function __proc_spawn_pty(argv, argc, envp, envc, cwd, cols, rows, pid, master_fd) {
	return -1n;
}

function __proc_end_code() {
	return -4n;
}

function __proc_read_now(fd, max, err) {
	err.v = -4n;
	return "";
}

function __proc_set_winsize(fd, cols, rows) {}

function __proc_winsize_word(fd) {
	return -1n;
}

function __proc_set_raw(fd, on) {
	return false;
}

function __proc_is_terminal(fd) {
	if (!__node) return false;
	return !!(fd === 0n ? process.stdin : process.stdout).isTTY;
}

function __proc_terminal_name(fd) {
	return "";
}

function __proc_exit(code) {
	if (!__node) throw new Error("Process.exit(" + code + ")");
	process.exit(Number(code) & 255);
}

function __proc_blank_env(name) {
	return !!__node && __node.env[name] !== undefined;
}

// Programs here run to completion without yielding to Node's event loop, so a
// SIGINT listener would never run and only make Ctrl-C do nothing: leave it
// stopping the program.
function __proc_catch_interrupt() {}

function __proc_take_interrupt() {
	return 0n;
}

// --- Console --------------------------------------------------------------

function Console_write(s) { __out(s); }
function Console_write_line(s) { __out(s + "\\n"); }
function Console_write_error(s) { __stderr(s); }
function Console_write_error_line(s) { __stderr(s + "\\n"); }
function Console_input_is_terminal() { return __proc_is_terminal(0n); }
function Console_output_is_terminal() { return __proc_is_terminal(1n); }
function Console_terminal_name() { return null; }

let __stdin_lines = null;
let __stdin_index = 0;
function __ensure_stdin() {
	if (__stdin_lines !== null) return;
	try {
		__stdin_lines = __read_stdin().split("\\n");
	} catch (e) {
		__stdin_lines = [];
	}
}
function Console_read_line() {
	__ensure_stdin();
	const line = __stdin_lines[__stdin_index] || "";
	__stdin_index++;
	return line;
}
// Console.read_password: on a Node TTY, read the line in raw mode so
// nothing echoes (Ctrl-C restores the terminal and exits 130); otherwise
// the next stdin line, as read_line, or null at end of input.
function Console_read_password(prompt) {
	__out(prompt);
	const stdin = typeof process !== "undefined" ? process.stdin : null;
	if (__node && stdin && stdin.isTTY && stdin.setRawMode) {
		const fs = process.getBuiltinModule ? process.getBuiltinModule("node:fs") : null;
		if (fs) {
			const one = new Uint8Array(1);
			let line = "";
			let got_any = false;
			stdin.setRawMode(true);
			try {
				while (true) {
					let n = 0;
					try {
						n = fs.readSync(0, one, 0, 1, null);
					} catch (e) {
						if (e.code === "EAGAIN") continue;
						throw e;
					}
					if (n === 0) break;
					const b = one[0];
					if (b === 3) {
						stdin.setRawMode(false);
						__out("\\n");
						process.exit(130);
					}
					if (b === 4 && line.length === 0) break;
					got_any = true;
					if (b === 13 || b === 10) break;
					if (b === 127 || b === 8) {
						line = line.slice(0, -1);
						continue;
					}
					line += String.fromCharCode(b);
				}
			} finally {
				stdin.setRawMode(false);
			}
			__out("\\n");
			return got_any ? line : null;
		}
	}
	__ensure_stdin();
	if (__stdin_index >= __stdin_lines.length) return null;
	const rest = __stdin_lines.slice(__stdin_index).join("\\n");
	if (rest.length === 0) return null;
	const line = __stdin_lines[__stdin_index];
	__stdin_index++;
	return line;
}
function Console_read_char() {
	__ensure_stdin();
	const line = __stdin_lines[__stdin_index] || "";
	if (line.length === 0) return "";
	__stdin_lines[__stdin_index] = line.slice(1);
	return line[0];
}
function Console_platform() { return "js"; }
// Output goes through __out, not a terminal: no size, no raw mode.
function Console_size() { return null; }
function Console_resized() { return false; }
function Console_set_raw(on) { return false; }

// --- Format (the helpers interpolation specs lower to) --------------------

function __pad_to(s, width, zero, signFirst) {
	let w = width;
	let left = false;
	if (w < 0n) { left = true; w = -w; }
	const total = BigInt(s.length);
	if (w <= total) return s;
	const count = Number(w - total);
	if (left) return s + " ".repeat(count);
	if (zero && signFirst) return s[0] + "0".repeat(count) + s.slice(1);
	return (zero ? "0" : " ").repeat(count) + s;
}

function Format_pad(text, width) {
	return __pad_to(text, width, false, false);
}

function __int_digits(mag, base, upper) {
	const digits = upper ? "0123456789ABCDEF" : "0123456789abcdef";
	let s = "";
	if (mag === 0n) return "0";
	while (mag > 0n) {
		s = digits[Number(mag % base)] + s;
		mag /= base;
	}
	return s;
}

function __int_base(signed, value, base, upper, width, zero, group) {
	let neg = signed && value < 0n;
	let mag = neg ? -value : value;
	let s = __int_digits(mag, base, upper);
	if (group && base === 10n) s = s.replace(/\\B(?=(\\d{3})+(?!\\d))/g, ",");
	if (neg) s = "-" + s;
	return __pad_to(s, width, zero, neg);
}

function Format_int_base(value, base, upper, width, zero, group) {
	return __int_base(true, value, base, upper, width, zero, group);
}

function Format_uint_base(value, base, upper, width, zero, group) {
	return __int_base(false, value, base, upper, width, zero, group);
}

// printf's fixed rounding: half-to-even on the double's exact value (toFixed
// rounds an exact tie away from zero), and a negative zero keeps its sign.
const __f64 = new Float64Array(1);
const __u64 = new BigUint64Array(__f64.buffer);
function __to_fixed(value, places) {
	if (!Number.isFinite(value)) return value.toFixed(places);
	__f64[0] = value;
	const bits = __u64[0];
	const negative = bits >> 63n === 1n;
	const exp = (bits >> 52n) & 0x7ffn;
	const frac = bits & 0xfffffffffffffn;
	const mant = exp === 0n ? frac : frac | (1n << 52n);
	const shift = (exp === 0n ? 1n : exp) - 1075n;
	let scaled = mant * 10n ** BigInt(places);
	if (shift >= 0n) {
		scaled <<= shift;
	} else {
		const den = 1n << -shift;
		const rem = scaled % den;
		scaled /= den;
		const twice = rem * 2n;
		if (twice > den || (twice === den && (scaled & 1n) === 1n)) scaled += 1n;
	}
	let digits = scaled.toString();
	if (places > 0) {
		digits = digits.padStart(places + 1, "0");
		digits = digits.slice(0, -places) + "." + digits.slice(-places);
	}
	return (negative ? "-" : "") + digits;
}

// A printf float directive built by the checker: %[0][-][width][.places][fFeE]
// (two dashes when a left-aligned width was itself negative)
function Format_float_fixed(value, spec) {
	const m = /^%(0)?(-*)(\\d+)?(?:\\.(\\d+))?([fFeE])$/.exec(spec);
	if (!m) __unsupported("float directive " + spec);
	const zero = !!m[1];
	const left = !!m[2];
	const width = m[3] ? BigInt(m[3]) : 0n;
	const places = m[4] !== undefined ? Number(m[4]) : 6;
	const letter = m[5];
	let body;
	if (letter === "f") {
		body = __to_fixed(value, places);
	} else {
		body = value.toExponential(places);
		// printf pads the exponent to at least two digits (1.50e+00).
		body = body.replace(/e([+-])(\\d)$/, "e$10$2");
		if (letter === "E") body = body.replace("e", "E");
	}
	if (width === 0n) return body;
	return __pad_to(body, left ? -width : width, zero, body[0] === "-");
}

function Format_float_grouped(value, places) {
	const text = __to_fixed(value, Number(places));
	const dot = text.indexOf(".");
	const head = dot === -1 ? text : text.slice(0, dot);
	const tail = dot === -1 ? "" : text.slice(dot);
	const grouped = head.replace(/\\B(?=(\\d{3})+(?!\\d))/g, ",");
	return grouped + tail;
}

// --- Custom patterns (#,##0.00, 0.0%, #,##0.00;(#,##0.00)) ----------

function __pat_sections(pattern) {
	let quoted = false;
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (quoted) {
			if (c === "'") quoted = false;
		} else if (c === "'") {
			quoted = true;
		} else if (c === ";") {
			return [pattern.slice(0, i), pattern.slice(i + 1)];
		}
	}
	return [pattern, null];
}

function __pat_has_percent(pattern) {
	let quoted = false;
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (quoted) {
			if (c === "'") quoted = false;
		} else if (c === "'") {
			quoted = true;
		} else if (c === "%") {
			return true;
		}
	}
	return false;
}

function __pat_max_frac(pattern) {
	let quoted = false;
	let inFrac = false;
	let count = 0;
	let best = 0;
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (quoted) {
			if (c === "'") quoted = false;
			continue;
		}
		if (c === "'") { quoted = true; continue; }
		if (c === ";") { inFrac = false; count = 0; continue; }
		if (c === ".") { inFrac = true; continue; }
		if (c === "0" || c === "#") {
			if (inFrac) {
				count += 1;
				if (count > best) best = count;
			}
			continue;
		}
		inFrac = false;
		count = 0;
	}
	return best;
}

function __pat_shape_int(intDigits, padSlots, hasComma, groupSize) {
	let digits = intDigits;
	if (digits === "0" && padSlots === 0) return "";
	if (digits.length < padSlots) digits = "0".repeat(padSlots - digits.length) + digits;
	if (hasComma && groupSize > 0 && digits.length > groupSize) {
		digits = digits.replace(new RegExp("\\\\B(?=(\\\\d{" + groupSize + "})+(?!\\\\d))", "g"), ",");
	}
	return digits;
}

function __pat_shape_frac(fracRaw, fracSlots, fracMin) {
	let kept = fracRaw.length > fracSlots ? fracRaw.slice(0, fracSlots) : fracRaw;
	let n = kept.length;
	while (n > fracMin) {
		if (kept[n - 1] === "0") n -= 1;
		else break;
	}
	kept = kept.slice(0, n);
	if (kept.length < fracMin) kept += "0".repeat(fracMin - kept.length);
	return kept;
}

function __pat_render(section, intDigits, fracRaw, negative) {
	let quoted = false;
	let firstSlot = -1;
	let lastSlot = -1;
	let dot = -1;
	let padSlots = 0;
	let fracSlots = 0;
	let fracMin = 0;
	let hasComma = false;
	let slotsAfterComma = 0;

	for (let i = 0; i < section.length; i++) {
		const c = section[i];
		if (quoted) { if (c === "'") quoted = false; continue; }
		if (c === "'") { quoted = true; continue; }
		if (c === "." && dot === -1) dot = i;
		if (c === "0" || c === "#") {
			lastSlot = i;
			if (dot === -1) {
				if (firstSlot === -1) firstSlot = i;
				slotsAfterComma += 1;
				if (c === "0") padSlots += 1;
			} else {
				fracSlots += 1;
				if (c === "0") fracMin = fracSlots;
			}
		}
		if (c === "," && dot === -1) { hasComma = true; slotsAfterComma = 0; }
	}

	let out = negative ? "-" : "";
	quoted = false;
	for (let i = 0; i < firstSlot; i++) {
		const c = section[i];
		if (quoted) {
			if (c === "'") quoted = false;
			else out += c;
		} else if (c === "'") {
			quoted = true;
		} else {
			out += c;
		}
	}

	out += __pat_shape_int(intDigits, padSlots, hasComma, slotsAfterComma);
	const kept = __pat_shape_frac(fracRaw, fracSlots, fracMin);
	if (kept.length > 0) out += "." + kept;

	quoted = false;
	for (let i = lastSlot + 1; i < section.length; i++) {
		const c = section[i];
		if (quoted) {
			if (c === "'") quoted = false;
			else out += c;
		} else if (c === "'") {
			quoted = true;
		} else if (i !== dot) {
			out += c;
		}
	}
	return out;
}

function __pat_apply(pattern, negative, intDigits, fracRaw) {
	const [positive, negativeSection] = __pat_sections(pattern);
	if (negative && negativeSection !== null) {
		return __pat_render(negativeSection, intDigits, fracRaw, false);
	}
	return __pat_render(positive, intDigits, fracRaw, negative);
}

function Format_int_pattern(value, pattern) {
	let negative = value < 0n;
	let mag = negative ? -value : value;
	if (__pat_has_percent(pattern)) mag = mag * 100n;
	return __pat_apply(pattern, negative, mag.toString(), "");
}

function Format_uint_pattern(value, pattern) {
	let mag = value;
	if (__pat_has_percent(pattern)) mag = mag * 100n;
	return __pat_apply(pattern, false, mag.toString(), "");
}

function Format_float_pattern(value, pattern) {
	let negative = value < 0;
	let mag = negative ? -value : value;
	if (__pat_has_percent(pattern)) mag = mag * 100;
	const maxFrac = __pat_max_frac(pattern);
	const rendered = __to_fixed(Math.abs(mag), maxFrac);
	const dot = rendered.indexOf(".");
	const intDigits = dot === -1 ? rendered : rendered.slice(0, dot);
	const frac = dot === -1 ? "" : rendered.slice(dot + 1);
	return __pat_apply(pattern, negative, intDigits, frac);
}

`;
}
