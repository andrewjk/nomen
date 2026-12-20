// Entry point for upstream's levenshtein/zig/levenshtein.zig kernel, written
// for the installed Zig (0.16-dev); see fibonacci1.zig. Like upstream, the
// rows come from an arena that is never reset.
const std = @import("std");

const levenshteinDistance = @import("./kernel.zig").levenshteinDistance;

pub fn main(init: std.process.Init) !void {
    var arena = std.heap.ArenaAllocator.init(std.heap.page_allocator);
    defer arena.deinit();
    const allocator = arena.allocator();

    var arg_iter = try std.process.Args.iterateAllocator(init.minimal.args, init.gpa);
    defer arg_iter.deinit();
    _ = arg_iter.skip();
    var list: std.ArrayList([]const u8) = .empty;
    while (arg_iter.next()) |a| {
        try list.append(allocator, a);
    }
    const args = list.items;
    if (args.len < 2) return error.MissingArgument;

    const distance_type = u32;
    var min_distance: distance_type = std.math.maxInt(distance_type);
    var times: usize = 0;
    const fn_levenshtein = levenshteinDistance(distance_type);

    for (args, 0..args.len) |argA, i| {
        for (args, 0..args.len) |argB, j| {
            if (i == j) {
                continue;
            }
            const distance = fn_levenshtein(allocator, &argA, &argB);
            min_distance = @min(min_distance, distance);
            times += 1;
        }
    }

    var buf: [96]u8 = undefined;
    const msg = try std.fmt.bufPrint(&buf, "times: {d}\nmin_distance: {d}\n", .{ times, min_distance });
    _ = std.c.write(1, msg.ptr, msg.len);
}
