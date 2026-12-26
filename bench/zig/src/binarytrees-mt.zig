// binarytrees-mt: the concurrent variant of binarytrees1.zig. Each depth's
// batch runs on its own std.Thread.

const std = @import("std");
const math = std.math;
const Allocator = std.mem.Allocator;
const MIN_DEPTH = 4;

const global_allocator = std.heap.c_allocator;

pub fn main(init: std.process.Init) !void {
    const n = try getN(init);
    const max_depth = @max(MIN_DEPTH + 2, n);
    var buf: [256]u8 = undefined;
    {
        const stretch_depth = max_depth + 1;
        const stretch_tree = Node.make(stretch_depth, global_allocator).?;
        defer stretch_tree.deinit(global_allocator);
        const msg = std.fmt.bufPrint(&buf, "stretch tree of depth {d}\t check: {d}\n", .{ stretch_depth, stretch_tree.check() }) catch unreachable;
        _ = std.c.write(1, msg.ptr, msg.len);
    }
    const long_lived_tree = Node.make(max_depth, global_allocator).?;
    defer long_lived_tree.deinit(global_allocator);

    // Each depth's batch runs on its own thread (each does about the same
    // work: 2^(max+min) nodes); results print in depth order.
    const count = (max_depth - MIN_DEPTH) / 2 + 1;
    var checks: [32]usize = undefined;
    var threads: [32]std.Thread = undefined;
    var k: usize = 0;
    while (k < count) : (k += 1) {
        threads[k] = try std.Thread.spawn(.{}, depthCheck, .{ max_depth, k, &checks[k] });
    }
    k = 0;
    while (k < count) : (k += 1) {
        threads[k].join();
    }
    k = 0;
    while (k < count) : (k += 1) {
        const depth = MIN_DEPTH + 2 * k;
        const iterations = @as(usize, 1) << @as(u6, @intCast(max_depth - depth + MIN_DEPTH));
        const msg = std.fmt.bufPrint(&buf, "{d}\t trees of depth {d}\t check: {d}\n", .{ iterations, depth, checks[k] }) catch unreachable;
        _ = std.c.write(1, msg.ptr, msg.len);
    }

    const msg = std.fmt.bufPrint(&buf, "long lived tree of depth {d}\t check: {d}\n", .{ max_depth, long_lived_tree.check() }) catch unreachable;
    _ = std.c.write(1, msg.ptr, msg.len);
}

fn depthCheck(max_depth: usize, k: usize, out: *usize) void {
    const depth = MIN_DEPTH + 2 * k;
    const iterations = @as(usize, 1) << @as(u6, @intCast(max_depth - depth + MIN_DEPTH));
    var sum: usize = 0;
    var i: usize = 0;
    while (i < iterations) : (i += 1) {
        const tree = Node.make(depth, global_allocator).?;
        defer tree.deinit(global_allocator);
        sum += tree.check();
    }
    out.* = sum;
}

fn getN(init: std.process.Init) !usize {
    var arg_iter = try std.process.Args.iterateAllocator(init.minimal.args, init.gpa);
    defer arg_iter.deinit();
    _ = arg_iter.skip();
    const arg = arg_iter.next() orelse return 10;
    return try std.fmt.parseInt(usize, arg, 10);
}

const Node = struct {
    const Self = @This();

    left: ?*Self = null,
    right: ?*Self = null,

    pub fn init(allocator: Allocator) !*Self {
        const node = try allocator.create(Self);
        node.* = .{};
        return node;
    }

    pub fn deinit(self: *Self, allocator: Allocator) void {
        if (self.left != null) {
            self.left.?.deinit(allocator);
        }
        if (self.right != null) {
            self.right.?.deinit(allocator);
        }
        allocator.destroy(self);
    }

    pub fn make(depth: usize, allocator: Allocator) ?*Self {
        var node = Self.init(allocator) catch return null;
        if (depth > 0) {
            const d = depth - 1;
            node.left = Self.make(d, allocator);
            node.right = Self.make(d, allocator);
        }
        return node;
    }

    pub fn check(self: *Self) usize {
        var sum: usize = 1;
        if (self.left != null) {
            sum += self.left.?.check();
        }
        if (self.right != null) {
            sum += self.right.?.check();
        }
        return sum;
    }
};
