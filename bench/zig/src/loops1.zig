// upstream's loops/zig (code.zig + loops.zig) for the installed Zig
// (0.16-dev). The kernel is upstream's, line for line, except the one
// random number: std.crypto.random is gone, so it comes from libc's
// arc4random_uniform.
const std = @import("std");

extern "c" fn arc4random_uniform(upper_bound: u32) u32;

const LOOPS_OUTER: usize = 10_000;
const LOOPS_INNER: usize = 100_000;

fn loop(divisor: u32) u32 {
    // get a random number 0 <= r < 10k
    const random: u32 = arc4random_uniform(10_000);

    // array of 10k elements initialized to 0
    var arr = [_]u32{0} ** LOOPS_OUTER;

    // iterate over the array itself to prevent bound checks for arr[i]
    for (&arr) |*elem| {
        for (0..LOOPS_INNER) |j| {
            elem.* += @as(u32, @intCast(j)) % divisor;
        }
        elem.* += random;
    }

    return arr[@intCast(random)];
}

pub fn main(init: std.process.Init) !void {
    var arg_iter = try std.process.Args.iterateAllocator(init.minimal.args, init.gpa);
    defer arg_iter.deinit();
    _ = arg_iter.skip();
    const divisor = try std.fmt.parseInt(u32, arg_iter.next() orelse return error.MissingArgument, 0);

    const result = loop(divisor);

    var buf: [64]u8 = undefined;
    const msg = try std.fmt.bufPrint(&buf, "{d}\n", .{result});
    _ = std.c.write(1, msg.ptr, msg.len);
}
