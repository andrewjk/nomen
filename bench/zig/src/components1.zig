// Connected components of a sparse graph by label propagation, the same
// algorithm as the Nomen, Go and Rust versions.
const std = @import("std");

const alloc = std.heap.c_allocator;
const List = std.ArrayListUnmanaged(i64);

fn arg(init: std.process.Init, n: usize) !usize {
    var it = try init.minimal.args.iterateAllocator(alloc);
    defer it.deinit();
    var i: usize = 0;
    while (i < n) : (i += 1) _ = it.next();
    return std.fmt.parseInt(usize, it.next().?, 10);
}

const Graph = struct {
    offsets: List = .empty,
    targets: List = .empty,
};

fn buildGraph(nodes: i64, degree: usize) !Graph {
    var g = Graph{};
    var seed: i64 = 42;
    const group = 4096;
    var v: i64 = 0;
    while (v < nodes) : (v += 1) {
        try g.offsets.append(alloc, @intCast(g.targets.items.len));
        const base = v - @rem(v, group);
        for (0..degree) |_| {
            seed = @rem(seed * 1103515245 + 12345, 2147483648);
            const t = base + @rem(@divTrunc(seed, 65536), group);
            if (t < nodes) try g.targets.append(alloc, t);
        }
    }
    try g.offsets.append(alloc, @intCast(g.targets.items.len));
    return g;
}

fn propagate(g: *const Graph, labels: []i64) i64 {
    var changed: i64 = 0;
    for (0..labels.len) |v| {
        var best = labels[v];
        const from: usize = @intCast(g.offsets.items[v]);
        const to: usize = @intCast(g.offsets.items[v + 1]);
        for (g.targets.items[from..to]) |t| {
            const l = labels[@intCast(t)];
            if (l < best) {
                best = l;
                labels[v] = best;
                changed += 1;
            }
        }
    }
    return changed;
}

pub fn main(init: std.process.Init) !void {
    const nodes = try arg(init, 1);
    const rounds = try arg(init, 2);
    const g = try buildGraph(@intCast(nodes), 16);
    var total: i64 = 0;
    for (0..rounds) |_| {
        var labels: List = .empty;
        defer labels.deinit(alloc);
        for (0..nodes) |v| try labels.append(alloc, @intCast(v));
        var passes: i64 = 1;
        while (propagate(&g, labels.items) > 0) passes += 1;
        var count: i64 = 0;
        for (labels.items, 0..) |l, v| {
            if (l == @as(i64, @intCast(v))) count += 1;
        }
        total += count * 1000 + passes;
    }
    var buf: [128]u8 = undefined;
    const msg = try std.fmt.bufPrint(&buf, "{d} {d}\n", .{ g.targets.items.len, total });
    _ = std.c.write(1, msg.ptr, msg.len);
}
