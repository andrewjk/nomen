// upstream's hello-world/zig/code.zig, written for the installed Zig
// (0.16-dev), which has no std.io.getStdOut.
const std = @import("std");

pub fn main() !void {
    const msg = "Hello, World!\n";
    _ = std.c.write(1, msg.ptr, msg.len);
}
