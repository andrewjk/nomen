// A particle system stored as parallel arrays, the same steps as the Nomen,
// Go and Rust versions.
const std = @import("std");

const alloc = std.heap.c_allocator;
const List = std.ArrayListUnmanaged(f64);

fn arg(init: std.process.Init, n: usize) !usize {
    var it = try init.minimal.args.iterateAllocator(alloc);
    defer it.deinit();
    var i: usize = 0;
    while (i < n) : (i += 1) _ = it.next();
    return std.fmt.parseInt(usize, it.next().?, 10);
}

const Particles = struct {
    x: List = .empty,
    y: List = .empty,
    vx: List = .empty,
    vy: List = .empty,
};

fn next(seed: *i64) f64 {
    seed.* = @rem(seed.* * 1103515245 + 12345, 2147483648);
    return @as(f64, @floatFromInt(seed.*)) / 2147483648.0;
}

fn build(count: usize) !Particles {
    var p = Particles{};
    var seed: i64 = 42;
    for (0..count) |_| {
        try p.x.append(alloc, next(&seed));
        try p.y.append(alloc, next(&seed));
        try p.vx.append(alloc, next(&seed) - 0.5);
        try p.vy.append(alloc, 0.0);
    }
    return p;
}

fn step(p: *Particles, dt: f64) void {
    var i: usize = 0;
    while (i < p.x.items.len and i < p.y.items.len and i < p.vx.items.len and i < p.vy.items.len) : (i += 1) {
        p.vx.items[i] = p.vx.items[i] * 0.999;
        p.vy.items[i] = (p.vy.items[i] - 9.8 * dt) * 0.999;
        p.x.items[i] = p.x.items[i] + p.vx.items[i] * dt;
        p.y.items[i] = p.y.items[i] + p.vy.items[i] * dt;
        if (p.x.items[i] < 0.0 or p.x.items[i] > 1.0) {
            p.vx.items[i] = 0.0 - p.vx.items[i];
        }
        if (p.y.items[i] < 0.0) {
            p.y.items[i] = 0.0;
            p.vy.items[i] = p.vy.items[i] * -0.8;
        }
    }
}

pub fn main(init: std.process.Init) !void {
    const count = try arg(init, 1);
    const steps = try arg(init, 2);
    var p = try build(count);
    for (0..steps) |_| step(&p, 0.001);
    var sum: f64 = 0.0;
    for (p.y.items) |y| sum += y;
    var buf: [64]u8 = undefined;
    const msg = try std.fmt.bufPrint(&buf, "{d}\n", .{@as(i64, @intFromFloat(sum * 1000.0))});
    _ = std.c.write(1, msg.ptr, msg.len);
}
