// Entry point for upstream's fibonacci/zig/fibonacci.zig kernel, written
// for the installed Zig (0.16-dev): upstream's code.zig uses
// std.process.argsAlloc and std.io, which it no longer has.
const std = @import("std");

const fibonacci = @import("./kernel.zig").fibonacci;

pub fn main(init: std.process.Init) !void {
    var arg_iter = try std.process.Args.iterateAllocator(init.minimal.args, init.gpa);
    defer arg_iter.deinit();
    _ = arg_iter.skip();
    const runs = try std.fmt.parseInt(u32, arg_iter.next() orelse return error.MissingArgument, 0);

    const fn_fib = fibonacci(@TypeOf(runs));
    var sum: @TypeOf(runs) = 0;
    for (0..@intCast(runs)) |i| {
        sum += fn_fib(@intCast(i));
    }

    var buf: [64]u8 = undefined;
    const msg = try std.fmt.bufPrint(&buf, "{d}\n", .{sum});
    _ = std.c.write(1, msg.ptr, msg.len);
}
