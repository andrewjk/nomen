// Simulates a logic circuit, 64 test cases at a time: an n-bit multiplier made
// of NAND gates. The same circuit as the Nomen, Go and Rust versions.
const std = @import("std");

const alloc = std.heap.c_allocator;
const max_wires = 10000;

const Gate = struct { a: u32, b: u32, result: u32 };

const Circuit = struct {
    gates: std.ArrayListUnmanaged(Gate) = .empty,
    levels: std.ArrayListUnmanaged(usize) = .empty,
    outputs: []u32 = &.{},

    fn wire(c: *Circuit, level: usize) !u32 {
        if (c.levels.items.len >= max_wires) return error.TooManyWires;
        try c.levels.append(alloc, level);
        return @intCast(c.levels.items.len - 1);
    }

    fn nand(c: *Circuit, a: u32, b: u32) !u32 {
        const result = try c.wire(@max(c.levels.items[a], c.levels.items[b]) + 1);
        try c.gates.append(alloc, .{ .a = a, .b = b, .result = result });
        return result;
    }

    fn both(c: *Circuit, a: u32, b: u32) !u32 {
        const n = try c.nand(a, b);
        return c.nand(n, n);
    }

    /// A full adder: nine gates giving the sum and the carry.
    fn add(c: *Circuit, a: u32, b: u32, carry: u32) !struct { u32, u32 } {
        const ab = try c.nand(a, b);
        const half = try c.nand(try c.nand(a, ab), try c.nand(b, ab));
        const hc = try c.nand(half, carry);
        const sum = try c.nand(try c.nand(half, hc), try c.nand(carry, hc));
        return .{ sum, try c.nand(ab, hc) };
    }

    fn lower(levels: []const usize, x: Gate, y: Gate) bool {
        return levels[x.result] < levels[y.result];
    }

    /// Puts the gates in order, so that each depends only on earlier levels.
    fn sort_by_level(c: *Circuit) void {
        std.mem.sort(Gate, c.gates.items, @as([]const usize, c.levels.items), lower);
    }
};

/// Wires 0..n and n..2n are the inputs, and wire 2n is always 0.
fn multiplier(n: usize) !Circuit {
    var c = Circuit{};
    const a = try alloc.alloc(u32, n);
    const b = try alloc.alloc(u32, n);
    for (a) |*w| w.* = try c.wire(0);
    for (b) |*w| w.* = try c.wire(0);
    const zero = try c.wire(0);
    // Add up the rows of a long multiplication, one bit of b at a time.
    c.outputs = try alloc.alloc(u32, 2 * n);
    @memset(c.outputs, zero);
    for (0..n) |i| {
        var carry = zero;
        for (0..n) |j| {
            const product = try c.both(a[j], b[i]);
            const sum, carry = try c.add(c.outputs[i + j], product, carry);
            c.outputs[i + j] = sum;
        }
        c.outputs[i + n] = carry;
    }
    return c;
}

fn run(gates: []const Gate, wires: []i64) void {
    for (gates) |g| wires[g.result] = ~(wires[g.a] & wires[g.b]);
}

fn arg(init: std.process.Init, n: usize) !usize {
    var it = try init.minimal.args.iterateAllocator(alloc);
    defer it.deinit();
    var i: usize = 0;
    while (i < n) : (i += 1) _ = it.next();
    return std.fmt.parseInt(usize, it.next().?, 10);
}

pub fn main(init: std.process.Init) !void {
    const n = try arg(init, 1);
    const batches = try arg(init, 2);
    var c = try multiplier(n);
    c.sort_by_level();
    const wires = try alloc.alloc(i64, max_wires);
    @memset(wires, 0);
    var seed: i64 = 42;
    var checksum: i64 = 0;
    for (0..batches) |_| {
        for (wires[0 .. 2 * n]) |*w| {
            seed = seed *% 6364136223846793005 +% 1442695040888963407;
            w.* = seed ^ (seed >> 32);
        }
        run(c.gates.items, wires);
        for (c.outputs) |w| checksum = checksum *% 31 +% wires[w];
    }
    // Check the last batch against ordinary multiplication.
    var wrong: usize = 0;
    for (0..64) |t| {
        const at: u6 = @intCast(t);
        var a: i64 = 0;
        var b: i64 = 0;
        var product: i64 = 0;
        for (0..n) |i| {
            a += ((wires[i] >> at) & 1) << @intCast(i);
            b += ((wires[i + n] >> at) & 1) << @intCast(i);
        }
        for (c.outputs, 0..) |w, i| product += ((wires[w] >> at) & 1) << @intCast(i);
        if (a * b != product) wrong += 1;
    }
    var buf: [128]u8 = undefined;
    const msg = try std.fmt.bufPrint(&buf, "{d} gates, {d} wrong, checksum {d}\n", .{ c.gates.items.len, wrong, checksum });
    _ = std.c.write(1, msg.ptr, msg.len);
}
